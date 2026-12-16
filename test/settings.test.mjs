import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from '../config.mjs';
import { loadSettings, readSettings, checkSettings, sourcesOf, EDITABLE, DEFAULTS, cloneUrl, parseFactoryArgs, targetNames, repoOfRemote, forEachTarget } from '../lib/settings.mjs';
import { tempDir } from './fakes/tmp.mjs';

const tmp = () => tempDir('factory-settings-');
const target = (fields = {}) => `export default ${JSON.stringify({ repo: 'a/b', baseBranch: 'main', ...fields })};\n`;
function root(targets = {}, local = "export default { owner: 'alex' };\n") {
  const r = tmp();
  mkdirSync(join(r, 'targets'));
  if (local) writeFileSync(join(r, 'local.mjs'), local);
  for (const [name, text] of Object.entries(targets)) writeFileSync(join(r, 'targets', `${name}.mjs`), text);
  return r;
}

test('a name loads targets/<name>.mjs and sets runs/<name>', async () => {
  const r = root({ one: target() });
  const cfg = await loadSettings('one', { factoryRoot: r });
  assert.equal(cfg.target, 'one');
  assert.equal(cfg.repo, 'a/b');
  assert.equal(cfg.runDir, join(r, 'runs', 'one'));
  assert.deepEqual(cfg.triggers, config.triggers);
});
test('one check run at a time by default; a target or local.mjs may allow more', async () => {
  assert.equal((await loadSettings('one', { factoryRoot: root({ one: target() }) })).maxParallelChecks, 1);
  assert.equal((await loadSettings('one', { factoryRoot: root({ one: target({ maxParallelChecks: 3 }) }) })).maxParallelChecks, 3);
  const local = "export default { owner: 'alex', maxParallelChecks: 2 };\n";
  assert.equal((await loadSettings('one', { factoryRoot: root({ one: target() }, local) })).maxParallelChecks, 2);
});
test('the cockpit page starts by default: webPort is 4711 unless a setting says otherwise', async () => {
  assert.equal((await loadSettings('one', { factoryRoot: root({ one: target() }) })).webPort, 4711);
  assert.equal((await loadSettings('one', { factoryRoot: root({ one: target({ webPort: null }) }) })).webPort, null);
});
test('the cockpit stays on this machine unless a setting asks for more: webHost is null by default', async () => {
  assert.equal((await loadSettings('one', { factoryRoot: root({ one: target() }) })).webHost, null);
});
test('webHost may be lan or a private IPv4 address when webPort is set', async () => {
  for (const webHost of ['lan', '192.168.1.20', '10.0.0.5']) {
    const cfg = await loadSettings('one', { factoryRoot: root({ one: target({ webPort: 7777, webHost }) }) });
    assert.equal(cfg.webHost, webHost);
  }
});
test('webHost that is not lan or a private IPv4 address is refused, naming the allowed values', async () => {
  for (const webHost of ['0.0.0.0', '8.8.8.8', 'example.com', '::1', '127.0.0.1', 7777, '']) {
    const r = root({ one: target({ webPort: 7777, webHost }) });
    await assert.rejects(loadSettings('one', { factoryRoot: r }),
      /webHost must be null, 'lan' or a private IPv4 address of this machine \(10\.x, 172\.16-31\.x, 192\.168\.x\)/, String(webHost));
  }
});
test('webHost without webPort is refused', async () => {
  const r = root({ one: target({ webPort: null, webHost: 'lan' }) });
  await assert.rejects(loadSettings('one', { factoryRoot: r }), /webHost needs webPort: set webPort too, or webHost to null/);
});
test('maxParallelChecks that is not a whole number of at least 1 is refused', async () => {
  for (const bad of [0, -1, 1.5, 'one', null]) {
    const r = root({ one: target({ maxParallelChecks: bad }) });
    await assert.rejects(loadSettings('one', { factoryRoot: r }), /maxParallelChecks must be a whole number of at least 1/, String(bad));
  }
  const r = root({ one: 'export default { repo: \'a/b\', baseBranch: \'main\', maxParallelChecks: undefined };\n' });
  await assert.rejects(loadSettings('one', { factoryRoot: r }), /maxParallelChecks must be a whole number of at least 1, not undefined/);
});
test('a target whose sessionIdleMin is not above its command ceiling is refused, with a line that says why', async () => {
  for (const [idle, max] of [[20, 20], [15, 20], [25, 30]]) {
    const r = root({ one: target({ sessionIdleMin: idle, commandMaxMin: max }) });
    await assert.rejects(loadSettings('one', { factoryRoot: r }),
      new RegExp(`sessionIdleMin \\(${idle}\\) must be above commandMaxMin \\(${max}\\): a command that runs prints no new step`), `${idle} ≤ ${max}`);
  }
});
test('a target may raise both limits together', async () => {
  const cfg = await loadSettings('one', { factoryRoot: root({ one: target({ commandMaxMin: 40, sessionIdleMin: 45 }) }) });
  assert.equal(cfg.commandMaxMin, 40);
  assert.equal(cfg.sessionIdleMin, 45);
});
test('no argument runs the only target', async () => {
  const r = root({ one: target() });
  assert.equal((await loadSettings(undefined, { factoryRoot: r })).target, 'one');
});
test('no argument with two targets lists them', async () => {
  const r = root({ one: target(), two: target() });
  await assert.rejects(loadSettings(undefined, { factoryRoot: r }), /choose a target: one, two/);
});
test('no targets at all', async () => {
  await assert.rejects(loadSettings(undefined, { factoryRoot: root() }), /no targets/);
});
test('an unknown name is refused', async () => {
  const r = root({ one: target() });
  await assert.rejects(loadSettings('nope', { factoryRoot: r }), /unknown target "nope"\. Available: one/);
});
test('a path that is not an .mjs file is refused', async () => {
  const r = root({ one: target() });
  await assert.rejects(loadSettings('../x', { factoryRoot: r }), /unknown target "\.\.\/x"/);
});
test('a target file given by path loads, named after the file', async () => {
  const r = root();
  const file = join(tmp(), 'demo.mjs');
  writeFileSync(file, target({ pollSec: 1, runDir: '/tmp/x' }));
  const cfg = await loadSettings(file, { factoryRoot: r });
  assert.equal(cfg.target, 'demo');
  assert.equal(cfg.pollSec, 1);
  assert.equal(cfg.runDir, '/tmp/x');
});
test('a target without baseBranch is refused', async () => {
  const r = root({ one: "export default { repo: 'a/b' };\n" });
  await assert.rejects(loadSettings('one', { factoryRoot: r }), /target one: repo and baseBranch are required/);
});
test('a broken target names its file', async () => {
  const r = root({ bad: 'export default {\n' });
  await assert.rejects(loadSettings('bad', { factoryRoot: r }), /cannot load settings .*bad\.mjs/);
});
test('cloneUrl defaults to GitHub and honours remoteUrl', () => {
  assert.equal(cloneUrl({ repo: 'a/b', remoteUrl: null }), 'https://github.com/a/b.git');
  assert.equal(cloneUrl({ repo: 'a/b', remoteUrl: '/tmp/o.git' }), '/tmp/o.git');
});
test('the factory target protects its own confinement', async () => {
  const { protectedPathViolations } = await import('../lib/brakes.mjs');
  const cfg = await loadSettings('factory-target', { factoryRoot: root(), targetsDir: join(import.meta.dirname, 'fixtures') });
  assert.equal(cfg.baseBranch, 'main');
  const flagged = (path) => protectedPathViolations([{ status: 'M', path }], cfg).length === 1;
  for (const p of ['lib/agent.mjs', 'lib/brakes.mjs', 'lib/checks.mjs', 'lib/confine.mjs', 'lib/eligibility.mjs', 'prompts/_rules.md',
    'config.mjs', 'package.json', 'targets/x.mjs', 'smoke/containment.mjs', 'AGENTS.md', 'test/brakes.test.mjs']) assert.ok(flagged(p), p);
  assert.ok(!flagged('lib/loop.mjs'));
});
test("the web app's setup caches live in its run folder, not in ~/.npm", async () => {
  const cfg = await loadSettings('web-app-target', { factoryRoot: root(), targetsDir: join(import.meta.dirname, 'fixtures') });
  assert.deepEqual(cfg.setupWrite, ['{runDir}/npm-cache']);
  assert.equal(cfg.env.npm_config_cache, '{runDir}/npm-cache');
});
test('local.mjs holds your own settings: over the defaults, under the target', async () => {
  const r = root({ one: target({ maxParallel: 1 }) });
  writeFileSync(join(r, 'local.mjs'), "export default { owner: 'alex', ownerName: 'Alex', maxParallel: 3, pollSec: 60 };\n");
  const cfg = await loadSettings('one', { factoryRoot: r });
  assert.deepEqual([cfg.owner, cfg.ownerName, cfg.pollSec, cfg.maxParallel], ['alex', 'Alex', 60, 1]);
});
test('the missing-owner error points to Getting started in the README', async () =>
  assert.rejects(loadSettings('one', { factoryRoot: root({ one: target() }, null) }), /see "Getting started" in the README/));
