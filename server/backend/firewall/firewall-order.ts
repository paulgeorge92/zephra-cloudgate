import { BadRequestException, ConflictException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import type { CloudflareGatewayRule } from '../cloudflare/cloudflare.types';
import type { FirewallPolicyOrderPreview, MoveFirewallPolicy } from '../shared/types';

export function firewallFingerprint(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value, (_key, entry: unknown) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry;
    return Object.fromEntries(Object.entries(entry).sort(([a], [b]) => a.localeCompare(b)));
  })).digest('hex');
}

export function managedFilter({ filters }: Pick<CloudflareGatewayRule, 'filters'>) {
  const filter = filters?.[0];
  return filters?.length === 1 && (filter === 'dns' || filter === 'l4' || filter === 'http') ? filter : undefined;
}

export function previewFirewallOrder(rules: CloudflareGatewayRule[], move: MoveFirewallPolicy): FirewallPolicyOrderPreview {
  if (!move?.id || !move.anchorId || move.id === move.anchorId || (move.position !== 'before' && move.position !== 'after')) {
    throw new BadRequestException('Choose a rule and where to move it.');
  }
  const positions = new Map<number, CloudflareGatewayRule & { id: string; precedence: number }>();
  const ids = new Set<string>();
  for (const rule of rules) {
    if (!rule.id || ids.has(rule.id) || rule.precedence === undefined || !Number.isSafeInteger(rule.precedence) || positions.has(rule.precedence)) {
      throw new ConflictException('The Cloudflare rule order could not be verified. Refresh the list before moving rules.');
    }
    ids.add(rule.id);
    positions.set(rule.precedence, { ...rule, id: rule.id, precedence: rule.precedence });
  }
  const sorted = [...positions.values()].sort((left, right) => left.precedence - right.precedence);
  const target = sorted.find(rule => rule.id === move.id);
  const anchor = sorted.find(rule => rule.id === move.anchorId);
  const filter = target && managedFilter(target);
  if (!target || !anchor || !filter || managedFilter(anchor) !== filter) {
    throw new ConflictException('Both rules must still belong to the same Gateway layer. Refresh the list and try again.');
  }
  const previous = sorted.filter(rule => managedFilter(rule) === filter);
  const ordered = previous.filter(rule => rule.id !== target.id);
  const index = ordered.findIndex(rule => rule.id === anchor.id) + (move.position === 'after' ? 1 : 0);
  if (previous[index].id === target.id) throw new BadRequestException('The rule is already in that position.');

  const lower = ordered[index - 1]?.precedence ?? Number.NEGATIVE_INFINITY;
  const upper = ordered[index]?.precedence;
  const changes: FirewallPolicyOrderPreview['changes'] = [];
  let precedence: number;
  if (move.position === 'before' && upper !== undefined) {
    precedence = upper - 1;
    while (precedence > lower && positions.has(precedence)) precedence--;
  } else {
    precedence = lower + 1;
    while ((upper === undefined || precedence < upper) && positions.has(precedence)) precedence++;
  }
  if (precedence <= lower || (upper !== undefined && precedence >= upper)) {
    // Move the contiguous chain from its free end. Every intermediate shift keeps the relative order of the other rules.
    precedence = upper!;
    const chain: (CloudflareGatewayRule & { id: string; precedence: number })[] = [];
    for (let occupied = positions.get(precedence); occupied; occupied = positions.get(occupied.precedence + 1)) chain.push(occupied);
    for (const rule of chain.reverse()) {
      changes.push({ id: rule.id, name: rule.name, from: rule.precedence, to: rule.precedence + 1 });
    }
  }
  const targetPosition = changes.find(change => change.id === target.id)?.to ?? target.precedence;
  changes.push({ id: target.id, name: target.name, from: targetPosition, to: precedence });
  if (changes.some(change => !Number.isSafeInteger(change.to))) {
    throw new ConflictException('This move has no available precedence within the supported integer range.');
  }

  ordered.splice(index, 0, target);
  const nextPositions = new Map(changes.map(change => [change.id, change.to]));
  return {
    confirmation: firewallFingerprint([move, sorted]),
    order: ordered.map(({ id, name, precedence }) => ({ id, name, precedence: nextPositions.get(id) ?? precedence })),
    changes,
  };
}
