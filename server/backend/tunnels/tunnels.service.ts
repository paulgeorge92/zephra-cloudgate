import { BadGatewayException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma.service';
import { CloudflareRequestError, CloudflareService } from '../cloudflare/cloudflare.service';
import type { IngressRule, Tunnel, TunnelDetail, TunnelHealth, TunnelStatus } from '../shared/types';
import type { CloudflareResponse, CloudflareTunnel } from '../cloudflare/cloudflare.types';
import { parseStoredList } from '../applications/application-fields';
import { logServerError } from '../shared/server-logging';

@Injectable()
export class TunnelsService {
  constructor(
    private prisma: PrismaService,
    private cf: CloudflareService
  ) {}

  async findAll(page?: number, per_page?: number): Promise<CloudflareResponse<Tunnel[]>> {
    const [response, routesResponse] = await Promise.all([
      this.cf.getTunnels(page, per_page).catch((error) => { throw new BadGatewayException('CloudGate could not load tunnels from Cloudflare.', { cause: error }); }),
      this.cf.getPrivateNetworks().catch(() => undefined),
    ]);
    if (!response.success || !Array.isArray(response.result) ||
        response.result.some(tunnel => typeof tunnel?.id !== 'string' || !tunnel.id)) {
      throw new BadGatewayException('CloudGate could not load tunnels from Cloudflare.');
    }
    const counts = await this.countApplications(response.result.map(tunnel => tunnel.id));
    const routes = routesResponse?.success ? routesResponse.result : undefined;
    return {
      ...response,
      result: response.result.map(tunnel => ({
        ...toTunnel(tunnel),
        applicationCount: counts?.get(tunnel.id.toLowerCase()),
        routes: routes?.filter(route => route.tunnel_id === tunnel.id).map(route => route.network || ''),
      })),
    };
  }

  async findOne(id: string): Promise<Tunnel> {
    return toTunnel(await this.readCloudflareTunnel(id));
  }

  private async readCloudflareTunnel(id: string) {
    const response = await this.cf.getTunnel(id).catch((error: unknown) => {
      if (error instanceof CloudflareRequestError && error.status === 404) throw new NotFoundException('Tunnel not found in Cloudflare.');
      throw new BadGatewayException('CloudGate could not read tunnel health from Cloudflare.', { cause: error });
    });
    if (!response.success || !response.result || response.result.id?.toLowerCase() !== id.toLowerCase()) {
      throw new BadGatewayException('CloudGate could not verify the Cloudflare tunnel.');
    }
    if (response.result.deleted_at) throw new NotFoundException('Tunnel not found in Cloudflare.');
    return response.result;
  }

  private async countApplications(tunnelIds: string[]) {
    const counts = new Map(tunnelIds.map(id => [id.toLowerCase(), 0]));
    if (!counts.size) return counts;
    // Imports store arrays while older and single-tunnel applications may store one ID.
    try {
      const apps = await this.prisma.application.findMany({ where: { tunnelId: { not: null } }, select: { tunnelId: true } });
      for (const app of apps) {
        const ids = new Set(parseStoredList(app.tunnelId).map(id => id.trim().toLowerCase()));
        for (const id of ids) {
          const count = counts.get(id);
          if (count !== undefined) counts.set(id, count + 1);
        }
      }
      return counts;
    } catch (error) {
      logServerError('TunnelsService.countApplications', error, { severity: 'warn' });
    }
  }

  async create(name: string): Promise<Tunnel> {
    const tunnel = await this.cf.createTunnel(name);
    if (!tunnel) throw new Error('Failed to create tunnel in Cloudflare');
    return { ...toTunnel(tunnel), token: tunnel.token };
  }

  async getStatus(id: string): Promise<TunnelStatus> {
    const cfRes = (await this.cf.getTunnelConnections(id)) as CloudflareResponse<any[]>;
    const connections = cfRes?.result || [];
    const isConnected = Array.isArray(connections) && connections.length > 0;
    return {
      id: id,
      cfTunnelId: id,
      status: isConnected ? 'CONNECTED' : 'DISCONNECTED',
      connections: isConnected ? connections : []
    };
  }

  async getDetail(id: string): Promise<TunnelDetail> {
    try {
      const [cfTunnel, cfRoutesRes, cfConfigRes, cfTokenRes, counts] = await Promise.all([
        this.readCloudflareTunnel(id), this.cf.getPrivateNetworks(), this.cf.getTunnelConfig(id), this.cf.getTunnelToken(id),
        this.countApplications([id]),
      ]);

      const routes = (cfRoutesRes?.result || []).filter((r) => r.tunnel_id === id);
      const config = cfConfigRes?.result?.config || { ingress: [] };
      const token = cfTokenRes?.result;

      return {
        ...toTunnel(cfTunnel),
        applicationCount: counts?.get(id.toLowerCase()),
        cfOverview: cfTunnel,
        routes: routes.map((r) => ({
          id: r.id || '',
          network: r.network || '',
          tunnel_id: r.tunnel_id || '',
          created_at: r.created_at || ''
        })),
        config: {
          ingress: (config.ingress as IngressRule[]).filter(rule=>rule.service !== 'http_status:404'),
        },
        token,
      };
    } catch (e) {
      logServerError('TunnelsService.getDetail', e, { provider: 'Cloudflare' });
      throw e;
    }
  }

  async update(id: string, name: string): Promise<{ id: string; name: string }> {
    await this.cf.updateTunnel(id, name);
    return { id, name };
  }

  async manageRoutes(id: string, action: 'ADD' | 'DELETE', cidr?: string, routeId?: string): Promise<any> {
    if (action === 'ADD' && cidr) {
      return this.cf.createPrivateNetwork(cidr, id);
    } else if (action === 'DELETE' && routeId) {
      return this.cf.deletePrivateNetwork(routeId);
    }
    throw new Error('Invalid route management action or missing parameters');
  }

  async manageConfig(id: string, ingressRules: IngressRule[]): Promise<any> {
    return this.cf.updateTunnelConfig(id, { ingress: ingressRules });
  }

  async getToken(id: string): Promise<{ token: string | undefined; cfTunnelId: string }> {
    const cfTokenRes = await this.cf.getTunnelToken(id);
    return { token: cfTokenRes?.result, cfTunnelId: id };
  }

  async delete(id: string): Promise<{ id: string; success: boolean }> {
    await this.cf.deleteTunnel(id);
    return { id, success: true };
  }
}

function toTunnel(tunnel: CloudflareTunnel): Tunnel {
  const health = tunnelHealth(tunnel.status);
  return {
    id: tunnel.id,
    cfTunnelId: tunnel.id,
    name: tunnel.name,
    health,
    status: health === 'HEALTHY' || health === 'DEGRADED' ? 'CONNECTED' : 'DISCONNECTED',
    conns_active_at: tunnel.conns_active_at || null,
    conns_inactive_at: tunnel.conns_inactive_at || null,
    createdAt: tunnel.created_at,
  };
}

function tunnelHealth(status: CloudflareTunnel['status']): TunnelHealth {
  switch (status) {
    case 'healthy': return 'HEALTHY';
    case 'degraded': return 'DEGRADED';
    case 'down': return 'DOWN';
    case 'inactive': return 'INACTIVE';
    default: return 'UNAVAILABLE';
  }
}
