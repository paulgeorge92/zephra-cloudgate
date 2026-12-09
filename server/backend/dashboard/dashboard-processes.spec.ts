import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { test, type TestContext } from 'node:test';
import { SYSTEM_STATS_INTERVAL_MS } from '../shared/types';
import { executePowerShellCommand } from '../utils/powershell';
import { WindowsNetworkSampler } from './windows-network-sampler';

function fakeCounterProcess() {
  const child = Object.assign(new EventEmitter(), {
    stdout: new PassThrough(),
    kill() {
      queueMicrotask(() => this.emit('close', null, 'SIGTERM'));
      return true;
    },
  });
  return child as unknown as childProcess.ChildProcessByStdio<null, PassThrough, null>;
}

function mockSamplerClock(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'] });
  t.mock.method(performance, 'now', () => Date.now());
}

test('streams fresh Windows adapter counters from one hidden PowerShell process', async (t) => {
  const child = fakeCounterProcess();
  const spawn = t.mock.method(childProcess, 'spawn', () => child);
  const kill = t.mock.method(child, 'kill');
  const sampler = new WindowsNetworkSampler();
  t.after(() => sampler.close());
  assert.equal(sampler.read(), null);
  assert.equal(sampler.read(), null);
  child.stdout.write('invalid row\r\n720012');
  child.stdout.write('5000 64000 adapter-a\r\n');
  assert.equal(sampler.read()?.current.received, 7_200_125_000);
  assert.equal(sampler.read()?.previous, null);

  child.stdout.write('7200126000 64500 adapter-a\r\n7200130000 65000 adapter-a\r\n');
  const latest = sampler.read();
  assert.equal(latest?.current.sent, 65000);
  assert.equal(latest?.previous?.received, 7_200_126_000);
  assert.equal(spawn.mock.callCount(), 1);
  const [command, args, options] = spawn.mock.calls[0].arguments;
  assert.equal(command, 'powershell.exe');
  assert.deepEqual(args?.slice(0, 3), ['-NoProfile', '-NonInteractive', '-Command']);
  assert.match(args?.[3] ?? '', /while \(\$true\)[\s\S]+GetIPStatistics\(\)/);
  assert.match(args?.[3] ?? '', new RegExp(`\\$remainingMs = ${SYSTEM_STATS_INTERVAL_MS} -`));
  assert.deepEqual(options, { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
  await sampler.close();
  assert.equal(kill.mock.callCount(), 1);
  assert.equal(sampler.read(), null);
});

test('resets the baseline when the adapter set changes or counters roll back', (t) => {
  const child = fakeCounterProcess();
  t.mock.method(childProcess, 'spawn', () => child);
  const sampler = new WindowsNetworkSampler();
  t.after(() => sampler.close());

  sampler.read();
  child.stdout.write('100 50 adapter-a\r\n');
  child.stdout.write('1100 1050 adapter-a\r\n');
  assert.equal(sampler.read()?.previous?.received, 100);

  child.stdout.write('90000 80000 adapter-a,adapter-b\r\n');
  assert.equal(sampler.read()?.previous, null);
  child.stdout.write('91000 81000 adapter-a,adapter-b\r\n');
  assert.equal(sampler.read()?.previous?.received, 90000);
  child.stdout.write('100 50 adapter-a,adapter-b\r\n');
  assert.equal(sampler.read()?.previous, null);
  child.stdout.write('1100 1050 adapter-a,adapter-b\r\n');
  assert.equal(sampler.read()?.previous?.received, 100);
});

test('a slow startup and a seven-second polling gap keep one collector and measured rates', (t) => {
  mockSamplerClock(t);
  const child = fakeCounterProcess();
  const spawn = t.mock.method(childProcess, 'spawn', () => child);
  const kill = t.mock.method(child, 'kill');
  const sampler = new WindowsNetworkSampler();
  t.after(() => sampler.close());

  assert.equal(sampler.read(), null);
  t.mock.timers.tick(7_000);
  assert.equal(sampler.read(), null);
  child.stdout.write('100 50 adapter-a\r\n');
  t.mock.timers.tick(SYSTEM_STATS_INTERVAL_MS);
  child.stdout.write('200 100 adapter-a\r\n');
  const measured = sampler.read();
  assert.equal(measured?.previous?.received, 100);

  t.mock.timers.tick(7_000);
  assert.equal(sampler.read(), measured);
  assert.equal(spawn.mock.callCount(), 1);
  assert.equal(kill.mock.callCount(), 0);
});

test('stops the Windows collector when idle and restarts only on demand', async (t) => {
  mockSamplerClock(t);
  const firstChild = fakeCounterProcess();
  const secondChild = fakeCounterProcess();
  const kill = t.mock.method(firstChild, 'kill');
  const spawn = t.mock.method(childProcess, 'spawn', () => secondChild);
  spawn.mock.mockImplementationOnce(() => firstChild);
  const sampler = new WindowsNetworkSampler();
  t.after(() => sampler.close());
  sampler.read();
  firstChild.stdout.write('100 50 adapter-a\r\n');

  const idleTimeout = Math.max(30_000, 5 * SYSTEM_STATS_INTERVAL_MS);
  const fullIntervals = Math.floor((idleTimeout - 1) / SYSTEM_STATS_INTERVAL_MS);
  for (let sample = 1; sample <= fullIntervals; sample++) {
    t.mock.timers.tick(SYSTEM_STATS_INTERVAL_MS);
    firstChild.stdout.write(`${100 + sample} 50 adapter-a\r\n`);
  }
  t.mock.timers.tick(idleTimeout - fullIntervals * SYSTEM_STATS_INTERVAL_MS - 1);
  assert.equal(kill.mock.callCount(), 0);
  t.mock.timers.tick(1);
  await Promise.resolve();
  assert.equal(kill.mock.callCount(), 1);
  assert.equal(spawn.mock.callCount(), 1);

  sampler.read();
  // A new adapter set invalidates any data still fresh from before the idle stop.
  secondChild.stdout.write('200 100 adapter-b\r\n');
  assert.equal(sampler.read()?.previous, null);
  assert.equal(sampler.read()?.current.received, 200);
  assert.equal(spawn.mock.callCount(), 2);
});

test('a stalled or exited collector can recover without waiting in the request', async (t) => {
  mockSamplerClock(t);
  const stalled = fakeCounterProcess();
  const exited = fakeCounterProcess();
  const healthy = fakeCounterProcess();
  const spawn = t.mock.method(childProcess, 'spawn', () => healthy);
  spawn.mock.mockImplementationOnce(() => stalled);
  spawn.mock.mockImplementationOnce(() => exited, 1);
  const sampler = new WindowsNetworkSampler();
  t.after(() => sampler.close());

  assert.equal(sampler.read(), null);
  t.mock.timers.tick(Math.max(12_000, 2 * SYSTEM_STATS_INTERVAL_MS));
  assert.equal(sampler.read(), null);
  assert.equal(spawn.mock.callCount(), 1);
  await Promise.resolve();

  assert.equal(sampler.read(), null);
  exited.emit('close', 1, null);

  assert.equal(sampler.read(), null);
  healthy.stdout.write('300 150 adapter-a\r\n');
  assert.equal(sampler.read()?.current.received, 300);
  assert.equal(spawn.mock.callCount(), 3);
});

test('a stalled stream preserves a rate until it expires and then uses a new baseline', async (t) => {
  mockSamplerClock(t);
  const stalled = fakeCounterProcess();
  const healthy = fakeCounterProcess();
  const spawn = t.mock.method(childProcess, 'spawn', () => healthy);
  spawn.mock.mockImplementationOnce(() => stalled);
  const sampler = new WindowsNetworkSampler();
  t.after(() => sampler.close());

  sampler.read();
  stalled.stdout.write('100 50 adapter-a\r\n');
  t.mock.timers.tick(SYSTEM_STATS_INTERVAL_MS);
  stalled.stdout.write('200 100 adapter-a\r\n');
  const measured = sampler.read();

  const sampleTimeout = Math.max(8_000, 2 * SYSTEM_STATS_INTERVAL_MS);
  const maxSampleAge = Math.max(12_000, 3 * SYSTEM_STATS_INTERVAL_MS);
  t.mock.timers.tick(sampleTimeout);
  assert.equal(sampler.read(), measured);
  await Promise.resolve();
  assert.equal(sampler.read(), measured);
  assert.equal(spawn.mock.callCount(), 2);
  healthy.stdout.write('430 225 adapter-a\r\n');
  assert.equal(sampler.read(), measured);

  t.mock.timers.tick(maxSampleAge - sampleTimeout);
  assert.equal(sampler.read()?.current.received, 430);
  assert.equal(sampler.read()?.previous, null);
  healthy.stdout.write('510 270 adapter-a\r\n');
  assert.equal(sampler.read()?.previous?.received, 430);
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
