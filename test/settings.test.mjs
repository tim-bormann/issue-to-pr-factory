import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from '../config.mjs';
import { loadSettings, readSettings, checkSettings, sourcesOf, EDITABLE, DEFAULTS, cloneUrl, parseFactoryArgs, readTargets, readOthers, targetNames, repoOfRemote, forEachTarget } from '../lib/settings.mjs';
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
  await assert.rejects(loadSettings(undefined, { factoryRoot: r }), { message: 'more than one target, name one: one, two' });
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
test('a target whose file name has a space or a colon loads, as before', async () => {
  // Windows allows no colon in a file name: there `my:app.mjs` would be a stream of the file `my`.
  for (const name of process.platform === 'win32' ? ['my app'] : ['my app', 'my:app']) {
    assert.equal((await loadSettings(undefined, { factoryRoot: root({ [name]: target() }) })).target, name);
    const file = join(tmp(), `${name}.mjs`);
    writeFileSync(file, target());
    assert.equal((await loadSettings(file, { factoryRoot: root() })).target, name);
  }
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
test('without bot and approvers the owner is both, and gh needs no folder of its own', async () => {
  const cfg = await loadSettings('one', { factoryRoot: root({ one: target() }) });
  assert.deepEqual([cfg.bot, cfg.approvers, cfg.botGhDir], ['alex', ['alex'], null]);
});
test("a bot set in local.mjs posts through gh's factory folder; approvers are kept as given", async () => {
  const local = "export default { owner: 'alex', bot: 'alex-factory', approvers: ['alex', 'tim'] };\n";
  const cfg = await loadSettings('one', { factoryRoot: root({ one: target() }, local) });
  assert.deepEqual([cfg.bot, cfg.approvers], ['alex-factory', ['alex', 'tim']]);
  assert.ok(String(cfg.botGhDir).endsWith(join('.config', 'gh', 'factory')), String(cfg.botGhDir));
});
test("a bot with an SSH remoteUrl stops the factory: git would push with the person's SSH key, not as the bot", async () => {
  for (const remoteUrl of ['git@github.com:a/b.git', 'ssh://git@github.com/a/b.git', 'http://github.com/a/b.git']) {
    const local = `export default { owner: 'alex', bot: 'alex-factory', remoteUrl: ${JSON.stringify(remoteUrl)} };\n`;
    await assert.rejects(loadSettings('one', { factoryRoot: root({ one: target() }, local) }), /remoteUrl must be an https URL when bot is set.*credential helper/);
  }
});
test('a bot with an https or a local remoteUrl starts; without a bot an SSH remoteUrl is fine', async () => {
  const withBot = (remoteUrl) => `export default { owner: 'alex', bot: 'alex-factory', remoteUrl: ${JSON.stringify(remoteUrl)} };\n`;
  // join(tmp(), …): this system's own absolute path, C:\… on Windows (the behaviour tests' origin is one).
  for (const remoteUrl of ['https://github.com/a/b.git', join(tmp(), 'origin.git'), 'file:///tmp/origin.git']) {
    assert.equal((await loadSettings('one', { factoryRoot: root({ one: target() }, withBot(remoteUrl)) })).remoteUrl, remoteUrl);
  }
  const local = "export default { owner: 'alex', remoteUrl: 'git@github.com:a/b.git' };\n";
  assert.equal((await loadSettings('one', { factoryRoot: root({ one: target() }, local) })).remoteUrl, 'git@github.com:a/b.git');
});
test('bot and approvers of the wrong type stop the factory and say what to set', async () => {
  await assert.rejects(loadSettings('one', { factoryRoot: root({ one: target() }, "export default { owner: 'alex', bot: 7 };\n") }), /bot must be null or a GitHub login/);
  await assert.rejects(loadSettings('one', { factoryRoot: root({ one: target() }, "export default { owner: 'alex', approvers: 'tim' };\n") }), /approvers must be null or a list of GitHub logins/);
  await assert.rejects(loadSettings('one', { factoryRoot: root({ one: target() }, "export default { owner: 'alex', approvers: [] };\n") }), /approvers must be null or a list of GitHub logins/);
});

describe("the targets part of local.mjs: each target's own settings", () => {
  const withParts = (parts, rest = '') => `export default { owner: 'alex',${rest} targets: ${JSON.stringify(parts)} };\n`;
  test("the target's part goes over the target file and under local.web.json", async () => {
    const r = root({ one: target({ autoMerge: false, maxBudgetUsd: 3, model: 'haiku' }) }, withParts({ one: { autoMerge: true, maxBudgetUsd: 5, model: 'sonnet' } }));
    writeFileSync(join(r, 'local.web.json'), JSON.stringify({ model: 'opus' }));
    const { cfg, file, layers } = await readSettings('one', { factoryRoot: r });
    assert.deepEqual([cfg.autoMerge, cfg.maxBudgetUsd, cfg.model, file.model], [true, 5, 'opus', 'sonnet']);
    assert.deepEqual(layers.localTarget, { autoMerge: true, maxBudgetUsd: 5, model: 'sonnet' });
  });
  test("another target's part does not apply", async () => {
    const r = root({ one: target({ autoMerge: false }), two: target() }, withParts({ two: { autoMerge: true } }));
    assert.equal((await loadSettings('one', { factoryRoot: r })).autoMerge, false);
  });
  test('targets itself is not in cfg nor in the local layer', async () => {
    const r = root({ one: target() }, withParts({ one: { autoMerge: true } }));
    const { cfg, file, layers } = await readSettings('one', { factoryRoot: r });
    assert.equal(Object.hasOwn(cfg, 'targets'), false);
    assert.equal(Object.hasOwn(file, 'targets'), false);
    assert.equal(Object.hasOwn(layers.local, 'targets'), false);
  });
  test('targets in a target file, a target\'s part or the local block does not stop the factory and is not in cfg', async () => {
    const inFile = root({ one: target({ targets: { one: { autoMerge: true } } }) });
    assert.equal(Object.hasOwn(await loadSettings('one', { factoryRoot: inFile }), 'targets'), false);
    const inPart = root({ one: target() }, withParts({ one: { targets: { z: 1 } } }));
    assert.equal(Object.hasOwn(await loadSettings('one', { factoryRoot: inPart }), 'targets'), false);
    const inLocalBlock = root({ one: target() }, "export default { owner: 'alex', local: { baseUrl: 'http://h', model: 'qwen', targets: {} } };\n");
    assert.equal(Object.hasOwn(await loadSettings('one', { factoryRoot: inLocalBlock, local: true }), 'targets'), false);
  });
  test('targets null is read as no parts', async () => {
    const r = root({ one: target() }, withParts(null));
    assert.equal((await loadSettings('one', { factoryRoot: r })).target, 'one');
  });
  test('targets that is not an object stops the factory, naming the file and the key', async () => {
    for (const parts of ['one', ['one'], 5]) {
      const r = root({ one: target() }, withParts(parts));
      await assert.rejects(loadSettings('one', { factoryRoot: r }), /^Error: local\.mjs: targets must be an object$/, JSON.stringify(parts));
    }
  });
  test("a target's part that is not an object stops the factory, naming the target", async () => {
    for (const part of ['abc', true, 5, ['x']]) {
      const r = root({ one: target(), two: target() }, withParts({ two: part }));
      await assert.rejects(loadSettings('one', { factoryRoot: r }), /^Error: local\.mjs: targets\.two must be an object$/, JSON.stringify(part));
    }
    for (const part of [null]) {
      const r = root({ one: target() }, withParts({ one: part }));
      assert.equal((await loadSettings('one', { factoryRoot: r })).target, 'one');
    }
  });
  test('paused is read from the part and kept on cfg', async () => {
    const r = root({ one: target(), two: target() }, withParts({ one: { paused: true } }));
    assert.equal((await loadSettings('one', { factoryRoot: r })).paused, true);
    assert.equal((await loadSettings('two', { factoryRoot: r })).paused, undefined);
  });
  test('a name with no file in targets/ stops the factory', async () => {
    const r = root({ one: target() }, withParts({ one: {}, typo: { heldOutDir: '/x' } }));
    await assert.rejects(loadSettings('one', { factoryRoot: r }), /^Error: local\.mjs: targets\.typo has no targets\/typo\.mjs$/);
  });
  test('a sessionIdleMin too low in the part is refused naming local.mjs', async () => {
    const r = root({ one: target() }, withParts({ one: { sessionIdleMin: 10 } }));
    await assert.rejects(loadSettings('one', { factoryRoot: r }), /Raise sessionIdleMin in local\.mjs$/);
  });
  test('no warnings for settings in their own places', async () => {
    const r = root({ one: target({ autoMerge: true }) }, withParts({ one: { model: 'haiku' } }, " pollSec: 60, webPort: null,"));
    const { warnings, factoryWarnings } = await readSettings('one', { factoryRoot: r });
    assert.deepEqual([warnings, factoryWarnings], [[], []]);
  });
  const FACTORY_WIDE = { owner: 'sam', ownerName: 'Sam', bot: 'sam-bot', pollSec: 30, maxParallel: 4, maxParallelChecks: 2, webPort: 4800, webHost: '192.168.1.5', local: { baseUrl: 'http://x', model: 'm' } };
  test('each factory-wide key in a target file warns, naming the file and the key, and still applies', async () => {
    for (const [key, value] of Object.entries(FACTORY_WIDE)) {
      const r = root({ one: target({ [key]: value }) });
      const { cfg, warnings } = await readSettings('one', { factoryRoot: r });
      assert.deepEqual(warnings, [`targets/one.mjs sets ${key}, which is the factory's for every target: set it in local.mjs`], key);
      assert.deepEqual(cfg[key], value, key);
    }
  });
  test("each factory-wide key in a target's part of local.mjs warns, naming the part and the key, and still applies", async () => {
    for (const [key, value] of Object.entries(FACTORY_WIDE)) {
      const r = root({ one: target() }, withParts({ one: { [key]: value } }));
      const { cfg, warnings } = await readSettings('one', { factoryRoot: r });
      assert.deepEqual(warnings, [`local.mjs targets.one sets ${key}, which is the factory's for every target: set it in local.mjs, outside targets`], key);
      assert.deepEqual(cfg[key], value, key);
    }
  });
  test('a local.mjs that reads process.argv warns to move per-target settings into targets', async () => {
    const r = root({ one: target() }, "export default { owner: 'alex', ...(process.argv.includes('one') ? { autoMerge: true } : {}) };\n");
    const { warnings, factoryWarnings } = await readSettings('one', { factoryRoot: r });
    assert.deepEqual(warnings, []); // not about one target
    assert.deepEqual(factoryWarnings, ["local.mjs reads process.argv: move each target's settings into its part of targets in local.mjs (targets: { '<target>': { … } }), as one factory will serve every target"]);
  });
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
  test("the target's part of local.mjs goes over the target file and under the page", () => {
    const layers = { default: {}, config: {}, local: { a: 1 }, target: { a: 2, b: 2, c: 2 }, localTarget: { b: 3, c: 3 }, page: { c: 4 } };
    assert.deepEqual(sourcesOf(layers), { a: 'target', b: 'localTarget', c: 'page' });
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
  assert.deepEqual(parseFactoryArgs(['demo', '--local']), { targets: ['demo'], local: true });
  assert.deepEqual(parseFactoryArgs(['--local', 'demo']), { targets: ['demo'], local: true });
  assert.deepEqual(parseFactoryArgs(['--local']), { targets: [], local: true });
  assert.deepEqual(parseFactoryArgs([]), { targets: [], local: false });
});
test('parseFactoryArgs takes several targets, in the order given', () => {
  assert.deepEqual(parseFactoryArgs(['two', 'one']), { targets: ['two', 'one'], local: false });
  assert.deepEqual(parseFactoryArgs(['two', '--local', 'one']), { targets: ['two', 'one'], local: true });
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
  test("each target gets its own part of local.mjs (the scripts stops, ready and stats go through here)", async () => {
    const local = "export default { owner: 'alex', targets: { two: { autoMerge: true } } };\n";
    const r = root({ one: target({ repo: 'me/one' }), two: target({ repo: 'me/two' }) }, local);
    const { report } = await forEachTarget([], { factoryRoot: r, remote: remote('') }, async (cfg) => ({ target: cfg.target, autoMerge: cfg.autoMerge }));
    assert.deepEqual(report, [{ target: 'one', autoMerge: config.autoMerge }, { target: 'two', autoMerge: true }]);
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

describe('readTargets: the targets one factory serves', () => {
  const parts = (p, more = '') => `export default { owner: 'alex',${more} targets: ${JSON.stringify(p)} };\n`;
  const served = (read) => read.targets.map((t) => t.cfg.target);

  test('no name serves every target, in name order', async () => {
    const read = await readTargets([], { factoryRoot: root({ two: target(), one: target() }) });
    assert.deepEqual([served(read), read.paused, read.failed], [['one', 'two'], [], []]);
  });
  test('no name leaves out the paused targets and names them, without loading their files', async () => {
    const r = root({ one: target(), two: 'export default {\n' }, parts({ two: { paused: true } }));
    const read = await readTargets([], { factoryRoot: r });
    assert.deepEqual([served(read), read.paused, read.failed], [['one'], ['two'], []]);
  });
  test('a named target is served, paused or not, in the order given; the other paused ones are still named', async () => {
    const r = root({ one: target(), two: target(), three: target() }, parts({ two: { paused: true }, three: { paused: true } }));
    const read = await readTargets(['two', 'one'], { factoryRoot: r });
    assert.deepEqual([served(read), read.paused], [['two', 'one'], ['three']]);
  });
  test('when every target is paused it says so', async () => {
    const r = root({ one: target(), two: target() }, parts({ one: { paused: true }, two: { paused: true } }));
    await assert.rejects(readTargets([], { factoryRoot: r }), { message: 'every target is paused: one, two. Name one to serve it: npm start -- one' });
  });
  test('no targets at all, or an unknown name, stops the factory', async () => {
    await assert.rejects(readTargets([], { factoryRoot: root() }), { message: 'no targets in targets/' });
    await assert.rejects(readTargets(['one', 'nope'], { factoryRoot: root({ one: target() }) }), /unknown target "nope"\. Available: one/);
  });
  test('a target named twice is served once; two files of one name are refused', async () => {
    const r = root({ one: target() });
    assert.deepEqual(served(await readTargets(['one', 'one', join(r, 'targets', 'one.mjs')], { factoryRoot: r })), ['one']);
    const other = join(tmp(), 'one.mjs');
    writeFileSync(other, target());
    await assert.rejects(readTargets(['one', other], { factoryRoot: r }), { message: 'two targets are named one: rename one of the files' });
  });
  test('targets given by path may each have a part in local.mjs', async () => {
    const dir = tmp(), files = ['x', 'y'].map((n) => join(dir, `${n}.mjs`));
    for (const f of files) writeFileSync(f, target());
    const read = await readTargets(files, { factoryRoot: root({}, parts({ x: { model: 'haiku' }, y: { model: 'opus' } })) });
    assert.deepEqual(read.targets.map((t) => t.cfg.model), ['haiku', 'opus']);
  });

  test('serving several, a factory-wide key in a target file or a part stops the factory, naming the file and the key', async () => {
    const inFile = root({ one: target({ pollSec: 30 }), two: target() });
    await assert.rejects(readTargets([], { factoryRoot: inFile }), { message: "targets/one.mjs sets pollSec, which is the factory's for every target: set it in local.mjs" });
    const inPart = root({ one: target(), two: target({ webPort: 1 }) }, parts({ one: { maxParallel: 4 } }));
    await assert.rejects(readTargets([], { factoryRoot: inPart }), { message: "local.mjs targets.one sets maxParallel, which is the factory's for every target: set it in local.mjs, outside targets; "
      + "targets/two.mjs sets webPort, which is the factory's for every target: set it in local.mjs" });
  });
  test('serving several, a factory-wide key with a wrong value stops it the same way', async () => {
    const r = root({ one: target({ maxParallelChecks: 0 }), two: target() });
    await assert.rejects(readTargets([], { factoryRoot: r }), /^Error: targets\/one\.mjs sets maxParallelChecks, /);
  });
  test('a factory-wide key of a target that is not served, or with one target served, stops nothing', async () => {
    const r = root({ one: target({ pollSec: 30 }), two: target() }, parts({ two: { paused: true } }));
    const read = await readTargets([], { factoryRoot: r });
    assert.equal(read.targets[0].cfg.pollSec, 30);
    assert.deepEqual(read.targets[0].warnings, ["targets/one.mjs sets pollSec, which is the factory's for every target: set it in local.mjs"]);
    assert.deepEqual(served(await readTargets(['two'], { factoryRoot: r })), ['two']);
  });

  test('a target whose settings are wrong is left out with its error; the others are served', async () => {
    const r = root({ one: "export default { repo: 'a/b' };\n", two: target(), three: 'export default {\n' });
    const read = await readTargets([], { factoryRoot: r });
    assert.deepEqual(served(read), ['two']);
    assert.deepEqual(read.failed.map((f) => f.target), ['one', 'three']);
    assert.equal(read.failed[0].error, 'target one: repo and baseBranch are required');
    assert.match(read.failed[1].error, /cannot load settings .*three\.mjs/);
  });
  test('when no target can be served it throws, with an error they share said once', async () => {
    const broken = "export default { repo: 'a/b' };\n";
    await assert.rejects(readTargets([], { factoryRoot: root({ one: broken }) }), { message: 'target one: repo and baseBranch are required' });
    await assert.rejects(readTargets([], { factoryRoot: root({ one: broken, two: broken }) }),
      { message: 'one: target one: repo and baseBranch are required; two: target two: repo and baseBranch are required' });
    await assert.rejects(readTargets([], { factoryRoot: root({ one: target(), two: target() }, 'export default {};\n') }), /^Error: owner is not set: /);
  });
  test('a broken local.mjs or local.web.json is the factory\'s error, not a target\'s', async () => {
    const r = root({ one: target(), two: target() }, parts({ typo: {} }));
    await assert.rejects(readTargets([], { factoryRoot: r }), { message: 'local.mjs: targets.typo has no targets/typo.mjs' });
    const page = root({ one: target(), two: target() });
    writeFileSync(join(page, 'local.web.json'), '{');
    await assert.rejects(readTargets([], { factoryRoot: page }), /^Error: local\.web\.json is not valid JSON/);
  });
  test('what the factory says about itself comes once', async () => {
    const r = root({ one: target(), two: target() }, "export default { owner: process.argv ? 'alex' : 'sam' };\n");
    assert.equal((await readTargets([], { factoryRoot: r })).factoryWarnings.length, 1);
  });
  test('--local serves them all on the local model', async () => {
    const r = root({ one: target({ model: 'opus' }), two: target() }, parts({}, " local: { baseUrl: 'http://h', model: 'qwen' },"));
    const read = await readTargets([], { factoryRoot: r, local: true });
    assert.deepEqual(read.targets.map((t) => [t.cfg.model, t.cfg.localRun]), [['qwen', true], ['qwen', true]]);
  });
  test("the page's way for a source no served target lists is the factory's warning, not a target's error (ADR 0013)", async () => {
    const A = 'https://github.com/me/lib-a', B = 'https://github.com/me/lib-b';
    const r = root({ one: target({ privateSources: [{ url: A, via: 'mirror' }] }), two: target({ privateSources: [{ url: B, via: 'mirror' }] }) },
      parts({ two: { paused: true } }));
    writeFileSync(join(r, 'local.web.json'), JSON.stringify({ privateSourceWays: { [A]: 'mirror', [B]: 'mirror' } }));
    const read = await readTargets([], { factoryRoot: r });
    assert.deepEqual([served(read), read.failed, read.factoryWarnings],
      [['one'], [], [`privateSourceWays: ${B} is in no target's privateSources this factory serves (local.web.json); no run takes it`]]);
    assert.deepEqual((await readTargets(['one', 'two'], { factoryRoot: r })).factoryWarnings, []);
  });
  test('serving several, webToken in a target file stops the factory: the cockpit is one for all', async () => {
    await assert.rejects(readTargets([], { factoryRoot: root({ one: target({ webToken: 'file' }), two: target() }) }),
      { message: "targets/one.mjs sets webToken, which is the factory's for every target: set it in local.mjs" });
  });
  test('settingsDir holds local.mjs and targets/; the run folders stay in the factory folder', async () => {
    const r = root({ one: target() }), factory = tmp();
    const { targets: [one] } = await readTargets([], { factoryRoot: factory, settingsDir: r });
    assert.deepEqual([one.cfg.owner, one.cfg.runDir], ['alex', join(factory, 'runs', 'one')]);
  });
});

describe('readOthers: the targets in targets/ the factory does not serve', () => {
  test('gives each its settings, whether it is paused, and the error of one that cannot be read', async () => {
    const local = "export default { owner: 'alex', targets: { three: { paused: true, autoMerge: true } } };\n";
    const r = root({ one: target(), two: target({ repo: 'me/two' }), three: target({ repo: 'me/three' }), broken: 'export default {\n' }, local);
    const others = await readOthers(['one'], { factoryRoot: r });
    assert.deepEqual(others.map((o) => [o.target, o.paused, o.settings?.cfg.repo ?? null]), [['broken', false, null], ['three', true, 'me/three'], ['two', false, 'me/two']]);
    assert.match(others[0].error ?? '', /cannot load settings .*broken\.mjs/);
    assert.deepEqual([others[1].error, others[1].settings?.cfg.autoMerge], [null, true]);
  });
  test('gives none when every target is served', async () => {
    assert.deepEqual(await readOthers(['one'], { factoryRoot: root({ one: target() }) }), []);
  });
});
