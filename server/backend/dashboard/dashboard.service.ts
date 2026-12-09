import { Injectable, type OnModuleDestroy } from '@nestjs/common';
import { PrismaService } from '../prisma.service';
import { CloudflareService } from '../cloudflare/cloudflare.service';
import { DashboardSummary, DiskStats, SYSTEM_STATS_INTERVAL_MS, SystemStats } from '../shared/types';
import { execFile } from 'node:child_process';
import * as os from 'os';
import * as fs from 'fs/promises';
import * as si from 'systeminformation';
import { getDiskInfo } from 'node-disk-info';
import { executePowerShellCommand } from '../utils/powershell';
import { logServerError } from '../shared/server-logging';
import { sampleNetworkCounters, WindowsNetworkSampler, type NetworkCounterSample, type NetworkCounterWindow } from './windows-network-sampler';

type NetworkInterfaceInfo = { name: string; address: { ipv4: string; ipv6: string | null } };
const UNKNOWN_INTERFACE: NetworkInterfaceInfo = { name: 'Network', address: { ipv4: '0.0.0.0', ipv6: null } };
const INTERFACE_CACHE_MS = 30_000;

function formatNetworkSpeed(bps: number | null): string {
  if (bps === null) return '—';
  if (bps > 1024 * 1024) return `${(bps / (1024 * 1024)).toFixed(1)} MB/s`;
  if (bps > 1024) return `${(bps / 1024).toFixed(1)} KB/s`;
  return `${Math.round(bps)} B/s`;
}

@Injectable()
export class DashboardService implements OnModuleDestroy {
  private systemStatsCache: { stats: SystemStats; collectedAt: number } | null = null;
  private systemStatsInFlight: Promise<SystemStats> | null = null;
  private lastCpuStats: { total: number; idle: number }[] = [];
  private readonly windowsNetwork = new WindowsNetworkSampler();
  private lastLinuxNetwork: NetworkCounterSample | null = null;
  private networkInterface = UNKNOWN_INTERFACE;
  private lastInterfaceCheck = -Infinity;
  private windowsInterfaceRefresh: Promise<void> | null = null;
  private deviceCount: number = 0;
  private tunnelCount: number = 0;
  private lastCfCheck: number = 0;
  private cfRefreshInFlight: Promise<void> | null = null;
  private storageStats: DiskStats[] = [];
  private lastStorageCheck: number = 0;
  private storageRefreshInFlight: Promise<DiskStats[]> | null = null;

  constructor(
    private prisma: PrismaService,
    private cloudflare: CloudflareService
  ) {}

  onModuleDestroy(): Promise<void> {
    return this.windowsNetwork.close();
  }

  async getSummary(): Promise<DashboardSummary> {
    // Cloudflare can be slow or unavailable on home networks; never block the dashboard shell on it.
    const now = Date.now();
    if (now - this.lastCfCheck > 60000 && !this.cfRefreshInFlight) {
      this.cfRefreshInFlight = this.refreshCloudflareCounts()
        .catch(error => logServerError('DashboardService.refreshCloudflareCounts', error, { provider: 'Cloudflare' }))
        .finally(() => {
          this.lastCfCheck = Date.now();
          this.cfRefreshInFlight = null;
        });
    }

    const [applications, users] = await Promise.all([this.prisma.application.count(), this.prisma.user.count()]);

    return {
      applications,
      tunnels: this.tunnelCount,
      users,
      devices: this.deviceCount
    };
  }

  private async refreshCloudflareCounts(): Promise<void> {
    const [cfDevices, cfTunnels] = await Promise.all([this.cloudflare.getDevices(), this.cloudflare.getTunnels()]);
    this.deviceCount = Array.isArray(cfDevices?.result) ? cfDevices.result.length : 0;
    this.tunnelCount = Array.isArray(cfTunnels?.result) ? cfTunnels.result.length : 0;
  }

