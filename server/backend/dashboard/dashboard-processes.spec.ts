import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import type { CloudflareService } from '../cloudflare/cloudflare.service';
import type { PrismaService } from '../prisma.service';
import { executePowerShellCommand } from '../utils/powershell';
import { DashboardService } from './dashboard.service';

test('reads Windows network counters from a hidden netstat process', async (t) => {
  const execFile = t.mock.method(childProcess, 'execFile', (
    _file: string,
    _args: string[],
    _options: childProcess.ExecFileOptions,
    callback: (error: Error | null, stdout: string, stderr: string) => void,
  ) => {
    callback(null, 'Interface Statistics\r\n    Bytes   125000   64000\r\n', '');
    return {} as childProcess.ChildProcess;
  });
  const dashboard = new DashboardService({} as PrismaService, {} as CloudflareService);

  assert.deepEqual(await dashboard.getWindowsBytes(), { currentRx: 125000, currentTx: 64000 });
  assert.deepEqual(execFile.mock.calls[0].arguments.slice(0, 3), [
    'netstat.exe', ['-e'], { windowsHide: true },
  ]);
});

test('reads storage telemetry JSON from a hidden PowerShell process', async (t) => {
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
  const spawn = t.mock.method(childProcess, 'spawn', () => {
    process.nextTick(() => {
      child.stdout.write('{"Size":1024,"FreeSpace":256}');
      child.emit('close', 0);
    });
    return child as unknown as childProcess.ChildProcess;
  });

  assert.deepEqual(
    await executePowerShellCommand('Get-CimInstance Win32_LogicalDisk | ConvertTo-Json'),
    { Size: 1024, FreeSpace: 256 },
  );
  assert.equal(spawn.mock.calls[0].arguments[0], process.platform === 'win32' ? 'powershell.exe' : 'pwsh');
  assert.deepEqual(spawn.mock.calls[0].arguments[2], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
});
