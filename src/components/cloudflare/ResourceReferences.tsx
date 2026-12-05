import type { ResourceDeletionReference } from '@shared/types';

const labels = {
  'access-app': 'Access application',
  'access-policy': 'Access policy',
  'access-group': 'Access group',
  'access-mfa': 'Access MFA settings',
  'gateway-rule': 'Gateway rule',
  'device-posture': 'Device posture check',
};

export default function ResourceReferences({ references }: { references: ResourceDeletionReference[] }) {
  return <ul className="max-h-[40dvh] space-y-2 overflow-y-auto" aria-label="Cloudflare references">
    {references.map(entry => (
      <li key={JSON.stringify([entry.type, entry.zoneId, entry.id, entry.application])} className="rounded-lg border border-white/10 p-3">
        <p className="break-words font-medium text-white">{entry.name}</p>
        <p className="mt-1 text-xs text-slate-400">
          {[labels[entry.type], entry.application, entry.zoneName].filter(Boolean).join(' · ')}
        </p>
        {!!entry.via?.length && <p className="mt-1 break-words text-xs text-slate-400">Via {entry.via.join(', ')}</p>}
      </li>
    ))}
  </ul>;
}
