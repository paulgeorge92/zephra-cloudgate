'use client';

import { useEffect, useState } from 'react';
import type { SelectorField, SelectorSource } from '@shared/access-selectors';
import type { AccessSelectorOption, RequestResponse } from '@shared/types';
import { getAccessServiceTokenOptions, getApplicationLoginMethodOptions, getCfAccessGroups, getDevicePostureRules, getGatewayLists } from '@/lib/api';

type NamedOption = AccessSelectorOption & { type?: string };
type OptionList = { status: 'ready' | 'unavailable'; items: NamedOption[] };
export type PolicySelectorOptions = Partial<Record<SelectorSource, OptionList>>;

export function usePolicySelectorOptions() {
  const [options, setOptions] = useState<PolicySelectorOptions>({});

  useEffect(() => {
    let active = true;
    function load<T extends NamedOption>(request: Promise<{ data: RequestResponse<T[]> }>, sources: SelectorSource[], type?: Record<string, string>) {
      const save = (status: OptionList['status'], items: NamedOption[]) => {
        if (!active) return;
        setOptions(current => ({ ...current, ...Object.fromEntries(sources.map(source => [source, {
          status, items: type ? items.filter(item => item.type === type[source]) : items,
        }])) }));
      };
      request.then(({ data }) => {
        if (!data.success || !Array.isArray(data.result)) throw new Error('Selector options unavailable');
        save('ready', data.result);
      }).catch(() => save('unavailable', []));
    }

    load(getApplicationLoginMethodOptions(), ['identityProviders']);
    load(getDevicePostureRules(), ['posture']);
    load(getCfAccessGroups(), ['accessGroups']);
    load(getGatewayLists(), ['ipLists', 'emailLists'], { ipLists: 'IP', emailLists: 'EMAIL' });
    load(getAccessServiceTokenOptions(), ['serviceTokens']);
    return () => { active = false; };
  }, []);

  return options;
}

export function selectorOptions(field: SelectorField, metadata: PolicySelectorOptions) {
  const items = field.source && metadata[field.source]?.items || [];
  return field.providerType ? items.filter(option => option.type === field.providerType) : items;
}
