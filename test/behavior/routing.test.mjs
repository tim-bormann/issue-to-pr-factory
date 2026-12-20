// Several factories on one repo: each takes only the issues assigned to its own bot, and leaves the others' alone.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { world } from './world.mjs';
import { gate, implement, settled } from './steps.mjs';
import { stopped } from '../../lib/comments.mjs';

const BOT = 'dennis-factory', OTHER = 'tim-factory';
const LINK = /cockpit: (http:\/\/127\.0\.0\.1:\d+\/\?t=([0-9a-f]{64}))/;

test("the factory works only on its bot's issues, leaves the other bot's running issue alone at a restart, and shows only its own stops", async () => {
  const w = await world({ settings: { bot: BOT, webPort: 0 } });
  w.change((s) => { s.bot = { login: BOT, configDir: join(homedir(), '.config', 'gh', 'factory') }; });
  try {
    const mine = w.issue({ labels: ['agent:implement'] }); // assigned to BOT
    const theirs = w.issue({ title: 'Change b', labels: ['agent:implement'], assignees: [OTHER] });
    const nobody = w.issue({ title: 'Change c', labels: ['agent:implement'], assignees: [] });
    // The other factory is running this one: a restart of this factory must not take it.
    const running = w.issue({ title: 'Change d', labels: ['agent:implement', 'agent:in-progress'], assignees: [OTHER] });
    const theirStop = w.issue({ title: 'Change e', labels: ['agent:implement', 'agent:needs-human'], assignees: [OTHER] });
    w.comment(theirStop, stopped('implement', 'Not done.', 'agent:needs-human'), { by: OTHER });
    const before = Object.fromEntries([theirs, nobody, running, theirStop].map((n) => [n, w.item(n)]));
    w.script(mine, [gate(90), { ...implement({ 'src/a.js': 'export const a = 2;\n' }, 'Change a'), output: { status: 'incomplete', summary: 'x', detail: 'not yet' } }]);

    const f = w.start();
    await w.until(() => LINK.test(f.output()), 20000, 'the cockpit line');
    await w.until(settled(w, mine, 'agent:needs-human'), 20000, 'the stop on its own issue');

    const [, link] = /** @type {RegExpMatchArray} */ (LINK.exec(f.output()));
    const cookie = /** @type {string} */ ((await fetch(link, { redirect: 'manual' })).headers.get('set-cookie')?.split(';')[0]);
    const inbox = await (await fetch(new URL('/api/inbox', link), { headers: { cookie } })).json();
    assert.deepEqual(inbox.stopped.map((s) => s.number), [mine]);

    for (const n of [theirs, nobody, running, theirStop]) {
      assert.deepEqual(w.item(n).labels, before[n].labels, `#${n} keeps its labels`);
      assert.deepEqual(w.item(n).comments, before[n].comments, `#${n} gets no comment`);
    }
    assert.deepEqual([...new Set(w.claudeCalls().map((c) => c.issue))], [mine]);
    assert.match(f.output(), new RegExp(`#${theirs} .*not assigned to ${BOT}`));
    assert.match(f.output(), new RegExp(`#${nobody} .*not assigned to ${BOT}`));
    assert.doesNotMatch(f.output(), new RegExp(`#${running} .*re-queued`));
    f.signal('SIGINT'); await f.exited;
  } finally { w.close(); }
});
