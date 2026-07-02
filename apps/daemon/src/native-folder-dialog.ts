export interface NativeFolderDialogCommand {
  command: string;
  args: string[];
}

const MACOS_ZCODE_APP_DIALOG_SCRIPT =
  'POSIX path of (choose file with prompt "Select ZCode.app" of type {"app"})';

const WINDOWS_FOLDER_DIALOG_SCRIPT = [
  'Add-Type -AssemblyName System.Windows.Forms;',
  '$owner = New-Object System.Windows.Forms.Form;',
  "$owner.Text = 'Open Design';",
  '$owner.TopMost = $true;',
  '$owner.ShowInTaskbar = $true;',
  "$owner.StartPosition = 'CenterScreen';",
  '$owner.Width = 1;',
  '$owner.Height = 1;',
  '$dialog = New-Object System.Windows.Forms.FolderBrowserDialog;',
  "$dialog.Description = 'Select a code folder to link';",
  '$dialog.ShowNewFolderButton = $true;',
  'try {',
  '  if ($dialog.ShowDialog($owner) -eq [System.Windows.Forms.DialogResult]::OK) { $dialog.SelectedPath }',
  '} finally {',
  '  $owner.Dispose();',
  '}',
].join(' ');

export function buildWindowsFolderDialogCommand(): NativeFolderDialogCommand {
  return {
    command: 'powershell.exe',
    args: ['-NoProfile', '-Sta', '-Command', WINDOWS_FOLDER_DIALOG_SCRIPT],
  };
}

export function buildMacZcodeAppDialogCommand(): NativeFolderDialogCommand {
  return {
    command: 'osascript',
    args: ['-e', MACOS_ZCODE_APP_DIALOG_SCRIPT],
  };
}

export function supportsNativeZcodeAppDialog(
  platform: NodeJS.Platform = process.platform,
): boolean {
  return platform === 'darwin';
}

export function parseFolderDialogStdout(error: unknown, stdout: string): string | null {
  if (error) {
    return null;
  }

  const selectedPath = stdout.trim().replace(/\/$/, '');
  return selectedPath.length > 0 ? selectedPath : null;
}

function isAppleScriptUserCancel(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as {
    code?: unknown;
    message?: unknown;
    stderr?: unknown;
  };
  if (candidate.code === 1) {
    const detail = `${String(candidate.message ?? '')}\n${String(candidate.stderr ?? '')}`;
    return /user canceled|用户已取消|ユーザによってキャンセル|cancelled|canceled/i.test(detail);
  }
  return false;
}

export function parseZcodeAppDialogStdout(error: unknown, stdout: string): string | null {
  if (isAppleScriptUserCancel(error)) {
    return null;
  }
  if (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`ZCode.app picker failed: ${message}`);
  }

  const selectedPath = stdout.trim().replace(/\/$/, '');
  return selectedPath.length > 0 ? selectedPath : null;
}
