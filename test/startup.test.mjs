import { test } from 'node:test';
import assert from 'node:assert/strict';
import { driftWarnings, firewallLine, pollText, portTakenWarning, setupNetworkWarning, setupTokenWarning, staleBuildWarning } from '../lib/startup.mjs';

const cfg = { target: 'demo', baseBranch: 'main', testDirs: ['test/', 'spec/'], protectedFiles: ['package.json', 'Makefile'], protectedDirs: ['gradle/'] };

test('driftWarnings names each configured path missing on the base branch', () => {
  const on = new Set(['test/', 'package.json']);
  assert.deepEqual(driftWarnings(cfg, (p) => on.has(p)), [
    '`spec/` is in targets/demo.mjs but not on main — update the target file',
    '`Makefile` is in targets/demo.mjs but not on main — update the target file',
    '`gradle/` is in targets/demo.mjs but not on main — update the target file',
  ]);
});
test('driftWarnings never warns about the built-in protected paths', () => {
  assert.deepEqual(driftWarnings({ target: 'demo', baseBranch: 'main' }, () => false), []);
});

test('whole minutes are shown in minutes', () => {
  assert.equal(pollText(300), '5 min');
  assert.equal(pollText(60), '1 min');
  assert.equal(pollText(3600), '60 min');
});

test('under a minute is shown in seconds', () => {
  assert.equal(pollText(30), '30s');
  assert.equal(pollText(1), '1s');
});

test('minutes and seconds are written like the session lines', () => {
  assert.equal(pollText(90), '1m 30s');
});
test('setupNetworkWarning warns when setup runs with the full network', () => {
  assert.equal(setupNetworkWarning({ target: 'demo', setup: [['npm', ['ci']]], setupHosts: null }),
    'setup runs with the full network: set `setupHosts` in targets/demo.mjs to the hosts it needs (ADR 0008)');
  assert.match(setupNetworkWarning({ target: 'demo', setup: [['npm', ['ci']]] }), /full network/);
});
test('setupNetworkWarning says nothing with setupHosts or without setup', () => {
  assert.equal(setupNetworkWarning({ target: 'demo', setup: [['npm', ['ci']]], setupHosts: ['registry.npmjs.org'] }), null);
  assert.equal(setupNetworkWarning({ target: 'demo', setup: [['npm', ['ci']]], setupHosts: [] }), null);
  assert.equal(setupNetworkWarning({ target: 'demo', setup: [], setupHosts: null }), null);
  assert.equal(setupNetworkWarning({ target: 'demo' }), null);
});
test('staleBuildWarning warns when the cockpit page build is older than its newest source file', () => {
  assert.equal(staleBuildWarning(1000, 2000), 'the cockpit page is older than web/src: run npm --prefix web run build');
});
test('staleBuildWarning says nothing when the build is newer than its sources', () => {
  assert.equal(staleBuildWarning(2000, 1000), null);
  assert.equal(staleBuildWarning(2000, 2000), null);
});
test('staleBuildWarning says nothing when dist/index.html is missing: the page says to build it', () => {
  assert.equal(staleBuildWarning(null, 2000), null);
});
test('firewallLine names the address\'s /24 and the real port in a ufw command', () => {
  const line = firewallLine('192.168.178.104', 4712);
  assert.match(line, /192\.168\.178\.0\/24/);
  assert.match(line, /port 4712/);
  assert.equal(line, 'firewall: let the phone in with  sudo ufw allow from 192.168.178.0/24 to any port 4712 proto tcp');
});
test('portTakenWarning without webHost says only that the page runs on a free port', () => {
  assert.equal(portTakenWarning({ target: 'demo', webPort: 4711, webHost: null }), 'cockpit port 4711 is in use: it runs on a free port instead');
});
test('portTakenWarning with webHost says the home network link changes and to give the target its own webPort', () => {
  const w = portTakenWarning({ target: 'demo', webPort: 4711, webHost: 'lan' });
  assert.match(w, /^cockpit port 4711 is in use: it runs on a free port instead/);
  assert.match(w, /home network link changes on every start/);
  assert.match(w, /own `webPort`/);
  assert.match(w, /targets\/demo\.mjs or local\.mjs/);
});

test('setupTokenWarning names every token source, and is null without one (ADR 0013)', () => {
  assert.equal(setupTokenWarning({ privateSources: [{ url: 'https://github.com/o/a', via: 'token' }, { url: 'https://github.com/o/m', via: 'mirror' }, { url: 'https://github.com/o/b', via: 'token' }] }),
    "setup gets the token in setupTokenFile for https://github.com/o/a, https://github.com/o/b: setup's code, which nobody has read, can read it and send it to the hosts it may reach (ADR 0013)");
  assert.equal(setupTokenWarning({ privateSources: [{ url: 'https://github.com/o/m', via: 'mirror' }] }), null);
  assert.equal(setupTokenWarning({}), null);
});

test('portTakenWarning with several targets never says to set webPort in a target file, which would stop the factory', () => {
  const w = portTakenWarning({ target: 'demo', webPort: 4711, webHost: 'lan' }, { several: true });
  assert.match(w, /home network link changes on every start/);
  assert.match(w, /serve every target from one factory, or set another `webPort` in local\.mjs$/);
  assert.doesNotMatch(w, /targets\//);
});
