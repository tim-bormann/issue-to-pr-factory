// With `bot` set, the factory posts, labels and opens pull requests as its machine account, while the cockpit
// acts as the owner through their own gh login.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { world } from './world.mjs';
import { gate, clean, implement, settled, factoryComments } from './steps.mjs';

const BOT = 'dennis-factory';
const LINK = /cockpit: (http:\/\/127\.0\.0\.1:\d+\/\?t=([0-9a-f]{64}))/;

// A world whose fake gh answers as the bot when run with the bot's folder, as the owner otherwise.
async function botWorld(settings = {}) {
  const w = await world({ settings: { bot: BOT, ...settings } });
  w.change((s) => { s.bot = { login: BOT, configDir: join(homedir(), '.config', 'gh', 'factory') }; });
  return w;
}

test('a cockpit approve is made by the owner and starts work, which the factory does as its bot', async () => {
  const w = await botWorld({ webPort: 0 });
  try {
    const owner = w.state().login;
    const n = w.issue();
    w.script(n, [gate(90), implement({ 'src/a.js': 'export const a = 2;\n' }, 'Change a'), clean]);
    const f = w.start();
    await w.until(() => LINK.test(f.output()), 20000, 'the cockpit line');
    const [, link] = /** @type {RegExpMatchArray} */ (LINK.exec(f.output()));
    const cookie = /** @type {string} */ ((await fetch(link, { redirect: 'manual' })).headers.get('set-cookie')?.split(';')[0]);
    const res = await fetch(new URL(`/api/issues/demo/${n}/approve`, link), {
      method: 'POST', body: JSON.stringify({ stage: 'implement' }),
      headers: { cookie, origin: new URL(link).origin, 'content-type': 'application/json' },
    });
    assert.equal(res.status, 200, await res.clone().text());
    assert.deepEqual(w.item(n).labelEvents.filter((e) => e.label === 'agent:implement').map((e) => e.actor), [owner]);
    await w.until(settled(w, n, 'agent:done'), 20000, 'agent:done after the approval');
    assert.ok(factoryComments(w, n).length > 0);
    assert.deepEqual([...new Set(factoryComments(w, n).map((c) => c.author))], [BOT]);
    assert.deepEqual([...new Set(w.item(n).labelEvents.filter((e) => e.label !== 'agent:implement').map((e) => e.actor))], [BOT]);
    assert.equal(w.pr().author, BOT);
    f.signal('SIGINT'); await f.exited;
  } finally { w.close(); }
});

test("explore's own agent:implement, added by the bot, still starts implement", async () => {
  const w = await botWorld();
  try {
    const n = w.issue({ labels: ['agent:explore'] });
    w.script(n, [{ session: 'explore', output: { writeup: 'Change a to 2.', easy_to_undo: true, small_reach: true } },
      gate(90), implement({ 'src/a.js': 'export const a = 2;\n' }, 'Change a'), clean]);
    const f = w.start();
    await w.until(settled(w, n, 'agent:done'), 30000, 'agent:done after explore promoted the issue');
    assert.deepEqual(w.item(n).labelEvents.filter((e) => e.label === 'agent:implement').map((e) => e.actor), [BOT]);
    assert.equal(w.claudeCalls().filter((c) => c.issue === n && c.session === 'implement').length, 1);
    f.signal('SIGINT'); await f.exited;
  } finally { w.close(); }
});

test('the factory does not start when the bot folder is logged in as someone else, and says which login to fix', async () => {
  const w = await world({ settings: { bot: BOT } }); // the fake gh answers as the owner everywhere
  try {
    const f = w.start();
    assert.equal(await f.exited, 1);
    assert.match(f.output(), new RegExp(`logged in as ${w.state().login}, not ${BOT}.*GH_CONFIG_DIR=`));
  } finally { w.close(); }
});
