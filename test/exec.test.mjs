import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { run, commandFor, envFor, killGroup } from '../lib/exec.mjs';
import { tempDir } from './fakes/tmp.mjs';
import { pathWith } from './fakes/path.mjs';
import { WINDOWS } from './fakes/platform.mjs';

/** @type {(code: string) => [string, string[]]} */
const node = (code) => [process.execPath, ['-e', code]];

test('onLine gets each stdout line as it arrives, and stdout is still whole', async () => {
  const lines = [];
  const [cmd, args] = node("process.stdout.write('a\\nb'); setTimeout(() => process.stdout.write('c\\nd\\n'), 50)");
  const r = await run(cmd, args, { onLine: (l) => lines.push(l) });
  assert.deepEqual(lines, ['a', 'bc', 'd']);
  assert.equal(r.stdout, 'a\nbc\nd\n');
});

test('the last line without a line break still reaches onLine', async () => {
  const lines = [];
  const [cmd, args] = node("process.stdout.write('x\\ny')");
  await run(cmd, args, { onLine: (l) => lines.push(l) });
  assert.deepEqual(lines, ['x', 'y']);
});

test('an aborted signal kills the whole process group and says it was stopped, not timed out', async () => {
  const ac = new AbortController();
  // A child that starts a grandchild and prints its pid, then both wait.
  const [cmd, args] = node(`const c = require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
    console.log(c.pid); setTimeout(() => {}, 60000);`);
  let grandchild;
  const r = await run(cmd, args, { signal: ac.signal, onLine: (l) => { grandchild = Number(l); ac.abort(); } });
  assert.equal(r.stopped, true);
  assert.equal(r.timedOut, false);
  await new Promise((res) => setTimeout(res, 100));
  assert.throws(() => process.kill(grandchild, 0), /ESRCH/, 'the grandchild is gone too');
});

test('a signal aborted before the start stops the program at once', async () => {
  const ac = new AbortController();
  ac.abort();
  const [cmd, args] = node('setTimeout(() => {}, 60000)');
  const r = await run(cmd, args, { signal: ac.signal });
  assert.equal(r.stopped, true);
});

test('without a signal nothing is stopped', async () => {
  const [cmd, args] = node('');
  assert.equal((await run(cmd, args)).stopped, false);
});

// A child that starts a grandchild, prints its pid, then prints nothing more.
const quietAfterPid = node(`const c = require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
  console.log(c.pid); setTimeout(() => {}, 60000);`);

test('no stdout line for idleMs kills the whole process group and says it went idle', async () => {
  let grandchild;
  const r = await run(...quietAfterPid, { idleMs: 3000, onLine: (l) => { grandchild = Number(l); } });
  assert.equal(r.idle, true);
  assert.equal(r.timedOut, false);
  await new Promise((res) => setTimeout(res, 100));
  assert.throws(() => process.kill(grandchild, 0), /ESRCH/, 'the grandchild is gone too');
});

test('each stdout line starts the idle time again, so a program that keeps printing runs past it', async () => {
  const [cmd, args] = node("let n = 0; const t = setInterval(() => { console.log(n); if (++n === 8) clearInterval(t); }, 500)");
  const r = await run(cmd, args, { idleMs: 10_000, onLine: () => {} });
  assert.equal(r.idle, false);
  assert.equal(r.code, 0);
  assert.equal(r.stdout.split('\n').length, 9);
});

test('the total timeout still ends a program that keeps printing', async () => {
  const [cmd, args] = node("setInterval(() => console.log('x'), 50)");
  const r = await run(cmd, args, { idleMs: 10_000, timeoutMs: 4000, onLine: () => {} });
  assert.equal(r.timedOut, true);
  assert.equal(r.idle, false);
});

