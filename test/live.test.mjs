import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { screen } from '../lib/screen.mjs';
import { terminalLog, canGoLive } from '../lib/live.mjs';

const T = '12:00:00';
const ERASE = '\r\u001b[J';
const RULE = '(?:\u001b\\[2m)?─+(?:\u001b\\[22m)?'; // dim on a terminal
const tty = { isTTY: true, setRawMode() {} };

// A terminal: what was written (one entry per write), its width, and a keyboard in raw mode or not.
/** @param {{ columns?: number, targets?: string[], stop?: (n: number, target?: string) => boolean | string[] }} [opts] */
function term({ columns = 80, ...more } = {}) {
  const out = Object.assign(new PassThrough(), { isTTY: true, columns, writes: /** @type {string[]} */ ([]) });
  out.write = (/** @type {any} */ s) => { out.writes.push(String(s)); return true; };
  const input = Object.assign(new PassThrough(), { isTTY: true, raw: false, setRawMode: (v) => { input.raw = v; return input; } });
  let t = 0;
  const clock = { now: () => t, set: (ms) => { t = ms; } };
  const show = screen({ repo: 'o/r', columns, stream: new PassThrough(), now: clock.now });
  const stopped = [];
  const stop = (n) => [228, 221].includes(n) && stopped.push(n) > 0;
  let interrupts = 0;
  const live = terminalLog({ show, out, input, env: { TERM: 'xterm-256color' }, stop, onInterrupt: () => { interrupts += 1; }, now: clock.now, ...more });
  const log = (msg) => { const line = show(T, msg); if (line !== null) live.print(line); };
  const key = (k) => input.emit('data', Buffer.from(k));
  return { out, input, clock, show, live, log, key, stopped, interrupts: () => interrupts };
}

const noColour = (fn) => async (t) => {
  const { FORCE_COLOR } = process.env;
  delete process.env.FORCE_COLOR;
  try { await fn(t); } finally { if (FORCE_COLOR !== undefined) process.env.FORCE_COLOR = FORCE_COLOR; }
};

test('canGoLive only on a terminal that can take it', () => {
  const out = { isTTY: true, columns: 80 };
  assert.equal(canGoLive(out, tty, { TERM: 'xterm' }), true);
  assert.equal(canGoLive({ ...out, isTTY: false }, tty, {}), false, 'output piped or in a file');
  assert.equal(canGoLive(out, { isTTY: false }, {}), false, 'no keyboard');
  assert.equal(canGoLive(out, { isTTY: true }, {}), false, 'no raw mode');
  assert.equal(canGoLive({ isTTY: true }, tty, {}), false, 'no width');
  assert.equal(canGoLive(out, tty, { TERM: 'dumb' }), false);
  assert.equal(canGoLive(out, tty, { NO_COLOR: '1' }), false);
});

test('off a terminal each line is written as it is, with nothing else', () => {
  const writes = [];
  const out = { isTTY: false, write: (s) => { writes.push(s); return true; } };
  const input = { isTTY: false, setRawMode: () => assert.fail('no raw mode off a terminal') };
  const live = terminalLog({ show: Object.assign(() => '', { footer: () => [] }), out, input, env: {}, stop: () => false, onInterrupt: () => {} });
  live.print('12:00:00  a line');
  live.close();
  assert.deepEqual(writes, ['12:00:00  a line\n']);
});

test('with no running session a log line is erased-to-end and printed, no footer', noColour((t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { out, log, live } = term();
  log('factory started for o/r');
  assert.equal(out.writes.at(-1), `${ERASE}${T}  🏭 factory started for o/r\n`);
  live.close();
}));

