// How the Settings page shows the settings and reads back what the owner types.
import type { Settings } from '../types';

type Setting = Settings['settings'][number];

/** What each operating setting does, as the prototype words it. */
export const DESCRIPTIONS: Record<string, string> = {
  pollSec: 'How often GitHub is checked for labelled issues.',
  maxParallel: 'Runs at the same time.',
  maxParallelChecks: 'Check runs at the same time (tests are heavy).',
  model: 'Model for implement, review, fix and merge.',
  gateModel: 'Model that decides if an issue is clear enough.',
  simpleModel: 'Model for small, mechanical sessions.',
  turns: 'Turn limit per session type.',
  privateSourceWays: 'How the next run takes a private source: its URL, then mirror or token.',
  sessionIdleMin: 'Stop a session that has been quiet this long.',
  sessionTimeoutMin: 'Hard limit for one session.',
  checkTimeoutMin: 'Hard limit for one check run.',
  maxBudgetUsd: 'Stop a run that costs more than this.',
  confidenceThreshold: 'Gate score needed to start (0–100).',
};

const NAMES = new Set(['model', 'gateModel', 'simpleModel']);
const NUMBER = /^-?\d+(\.\d+)?$/;
const SEP = ' · ';

/**
 * An operating setting's value as its field shows it.
 * @param value the server's value
 * @returns the text; turns as `type n` pairs, null (no budget) as empty
 */
export function fieldText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'object') return Object.entries(value).map(([k, n]) => `${k} ${n}`).join(SEP);
  return String(value);
}

/**
 * What the owner typed in a field, as the value to send. Text that does not read as the key's type is sent as it is,
 * so the server's check says what is allowed.
 * @param key the setting's name
 * @param text the field's text
 * @returns a number, a name, a turns map, or null for an empty budget
 */
export function parseField(key: string, text: string): unknown {
  const t = text.trim();
  if (NAMES.has(key)) return t;
  if (key === 'turns') {
    if (t === '') return {};
    const pairs = t.split('·').map((p) => /^(\S+)\s+(\d+)$/.exec(p.trim()));
    return pairs.every(Boolean) ? Object.fromEntries(pairs.map((m) => [m![1], Number(m![2])])) : text;
  }
  if (key === 'privateSourceWays') {
    if (t === '') return {};
    const pairs = t.split(SEP.trim()).map((p) => /^(\S+)\s+(\S+)$/.exec(p.trim()));
    return pairs.every(Boolean) ? Object.fromEntries(pairs.map((m) => [m![1], m![2]])) : text;
  }
  if (key === 'maxBudgetUsd' && t === '') return null;
  return NUMBER.test(t) ? Number(t) : t;
}

/** When a change applies, as the row says it. */
export function appliesText(applies: Setting['applies']): string {
  return { now: 'applies now', 'next session': 'next session', 'next run': 'next run', restart: 'after restart' }[applies];
}

/** The source chip's text: the built-in defaults and config.mjs are both "default". */
export function sourceText(source: Setting['source']): string {
  return { default: 'default', config: 'default', local: 'local.mjs', target: 'target', page: 'page' }[source];
}

/** The source chip's hover text: where the value comes from. */
export function sourceTitle(source: Setting['source']): string {
  return {
    default: 'The built-in default',
    config: 'The built-in default',
    local: "Set in local.mjs, this computer's own file",
    target: "Set in the target's file",
    page: 'Set on this page; the file keeps its own value underneath',
  }[source];
}

/**
 * The file a trust setting is changed in.
 * @param source the layer that set it
 * @param target the target's name
 * @returns local.mjs when that set it, else the target's file
 */
export function whereToChange(source: Setting['source'], target: string): string {
  return source === 'local' ? 'local.mjs' : `targets/${target}.mjs`;
}

const itemText = (v: unknown): string =>
  Array.isArray(v) && typeof v[0] === 'string' && Array.isArray(v[1]) ? [v[0], ...v[1]].join(' ') : String(v);

/**
 * A trust setting's value as plain text: lists joined, commands `[cmd, [args]]` with spaces, maps as `key=value`, yes or no as on or off.
 * @param value the server's value
 */
export function trustText(value: unknown): string {
  if (value === null || value === undefined) return 'not set';
  if (typeof value === 'boolean') return value ? 'on' : 'off';
  if (Array.isArray(value)) return value.length ? value.map(itemText).join(SEP) : 'none';
  if (typeof value === 'object') {
    return Object.entries(value).map(([k, v]) => `${k}=${Array.isArray(v) ? v.join(', ') : String(v)}`).join(SEP) || 'none';
  }
  return String(value);
}

/**
 * The certificate's SHA-256 fingerprint in groups of four characters, as the prototype shows it.
 * @param fingerprint `AB:CD:…` as Node gives it
 */
export function fingerprintGroups(fingerprint: string): string[] {
  return fingerprint.replace(/:/g, '').match(/.{1,4}/g) ?? [];
}
