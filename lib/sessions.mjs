// The session log folder: runs/<target>/logs/issue-<n>/<ms>-<seq>-<session>.json, one file per agent session.
// The only place that names these files and reads them back; other files in the folder are not session logs.
// It also reads back steps.jsonl there, the times of the factory's own steps (lib/run.mjs).
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { issueOfWorktree } from './names.mjs';
import { addUp, usageOf, resultOf, refusalsOf } from './usage.mjs';
import { usageLimitOf } from './limit.mjs';

const LOG = /^(\d+)-(\d+)-(.+)\.json$/;

/**
 * Where a new session's log goes.
 * @param {string} dir the issue's log folder
 * @param {number} seq the session's number within this run
 * @param {string} name the session, such as gate or implement
 * @param {number} [now] the time in ms
 * @returns {string}
 */
export const logPath = (dir, seq, name, now = Date.now()) => join(dir, `${now}-${seq}-${name}.json`);

/**
 * One log file's text.
 * @param {string} file
 * @returns {string | null} null when it cannot be read
 */
export const readLog = (file) => { try { return readFileSync(file, 'utf8'); } catch { return null; } };

/**
 * Log files read and parsed once, kept between reads, and read again only when a file's size or modification time
 * changed. A file that no read of the last issueLogs walk asked for is let go.
 * @param {(file: string) => string | null} [read] how a file is read
 */
export function logCache(read = readLog) {
  /** @type {Map<string, { size: number, mtimeMs: number, value: unknown }>} */
  const kept = new Map();
  /** @type {Set<string> | null} */
  let seen = null;
  return {
    /**
     * The file parsed: the kept value while the file is unchanged, else parse of its text (null when unreadable).
     * @template T
     * @param {string} file
     * @param {(text: string | null) => T} parse
     * @returns {T}
     */
    get(file, parse) {
      seen?.add(file);
      // A file that is not there is kept too, as size -1, until it is.
      let stat = { size: -1, mtimeMs: -1 };
      try { stat = statSync(file); } catch { /* not there: read gives null */ }
      const k = kept.get(file);
      if (k && k.size === stat.size && k.mtimeMs === stat.mtimeMs) return /** @type {T} */ (k.value);
      // Stat before read: a write in between leaves a newer text under the older stat, read again next time.
      const value = parse(read(file));
      kept.set(file, { size: stat.size, mtimeMs: stat.mtimeMs, value });
      return value;
    },
    /**
     * Runs fn, then lets go of every kept file it did not ask for.
     * @template T
     * @param {() => T} fn
     * @returns {T}
     */
    walk(fn) {
      seen = new Set();
      try {
        const out = fn();
        for (const file of kept.keys()) if (!seen.has(file)) kept.delete(file);
        return out;
      } finally { seen = null; }
    },
  };
}

// The session log files in one issue's folder, by name, or null when there is no folder.
function logFilesIn(dir) {
  let files;
  try { files = readdirSync(dir); } catch { return null; }
  return files.flatMap((f) => {
    const m = LOG.exec(f);
    return m ? [{ file: join(dir, f), stage: m[3], seq: Number(m[2]), at: Number(m[1]) }] : [];
  });
}

// The session logs in one issue's folder with their text (null when unreadable), or null when there is no folder.
const logsIn = (dir) => logFilesIn(dir)?.map(({ file, ...l }) => ({ ...l, text: readLog(file) })) ?? null;

/**
 * What every readable session of one issue used so far, over all runs.
 * @param {string} dir the issue's log folder
 * @returns {{ sessions: number, usage: ReturnType<typeof addUp> } | null} null when there is no readable session log
 */
export function issueTotals(dir) {
  const texts = (logsIn(dir) ?? []).map((l) => l.text).filter((t) => t !== null);
  if (!texts.length) return null;
  return { sessions: texts.length, usage: addUp(texts.map(usageOf)) };
}

/**
 * Each issue-<n> folder under a target's logs folder.
 * @param {string} logs the target's logs folder
 * @returns {{ issue: number, dir: string }[] | null} null when there is no logs folder
 */
function issueDirs(logs) {
  let dirs;
  try { dirs = readdirSync(logs, { withFileTypes: true }); } catch { return null; }
  return dirs.flatMap((d) => {
    const issue = issueOfWorktree(d.name);
    return d.isDirectory() && issue !== null ? [{ issue, dir: join(logs, d.name) }] : [];
  });
}