test('without an owner in local.mjs or the target the factory does not start', async () => {
  await assert.rejects(loadSettings('one', { factoryRoot: root({ one: target() }, null) }), /owner is not set.*local\.mjs/);
  const cfg = await loadSettings('one', { factoryRoot: root({ one: target({ owner: 'sam' }) }, null) });
  assert.deepEqual([cfg.owner, cfg.ownerName], ['sam', config.ownerName]);
});

describe('local.web.json: the settings changed on the cockpit page', () => {
  const page = (r, fields) => writeFileSync(join(r, 'local.web.json'), typeof fields === 'string' ? fields : JSON.stringify(fields));
  test('it is the last layer: over local.mjs and the target', async () => {
    const r = root({ one: target({ pollSec: 120, maxParallel: 1 }) }, "export default { owner: 'alex', pollSec: 60 };\n");
    page(r, { pollSec: 30, turns: { implement: 99 } });
    const cfg = await loadSettings('one', { factoryRoot: r });
    assert.deepEqual([cfg.pollSec, cfg.maxParallel, cfg.turns], [30, 1, { implement: 99 }]);
  });
  test('without the file nothing changes', async () => {
    const { cfg, layers } = await readSettings('one', { factoryRoot: root({ one: target() }) });
    assert.equal(cfg.pollSec, config.pollSec);
    assert.deepEqual(layers.page, {});
  });
  test('readSettings also gives the settings without the page layer, and each layer', async () => {
    const r = root({ one: target({ pollSec: 120 }) });
    page(r, { pollSec: 30 });
    const { cfg, file, layers } = await readSettings('one', { factoryRoot: r });
    assert.deepEqual([cfg.pollSec, file.pollSec], [30, 120]);
    assert.equal(file.runDir, cfg.runDir);
    assert.deepEqual(layers.page, { pollSec: 30 });
    assert.equal(layers.target.pollSec, 120);
    assert.equal(layers.local.owner, 'alex');
    assert.equal(layers.config, config);
    assert.equal(layers.default, DEFAULTS);
  });
  test('a broken file is a plain error', async () => {
    const r = root({ one: target() });
    page(r, '{"pollSec": 3');
    await assert.rejects(loadSettings('one', { factoryRoot: r }), /^Error: local\.web\.json is not valid JSON: /);
  });
  test('a file that is not an object is refused', async () => {
    const r = root({ one: target() });
    page(r, '[1]');
    await assert.rejects(loadSettings('one', { factoryRoot: r }), /local\.web\.json is not valid JSON: it must hold one object/);
  });
  test('a key that is not editable is refused, naming the ones that are', async () => {
    for (const key of ['setup', 'owner', 'autoMerge', 'webHost']) {
      const r = root({ one: target() });
      page(r, { pollSec: 30, [key]: 'x' });
      await assert.rejects(loadSettings('one', { factoryRoot: r }), new RegExp(`^Error: local\\.web\\.json may only set: pollSec, maxParallel, maxParallelChecks, model,.*confidenceThreshold, privateSourceWays \\(not ${key}\\)$`), key);
    }
  });
  test('a value of the wrong type is refused, naming the file', async () => {
    const r = root({ one: target() });
    page(r, { pollSec: 'soon' });
    await assert.rejects(loadSettings('one', { factoryRoot: r }), /local\.web\.json: pollSec must be a number above 0/);
  });
  test('pageDir: the file is read from there, not from the factory folder', async () => {
    const r = root({ one: target({ pollSec: 120 }) });
    page(r, { pollSec: 300 });
    const own = tmp();
    assert.equal((await loadSettings('one', { factoryRoot: r, pageDir: own })).pollSec, 120);
    page(own, { pollSec: 30 });
    const { cfg, layers } = await readSettings('one', { factoryRoot: r, pageDir: own });
    assert.deepEqual([cfg.pollSec, layers.page], [30, { pollSec: 30 }]);
  });
  test('the startup checks see the page values', async () => {
    const r = root({ one: target() });
    page(r, { sessionIdleMin: 10 });
    await assert.rejects(loadSettings('one', { factoryRoot: r }), /sessionIdleMin \(10\) must be above commandMaxMin \(20\)/);
  });
  test('a sessionIdleMin too low on the page is refused naming local.web.json', async () => {
    const r = root({ one: target() });
    page(r, { sessionIdleMin: 10 });
    await assert.rejects(loadSettings('one', { factoryRoot: r }), /Raise sessionIdleMin in local\.web\.json$/);
  });
  test('a sessionIdleMin too low in the target file is refused naming the target file', async () => {
    const r = root({ one: target({ sessionIdleMin: 10 }) });
    await assert.rejects(loadSettings('one', { factoryRoot: r }), /Raise sessionIdleMin in targets\/one\.mjs$/);
  });
  test('a sessionIdleMin too low in local.mjs is refused naming local.mjs', async () => {
    const r = root({ one: target() }, "export default { owner: 'alex', sessionIdleMin: 10 };\n");
    await assert.rejects(loadSettings('one', { factoryRoot: r }), /Raise sessionIdleMin in local\.mjs$/);
  });
});

