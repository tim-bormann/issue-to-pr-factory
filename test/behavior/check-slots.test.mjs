// Parallel runs take turns at their checks: the full checks use every core.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { world } from './world.mjs';
import { gate, clean, implement, settled } from './steps.mjs';

// A check that marks its worktree busy for 15 seconds and fails if another worktree is busy too. 15, not fewer: on Windows
// two runs started together reach their checks up to 6 seconds apart, and the second must still find the first busy.
// Worktrees sit side by side, and the confined check can read its neighbours.
const overlapCheck = `
const fs = require('fs'), path = require('path');
const busy = () => fs.readdirSync('..').filter((d) => d !== path.basename(process.cwd()) && fs.existsSync(path.join('..', d, '.check-busy')));
fs.writeFileSync('.check-busy', '');
const seen = new Set(busy());
setTimeout(() => {
  for (const d of busy()) seen.add(d);
  fs.rmSync('.check-busy');
  if (seen.size) { console.error('checks ran at the same time as ' + [...seen].join(', ')); process.exit(1); }
}, 15000);
`;

test('two issues that reach their checks together run them one after the other', async () => {
  const w = await world({ settings: { maxParallel: 2, checks: [['node', ['-e', overlapCheck]]] } });
  try {
    const a = w.issue({ title: 'Change a', labels: ['agent:implement'] });
    const b = w.issue({ title: 'Change a again', labels: ['agent:implement'] });
    for (const n of [a, b]) w.script(n, [gate(90), implement({ 'src/a.js': `export const a = ${n + 1};\n` }, 'Change a'), clean]);
    const f = w.start();
    await w.until(() => settled(w, a, 'agent:done')() && settled(w, b, 'agent:done')(), 120000, 'both issues to reach agent:done');
    assert.match(f.output(), /#\d+ +│ waits for a free check slot \(1 at a time\)/);
    f.signal('SIGINT'); await f.exited;
  } finally { w.close(); }
});
