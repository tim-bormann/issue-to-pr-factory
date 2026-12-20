// How each log message is shown in the terminal. The messages stay as lib/loop.mjs and lib/stages.mjs write them;
// this only decides the look: an issue prefix, a session line when it starts and ends, a run summary, a cut park reason, wrapping.
// Keeps a little state per issue (start time, sessions, cost); no I/O.
import { styleText } from 'node:util';
import { look, paint, logLine, detailTone } from './look.mjs';
import { duration } from './usage.mjs';
import { readCheck, readLongStep, readRunEnd, readRunStarted, readSession, readStep, readUsage, unindented, readIssueLine } from './log-lines.mjs';
import { reasons } from './comments.mjs';

// Picked by issue number (n % 12), so an issue gets the same colour on a fresh screen; an issue that would share its hue
// with a running or recently shown issue gets another one instead (see `hueOf` in screen). Light 256-colour hues that read on
// dark and light backgrounds and stay clear of the line tones (cyan start, green done, yellow park, red fail). Ordered so
// that issues n, n+1 and n+2 get far apart hues: orange, sky, pink, lime, purple, gold, slate blue, peach, teal-green,
// orchid, khaki, violet. The cockpit's issue tags use the same twelve, in the same order (web/src/styles/tokens.css).
const HUES = [208, 75, 205, 149, 171, 178, 105, 216, 79, 213, 186, 141];
// For streams that cannot say how many colours they have (not a terminal, colour forced by FORCE_COLOR).
// Only six readable ones exist: hue h shows as COLOURS[h % 6], so `hueOf` keeps running issues six hues apart there.
/** @type {import('node:util').InspectColor[]} */
const COLOURS = ['cyan', 'magenta', 'blue', 'cyanBright', 'magentaBright', 'blueBright'];

// The issue tag in hue number `hue`: a hue with 256 colours, bold with 16, plain without colour.
// Each list is indexed by its own length, so `hue` stays valid for both; `hueOf` counts hues that would show the same
// COLOURS entry as one.
function tint(hue, tag, stream) {
  if (typeof stream?.hasColors !== 'function') return styleText(COLOURS[hue % COLOURS.length], tag, { stream });
  if (!stream.hasColors()) return tag;
  if (stream.hasColors(256)) return `\x1b[38;5;${HUES[hue % HUES.length]}m${tag}\x1b[39m`;
  return `\x1b[1m${tag}\x1b[22m`;
}
const GAP = ' '.repeat(10); // under "HH:MM:SS  "
const INDENT = '  '; // under the text after the icon
const MORE = 2; // park reason lines shown after the first

// One line → pieces of at most `width` characters, broken at spaces. A word longer than the width stays whole.
function wrap(line, width) {
  if (!width || line.length <= width) return [line];
  const [, lead, body] = line.match(/^(\s*)(.*)$/s);
  const room = Math.max(width - lead.length, 10);
  const pieces = [];
  let cur = '';
  for (const word of body.split(/ +/)) {
    if (cur && cur.length + 1 + word.length > room) { pieces.push(cur); cur = word; } else cur = cur ? `${cur} ${word}` : word;
  }
  pieces.push(cur);
  return pieces.map((p) => lead + p);
}

