'use client';

import { Select, SelectContent, SelectItem, SelectPortal, SelectTrigger } from '@/components/ui/select';

export type IpOrigin = { protocol: string; address: string; port: string };

const protocols = ['http://', 'https://', 'unix://', 'tcp://', 'ssh://', 'rdp://', 'unix+tls://', 'smb://'];

export default function ApplicationIpOriginFields({ value, onChange, disabled, popupClassName }: {
  value: IpOrigin;
  onChange: (origin: IpOrigin) => void;
  disabled?: boolean;
  popupClassName?: string;
}) {
  const options = protocols.includes(value.protocol) ? protocols : [...protocols, value.protocol];
  return (
    <div className="grid grid-cols-4 gap-3">
      <Select value={value.protocol} disabled={disabled} onValueChange={protocol => {
        if (protocol) onChange({ ...value, protocol });
      }}>
        <SelectTrigger aria-label="Origin protocol" className="min-w-0 text-sm" />
        <SelectPortal>
          <SelectContent className={popupClassName}>
            {options.map(protocol => <SelectItem key={protocol} value={protocol}>{protocol}</SelectItem>)}
          </SelectContent>
        </SelectPortal>
      </Select>
      <input aria-label="Origin IP address" type="text" placeholder="192.168.1.10" value={value.address}
        autoCapitalize="none" spellCheck={false} disabled={disabled} onChange={event => onChange({ ...value, address: event.target.value })}
        className="input-glass col-span-2 min-w-0 font-mono text-sm" />
      <input aria-label="Origin port" type="number" placeholder="80" min={1} max={65535} value={value.port}
        disabled={disabled} onChange={event => onChange({ ...value, port: event.target.value })}
        className="input-glass min-w-0 font-mono text-sm" />
    </div>
  );
}