test('each log line erases the footer, prints, and draws the footer again in one write', noColour((t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { out, log, clock, live } = term();
  log('#228 implement session started');
  log('#228 implement step: ⚙ node test/conn.test.mjs');
  clock.set(65_000);
  const before = out.writes.length;
  log('#221 implement started');
  assert.equal(out.writes.length, before + 1, 'one write');
  const w = out.writes.at(-1);
  assert.ok(w.startsWith(ERASE), JSON.stringify(w));
  const [line, rule, run, row, ...rest] = w.slice(ERASE.length).split('\n');
  assert.match(line, /#221 │ ▶ implement started$/);
  assert.match(rule, /^(?:\u001b\[2m)?─{79}(?:\u001b\[22m)?$/);
  assert.match(run, /^#221 implement {6}0s │ $/); // a run's row from its start
  assert.match(row, /^#228 implement {2}1m 05s │ ⚙ node test\/conn\.test\.mjs +1m 05s\u001b\[2A\r$/);
  assert.deepEqual(rest, []);
  live.close();
}));

test('the footer is redrawn once a second with the new times, and sized to the terminal as it is now', noColour((t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { out, log, clock, live } = term();
  log('#228 implement session started');
  log('#228 implement step: ⚙ npm test');
  clock.set(130_000);
  t.mock.timers.tick(1000);
  assert.match(out.writes.at(-1), new RegExp(`^\\r\u001b\\[J${RULE}\\n#228 .* ⚙ npm test +⚠ {2}2m 10s\u001b\\[1A\\r$`));
  out.columns = 30;
  t.mock.timers.tick(1000);
  const rows = out.writes.at(-1).slice(ERASE.length).split('\n');
  assert.match(rows[0], /^(?:\u001b\[2m)?─{29}(?:\u001b\[22m)?$/);
  live.close();
}));

test('the footer is not redrawn while nothing runs and nothing is shown', noColour((t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { out, log, live } = term();
  log('factory started for o/r');
  const n = out.writes.length;
  t.mock.timers.tick(5000);
  assert.equal(out.writes.length, n);
  live.close();
}));

test('when the last session ends the footer is erased', noColour((t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { out, log, live } = term();
  log('#228 implement session started');
  log('#228 implement session ended · 3 turns');
  assert.match(out.writes.at(-1), /^\r\u001b\[J.*implement +· +3 turns\n$/);
  const n = out.writes.length;
  t.mock.timers.tick(3000);
  assert.equal(out.writes.length, n, 'nothing left to redraw');
  live.close();
}));

test('the keyboard is in raw mode while live and back to normal after close, footer erased and cursor shown', noColour((t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const { out, input, log, live } = term();
  assert.equal(input.raw, true);
  assert.ok(out.writes[0].includes('\u001b[?25l'), 'cursor hidden');
  log('#228 implement session started');
  live.close();
  assert.equal(input.raw, false);
  assert.equal(out.writes.at(-1), `${ERASE}\u001b[?25h`);
  live.close();
  assert.equal(out.writes.at(-1), `${ERASE}\u001b[?25h`, 'a second close writes nothing more');
  assert.equal(out.writes.filter((w) => w.includes('?25h')).length, 1);
}));

test('k, a number and Enter stop only that session', noColour((t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const s = term();
  s.log('#228 implement session started');
  s.log('#221 implement session started');
  s.key('k');
  assert.match(s.out.writes.at(-1), /\nstop which session\? #▏ +\(Enter stops it, Esc cancels\)\u001b\[3A\r$/);
  for (const k of ['2', '2', '9', '\x7f', '8']) s.key(k);
  assert.match(s.out.writes.at(-1), /stop which session\? #228▏/);
  assert.deepEqual(s.stopped, []);
  s.key('\r');
  assert.deepEqual(s.stopped, [228]);
  assert.match(s.out.writes.at(-1), /\nstopping #228\u001b\[3A\r$/);
  s.live.close();
}));

test('keys that arrive together in one chunk are each taken, as a paste or a slow link sends them', noColour((t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const s = term();
  s.log('#228 implement session started');
  s.key('k');
  s.key('228\r');
  assert.deepEqual(s.stopped, [228]);
  assert.match(s.out.writes.at(-1), /\nstopping #228\u001b\[2A\r$/);
  s.live.close();
}));

test('Esc cancels and says so; the note goes after a few seconds', noColour((t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const s = term();
  s.log('#228 implement session started');
  s.key('k'); s.key('2'); s.key('\x1b');
  assert.deepEqual(s.stopped, []);
  assert.match(s.out.writes.at(-1), /\ncancelled: nothing stopped\u001b\[2A\r$/);
  s.key('2'); s.key('\r'); // no prompt open: keys do nothing
  assert.deepEqual(s.stopped, []);
  s.clock.set(6000);
  t.mock.timers.tick(1000);
  assert.doesNotMatch(s.out.writes.at(-1), /cancelled/);
  s.live.close();
}));

test('a number with no running session, or none at all, stops nothing', noColour((t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const s = term();
  s.key('k'); s.key('5'); s.key('\r');
  assert.deepEqual(s.stopped, []);
  assert.match(s.out.writes.at(-1), new RegExp(`^\\r\u001b\\[J${RULE}\\nno running session #5: nothing stopped\u001b\\[1A\\r$`));
  s.key('k'); s.key('\r');
  assert.match(s.out.writes.at(-1), /no running session #: nothing stopped/);
  s.key('k'); s.key('\u001b[A'); s.key('x'); // arrow keys and letters do nothing
  assert.match(s.out.writes.at(-1), /stop which session\? #▏/);
  s.live.close();
}));

test('Ctrl-C in raw mode is handed on as an interrupt, also while asking', noColour((t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const s = term();
  s.key('\x03');
  assert.equal(s.interrupts(), 1);
  s.key('k'); s.key('\x03');
  assert.equal(s.interrupts(), 2);
  s.live.close();
}));

// Several targets: `k` asks for "target #issue"; run is which issues run where.
const severalTerm = (runs) => {
  const stopped = [];
  const stop = (n, target) => {
    const having = Object.keys(runs).filter((t) => runs[t].includes(n) && (target === undefined || t === target));
    if (having.length > 1) return having;
    return having.length === 1 && stopped.push([having[0], n]) > 0;
  };
  return { ...term({ columns: 120, targets: ['web', 'my app'], stop }), stopped };
};
test('with several targets, k asks for target #issue and stops that one', noColour((t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const s = severalTerm({ web: [1], 'my app': [1] });
  s.key('k');
  assert.match(s.out.writes.at(-1), /stop which session\? target #issue: ▏ +\(Enter stops it, Esc cancels\)/);
  s.key('my app #12\x7f');
  assert.match(s.out.writes.at(-1), /target #issue: my app #1▏/);
  s.key('\r');
  assert.deepEqual(s.stopped, [['my app', 1]]);
  assert.match(s.out.writes.at(-1), /\nstopping my app #1\u001b\[1A\r$/);
  s.live.close();
}));
test('with several targets, the number alone works when one target runs it, else it asks for the target', noColour((t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const s = severalTerm({ web: [1, 2], 'my app': [1] });
  s.key('k'); s.key('#2\r');
  s.key('k'); s.key('2\r');
  assert.deepEqual(s.stopped, [['web', 2], ['web', 2]]);
  assert.match(s.out.writes.at(-1), /\nstopping #2\u001b\[1A\r$/);
  s.key('k'); s.key('#1\r');
  assert.equal(s.stopped.length, 2);
  assert.match(s.out.writes.at(-1), /\n#1 runs in web and my app: type the target too, like web #1; nothing stopped\u001b\[1A\r$/);
  s.live.close();
}));
test('with several targets, an answer that names no running session stops nothing', noColour((t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  const s = severalTerm({ web: [1] });
  s.key('k'); s.key('my app #1\r');
  assert.match(s.out.writes.at(-1), /no running session my app #1: nothing stopped/);
  for (const answer of ['web', 'web1', '']) {
    s.key('k'); s.key(`${answer}\r`);
    assert.ok(s.out.writes.at(-1).includes(`"${answer}" is not a target and an issue, like web #12: nothing stopped`), answer);
  }
  s.key('k'); s.key('\x1b[A'); s.key('\t');
  assert.match(s.out.writes.at(-1), /target #issue: ▏/);
  assert.deepEqual(s.stopped, []);
  s.live.close();
}));
