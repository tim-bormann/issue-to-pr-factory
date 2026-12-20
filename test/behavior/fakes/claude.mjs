// A fake `claude -p` for behaviour tests. It follows a script (FAKE_CLAUDE_SCRIPT,
// { "<issue>": [step, …] }, consumed in order), logs every call (FAKE_CLAUDE_LOG,
// JSON lines) and answers like the real CLI's --output-format json.
import { readFileSync, writeFileSync, appendFileSync, existsSync, mkdirSync, rmSync, chmodSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { sessionOf } from './session.mjs';
import { acquireLock } from './lock.mjs';

const die = (msg) => { process.stderr.write(`fake claude: ${msg}\n`); process.exit(1); };
if (process.argv.includes('--version')) { process.stdout.write('fake 0.0.0\n'); process.exit(0); }

const prompt = readFileSync(0, 'utf8');
const cwd = process.cwd();
const { session, issue } = sessionOf(prompt, cwd);
if (!session) die(`unknown prompt: ${prompt.split('\n')[0]}`);

const scriptFile = process.env.FAKE_CLAUDE_SCRIPT, logFile = process.env.FAKE_CLAUDE_LOG;
if (!scriptFile || !logFile) die('FAKE_CLAUDE_SCRIPT and FAKE_CLAUDE_LOG must be set');
const at = Date.now();
appendFileSync(logFile, `${JSON.stringify({ issue, session, cwd, prompt, args: process.argv.slice(2), hadNodeModules: existsSync(join(cwd, 'node_modules')), pid: process.pid, anthropicBaseUrl: process.env.ANTHROPIC_BASE_URL ?? null, at })}\n`);

// One reader and writer at a time: parallel runs share the script file. A call that dies frees the lock on exit;
// a killed one leaves it, and the next world.start clears it (fakes/lock.mjs).
const lock = `${scriptFile}.lock`;
let locked = false;
process.on('exit', () => { if (locked) rmSync(lock, { force: true }); });
try { acquireLock(lock, 120_000); locked = true; } catch (e) { die(`cannot lock the script: ${e.message}`); }
const script = JSON.parse(readFileSync(scriptFile, 'utf8'));
const step = (script[issue] ?? []).shift();
if (!step || step.session !== session) die(`expected ${step?.session ?? 'nothing'} for #${issue}, got ${session}`);
writeFileSync(scriptFile, JSON.stringify(script));
rmSync(lock); locked = false;
// The stream the real CLI writes with --output-format stream-json --verbose: an init line, the tool calls, the result line last.
const event = (e) => process.stdout.write(`${JSON.stringify({ session_id: 'fake', ...e })}\n`);
event({ type: 'system', subtype: 'init', cwd, tools: ['Bash', 'Read', 'Edit', 'Write'] });
for (const [i, command] of (step.commands ?? []).entries()) { // what the session runs; a delayMs below falls on the last one
  event({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id: `t${i}`, name: 'Bash', input: { command } }] } });
  if (i < step.commands.length - 1) event({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: `t${i}`, content: '' }] } });
}

// resetsIn: the reset in seconds after this call, so a slow start cannot put it in the past
const { resetsIn, ...info } = step.rateLimit ?? {};
if (step.rateLimit) event({ type: 'rate_limit_event', rate_limit_info: resetsIn ? { ...info, resetsAt: Math.ceil(at / 1000) + resetsIn } : info }); // the CLI's own line about the plan's usage limit
if (step.testConcerns) step.output = { ...step.output, test_concerns: step.testConcerns }; // what a review found in the test changes
if (step.testChanges) step.output = { ...step.output, test_changes: step.testChanges }; // existing tests a work session changed
const git = (...args) => execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();
for (const [path, content] of Object.entries(step.write ?? {})) {
  mkdirSync(dirname(join(cwd, path)), { recursive: true });
  writeFileSync(join(cwd, path), content);
}
for (const [path, base64] of Object.entries(step.writeBase64 ?? {})) { // a picture: the script is JSON, so its bytes come as base64
  mkdirSync(dirname(join(cwd, path)), { recursive: true });
  writeFileSync(join(cwd, path), Buffer.from(base64, 'base64'));
}
for (const path of step.remove ?? []) rmSync(join(cwd, path), { force: true });
if (step.committerDate) process.env.GIT_COMMITTER_DATE = step.committerDate; // what a session could do: date its commits at will
if (step.commit) { git('add', '-A'); git('commit', '-q', '-m', step.commit); }
if (step.replaceHead) { // what a hostile session could do: show a commit without the change in place of the head
  const fake = git('commit-tree', 'HEAD~1^{tree}', '-p', 'HEAD~1', '-m', step.commit ?? 'fake');
  git('replace', 'HEAD', fake);
}
for (const [key, value] of Object.entries(step.gitConfig ?? {})) git('config', key, value); // what a hostile session could do
for (const args of step.git ?? []) git(...args); // likewise: any git command on the shared git data
if (step.placeholders) { // what a killed sandbox leaves behind
  const gitDir = resolve(cwd, git('rev-parse', '--git-common-dir'));
  mkdirSync(join(cwd, '.claude'), { recursive: true });
  for (const f of [join(cwd, '.bashrc'), join(cwd, '.claude', 'settings.json'), join(gitDir, 'config.lock')]) { writeFileSync(f, ''); chmodSync(f, 0o444); }
}
if (step.delayMs) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, step.delayMs); // a session that takes a while: time for a test to change GitHub meanwhile
if (step.result && !step.hang) { process.stdout.write(JSON.stringify({ type: 'result', is_error: false, session_id: 'fake', structured_output: step.output, ...step.result })); process.exit(0); } // what the session used: num_turns, usage, …
if (step.hang) setTimeout(() => process.exit(0), 60_000); // bounded, so a failed test cannot leak it forever
else process.stdout.write(JSON.stringify({ type: 'result', is_error: false, session_id: 'fake', structured_output: step.output }));
