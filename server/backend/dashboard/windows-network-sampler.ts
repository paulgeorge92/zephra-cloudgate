import { spawn, type ChildProcess } from 'node:child_process';
import { createInterface, type Interface } from 'node:readline';
import { SYSTEM_STATS_INTERVAL_MS } from '../shared/types';
import { logServerError } from '../shared/server-logging';

const IDLE_TIMEOUT_MS = Math.max(30_000, 5 * SYSTEM_STATS_INTERVAL_MS);
const STARTUP_TIMEOUT_MS = Math.max(12_000, 2 * SYSTEM_STATS_INTERVAL_MS);
const SAMPLE_TIMEOUT_MS = Math.max(8_000, 2 * SYSTEM_STATS_INTERVAL_MS);
const MAX_SAMPLE_AGE_MS = Math.max(12_000, 3 * SYSTEM_STATS_INTERVAL_MS);

const WINDOWS_NETWORK_COUNTERS = String.raw`
$ErrorActionPreference = 'Stop'
$culture = [Globalization.CultureInfo]::InvariantCulture
$sampleTimer = [Diagnostics.Stopwatch]::new()
while ($true) {
    $sampleTimer.Restart()
    [long]$received = 0
    [long]$sent = 0
    $adapterIds = @(
        foreach ($adapter in [Net.NetworkInformation.NetworkInterface]::GetAllNetworkInterfaces()) {
            if ($adapter.OperationalStatus -ne 'Up' -or $adapter.NetworkInterfaceType -eq 'Loopback') { continue }
            try { $stats = $adapter.GetIPStatistics() } catch { continue }
            $received += $stats.BytesReceived
            $sent += $stats.BytesSent
            $adapter.Id
        }
    )
    if ($adapterIds.Count -gt 0) {
        [Array]::Sort($adapterIds, [StringComparer]::Ordinal)
        [Console]::WriteLine($received.ToString($culture) + ' ' + $sent.ToString($culture) + ' ' + ($adapterIds -join ','))
    }
    $remainingMs = ${SYSTEM_STATS_INTERVAL_MS} - $sampleTimer.ElapsedMilliseconds
    if ($remainingMs -gt 0) { Start-Sleep -Milliseconds $remainingMs }
}
`;

export interface NetworkCounterSample {
  received: number;
  sent: number;
  elapsedAt: number;
  sampledAt: number;
}

export interface NetworkCounterWindow {
  current: NetworkCounterSample;
  previous: NetworkCounterSample | null;
}

export function sampleNetworkCounters(
  received: number,
  sent: number,
  previous: NetworkCounterSample | null,
): NetworkCounterWindow {
  return { current: { received, sent, elapsedAt: performance.now(), sampledAt: Date.now() }, previous };
}

interface CounterStream {
  child: ChildProcess;
  lines: Interface;
  closed: Promise<void>;
  sampleTimeout?: NodeJS.Timeout;
  hasSample: boolean;
  stopping: boolean;
}

export class WindowsNetworkSampler {
  private stream: CounterStream | null = null;
  private latest: { window: NetworkCounterWindow; adapterIds: string } | null = null;
  private lastRate: NetworkCounterWindow | null = null;
  private idleTimeout?: NodeJS.Timeout;
  private disposed = false;

  read(): NetworkCounterWindow | null {
    if (this.disposed) return null;

    clearTimeout(this.idleTimeout);
    this.idleTimeout = setTimeout(() => {
      if (this.stream) this.stop(this.stream);
    }, IDLE_TIMEOUT_MS);
    this.idleTimeout.unref();

    this.stream ??= this.start();
    const now = performance.now();
    if (this.lastRate && now - this.lastRate.current.elapsedAt < MAX_SAMPLE_AGE_MS) return this.lastRate;
    const latest = this.latest?.window;
    return latest && now - latest.current.elapsedAt < MAX_SAMPLE_AGE_MS ? latest : null;
  }

  async close(): Promise<void> {
    this.disposed = true;
    clearTimeout(this.idleTimeout);
    const stream = this.stream;
    if (stream) {
      this.stop(stream);
      await stream.closed;
    }
  }

  private start(): CounterStream {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_NETWORK_COUNTERS], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    const closed = new Promise<void>(resolve => child.once('close', () => resolve()));
    const stream: CounterStream = { child, lines, closed, hasSample: false, stopping: false };

    const watchForSample = () => {
      clearTimeout(stream.sampleTimeout);
      const timeout = stream.hasSample ? SAMPLE_TIMEOUT_MS : STARTUP_TIMEOUT_MS;
      stream.sampleTimeout = setTimeout(() => {
        const stage = stream.hasSample ? 'read network counters' : 'start PowerShell sampler';
        logServerError('WindowsNetworkSampler.start', new Error(`No valid Windows network counters received within ${timeout} ms.`), {
          severity: 'warn', stage,
        });
        this.stop(stream);
      }, timeout);
      stream.sampleTimeout.unref();
    };
    watchForSample();

    lines.on('line', (line: string) => {
      const bytes = /^(\d+) (\d+) (\S+)$/.exec(line);
      if (stream.stopping || !bytes) return;
      const received = Number(bytes[1]);
      const sent = Number(bytes[2]);
      const adapterIds = bytes[3];
      if (!Number.isSafeInteger(received) || !Number.isSafeInteger(sent)) return;

      const last = this.latest?.window.current;
      const sameCounters = last && this.latest?.adapterIds === adapterIds &&
        received >= last.received && sent >= last.sent;
      if (!sameCounters) this.lastRate = null;

      // Keep the last measured rate during restart, but calculate the new rate within one stream.
      const window = sampleNetworkCounters(received, sent, sameCounters && stream.hasSample ? last : null);
      this.latest = { window, adapterIds };
      if (window.previous) this.lastRate = window;
      stream.hasSample = true;
      watchForSample();
    });
    child.on('error', error => {
      logServerError('WindowsNetworkSampler.start', error, { severity: 'warn', stage: 'start PowerShell sampler' });
      this.stop(stream);
    });
    child.once('close', code => {
      if (!stream.stopping && code !== 0 && code !== null) logServerError('WindowsNetworkSampler.start', {
        code, message: `The PowerShell sampler exited with status ${code}.`,
      }, { severity: 'warn', stage: 'read network counters' });
      clearTimeout(stream.sampleTimeout);
      lines.close();
      this.stream = null;
    });
    return stream;
  }

  private stop(stream: CounterStream): void {
    if (stream.stopping) return;
    stream.stopping = true;
    clearTimeout(stream.sampleTimeout);
    stream.lines.close();
    stream.child.kill();
  }
}