  private async withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
    let timeout: NodeJS.Timeout;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeout = setTimeout(() => reject(new Error(`Request timed out after ${timeoutMs}ms`)), timeoutMs);
    });

    try {
      return await Promise.race([promise, timeoutPromise]);
    } finally {
      clearTimeout(timeout!);
    }
  }

  async getNetworkInterfaceName(): Promise<NetworkInterfaceInfo> {
    if (performance.now() - this.lastInterfaceCheck < INTERFACE_CACHE_MS) return this.networkInterface;

    if (os.platform() === 'win32') {
      // systeminformation runs synchronous child commands for Windows adapter details.
      this.windowsInterfaceRefresh ??= this.findWindowsNetworkInterface()
        .then(info => { this.networkInterface = info; })
        .catch(error => logServerError('DashboardService.findWindowsNetworkInterface', error, { severity: 'warn' }))
        .finally(() => {
          this.lastInterfaceCheck = performance.now();
          this.windowsInterfaceRefresh = null;
        });
      return this.networkInterface;
    }

    try {
      const networkInterfaces = await si.networkInterfaces();
      const liveAdapter = networkInterfaces.find((iface) => iface.default && iface.operstate === 'up');
      this.networkInterface = liveAdapter ? {
        name: liveAdapter.iface,
        address: { ipv4: liveAdapter.ip4, ipv6: liveAdapter.ip6 },
      } : UNKNOWN_INTERFACE;
    } catch (error) {
      logServerError('DashboardService.getNetworkInterfaceName', error);
    }
    this.lastInterfaceCheck = performance.now();
    return this.networkInterface;
  }

  private async findWindowsNetworkInterface(): Promise<NetworkInterfaceInfo> {
    const routes = await new Promise<string>((resolve, reject) => {
      execFile('netstat.exe', ['-r'], { windowsHide: true, timeout: 12_000 }, (error, stdout) => {
        if (error) reject(error);
        else resolve(stdout);
      });
    });
    const adapters = Object.entries(os.networkInterfaces())
      .filter(([, addresses]) => addresses?.some(address => !address.internal));
    let selected = adapters[0];
    let selectedIp: string | undefined;
    let lowestMetric = Infinity;
    for (const [, ip, metricText] of routes.matchAll(/^[ \t]*0\.0\.0\.0[ \t]+0\.0\.0\.0[ \t]+\S+[ \t]+(\d+\.\d+\.\d+\.\d+)[ \t]+(\d+)[ \t]*\r?$/gm)) {
      const metric = Number(metricText);
      if (metric >= lowestMetric) continue;
      const adapter = adapters.find(([, addresses]) => addresses?.some(address => address.address === ip));
      if (!adapter) continue;
      selected = adapter;
      selectedIp = ip;
      lowestMetric = metric;
    }

    if (!selected) return UNKNOWN_INTERFACE;
    const [name, addresses] = selected;
    const ipv6 = addresses?.filter(address => address.family === 'IPv6');
    return {
      name,
      address: {
        ipv4: selectedIp ?? addresses?.find(address => address.family === 'IPv4')?.address ?? '0.0.0.0',
        ipv6: ipv6?.find(address => !/^fe80::/i.test(address.address))?.address ?? ipv6?.[0]?.address ?? null,
      },
    };
  }

  async getLinuxBytes(): Promise<{ currentRx: number; currentTx: number }> {
    try {
      const data = await fs.readFile('/proc/net/dev', 'utf8');
      const lines = data.split('\n');
      let currentRx = 0;
      let currentTx = 0;

      for (let i = 2; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line || line.startsWith('lo:')) continue;
        const parts = line.split(/\s+/);
        const interfaceRx = parseInt(parts[1], 10);
        const interfaceTx = parseInt(parts[9], 10);
        if (!isNaN(interfaceRx)) currentRx += interfaceRx;
        if (!isNaN(interfaceTx)) currentTx += interfaceTx;
      }
      return { currentRx, currentTx };
    } catch (error) {
      logServerError('DashboardService.getLinuxBytes', error);
      return { currentRx: 0, currentTx: 0 };
    }
  }

  async getNetworkSnapshot(): Promise<NetworkCounterWindow | null> {
    const platform = os.platform();
    if (platform === 'win32') return this.windowsNetwork.read();
    if (platform !== 'linux') return null;
    const { currentRx, currentTx } = await this.getLinuxBytes();
    if (currentRx === 0 && currentTx === 0) return null;
    const sample = sampleNetworkCounters(currentRx, currentTx, this.lastLinuxNetwork);
    this.lastLinuxNetwork = sample.current;
    return sample;
  }

  async getSystemStats(): Promise<SystemStats> {
    if (this.systemStatsCache && performance.now() - this.systemStatsCache.collectedAt < SYSTEM_STATS_INTERVAL_MS) {
      return this.systemStatsCache.stats;
    }

    this.systemStatsInFlight ??= this.collectSystemStats()
      .then((stats) => {
        this.systemStatsCache = { stats, collectedAt: performance.now() };
        return stats;
      })
      .finally(() => {
        this.systemStatsInFlight = null;
      });
    return this.systemStatsInFlight;
  }

  private async collectSystemStats(): Promise<SystemStats> {
    const cpus = os.cpus();

    // Calculate accurate CPU usage delta
    let cpuUsage = 0;
    if (this.lastCpuStats.length === cpus.length) {
      let totalDiff = 0;
      let idleDiff = 0;

      cpus.forEach((cpu, i) => {
        const last = this.lastCpuStats[i];
        const currentTotal = Object.values(cpu.times).reduce((a, b) => a + b, 0);
        const currentIdle = cpu.times.idle;

        totalDiff += currentTotal - last.total;
        idleDiff += currentIdle - last.idle;

        this.lastCpuStats[i] = {
          total: currentTotal,
          idle: currentIdle
        };
      });

      cpuUsage = totalDiff > 0 ? (1 - idleDiff / totalDiff) * 100 : 0;
    } else {
      this.lastCpuStats = cpus.map((cpu) => ({
        total: Object.values(cpu.times).reduce((a, b) => a + b, 0),
        idle: cpu.times.idle
      }));
      cpuUsage =
        cpus.reduce((acc, cpu) => {
          const total = Object.values(cpu.times).reduce((a, b) => a + b, 0);
          return acc + (1 - cpu.times.idle / total) * 100;
        }, 0) / cpus.length;
    }

    // Network Stats

    const networkInfo = await this.getNetworkInterfaceName();
    const interfaceName = networkInfo.name;

    const network = await this.getNetworkSnapshot();
    let downloadBps: number | null = null;
    let uploadBps: number | null = null;

    if (network?.previous) {
      const { current, previous } = network;
      // Pipe delivery can bunch multiple counter readings into one event-loop turn.
      const timeDiff = Math.max(current.elapsedAt - previous.elapsedAt, SYSTEM_STATS_INTERVAL_MS) / 1000;
      downloadBps = Math.max(0, current.received - previous.received) / timeDiff;
      uploadBps = Math.max(0, current.sent - previous.sent) / timeDiff;
    }

    const totalMem = os.totalmem();
    const freeMem = os.freemem();
    const usedMem = totalMem - freeMem;

    return {
      sampledAt: Date.now(),
      cpu: {
        usage: Math.round(cpuUsage),
        cores: cpus.length,
        model: cpus[0]?.model || 'Unknown'
      },
      memory: {
        total: totalMem,
        used: usedMem,
        free: freeMem,
        usagePercent: Math.round((usedMem / totalMem) * 100)
      },
      network: {
        sampledAt: network?.current.sampledAt ?? null,
        upload: formatNetworkSpeed(uploadBps),
        download: formatNetworkSpeed(downloadBps),
        uploadBps,
        downloadBps,
        interfaceName,
        interfaceAddress: networkInfo.address
      },
      platform: os.platform(),
      uptime: os.uptime()
    };
  }

  async getStorageStats(): Promise<DiskStats[]> {
    const now = Date.now();
    if (this.storageStats.length > 0 && now - this.lastStorageCheck < 5 * 60 * 1000) {
      return this.storageStats;
    }

    if (!this.storageRefreshInFlight) {
      this.storageRefreshInFlight = this.refreshStorageStats()
        .then((stats) => {
          this.storageStats = stats;
          this.lastStorageCheck = Date.now();
          return stats;
        })
        .catch(error => {
          logServerError('DashboardService.refreshStorageStats', error);
          this.lastStorageCheck = Date.now();
          return this.storageStats;
        })
        .finally(() => {
          this.storageRefreshInFlight = null;
        });
    }

    if (this.storageStats.length > 0) {
      return this.storageStats;
    }

    try {
      return await this.withTimeout(this.storageRefreshInFlight, 1500);
    } catch (error) {
      logServerError('DashboardService.getStorageStats', error, { severity: 'warn', stage: 'wait for disk measurements' });
      return [];
    }
  }

  private async refreshStorageStats(): Promise<DiskStats[]> {
    const getDiskType = (description: string): string => {
      switch ((description || '').toLowerCase()) {
        case 'local fixed disk':
          return 'Internal Storage';
        case 'removable disk':
          return 'USB Storage';
        case 'network connection':
          return 'Network Drive';
        default:
          return description;
      }
    };
    let disks: any = undefined;
    if (os.platform() === 'win32') {
      const disksInfo = await executePowerShellCommand('Get-CimInstance Win32_LogicalDisk | ConvertTo-Json');
      return Array.isArray(disksInfo) ? disksInfo.filter(d=>d.Size > 0).map((disk):DiskStats=>({
        label: disk.VolumeName || disk.DeviceID,
        used: ((disk.Size - disk.FreeSpace) / (1024 * 1024 * 1024)).toFixed(1),
        total: (disk.Size / (1024 * 1024 * 1024)).toFixed(1),
        usedPercent: ((disk.Size - disk.FreeSpace) / disk.Size) * 100,
        description: disk.Description
      })) : [];

      
    } else {
      disks = await getDiskInfo();
      return disks
      .filter((d) => {
        const totalGB = d.blocks / (1024 * 1024 * 1024);
        return totalGB >= 1;
      })
      .map((d) => {
        const totalGB = d.blocks / (1024 * 1024 * 1024);
        const usedGB = d.used / (1024 * 1024 * 1024);
        const usedPercent = parseFloat(((usedGB / totalGB) * 100).toFixed(1));
        return {
          label: d.mounted.endsWith(':') ? d.mounted.concat('\\') : d.mounted,
          used: usedGB.toFixed(1),
          total: totalGB.toFixed(1),
          usedPercent: usedPercent,
          description: getDiskType(d.filesystem || '')
        };
      });
    }

    
  }

}