describe('EDITABLE', () => {
  test('holds the operating settings, each with when a change applies; only maxParallelChecks waits for a restart', () => {
    assert.deepEqual(Object.keys(EDITABLE), ['pollSec', 'maxParallel', 'maxParallelChecks', 'model', 'gateModel', 'simpleModel', 'turns',
      'sessionIdleMin', 'sessionTimeoutMin', 'checkTimeoutMin', 'maxBudgetUsd', 'confidenceThreshold', 'privateSourceWays']);
    assert.deepEqual(Object.fromEntries(Object.entries(EDITABLE).map(([k, e]) => [k, e.applies])), {
      pollSec: 'now', maxParallel: 'now', maxParallelChecks: 'restart', model: 'next session', gateModel: 'next session',
      simpleModel: 'next session', turns: 'next session', sessionIdleMin: 'now', sessionTimeoutMin: 'now', checkTimeoutMin: 'now',
      maxBudgetUsd: 'next session', confidenceThreshold: 'next session', privateSourceWays: 'next run',
    });
  });
  test('each check takes the shared default and refuses the wrong type', () => {
    for (const [key, { check }] of Object.entries(EDITABLE)) {
      assert.equal(check(Object.hasOwn(config, key) ? config[key] : DEFAULTS[key]), null, key);
      assert.equal(typeof check('x'.repeat(key.endsWith('odel') ? 0 : 1)), 'string', key);
      assert.equal(check({}) === null, key === 'turns' || key === 'privateSourceWays', key); // an empty map leaves every type at maxTurns, every source at its file's way
    }
  });
  test('the checks say what is allowed', () => {
    assert.equal(EDITABLE.maxParallel.check(1.5), 'maxParallel must be a whole number of at least 1');
    assert.equal(EDITABLE.confidenceThreshold.check(101), 'confidenceThreshold must be a whole number from 0 to 100');
    assert.equal(EDITABLE.maxBudgetUsd.check(null), null);
    assert.equal(EDITABLE.maxBudgetUsd.check(0), 'maxBudgetUsd must be null or a number above 0');
    assert.equal(EDITABLE.turns.check({ implement: 0 }), 'turns must map session types to whole numbers of at least 1');
    assert.equal(EDITABLE.turns.check([1]), 'turns must map session types to whole numbers of at least 1');
    assert.equal(EDITABLE.privateSourceWays.check({ 'https://github.com/o/a': 'token' }), null);
    assert.equal(EDITABLE.privateSourceWays.check({ 'https://github.com/o/a': 'ftp' }), 'privateSourceWays must map private source URLs to a way: mirror or token');
    assert.equal(EDITABLE.privateSourceWays.check(['mirror']), 'privateSourceWays must map private source URLs to a way: mirror or token');
    assert.equal(EDITABLE.model.check(' '), 'model must be a model name');
  });
});

