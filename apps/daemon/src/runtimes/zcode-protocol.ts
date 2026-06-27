import type { ChildProcess } from 'node:child_process';

type JsonRecord = Record<string, unknown>;

export type ZcodeProtocolRequest = {
  id: string;
  method: string;
  params: JsonRecord;
};

export type ZcodeProtocolResponse = JsonRecord;

type PendingRequest = {
  reject: (error: Error) => void;
  resolve: (response: ZcodeProtocolResponse) => void;
  timer: ReturnType<typeof setTimeout>;
};

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorMessageFromPayload(error: JsonRecord): string {
  return typeof error.message === 'string' ? error.message : JSON.stringify(error);
}

export function createZcodeProtocolClient(child: ChildProcess) {
  const pending = new Map<string, PendingRequest>();
  let disposed = false;
  let stdoutBuffer = '';
  let stderrTail = '';

  child.stdout?.setEncoding('utf8');
  child.stderr?.setEncoding('utf8');

  const rejectPending = (error: Error) => {
    for (const [id, entry] of pending) {
      clearTimeout(entry.timer);
      pending.delete(id);
      entry.reject(error);
    }
  };

  const onStdout = (chunk: string | Buffer) => {
    stdoutBuffer += String(chunk);
    const lines = stdoutBuffer.split('\n');
    stdoutBuffer = lines.pop() ?? '';

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;

      let parsed: unknown;
      try {
        parsed = JSON.parse(trimmed);
      } catch {
        continue;
      }
      if (!isRecord(parsed)) continue;
      if (typeof parsed.id !== 'string') continue;

      const match = pending.get(parsed.id);
      if (!match) continue;

      clearTimeout(match.timer);
      pending.delete(parsed.id);

      if (isRecord(parsed.error)) {
        match.reject(
          new Error(`zcode app-server returned error: ${errorMessageFromPayload(parsed.error)}`),
        );
        continue;
      }

      match.resolve(parsed);
    }
  };

  const onStderr = (chunk: string | Buffer) => {
    stderrTail = (stderrTail + String(chunk)).slice(-400);
  };

  const onError = (error: Error) => {
    rejectPending(error);
  };

  const onClose = () => {
    rejectPending(
      new Error(`zcode app-server exited before responding. stderr: ${stderrTail}`),
    );
  };

  child.stdout?.on('data', onStdout);
  child.stderr?.on('data', onStderr);
  child.on('error', onError);
  child.on('close', onClose);

  return {
    request(request: ZcodeProtocolRequest, timeoutMs = 10_000): Promise<ZcodeProtocolResponse> {
      if (disposed) {
        return Promise.reject(new Error('zcode protocol client already disposed'));
      }
      const stdin = child.stdin;
      if (!stdin) {
        return Promise.reject(new Error('zcode app-server stdin is not available'));
      }

      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(request.id);
          reject(
            new Error(`Timed out waiting for zcode app-server response. stderr: ${stderrTail}`),
          );
        }, timeoutMs);

        pending.set(request.id, { resolve, reject, timer });

        try {
          stdin.write(`${JSON.stringify(request)}\n`);
        } catch (error) {
          clearTimeout(timer);
          pending.delete(request.id);
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      });
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      child.stdout?.off('data', onStdout);
      child.stderr?.off('data', onStderr);
      child.off('error', onError);
      child.off('close', onClose);
      rejectPending(new Error('zcode protocol client disposed'));
    },
  };
}
