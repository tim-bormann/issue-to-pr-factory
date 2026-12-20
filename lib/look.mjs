// How a log line looks in the terminal: an icon and a colour picked from its text.
// styleText leaves colours out when the stream is not a terminal or NO_COLOR is set; icons stay.
import { styleText } from 'node:util';
import { readPhase, readWarning, readSession, readLongStep, readRunEnd, readRequeued, readWorktreeRemoved, readRunStarted, readIssueLine, readCouldNot } from './log-lines.mjs';

// A run's end line of this kind. Only "parked" may come without a stage; "done" is the word itself, not "promoted",
// and a failure or park says why.
const ended = (line, kind, staged) => {
  const e = readRunEnd(line);
  if (!e || (staged && !e.stage)) return false;
  if (kind === 'done') return e.word === 'done';
  if (kind === 'parked') return e.word === 'parked' && e.detail !== null;
  return e.end === 'failed' && e.detail !== null;
};

// Each rule reads only the first line, so free text after "parked:" or "done:" cannot change the look.
// First match wins. The line kinds are read in lib/log-lines.mjs; "could not" lines are only ever shown here.
const COULD_NOT = (l) => readCouldNot(l) !== null || l.startsWith('factory cannot run: ');
/** @type {[(line: string) => boolean, string, string][]} */
const RULES = [
  [(l) => readPhase(l) !== null, '🏭', 'bold'],
  [(l) => readWarning(l) !== null, '⚠', 'yellow'],
  [(l) => COULD_NOT(l) || ended(l, 'failed', true), '✖', 'red'],
  [(l) => readSession(l) !== null, '·', 'dim'],
  [(l) => readLongStep(l) !== null, '⏳', 'yellow'], // a step that runs long (lib/run.mjs)
  [(l) => ended(l, 'parked', false), '⏸', 'yellow'],
  [(l) => readRequeued(l) !== null, '↻', 'yellow'],
  [(l) => ended(l, 'done', true) || readWorktreeRemoved(l) !== null, '✔', 'green'],
  [(l) => readRunStarted(l) !== null, '▶', 'cyan'],
];

export function look(msg) {
  const first = String(msg).split('\n')[0];
  for (const [is, icon, tone] of RULES) if (is(first)) return { icon, tone };
  return { icon: '', tone: 'plain' };
}

/**
 * The colour of a log line's detail lines: the first line's, but yellow under a done line for a draft pull request.
 * A run that ends with a draft pull request is done; the lines that say why it is a draft are a warning.
 * @param {string} msg
 * @returns {string}
 */
export function detailTone(msg) {
  const [first, second = ''] = String(msg).split('\n');
  const e = readRunEnd(first);
  const draft = e?.word === 'done' && e.stage !== null && /^\S+$/.test(e.detail ?? '') && /^\s*draft: /.test(second);
  return draft ? 'yellow' : look(msg).tone;
}

export function paint(line, tone, stream) {
  return tone === 'plain' || !line ? line : styleText(tone, line, { stream });
}

// "HH:MM:SS  <icon> <target> #<n> message": time dim, target and issue number bold, the rest in the line's tone.
export function logLine(time, msg, stream) {
  const { icon, tone } = look(msg);
  const below = detailTone(msg);
  const [first, ...details] = String(msg).split('\n');
  const m = readIssueLine(first);
  const tag = m ? `${m.target !== undefined ? `${m.target} ` : ''}#${m.issue}` : '';
  const rest = m ? ` ${m.rest}` : first;
  const head = (tag ? styleText('bold', tag, { stream }) : '') + paint(rest, tone, stream);
  const lead = `${paint(time, 'dim', stream)}  ${icon ? `${paint(icon, tone, stream)} ` : ''}`;
  return [lead + head, ...details.map((d) => paint(d, below, stream))].join('\n');
}