describe('sourcesOf', () => {
  test('each key comes from the last layer that sets it', () => {
    const layers = { default: { webPort: null, maxParallelChecks: 1 }, config: { pollSec: 300, maxParallel: 2, model: 'opus', turns: {} },
      local: { maxParallel: 3, model: 'sonnet' }, target: { model: 'haiku', repo: 'a/b' }, page: { turns: { gate: 1 } } };
    assert.deepEqual(sourcesOf(layers), { webPort: 'default', maxParallelChecks: 'default', pollSec: 'config', maxParallel: 'local',
      model: 'target', turns: 'page', repo: 'target' });
  });
  test('a key a layer sets to undefined still counts as set there', () => {
    assert.deepEqual(sourcesOf({ default: {}, config: { a: 1 }, local: {}, target: { a: undefined }, page: {} }), { a: 'target' });
  });
});

describe('checkSettings', () => {
  const ok = { maxParallelChecks: 1, sessionIdleMin: 25, commandMaxMin: 20, target: 'one' };
  test('takes good settings', () => assert.doesNotThrow(() => checkSettings(ok)));
  test('gives the same messages loadSettings gave', () => {
    assert.throws(() => checkSettings({ ...ok, maxParallelChecks: 0 }), /^Error: maxParallelChecks must be a whole number of at least 1, not 0$/);
    assert.throws(() => checkSettings({ ...ok, maxParallelChecks: undefined }), /maxParallelChecks must be a whole number of at least 1, not undefined/);
    assert.throws(() => checkSettings({ ...ok, sessionIdleMin: 20 }),
      /^Error: sessionIdleMin \(20\) must be above commandMaxMin \(20\): a command that runs prints no new step, so the session would be stopped as stuck\. Raise sessionIdleMin in targets\/one\.mjs$/);
  });
  test('names the file sessionIdleMin came from', () => {
    const files = { page: 'local.web.json', local: 'local.mjs', config: 'config.mjs', target: 'targets/one.mjs' };
    for (const [source, file] of Object.entries(files)) {
      assert.throws(() => checkSettings({ ...ok, sessionIdleMin: 20 }, { sessionIdleMin: /** @type {any} */ (source) }),
        new RegExp(`Raise sessionIdleMin in ${file.replaceAll('.', '\\.')}$`), source);
    }
  });
});

