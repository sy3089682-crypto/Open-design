import type { ChildProcess } from 'node:child_process';
import { PassThrough } from 'node:stream';
import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it } from 'vitest';
import { createZcodeProtocolClient } from '../../src/runtimes/zcode-protocol.js';

type FakeChild = ChildProcess & {
  stderr: PassThrough;
  stdin: PassThrough;
  stdout: PassThrough;
};

function createFakeChild(): FakeChild {
  const child = new EventEmitter() as FakeChild;
  child.stdin = new PassThrough();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  return child;
}

describe('createZcodeProtocolClient', () => {
  const clients: Array<{ dispose(): void }> = [];

  afterEach(() => {
    for (const client of clients) client.dispose();
    clients.length = 0;
  });

  it('writes a jsonl request and resolves the matching response id', async () => {
    const child = createFakeChild();
    const client = createZcodeProtocolClient(child);
    clients.push(client);

    let stdinPayload = '';
    child.stdin?.on('data', (chunk) => {
      stdinPayload += String(chunk);
    });

    const pending = client.request({
      id: 'req-1',
      method: 'session/list',
      params: {},
    });

    child.stdout?.write('not json\n');
    child.stdout?.write(`${JSON.stringify({ id: 'other', result: { sessions: [] } })}\n`);
    child.stdout?.write(`${JSON.stringify({ id: 'req-1', result: { sessions: [] } })}\n`);

    await expect(pending).resolves.toMatchObject({
      id: 'req-1',
      result: { sessions: [] },
    });
    expect(stdinPayload).toBe(
      `${JSON.stringify({ id: 'req-1', method: 'session/list', params: {} })}\n`,
    );
  });

  it('rejects when zcode responds with a protocol error', async () => {
    const child = createFakeChild();
    const client = createZcodeProtocolClient(child);
    clients.push(client);

    const pending = client.request({
      id: 'req-2',
      method: 'session/list',
      params: {},
    });

    child.stdout?.write(
      `${JSON.stringify({ id: 'req-2', error: { message: 'not logged in' } })}\n`,
    );

    await expect(pending).rejects.toThrow(
      'zcode app-server returned error: not logged in',
    );
  });

  it('rejects pending requests when the child closes before responding', async () => {
    const child = createFakeChild();
    const client = createZcodeProtocolClient(child);
    clients.push(client);

    const pending = client.request({
      id: 'req-3',
      method: 'session/list',
      params: {},
    });

    child.stderr?.write('boom');
    child.emit('close', 1, null);

    await expect(pending).rejects.toThrow(
      'zcode app-server exited before responding. stderr: boom',
    );
  });
});