test('a multi-byte character split across two chunks arrives whole, also in onLine', async () => {
  const lines = [];
  // "é" is two bytes, "🏭" four: each is written half in one chunk, half in the next.
  const code = "const b = Buffer.from('é🏭\\n'); const w = (x) => new Promise((r) => process.stdout.write(x, r)); const e = (x) => new Promise((r) => process.stderr.write(x, r));"
    + " (async () => { await w(b.subarray(0, 1)); await e(b.subarray(0, 3)); await new Promise((r) => setTimeout(r, 50));"
    + " await w(b.subarray(1, 4)); await new Promise((r) => setTimeout(r, 50)); await w(b.subarray(4)); await e(b.subarray(3)); })()";
  const r = await run(...node(code), { onLine: (l) => lines.push(l) });
  assert.equal(r.stdout, 'é🏭\n');
  assert.equal(r.stderr, 'é🏭\n');
  assert.deepEqual(lines, ['é🏭']);
});

// How a program starts on Windows (ADR 0014). commandFor, envFor and killGroup take the platform, so this runs anywhere.
const refusal = (how) => ('refused' in how ? how.refused : `not refused: ${how.file}`);
const script = (dir, name, text) => { writeFileSync(join(dir, name), text); chmodSync(join(dir, name), 0o755); return join(dir, name); };

test('on Windows a name is looked up in PATH with PATHEXT, folder by folder, and an .exe or .com runs directly', () => {
  const a = tempDir('bin-a-'), b = tempDir('bin-b-');
  writeFileSync(join(b, 'tool.exe'), ''); writeFileSync(join(a, 'other.com'), '');
  const env = { Path: [a, b].join(delimiter), PATHEXT: '.COM;.EXE;.CMD' };
  assert.deepEqual(commandFor('tool', ['x'], env, undefined, 'win32'), { file: join(b, 'tool.exe'), args: ['x'] });
  assert.deepEqual(commandFor('other', [], env, undefined, 'win32'), { file: join(a, 'other.com'), args: [] });
  writeFileSync(join(a, 'tool.exe'), '');
  assert.deepEqual(commandFor('tool', [], env, undefined, 'win32'), { file: join(a, 'tool.exe'), args: [] }, 'the first folder wins');
  assert.deepEqual(commandFor('tool', [], { PATH: b }, undefined, 'win32'), { file: join(b, 'tool.exe'), args: [] }, 'PATHEXT has a default');
});

test('on Windows a script whose first line is a node shebang runs under this node', () => {
  const a = tempDir('bin-');
  const fake = script(a, 'fake', '#!/usr/bin/env node\nconsole.log(1);\n');
  const cli = script(a, 'cli.mjs', '#!/usr/bin/node\r\nconsole.log(1);\r\n');
  const env = { PATH: a, PATHEXT: '.EXE' };
  assert.deepEqual(commandFor('fake', ['x'], env, undefined, 'win32'), { file: process.execPath, args: [fake, 'x'] });
  assert.deepEqual(commandFor('cli.mjs', [], env, undefined, 'win32'), { file: process.execPath, args: [cli] });
  assert.deepEqual(commandFor(fake, [], {}, undefined, 'win32'), { file: process.execPath, args: [fake] }, 'an absolute path, as given');
  assert.deepEqual(commandFor('./fake', [], {}, a, 'win32'), { file: process.execPath, args: [fake] }, 'a relative path, from cwd');
});

test('on Windows a batch file, or a script without a node shebang, is refused with the reason', () => {
  const a = tempDir('bin-');
  script(a, 'npm.cmd', '@echo off\n');
  script(a, 'shell', '#!/bin/sh\necho 1\n');
  script(a, 'flags', '#!/usr/bin/env -S node --no-warnings\n');
  const env = { PATH: a, PATHEXT: '.EXE;.CMD' };
  assert.match(refusal(commandFor('npm', [], env, undefined, 'win32')), /npm\.cmd is a batch file; .*cmd\.exe.*CVE-2024-27980/);
  assert.match(refusal(commandFor('shell', [], env, undefined, 'win32')), /shell is not a program Windows can start/);
  assert.match(refusal(commandFor('flags', [], env, undefined, 'win32')), /flags is not a program Windows can start/);
});

