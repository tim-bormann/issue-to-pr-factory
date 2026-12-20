// What the inbox shows, in order: one list of the three kinds that wait, the backlog beside it, and the filters over them.
import type { Inbox, Queued, Ready, Setup, Stopped } from '../types';

export type Item = { kind: 'stopped'; item: Stopped } | { kind: 'setup'; item: Setup } | { kind: 'ready'; item: Ready }
  | { kind: 'backlog'; item: Ready };
export type Filter = 'all' | Item['kind'];

// A stop's time, newest first; a hand-set label has none and goes after the stops that do.
const time = (i: Item): number => (i.kind !== 'ready' && i.kind !== 'backlog' && i.item.at !== null ? Date.parse(i.item.at) : -Infinity);

/**
 * The inbox as one list: stops newest first (a setup stop once, as setup), then the issues ready to approve in the
 * server's order.
 * @param inbox the server's inbox; null before it first loaded
 * @returns the items
 */
export function itemsOf(inbox: Inbox | null): Item[] {
  if (!inbox) return [];
  const key = (s: { target: string; number: number }) => `${s.target}#${s.number}`;
  const setup = new Set(inbox.setup.map(key));
  const stops: Item[] = [
    ...inbox.setup.map((item) => ({ kind: 'setup', item }) as const),
    ...inbox.stopped.filter((s) => !setup.has(key(s))).map((item) => ({ kind: 'stopped', item }) as const),
  ];
  // A stable sort: items with the same time keep the server's order.
  stops.sort((a, b) => time(b) - time(a) || 0);
  return [...stops, ...inbox.ready.map((item) => ({ kind: 'ready', item }) as const)];
}

/**
 * The backlog: open issues kept for later, in the server's order. They do not wait for the owner, so not in itemsOf.
 * @param inbox the server's inbox; null before it first loaded
 * @returns the items
 */
export function backlogOf(inbox: Inbox | null): Item[] {
  return (inbox?.backlog ?? []).map((item) => ({ kind: 'backlog', item }) as const);
}

/**
 * The items a filter keeps.
 * @param items the inbox's items
 * @param filter `all`, or one kind
 * @param backlog the backlog's items, which only the backlog filter keeps
 * @returns the items of that kind
 */
export function shown(items: Item[], filter: Filter, backlog: Item[] = []): Item[] {
  if (filter === 'backlog') return backlog;
  return filter === 'all' ? items : items.filter((i) => i.kind === filter);
}

/**
 * What a queued issue waits for, in words.
 * @param queued the queued issue
 * @returns `waits for #420, #421`, or `waits for a free slot` when it waits for no other issue
 */
export function queuedWait(queued: Queued): string {
  return queued.waitsFor.length ? `waits for ${queued.waitsFor.join(', ')}` : 'waits for a free slot';
}
