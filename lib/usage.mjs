// What an agent session used, read from the log file lib/agent.mjs writes:
// the `claude -p --output-format stream-json` events, one per line with the result last, then `--- stderr ---` and stderr. No I/O.
// Token counts there are separate: input_tokens does not include the cache counts.
import { count, noCounts } from './log-lines.mjs';

const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : undefined);
const sum = (xs) => (xs.some((x) => x !== undefined) ? xs.reduce((a, x) => a + (x ?? 0), 0) : undefined);

const parsed = (line) => { try { return JSON.parse(line); } catch { return undefined; } };
const isObject = (r) => r !== null && typeof r === 'object' && !Array.isArray(r);

/**
 * The session's result in claude's stdout: the last `"type":"result"` line of the stream.
 * @param {unknown} stdout
 * @returns {Record<string, any> | null} null when there is none (killed, timed out, crashed)
 */
export function resultOf(stdout) {
  const lines = String(stdout).split('\n').filter((l) => l.trim());
  for (const line of lines.toReversed()) {
    const r = parsed(line);
    if (isObject(r) && r.type === 'result') return r;
  }
  return null;
}

// The log file's text → what the session used, or null when its stdout holds no result (timed out, crashed).
export function usageOf(text) {
  const r = resultOf(String(text).split('\n--- stderr ---')[0]);
  if (!r) return null;
  const u = r.usage && typeof r.usage === 'object' ? r.usage : {};
  const read = num(u.cache_read_input_tokens);
  return {
    turns: num(r.num_turns),
    durationMs: num(r.duration_ms),
    costUsd: num(r.total_cost_usd),
    tokensIn: sum([num(u.input_tokens), num(u.cache_creation_input_tokens), read]),
    cachedIn: read,
    tokensOut: num(u.output_tokens),
    models: r.modelUsage && typeof r.modelUsage === 'object' ? Object.keys(r.modelUsage) : [],
    denials: Array.isArray(r.permission_denials) ? r.permission_denials.length : 0,
    reason: typeof r.terminal_reason === 'string' ? r.terminal_reason : undefined,
  };
}

const INPUT_MAX = 200, REASON_MAX = 300;
const oneLine = (text, max) => {
  const line = String(text).trim().replace(/\s*[\r\n]+\s*/g, ' ');
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};

// A tool call's input in one line: its command, path or pattern, else the whole input.
function shortInput(input) {
  if (!isObject(input)) return '';
  const { command, file_path, notebook_path, pattern, path, url, query, skill } = input;
  const main = command ?? file_path ?? notebook_path ?? (pattern && path ? `${pattern} in ${path}` : pattern) ?? path ?? url ?? query ?? skill;
  return oneLine(typeof main === 'string' ? main : JSON.stringify(input), INPUT_MAX);
}

// A tool result's content is text, or a list of parts with text.
const textOf = (content) => (Array.isArray(content) ? content.map((c) => c?.text ?? '').join('\n') : String(content ?? ''));
// The reason's first line, without the advice to the agent that Claude Code puts after it.
const reasonOf = (text) => oneLine(text.trim().split('\n')[0].split(' IMPORTANT:')[0], REASON_MAX) || null;

const blocksOf = (events) => events.flatMap((e) => (Array.isArray(e.message?.content) ? e.message.content.filter(isObject) : []));
const eventsIn = (lines) => lines.map(parsed).filter(isObject);
const REFUSED = /^Permission to use .+ has been denied/;

// The refused calls a stream without a result tells: its permission_denied events, and the tool results that say so.
function refusedIn(lines) {
  const events = eventsIn(lines.filter((l) => l.includes('permission_denied') || l.includes('has been denied')));
  const ids = [
    ...events.filter((e) => e.type === 'system' && e.subtype === 'permission_denied').map((e) => e.tool_use_id),
    ...blocksOf(events).filter((b) => b.type === 'tool_result' && b.is_error === true && REFUSED.test(textOf(b.content))).map((b) => b.tool_use_id),
  ];
  return [...new Set(ids)].map((id) => ({ tool_use_id: id }));
}

/**
 * The tool calls a session was refused, from its log file's text. With a result they are the ones it counts (usageOf's
 * `denials`); without one (timed out, killed) the ones its stream tells.
 * @param {unknown} text
 * @returns {{ tool: string, input: string, reason: string | null }[]} in the log's order; `input` is one line, '' when the
 *   log has none; `reason` is null when the log gives none
 */
export function refusalsOf(text) {
  const stream = String(text).split('\n--- stderr ---')[0], result = resultOf(stream);
  const refused = result ? (Array.isArray(result.permission_denials) ? result.permission_denials : []) : refusedIn(stream.split('\n'));
  if (!refused.length) return [];
  // Logs are large: only the lines that name a refused call are parsed.
  const ids = refused.map((d) => d?.tool_use_id).filter((id) => typeof id === 'string');
  const events = ids.length ? eventsIn(stream.split('\n').filter((l) => ids.some((id) => l.includes(id)))) : [];
  const blocks = blocksOf(events);
  return refused.map((d) => {
    const id = d?.tool_use_id;
    const known = typeof id === 'string';
    const use = known ? blocks.find((b) => b.type === 'tool_use' && b.id === id) : undefined;
    const answer = known ? blocks.find((b) => b.type === 'tool_result' && b.tool_use_id === id && b.is_error === true) : undefined;
    const event = known ? events.find((e) => e.subtype === 'permission_denied' && e.tool_use_id === id) : undefined;
    return {
      tool: String(d?.tool_name ?? use?.name ?? event?.tool_name ?? 'unknown tool'),
      input: shortInput(d?.tool_input ?? use?.input),
      reason: reasonOf(answer ? textOf(answer.content) : String(event?.message ?? '')),
    };
  });
}

// Several sessions together. A field missing in all of them stays missing.
export function addUp(list) {
  const us = list.filter(Boolean);
  const field = (k) => sum(us.map((u) => num(u[k])));
  return {
    turns: field('turns'), durationMs: field('durationMs'), costUsd: field('costUsd'),
    tokensIn: field('tokensIn'), cachedIn: field('cachedIn'), tokensOut: field('tokensOut'),
    models: [...new Set(us.flatMap((u) => u.models ?? []))],
    denials: field('denials') ?? 0,
    reason: undefined,
  };
}

// The usage text of a session's log line is written and read in lib/log-lines.mjs.
export { count, duration, usageLine } from './log-lines.mjs';

// What a local run used so far, for the pull request: its token counts, or that the server gave none.
export function localUse(u) {
  if (noCounts(u)) return 'local, no token counts';
  return [u.tokensIn !== undefined && `${count(u.tokensIn)} in`, u.tokensOut !== undefined && `${count(u.tokensOut)} out`, 'local'].filter(Boolean).join(' · ');
}

// The account's plan usage for the log: plan 5h 42% (resets 14:30) · week 18%, in local time.
// Leaves out what is missing; '' when there is nothing.
export function planLine(p) {
  if (!p) return '';
  const parts = [], pad = (x) => String(x).padStart(2, '0');
  if (p.fiveHour !== undefined) {
    const at = p.fiveHourResetsAt !== undefined ? new Date(p.fiveHourResetsAt) : null;
    parts.push(`5h ${p.fiveHour}%${at ? ` (resets ${pad(at.getHours())}:${pad(at.getMinutes())})` : ''}`);
  }
  if (p.week !== undefined) parts.push(`week ${p.week}%`);
  return parts.length ? `plan ${parts.join(' · ')}` : '';
}