test('skillsDir is set only when <factory>/skills exists', async () => {
  const r = root({ one: target() });
  assert.equal((await loadSettings('one', { factoryRoot: r })).skillsDir, undefined);
  mkdirSync(join(r, 'skills'));
  assert.equal((await loadSettings('one', { factoryRoot: r })).skillsDir, join(r, 'skills'));
});

test('parseFactoryArgs: target and --local in either order', () => {
  assert.deepEqual(parseFactoryArgs(['demo', '--local']), { target: 'demo', local: true });
  assert.deepEqual(parseFactoryArgs(['--local', 'demo']), { target: 'demo', local: true });
  assert.deepEqual(parseFactoryArgs(['--local']), { target: undefined, local: true });
  assert.deepEqual(parseFactoryArgs([]), { target: undefined, local: false });
});
test('parseFactoryArgs refuses two targets', () => {
  assert.throws(() => parseFactoryArgs(['one', 'two']), { message: 'one target at a time' });
});
test('parseFactoryArgs refuses an unknown option', () => {
  assert.throws(() => parseFactoryArgs(['demo', '--locl']), /locl/);
});
test('--local lays the local block over the target, with the server in env', async () => {
  const r = root({ one: target({ model: 'opus', maxParallel: 3, env: { npm_config_cache: 'x' } }) });
  writeFileSync(join(r, 'local.mjs'), "export default { owner: 'alex', maxBudgetUsd: 5, local: { baseUrl: 'http://localhost:11434', model: 'qwen', maxParallel: 1 } };\n");
  const cfg = await loadSettings('one', { factoryRoot: r, local: true });
  assert.deepEqual([cfg.model, cfg.gateModel, cfg.simpleModel, cfg.maxParallel, cfg.maxBudgetUsd], ['qwen', 'qwen', 'qwen', 1, null]);
  assert.deepEqual(cfg.env, { npm_config_cache: 'x', ANTHROPIC_BASE_URL: 'http://localhost:11434', ANTHROPIC_AUTH_TOKEN: 'local',
    ANTHROPIC_DEFAULT_HAIKU_MODEL: 'qwen', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' });
});
test('--local keeps gateModel and simpleModel the block names', async () => {
  const r = root({ one: target({ local: { baseUrl: 'http://h', model: 'big', gateModel: 'small', simpleModel: 'mid' } }) });
  const cfg = await loadSettings('one', { factoryRoot: r, local: true });
  assert.deepEqual([cfg.model, cfg.gateModel, cfg.simpleModel], ['big', 'small', 'mid']);
});
test('--local without a usable local block stops', async () => {
  for (const local of [undefined, { model: 'qwen' }, { baseUrl: 'http://h' }]) {
    const r = root({ one: target(local ? { local } : {}) });
    await assert.rejects(loadSettings('one', { factoryRoot: r, local: true }), /--local needs a local block with baseUrl and model in local\.mjs/);
  }
});
test('a local block without --local changes nothing', async () => {
  const r = root({ one: target({ local: { baseUrl: 'http://h', model: 'qwen' } }) });
  const cfg = await loadSettings('one', { factoryRoot: r });
  assert.deepEqual([cfg.model, cfg.maxBudgetUsd, cfg.env], [config.model, config.maxBudgetUsd, config.env]);
});
test('npm run start:local passes --local itself: npm drops a bare --local from npm start', () => {
  const pkg = JSON.parse(readFileSync(join(import.meta.dirname, '..', 'package.json'), 'utf8'));
  assert.equal(pkg.scripts['start:local'], 'node factory.mjs --local');
});
test("--local: the block's own env wins, for a server that needs a real key", async () => {
  const r = root({ one: target({ local: { baseUrl: 'http://h', model: 'qwen', env: { ANTHROPIC_AUTH_TOKEN: 'sk-proxy' } } }) });
  const cfg = await loadSettings('one', { factoryRoot: r, local: true });
  assert.equal(cfg.env.ANTHROPIC_AUTH_TOKEN, 'sk-proxy');
  assert.equal(cfg.env.ANTHROPIC_BASE_URL, 'http://h');
});
test('--local marks the settings as a local run; without it they are not', async () => {
  const r = root({ one: target({ local: { baseUrl: 'http://h', model: 'qwen' } }) });
  assert.equal((await loadSettings('one', { factoryRoot: r, local: true })).localRun, true);
  assert.equal((await loadSettings('one', { factoryRoot: r })).localRun, undefined);
});

test("--local: the local block's model and no budget win over local.web.json", async () => {
  const r = root({ one: target({ local: { baseUrl: 'http://h', model: 'qwen' } }) });
  writeFileSync(join(r, 'local.web.json'), JSON.stringify({ model: 'opus', gateModel: 'opus', simpleModel: 'haiku', maxBudgetUsd: 5 }));
  const cfg = await loadSettings('one', { factoryRoot: r, local: true });
  assert.deepEqual([cfg.model, cfg.gateModel, cfg.simpleModel, cfg.maxBudgetUsd], ['qwen', 'qwen', 'qwen', null]);
});
test("--local: the page's other settings still apply", async () => {
  const r = root({ one: target({ pollSec: 120, local: { baseUrl: 'http://h', model: 'qwen' } }) });
  writeFileSync(join(r, 'local.web.json'), JSON.stringify({ pollSec: 30, maxParallel: 4, model: 'opus' }));
  const cfg = await loadSettings('one', { factoryRoot: r, local: true });
  assert.deepEqual([cfg.pollSec, cfg.maxParallel], [30, 4]);
});
test('without --local the page still sets the model and budget', async () => {
  const r = root({ one: target({ local: { baseUrl: 'http://h', model: 'qwen' } }) });
  writeFileSync(join(r, 'local.web.json'), JSON.stringify({ model: 'opus', maxBudgetUsd: 5 }));
  const cfg = await loadSettings('one', { factoryRoot: r });
  assert.deepEqual([cfg.model, cfg.maxBudgetUsd], ['opus', 5]);
});

test('targetNames lists targets/*.mjs by name, in name order', () => {
  const dir = join(tempDir('factory-names-'), 'targets');
  mkdirSync(dir);
  for (const f of ['two.mjs', 'one.mjs', 'notes.txt']) writeFileSync(join(dir, f), '');
  assert.deepEqual(targetNames(dir), ['one', 'two']);
});
test('targetNames of a missing folder is empty', () => {
  assert.deepEqual(targetNames(join(tempDir('factory-names-'), 'targets')), []);
});
test('repoOfRemote reads owner/name from the usual GitHub remotes', () => {
  for (const url of ['https://github.com/me/Repo.git', 'https://github.com/me/Repo', 'git@github.com:me/Repo.git', 'ssh://git@github.com/me/Repo.git'])
    assert.equal(repoOfRemote(url), 'me/Repo', url);
});
test('repoOfRemote of anything else is null', () => {
  for (const url of ['/tmp/x', '', 'https://gitlab.com/me/repo.git']) assert.equal(repoOfRemote(url), null, url);
});

describe('forEachTarget', () => {
  const two = () => root({ one: target({ repo: 'me/one' }), two: target({ repo: 'me/two' }) });
  const remote = (url) => async () => url;
  const repoOf = async (cfg) => ({ target: cfg.target, repo: cfg.repo });
  test('no argument: every target, in name order', async () => {
    const { ok, report } = await forEachTarget([], { factoryRoot: two(), remote: remote('') }, repoOf);
    assert.equal(ok, true);
    assert.deepEqual(report, [{ target: 'one', repo: 'me/one' }, { target: 'two', repo: 'me/two' }]);
  });
  test('a name: only that target', async () => {
    const { report } = await forEachTarget(['two'], { factoryRoot: two(), remote: remote('') }, repoOf);
    assert.deepEqual(report, [{ target: 'two', repo: 'me/two' }]);
  });
  test('an unknown name is refused', async () => {
    await assert.rejects(forEachTarget(['three'], { factoryRoot: two(), remote: remote('') }, repoOf), /unknown target "three"/);
  });
  test('--current: the target of the remote, whatever its case', async () => {
    const { report } = await forEachTarget(['--current'], { factoryRoot: two(), remote: remote('git@github.com:Me/Two.git') }, repoOf);
    assert.deepEqual(report, [{ target: 'two', repo: 'me/two' }]);
  });
  test('--current outside a target says so', async () => {
    await assert.rejects(forEachTarget(['--current'], { factoryRoot: two(), remote: remote('') }, repoOf),
      /this folder is not a target: \(no origin remote\)/);
  });
  test('the remote is asked only for --current', async () => {
    let asked = false;
    await forEachTarget([], { factoryRoot: two(), remote: async () => { asked = true; return ''; } }, repoOf);
    assert.equal(asked, false);
  });
  test('a target whose report fails is recorded with its error; the others still report', async () => {
    const failOne = async (cfg) => { if (cfg.target === 'one') throw new Error('gh cannot reach the repo'); return repoOf(cfg); };
    const { ok, report } = await forEachTarget([], { factoryRoot: two(), remote: remote('') }, failOne);
    assert.equal(ok, false);
    assert.deepEqual(report, [{ target: 'one', error: 'gh cannot reach the repo' }, { target: 'two', repo: 'me/two' }]);
  });
  test('a target file that cannot be loaded is that target\'s error; the others still report', async () => {
    const r = root({ broken: 'export default { repo: "x/y" };\n', one: target({ repo: 'me/one' }) });
    const { ok, report } = await forEachTarget([], { factoryRoot: r, remote: remote('') }, repoOf);
    assert.equal(ok, false);
    assert.deepEqual(report, [{ target: 'broken', error: 'target broken: repo and baseBranch are required' }, { target: 'one', repo: 'me/one' }]);
  });
  test('a named target file that cannot be loaded is that target\'s error', async () => {
    const r = root({ broken: 'export default { repo: "x/y" };\n' });
    const { ok, report } = await forEachTarget(['broken'], { factoryRoot: r, remote: remote('') }, repoOf);
    assert.equal(ok, false);
    assert.deepEqual(report, [{ target: 'broken', error: 'target broken: repo and baseBranch are required' }]);
  });
  test('--current finds its target past one that cannot be loaded', async () => {
    const r = root({ broken: 'export default { repo: "x/y" };\n', two: target({ repo: 'me/two' }) });
    const { ok, report } = await forEachTarget(['--current'], { factoryRoot: r, remote: remote('https://github.com/me/two.git') }, repoOf);
    assert.equal(ok, true);
    assert.deepEqual(report, [{ target: 'two', repo: 'me/two' }]);
  });
});

test("webToken is 'memory' by default; 'file' needs a fixed webPort; anything else is refused", async () => {
  assert.equal((await loadSettings('one', { factoryRoot: root({ one: target() }) })).webToken, 'memory');
  assert.equal((await loadSettings('one', { factoryRoot: root({ one: target({ webToken: 'file' }) }) })).webToken, 'file');
  for (const webPort of [0, null]) {
    await assert.rejects(loadSettings('one', { factoryRoot: root({ one: target({ webToken: 'file', webPort }) }) }),
      new RegExp(`webToken 'file' keeps the token per port, so it needs a fixed webPort, not ${webPort}`));
  }
  await assert.rejects(loadSettings('one', { factoryRoot: root({ one: target({ webToken: 'disk' }) }) }), /webToken must be 'memory' or 'file', not "disk"/);
});
