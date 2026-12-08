import { spawn } from 'child_process';

export function executePowerShellCommand<T = unknown>(command: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const powershellExecutable = process.platform === 'win32' ? 'powershell.exe' : 'pwsh';
    const child = spawn(
      powershellExecutable,
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command],
      {
        stdio: ['ignore', 'pipe', 'pipe'],
        windowsHide: true,
      },
    );

    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (chunk: Buffer | string) => {
      stdout += chunk.toString();
    });

    child.stderr.on('data', (chunk: Buffer | string) => {
      stderr += chunk.toString();
    });

    child.on('error', (error) => {
      reject(error);
    });

    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`PowerShell command failed with exit code ${code}: ${stderr.trim()}`));
        return;
      }

      const trimmed = stdout.trim();

      if (!trimmed) {
        resolve(null as T);
        return;
      }

      try {
        resolve(JSON.parse(trimmed) as T);
      } catch {
        reject(
          new Error(
            `PowerShell output was not valid JSON. Command output: ${trimmed.slice(0, 500)}${trimmed.length > 500 ? '...' : ''}`,
          ),
        );
      }
    });
  });
}

export default executePowerShellCommand;