test('a name found nowhere is spawned as given, and elsewhere than Windows every name is', () => {
  const a = tempDir('bin-');
  script(a, 'fake', '#!/usr/bin/env node\n');
  assert.deepEqual(commandFor('missing', ['x'], { PATH: a }, undefined, 'win32'), { file: 'missing', args: ['x'] });
  assert.deepEqual(commandFor('missing', [], {}, undefined, 'win32'), { file: 'missing', args: [] });
  assert.deepEqual(commandFor('fake', ['x'], { PATH: a }, a, 'linux'), { file: 'fake', args: ['x'] });
});

test('on Windows the environment keeps one of each name, the value set last winning; elsewhere it is left alone', () => {
  const env = { Path: 'old', FOO: '1', PATH: 'new' };
  assert.deepEqual(envFor(env, 'win32'), { PATH: 'new', FOO: '1' });
  assert.equal(envFor(env, 'linux'), env);
});

test('run finds a node script in PATH and runs it, on Windows as elsewhere', async () => {
  const a = tempDir('bin-');
  script(a, 'factory-fake-tool', "#!/usr/bin/env node\nconsole.log('ran ' + process.argv[2]);\n");
  const r = await run('factory-fake-tool', ['x'], { env: { PATH: pathWith(a) } });
  assert.equal(r.stdout, 'ran x\n', r.stderr);
});

test('run does not start a batch file: on Windows it would need cmd.exe', async () => {
  const a = tempDir('bin-');
  writeFileSync(join(a, 'tool.cmd'), '@echo off\necho ran\n');
  const r = await run(join(a, 'tool.cmd'), [], { idleMs: 1000 });
  assert.equal(r.code, 127);
  assert.equal(r.stdout, '');
  assert.match(r.stderr, WINDOWS ? /batch file.*CVE-2024-27980/ : /EACCES/, 'elsewhere it is not executable');
});

test("killGroup for Windows kills the child's tree, or the child itself when taskkill cannot", async () => {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
  const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve(code ?? signal)));
  await new Promise((resolve) => child.on('spawn', resolve));
  killGroup(child, 'SIGKILL', 'win32');
  assert.notEqual(await exited, 0);
});

// A program the factory starts gets no window on Windows, and nor does any console program it starts in turn (git
// starts git, npm starts node): each would be a window on the screen, and one that fails stays open. Here node starts
// PowerShell, which reports its console: it must have none with a window, and must not share the factory's, whose
// Ctrl-C would reach it.
test('on Windows a started program and the console programs it starts get no window', { skip: WINDOWS ? false : 'only Windows gives a console program a window' }, async () => {
  const report = "Add-Type -Name C -Namespace K -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern System.IntPtr GetConsoleWindow(); [DllImport(\"kernel32.dll\")] public static extern uint GetConsoleProcessList(uint[] l, uint n);'; $l = New-Object UInt32[] 64; $n = [K.C]::GetConsoleProcessList($l, 64); 'window=' + [K.C]::GetConsoleWindow() + ' attached=' + (($l[0..($n-1)]) -join ',')";
  const r = await run(...node(`process.stdout.write(require('child_process').spawnSync('powershell.exe', ['-NoProfile', '-Command', ${JSON.stringify(report)}], { encoding: 'utf8' }).stdout)`), { timeoutMs: 60_000 });
  assert.equal(r.code, 0, r.stderr);
  const [, window, attached] = /window=(\d+) attached=([\d,]+)/.exec(r.stdout) ?? [];
  assert.equal(window, '0', r.stdout);
  assert.ok(!attached.split(',').includes(String(process.pid)), `the factory's console is shared: ${r.stdout}`);
});

test('raw gives the output as bytes, undamaged', async () => {
  const [cmd, args] = node("process.stdout.write(Buffer.from([0x89, 0x50, 0, 0xff, 0x0a]))");
  const r = await run(cmd, args, { raw: true });
  assert.deepEqual([r.code, r.stdout, [...r.bytes]], [0, '', [0x89, 0x50, 0, 0xff, 0x0a]]);
});