// Columns a character takes on a terminal: East Asian wide characters and most emoji take two, combining marks and
// variation selectors none. Close enough for cutting a line so it never wraps.
const WIDE = /[\u1100-\u115f\u231a\u231b\u23e9-\u23ec\u23f0\u23f3\u25fd\u25fe\u2614\u2615\u2648-\u2653\u267f\u2693\u26a1\u26aa\u26ab\u26bd\u26be\u26c4\u26c5\u26ce\u26d4\u26ea\u26f2\u26f3\u26f5\u26fa\u26fd\u2705\u270a\u270b\u2728\u274c\u274e\u2753-\u2755\u2757\u2795-\u2797\u27b0\u27bf\u2b1b\u2b1c\u2b50\u2b55\u2e80-\u303e\u3041-\u33ff\u3400-\u4dbf\u4e00-\u9fff\ua000-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6\u{1f000}-\u{1fbff}\u{20000}-\u{3fffd}]/u;
const zero = (cp) => (cp >= 0x300 && cp <= 0x36f) || (cp >= 0x200b && cp <= 0x200f) || (cp >= 0xfe00 && cp <= 0xfe0f);
const COLOUR_CODES = /\x1b\[[0-9;]*m/g;

/**
 * How many terminal columns text takes. Colour codes take none.
 * @param {string} text
 * @returns {number}
 */
export function cells(text) {
  let n = 0;
  for (const c of String(text).replace(COLOUR_CODES, '')) n += zero(c.codePointAt(0)) ? 0 : WIDE.test(c) ? 2 : 1;
  return n;
}

// The start of text that takes at most `room` columns.
const take = (text, room) => {
  let out = '', used = 0;
  for (const c of text) {
    if (used + cells(c) > room) break;
    out += c;
    used += cells(c);
  }
  return out;
};

// Pieces of one line, each painted its own way, cut together to `width` columns with an ellipsis.
/** @type {(parts: [string, (t: string) => string][], width: number) => string} */
const fitted = (parts, width) => {
  if (width < 1) return '';
  if (parts.reduce((n, [t]) => n + cells(t), 0) <= width) return parts.map(([t, p]) => p(t)).join('');
  let room = width - 1, out = '';
  for (const [t, p] of parts) {
    const piece = take(t, room);
    if (piece) out += p(piece);
    room -= cells(piece);
  }
  return `${out}…`;
};

/**
 * Plain text cut to at most `width` terminal columns; a cut ends in "…".
 * @param {string} text
 * @param {number} width
 * @returns {string}
 */
export const fit = (text, width) => fitted([[text, (t) => t]], width);

const plural = (k, word) => `${k} ${word}${k === 1 ? '' : 's'}`;

// "HH:MM:SS" plus some seconds, as "HH:MM:SS"; wraps past midnight.
function later(time, sec) {
  const [h, m, s] = time.split(':').map(Number);
  const t = (h * 3600 + m * 60 + s + sec) % 86400;
  return [Math.floor(t / 3600), Math.floor(t / 60) % 60, t % 60].map((x) => String(x).padStart(2, '0')).join(':');
}

// On a terminal, durations read easier with a space: "1m 55s", "1h 03m". Logs piped to a file keep "1m55s".
const spaced = (text) => text.replace(/\b(\d+)m(\d{2})s\b/g, '$1m $2s').replace(/\b(\d+)h(\d{2})m\b/g, '$1h $2m');

// On a terminal, each part of a session's usage gets a fixed width, so the numbers line up from line to line.
// A part of another kind stays as it is.
/** @type {Record<string, (p: Record<string, any>) => string>} */
const COLUMNS = {
  turns: (p) => `${String(p.n).padStart(3)} ${p.word.padEnd(5)}`,
  time: (p) => spaced(p.text).padStart(7),
  in: (p) => {
    if (p.cached === null) return `${p.count.padStart(5)} in`;
    const pct = String(p.cached);
    return `${p.count.padStart(5)} in ${' '.repeat(Math.max(3 - pct.length, 0))}(${pct}% cached)`;
  },
  out: (p) => p.text.padStart(8),
  cost: (p) => p.text.padStart(8),
};
const columned = (text) => readUsage(text).map((p) => COLUMNS[p.kind]?.(p) ?? spaced(p.text)).join(' · ');
const STARTED_COLUMN = 'started'.padStart(9); // a session's start, in the turns column

// How full a plan window looks on a terminal. Claude Code's /usage draws every bar in one colour, so these are the factory's own.
const PLAN_TONES = [[90, 'red'], [75, 'yellow']];
const planTone = (pct) => PLAN_TONES.find(([at]) => pct >= at)?.[1] ?? 'dim';

// A check line: dim, but each plan window ("5h 92%", "week 92%") in the tone for how much of it is used.
function checkLine(text, plan, stream) {
  let out = paint(text, 'dim', stream), last = 0;
  if (!plan) return out;
  for (const m of plan.matchAll(/\b(?:5h|week) (\d+)%/g)) {
    out += paint(plan.slice(last, m.index), 'dim', stream) + paint(m[0], planTone(Number(m[1])), stream);
    last = m.index + m[0].length;
  }
  return out + paint(plan.slice(last), 'dim', stream);
}

// Text from runs (results, stop reasons, check output, agent steps) on its way to the terminal: escape sequences
// (cursor moves, window titles, screen clears) and every other control character go, as do the marks that turn text
// around. Line breaks stay; a tab becomes a space. The factory's own colours are added after this.
const ESCAPES = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b[@-_]?/g;
const CONTROLS = /[\x00-\x09\x0b-\x1f\x7f-\x9f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
const clean = (text) => String(text).replace(ESCAPES, '').replaceAll('\t', ' ').replace(CONTROLS, '');

// A step this long gets the warning in the footer.
const LONG_STEP_MS = 2 * 60_000;

/**
 * The terminal view of the log: one call per log line, returns what to print.
 * Step lines ("#n <session> step: …", "#n factory step: …") are never printed: on a terminal they feed the footer,
 * `show.footer()`, one line per run: its session while one runs, then the last session's name (or the stage before the first session)
 * and the factory's step.
 * Off a terminal (no columns) there is no footer.
 * @param {{ repo: string | ((target?: string) => string), columns: number | undefined, stream: NodeJS.WritableStream & { hasColors?: (count?: number) => boolean },
 *   now?: () => number, pollSec?: number | (() => number) }} opts no columns: plain lines, no layout; no pollSec: no next check time;
 *   a `repo` function gives the repo of a line's target, for links to its issues;
 *   a function is read at each poll, so a pollSec changed on the cockpit shows at once
 * @returns {((time: string, msg: string) => string | null) & { footer: (width?: number) => string[] }}
 *   null: print nothing; footer(width): the footer's lines, each cut to width - 1 columns (default: columns); [] when nothing runs
 */
export function screen({ repo, columns, stream, now = Date.now, pollSec }) {
  // Runs are kept by target and issue (a line's key): #12 in two targets is two runs.
  /** @param {{ issue: number, target?: string }} line */
  const keyOf = ({ issue, target }) => `${target ?? ''}#${issue}`;
  const runs = new Map(); // key → { start, sessions, cost } since its last "<stage> started"
  // key → { issue, target, name, start, step, stepAt, session, stage?, runStart? }: its run's row, on a terminal only.
  // While a session runs, name and start are the session's; between sessions, name is the last session's
  // (the stage's before any session) and start is the run's.
  const live = new Map();
  let waiting = 0; // rows the waiting line took when it is the last thing shown; the next one clears them
  let numWidth = 3; // "#39"; grows for longer numbers so the bars line up
  // "job-search #39": the target, when the issue's lines name one, then the number.
  const tagOf = (n, target) => `${target ? `${target} ` : ''}${`#${n}`.padEnd(numWidth)}`;
  const hues = new Map(); // key → its hue number, kept while it is in `live`
  const owner = []; // hue number → the key last shown in it
  const used = []; // hue number → when it was last shown (a count of tags shown), never: undefined
  let shown = 0;

  // The hues other running issues have.
  const taken = (key) => new Set([...live.keys()].filter((m) => m !== key && hues.has(m)).map((m) => hues.get(m)));

  // An issue's hue: the one it was last shown in, if no one took it since; else n % 12 if never shown yet; else the one
  // shown longest ago that no other running issue has; n % 12 again when every hue is taken. So the last twelve issues
  // shown all differ, and a running issue keeps its hue.
  // A stream that cannot say its colour count shows only the six COLOURS, so there hues six apart look the same and a hue
  // counts as taken when a running issue has one that looks the same.
  const looks = typeof stream?.hasColors === 'function' ? HUES.length : COLOURS.length;
  const hueOf = (key, n) => {
    if (!hues.has(key)) {
      const busy = new Set([...taken(key)].map((h) => h % looks));
      const free = (h) => !busy.has(h % looks);
      const mine = owner.indexOf(key);
      const own = n % HUES.length;
      const oldest = HUES.map((_, h) => h).filter(free).sort((a, b) => (used[a] ?? -1) - (used[b] ?? -1))[0];
      hues.set(key, mine >= 0 && free(mine) ? mine : used[own] === undefined && free(own) ? own : (oldest ?? own));
    }
    const hue = hues.get(key);
    if (!taken(key).has(hue)) {
      owner[hue] = key;
      used[hue] = ++shown;
    }
    return hue;
  };

  // The time, the icon and the text; continuation lines go under the text. Lines after the first are in `below`.
  // The last `whole` texts stay on one line each (a link to the full text).
  const lines = (time, lead, icon, tone, texts, room, below = tone, whole = 0) => {
    const out = [];
    texts.forEach((text, i) => {
      wrap(text, i >= texts.length - whole ? undefined : room).forEach((piece, j) => {
        const first = i === 0 && j === 0;
        const head = first ? `${paint(time, 'dim', stream)}  ${lead}${icon ? `${icon} ` : ''}` : `${GAP}${lead}${INDENT}`;
        out.push(head + paint(piece, i === 0 ? tone : below, stream));
      });
    });
    return out.join('\n');
  };

  /** @type {(width?: number) => string[]} */
  const footer = (width = columns) => {
    if (columns === undefined) return [];
    const t = now(), plain = (x) => x;
    return [...live].sort(([, a], [, b]) => a.issue - b.issue || (a.target ?? '').localeCompare(b.target ?? '')).map(([key, s]) => {
      const tag = tagOf(s.issue, s.target);
      const left = ` ${s.name.padEnd(10)}${spaced(duration(t - s.start)).padStart(7)} │ `;
      /** @type {[string, (t: string) => string][]} */
      const parts = [[tag, (x) => tint(hueOf(key, s.issue), x, stream)], [left, plain]];
      if (s.step) {
        const long = s.session && t - s.stepAt >= LONG_STEP_MS; // checks often take longer: only a session's step warns
        const right = `${long ? '⚠ ' : '  '}${spaced(duration(t - s.stepAt)).padStart(7)}`;
        const room = width - 1 - cells(tag + left) - 1 - cells(right);
        const step = room >= 4 ? fit(s.step, room) : s.step;
        // The step fills the room between, so the step times line up on the right.
        parts.push([room >= 4 ? step + ' '.repeat(room - cells(step)) : step, plain], [' ', plain], [right, (x) => (long ? paint(x, 'yellow', stream) : x)]);
      }
      return fitted(parts, width - 1);
    });
  };

  const show = function show(time, msg) {
    msg = clean(msg);
    // A session's step, or the factory's between sessions: never printed. On a terminal the footer shows the newest one per issue.
    const step = readStep(msg);
    if (step) {
      const key = keyOf(step), factory = step.name === 'factory';
      let s = live.get(key);
      // The factory works again, so the session is over even with no "session ended" line (its log could not be read).
      // The row keeps the last session's name.
      if (s?.session && factory && s.stage) {
        s = { ...s, start: s.runStart, step: '', stepAt: now(), session: false };
        live.set(key, s);
      }
      // The factory's own step gets 🏭, so it reads unlike a session's.
      if (s && s.session !== factory) Object.assign(s, { step: factory ? `🏭 ${step.text}` : step.text, stepAt: now() });
      return null;
    }
    // On a terminal, say what the factory waits for. Piped logs keep "0 eligible": tests and grep count it.
    if (columns !== undefined) {
      // A check line may name a usage-limit wait (" · usage limit until HH:MM", or with the date first) and end with the plan usage
      // (" · plan …"); the plan goes after the next check.
      const check = msg.includes('\n') ? null : readCheck(msg);
      const plan = check?.plan ? ` · ${check.plan}` : '';
      const sec = typeof pollSec === 'function' ? pollSec() : pollSec;
      const next = sec ? ` · next check at ${later(time, sec)}` : '';
      if (check && !check.running) {
        // Right after the last waiting line: cursor up and clear each row it took, so one line shows the latest check.
        const up = '\x1b[1A\x1b[2K'.repeat(waiting);
        const what = check.until ? `the usage limit to reset at ${check.until}` : 'labelled issues';
        const text = `◦ waiting for ${what}${next}`;
        waiting = Math.max(1, Math.ceil((time.length + 2 + text.length + plan.length) / columns));
        return `${up}${paint(time, 'dim', stream)}  ${checkLine(text, plan, stream)}`;
      }
      waiting = 0;
      // A poll while runs go on: shown every time, since the next check moves on.
      if (check) {
        const wait = check.until ? ` · usage limit, no new runs until ${check.until}` : '';
        return `${paint(time, 'dim', stream)}  ${checkLine(`◦ ${check.running} running${wait}${next}`, plan, stream)}`;
      }
    }
    const { icon, tone } = look(msg);
    const below = detailTone(msg);
    const m = readIssueLine(msg);
    if (!m) {
      if (columns === undefined) return logLine(time, msg, stream);
      return lines(time, '', icon, tone, msg.split('\n'), columns - GAP.length - INDENT.length, below);
    }
    const n = m.issue, key = keyOf(m), who = { issue: n, target: m.target };
    let [first, ...details] = m.rest.split('\n');
    details = details.map(unindented);

    const said = readSession(msg);
    const started = said?.event === 'started' ? said : null;
    const ended = said?.event === 'ended' ? said : null;
    const longStep = readLongStep(msg);
    const end = readRunEnd(msg);
    const session = started ?? ended ?? longStep;
    const row = live.get(key);
    if (started && columns !== undefined) live.set(key, { ...who, name: started.name, start: now(), step: '', stepAt: now(), session: true, stage: row?.stage, runStart: row?.runStart });
    // The session is over: the run's row keeps the last session's name, if there is a run.
    if (ended && row?.stage) live.set(key, { ...who, name: ended.name, start: row.runStart, step: '', stepAt: now(), session: false, stage: row.stage, runStart: row.runStart });
    else if (ended) live.delete(key);
    // The whole run is over: off the footer.
    if (end) live.delete(key);
    const runStart = readRunStarted(msg);
    if (longStep) {
      first = `${longStep.name.padEnd(10)} · ${longStep.text}`;
    } else if (started) {
      first = `${started.name.padEnd(10)} · ${columns === undefined ? 'started' : STARTED_COLUMN}`; // shows what is running right now
    } else if (ended) {
      const { name, usage: used } = ended;
      const run = runs.get(key);
      if (run) {
        run.sessions += 1;
        const cost = readUsage(used).find((p) => p.kind === 'cost');
        if (cost) run.cost += cost.usd; else run.costKnown = false;
      }
      if (columns === undefined) first = used ? `${name.padEnd(10)} · ${used}` : name;
      else first = `${name.padEnd(10)}${used ? ` · ${columned(used)}` : ''}`;
    } else if (runStart) {
      runs.set(key, { start: now(), sessions: 0, cost: 0, costKnown: true });
      const { stage } = runStart;
      if (columns !== undefined) live.set(key, { ...who, name: stage, start: now(), step: '', stepAt: now(), session: false, stage, runStart: now() });
    }

    const done = end?.word === 'done' && end.stage !== null ? end : null;
    if (done) {
      const run = runs.get(key);
      runs.delete(key);
      const parts = [];
      if (run) {
        parts.push(`in ${duration(now() - run.start)}`);
        if (run.sessions) parts.push(plural(run.sessions, 'session'));
        if (run.sessions && run.costKnown) parts.push(`≈ $${run.cost.toFixed(2)}`);
      }
      first = `${done.stage} done${parts.length ? ` ${parts.join(' · ')}` : ''}${done.detail !== null ? `: ${done.detail}` : ''}`;
    }

    if (columns !== undefined) [first, ...details] = [first, ...details].map(spaced);

    numWidth = Math.max(numWidth, String(n).length + 1);
    const tag = tagOf(n, m.target);
    // Worked out from the plain prefix: the coloured one holds escape codes that take no room on screen.
    const room = columns === undefined ? undefined : columns - GAP.length - `${tag} │ `.length - INDENT.length;
    let wrapAt = room;
    let whole = 0; // trailing lines not wrapped

    // An explore run posts its write-up on the issue: the line ends with the link to it.
    const issueLink = `https://github.com/${typeof repo === 'function' ? repo(m.target) : repo}/issues/${n}`;
    const endsWith = (word) => end?.word === word && end.detail !== null;
    if (endsWith('promoted') && end.stage === 'explore') first = `${first}: ${issueLink}`;
    let writeupLink = endsWith('parked') && end.stage === 'explore' && reasons.needsDecision.match.test(first);

    if (endsWith('parked')) {
      // Cut by lines on screen: one long reason paragraph wraps into many.
      const texts = [first, ...details.filter((d) => d.trim())];
      const pieces = texts.flatMap((t) => wrap(t, room));
      if (pieces.length > 1 + MORE) {
        const kept = texts.flatMap((t) => wrap(t, room && room - 2)).slice(0, 1 + MORE); // room for " …"
        kept[MORE] += ' …';
        [first, ...details] = [...kept, `full text: ${issueLink}`];
        writeupLink = false; // the full text link already goes there
        wrapAt = undefined; // already wrapped; the link stays on one line
      }
    }

    // A draft pull request: its reasons under the done line are cut as a park reason is. The full text is in the stop
    // comment: on the issue for implement, on the pull request for rework and merge.
    if (below !== tone && done) {
      const texts = details.filter((d) => d.trim());
      if (texts.flatMap((t) => wrap(t, room)).length > 1 + MORE) {
        const kept = texts.flatMap((t) => wrap(t, room && room - 2)).slice(0, 1 + MORE);
        kept[MORE] += ' …';
        details = [...kept, `full text: ${done.stage === 'implement' ? issueLink : done.detail.split(' ')[0]}`];
        whole = 1; // the reasons are already wrapped and wrap the same again; the done line still wraps
      }
    }

    if (writeupLink) {
      if (details.length) details[details.length - 1] += ` Write-up: ${issueLink}`;
      else first += ` Write-up: ${issueLink}`;
    }

    // On a terminal, session lines start where the text after a run's ▶/✔ starts.
    if (session && columns !== undefined) first = `  ${first}`;
    const lead = `${tint(hueOf(key, n), tag, stream)} │ `;
    if (!live.has(key)) hues.delete(key); // not running (any more): others may take its hue once it is the oldest
    return lines(time, lead, session ? '' : icon, tone, [first, ...details], wrapAt, below, whole);
  };
  return Object.assign(show, { footer });
}