/**
 * Every session log of a target, from the issue-<n> folders under its logs folder.
 * An unreadable log is a session with usage null.
 * @param {string} logs the target's logs folder
 * @returns {{ issue: number, stage: string, at: number, usage: ReturnType<typeof usageOf> }[] | null} null when there is no logs folder
 */
export function readSessions(logs) {
  return issueDirs(logs)?.flatMap(({ issue, dir }) =>
    (logsIn(dir) ?? []).map(({ stage, at, text }) => ({ issue, stage, at, usage: usageOf(text ?? '') }))) ?? null;
}

// The gate's confidence from its structured output (outputOf); null for any other session, or a gate without one.
function confidenceOf(name, output) {
  if (name !== 'gate') return null;
  const c = output?.confidence;
  return typeof c === 'number' ? c : null;
}

// The session's structured output (what the agent decided) from its result line; null without one.
function outputOf(text) {
  if (text === null) return null;
  const o = resultOf(text.split('\n--- stderr ---')[0])?.structured_output;
  return o && typeof o === 'object' && !Array.isArray(o) ? o : null;
}

// Whether the session stopped at the usage limit: like lib/run.mjs, only a failed session counts, so one that went on
// past a 'rejected' limit event and finished fine is not limited.
function limitedIn(text) {
  if (text === null) return false;
  return resultOf(text.split('\n--- stderr ---')[0])?.is_error === true && usageLimitOf(text) !== null;
}

// The factory's own steps from steps.jsonl's text (lib/run.mjs), in the order written; a line that is not a step is skipped.
function stepsIn(text) {
  return (text ?? '').split('\n').flatMap((line) => {
    try {
      const s = JSON.parse(line);
      return s && typeof s.step === 'string' && typeof s.start === 'string' ? [s] : [];
    } catch { return []; }
  });
}

/**
 * One issue's sessions, in time order, and the factory's steps, over all runs.
 * An unreadable session has usage null; `confidence` is the gate's, null for other sessions; `limited` tells whether
 * the session stopped at the Claude plan's usage limit (lib/limit.mjs); `output` is the agent's structured output, null
 * for a session without one; `refusals` are the tool calls it was refused (refusalsOf), empty for an unreadable one.
 * Each step is `{ step, start, ms, ok }`, the setup step of newer runs adds `stage`, and the auto-merge step adds `result`.
 * Newer runs also say what ran: the checks step its `commands`, `heldOut` (a count) and `failed` (null when all passed),
 * the testFiles step its counts of `files`, `passed` and `timedOut`.
 * @param {string} dir the issue's log folder
 * @param {ReturnType<typeof logCache>} [cache] keeps each file's parse between calls
 * @returns {{ sessions: { name: string, seq: number, at: number, usage: ReturnType<typeof usageOf>, confidence: number | null,
 *   limited: boolean, output: Record<string, unknown> | null, refusals?: ReturnType<typeof refusalsOf> }[],
 *   steps: { step: string, start: string, ms: number, ok: boolean, stage?: string, result?: string, commands?: string[], heldOut?: number,
 *   failed?: string | null, files?: number, passed?: number, timedOut?: number }[] } | null} null when there is no folder
 */
export function issueLog(dir, cache = logCache()) {
  const logs = logFilesIn(dir);
  if (logs === null) return null;
  const sessions = logs.map(({ file, stage, seq, at }) => cache.get(file, (text) => {
    const output = outputOf(text);
    return { name: stage, seq, at, usage: usageOf(text ?? ''), confidence: confidenceOf(stage, output), limited: limitedIn(text), output,
      refusals: refusalsOf(text ?? '') };
  }))
    .sort((a, b) => a.at - b.at || a.seq - b.seq);
  return { sessions, steps: cache.get(join(dir, 'steps.jsonl'), stepsIn) };
}

/**
 * Every issue-<n> folder under a target's logs folder, with its log (issueLog).
 * @param {string} logs the target's logs folder
 * @param {ReturnType<typeof logCache>} [cache] keeps each file's parse between calls; lets go of the files gone since
 * @returns {{ issue: number, log: NonNullable<ReturnType<typeof issueLog>> }[] | null} null when there is no logs folder
 */
export function issueLogs(logs, cache = logCache()) {
  return cache.walk(() => issueDirs(logs)?.flatMap(({ issue, dir }) => {
    const log = issueLog(dir, cache);
    return log ? [{ issue, log }] : [];
  }) ?? null);
}
