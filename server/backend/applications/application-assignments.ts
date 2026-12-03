import { ConflictException } from '@nestjs/common';
import type { Application, Prisma } from '@prisma/client';
import { parseStoredList } from './application-fields';

type StoredAssignments = Pick<Application, 'destinationUrl' | 'publicUrl'>;
const defaultPorts: Record<string, string> = {
  'http:': '80', 'https:': '443', 'ws:': '80', 'wss:': '443', 'ftp:': '21',
  'ssh:': '22', 'smb:': '445', 'rdp:': '3389',
};

function assignmentUrl(value: string): URL | null {
  const address = value.trim();
  try {
    if (/^[a-z][a-z0-9+.-]*:\/\//i.test(address)) return new URL(address);
    // Imported private destinations can store an unbracketed IPv6 address followed by its port.
    const legacyIpv6 = /^([\da-f:.]*:[\da-f:.]*:[\da-f:.]*):(\d+)$/i.exec(address);
    return new URL(legacyIpv6 ? `tcp://[${legacyIpv6[1]}]:${legacyIpv6[2]}` : `tcp://${address}`);
  } catch {
    return null;
  }
}

function normalizedHost(url: URL | null): string {
  const hostname = url?.hostname.toLowerCase().replace(/\.$/, '') ?? '';
  if (!hostname) return '';
  try {
    // Use the same host parser for special and custom schemes, including IP literals and IDNs.
    return new URL(`http://${hostname}`).hostname;
  } catch {
    return hostname;
  }
}

function originEndpoint(value: string): string {
  const url = assignmentUrl(value);
  const host = normalizedHost(url);
  if (!url || !host) return '';
  const port = url.port || defaultPorts[url.protocol];
  return port ? `${host}:${port}` : host;
}

export function newApplicationAssignments(destinationUrl: string, publicUrls: string[], previous?: StoredAssignments) {
  const origin = originEndpoint(destinationUrl);
  const previousHosts = new Set(parseStoredList(previous?.publicUrl ?? null).map(value => normalizedHost(assignmentUrl(value))));
  return {
    origin: previous && origin === originEndpoint(previous.destinationUrl) ? '' : origin,
    hosts: new Set(publicUrls.map(value => normalizedHost(assignmentUrl(value))).filter(host => host && !previousHosts.has(host))),
  };
}

export async function assertApplicationAssignmentsAvailable(
  db: Pick<Prisma.TransactionClient, 'application'>,
  { origin, hosts }: ReturnType<typeof newApplicationAssignments>,
  applicationId?: string,
) {
  if (!origin && !hosts.size) return;
  const applications = await db.application.findMany({
    where: applicationId ? { id: { not: applicationId } } : undefined,
    select: { name: true, destinationUrl: true, publicUrl: true },
  });
  for (const application of applications) {
    const claimedHost = parseStoredList(application.publicUrl)
      .map(value => normalizedHost(assignmentUrl(value))).find(host => hosts.has(host));
    if (claimedHost) {
      throw new ConflictException(`Public hostname ${claimedHost} is already assigned to application "${application.name}".`);
    }
    if (origin && origin === originEndpoint(application.destinationUrl)) {
      throw new ConflictException(`Origin ${origin} is already assigned to application "${application.name}".`);
    }
  }
}
