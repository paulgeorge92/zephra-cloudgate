export type ManagedApplicationResource =
  | { kind: 'access'; id: string }
  | { kind: 'ip' | 'hostname'; id: string; target: string; tunnelId: string };

export function readManagedResources(value?: string | null): ManagedApplicationResource[] {
  if (!value) return [];
  const resources: unknown = JSON.parse(value);
  if (!Array.isArray(resources)) throw new Error('Invalid application resource ownership.');
  return resources;
}

export function rememberResources(value: string | null, resources: ManagedApplicationResource[]) {
  if (!resources.length) return value;
  const managed = new Map(readManagedResources(value).map(resource => [resource.kind + ':' + resource.id, resource]));
  for (const resource of resources) managed.set(resource.kind + ':' + resource.id, resource);
  return JSON.stringify([...managed.values()]);
}
