import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { buildArgs, interpret, agentSettings, stepOf } from '../lib/agent.mjs';
import { config } from '../config.mjs';
import scorePad from './fixtures/web-app-target.mjs';
import { stopLabel } from '../stats.mjs';
import { stopped } from '../lib/comments.mjs';
import { tempDir } from './fakes/tmp.mjs';
import { pathWith } from './fakes/path.mjs';

const base = { schema: { type: 'object' }, settings: { sandbox: { enabled: true } }, maxTurns: 150, model: null, readOnly: false };
const result = (o = {}) => ({
  code: o.is_error ? 1 : 0, timedOut: false, stderr: '',
  stdout: JSON.stringify({ type: 'result', is_error: false, terminal_reason: 'completed', session_id: 's1', result: 'done', structured_output: { status: 'complete' }, ...o }),
});

test('buildArgs never contains a permission bypass', () => {
  const a = buildArgs(base).join(' ');
  assert.ok(!/bypassPermissions|dangerously/.test(a));
  assert.ok(a.includes('--permission-mode dontAsk') && a.includes('--permission-prompts none'));
});
test('buildArgs carries schema, settings, turn cap and no user settings', () => {
  const a = buildArgs(base);
  assert.equal(a[a.indexOf('--json-schema') + 1], '{"type":"object"}');
  assert.equal(a[a.indexOf('--settings') + 1], '{"sandbox":{"enabled":true}}');
  assert.equal(a[a.indexOf('--max-turns') + 1], '150');
  assert.equal(a[a.indexOf('--setting-sources') + 1], 'project');
  assert.ok(a.includes('-p') && a.includes('--no-session-persistence'));
});
test('buildArgs always disallows asking, subagents, waiting and the web', () =>
  assert.match(buildArgs(base).join(' '), /--disallowedTools AskUserQuestion,Agent,Monitor,ScheduleWakeup,WebFetch,WebSearch,ListAgents,ReportFindings,DesignSync,EnterWorktree,ExitWorktree,McpTaskCheck,NotebookEdit,PushNotification,RemoteTrigger,SendMessage,TaskStop$/));
test('readOnly disallows the file-writing tools', () =>
  assert.match(buildArgs({ ...base, readOnly: true }).join(' '), /Write,Edit,NotebookEdit/));
test('model is passed only when set', () => {
  assert.ok(!buildArgs(base).includes('--model'));
  const a = buildArgs({ ...base, model: 'sonnet' });
  assert.equal(a[a.indexOf('--model') + 1], 'sonnet');
});
test('interpret: success returns structured_output and session id', () => {
  const r = interpret(result());
  assert.equal(r.ok, true);
  assert.deepEqual(r.output, { status: 'complete' });
  assert.equal(r.sessionId, 's1');
});
test('interpret: timeout', () => {
  const r = interpret({ code: null, stdout: '', stderr: '', timedOut: true }, 45);
  assert.equal(r.ok, false);
  assert.match(r.reason, /timed out after 45 min/);
});
test('interpret: max_turns', () => {
  const r = interpret(result({ terminal_reason: 'max_turns', is_error: true }));
  assert.equal(r.ok, false);
  assert.match(r.reason, /max_turns/);
});
test('interpret: unparseable output is a failure, not a crash', () => {
  const r = interpret({ code: 0, stdout: 'not json', stderr: 'boom', timedOut: false });
  assert.equal(r.ok, false);
  assert.match(r.reason, /boom|not json/);
});
test('interpret: success without structured_output is a failure', () =>
  assert.equal(interpret(result({ structured_output: null })).ok, false));
test('interpret: an error result carries its text as the reason', () =>
  assert.match(interpret(result({ is_error: true, result: 'Usage limit reached' })).reason, /Usage limit reached/));
test('interpret: non-zero exit with empty output reports stderr', () =>
  assert.match(interpret({ code: 1, stdout: '', stderr: 'sandbox is enabled but cannot start', timedOut: false }).reason, /sandbox/));
test('agentSettings scopes file tools to the worktree by absolute path', () => {
  const s = agentSettings('/f/worktrees/issue-7');
  assert.deepEqual(s.permissions.allow.filter((r) => /^(Read|Edit|Write)/.test(r)),
    ['Read(//f/worktrees/issue-7/**)', 'Edit(//f/worktrees/issue-7/**)', 'Write(//f/worktrees/issue-7/**)']);
});
test('agentSettings fails closed, blocks the network and unsandboxed commands', () => {
  const s = agentSettings('/f/worktrees/issue-7', {}, 'linux').sandbox;
  assert.equal(s.enabled, true); assert.equal(s.failIfUnavailable, true);
  assert.equal(s.allowUnsandboxedCommands, false);
  assert.deepEqual(s.network.allowedDomains, []);
});
test('agentSettings denies push and gh, and switches attribution off', () => {
  const s = agentSettings('/f/worktrees/issue-7');
  assert.ok(s.permissions.deny.includes('Bash(git push*)') && s.permissions.deny.includes('Bash(gh *)'));
  assert.deepEqual(s.attribution, { commit: '', pr: '' });
});
test('agentSettings lets the sandbox read node and the Playwright browsers, nothing else at home', () => {
  const fs = agentSettings('/f/worktrees/issue-7', { ...config, ...scorePad }, 'linux').sandbox.filesystem;
  assert.deepEqual(fs.denyRead, ['~']);
  assert.ok(fs.allowRead.includes('~/.nvm') && fs.allowRead.includes('~/.cache/ms-playwright'));
  assert.equal(fs.allowRead.length, 3);
});
test('agentSettings adds the runtime and target read folders', () => {
  const fs = agentSettings('/w', { runtimeRead: ['~/.sdkman'], sandboxRead: ['~/.gradle'] }, 'linux').sandbox.filesystem;
  assert.ok(fs.allowRead.includes('~/.sdkman') && fs.allowRead.includes('~/.gradle'));
});

// Own target's run folder only: never the factory folder, which holds every target's clones and logs.
test('agentSettings lets the session read its own run folder, not the factory folder', async () => {
  const { fileURLToPath } = await import('node:url');
  const { dirname, join } = await import('node:path');
  const factoryRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
  const withRunDir = agentSettings('/f/runs/a/worktrees/issue-1', { ...config, runDir: '/f/runs/a' }, 'linux').sandbox.filesystem.allowRead;
  assert.ok(withRunDir.includes('/f/runs/a'));
  assert.ok(!withRunDir.includes(factoryRoot) && !withRunDir.includes('/f/runs/b'));
  const without = agentSettings('/w/issue-1', { ...config }, 'linux').sandbox.filesystem.allowRead;
  assert.ok(without.includes('/w/issue-1') && !without.includes(factoryRoot), 'without a run folder, only the worktree');
});

// On Windows Claude Code's sandbox does not start, and the factory's own account is the boundary (ADR 0013).
test('on Windows agentSettings asks for no sandbox, keeps the rules, and writes their paths as Claude Code matches them', () => {
  const s = agentSettings('C:\\runs\\a\\worktrees\\issue-1', { ...config, runDir: 'C:\\runs\\a', skillsDir: 'D:\\factory\\skills' }, 'win32');
  assert.equal(s.sandbox, undefined);
  assert.deepEqual(s.permissions.allow.filter((r) => /^(Read|Edit|Write)/.test(r)),
    ['Read(//c/runs/a/worktrees/issue-1/**)', 'Edit(//c/runs/a/worktrees/issue-1/**)', 'Write(//c/runs/a/worktrees/issue-1/**)', 'Read(//d/factory/skills/**)']);
  assert.deepEqual(s.permissions.deny, agentSettings('/w', {}, 'linux').permissions.deny);
  assert.deepEqual(s.attribution, { commit: '', pr: '' });
});

// A session gets an allowlist of the factory's environment: no tokens, keys or agent sockets.
test('runAgent passes on only allowlisted variables, plus the target env and git identity', async () => {
  const { writeFileSync, readFileSync, chmodSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { runAgent } = await import('../lib/agent.mjs');
  const bin = tempDir('env-claude-'), dump = join(bin, 'env.json');
  writeFileSync(join(bin, 'claude'), `#!/usr/bin/env node
require('fs').writeFileSync(${JSON.stringify(dump)}, JSON.stringify(process.env));
process.stdin.resume(); process.stdin.on('end', () => console.log(JSON.stringify({ type: 'result', terminal_reason: 'completed', is_error: false, structured_output: {} })));
`);
  chmodSync(join(bin, 'claude'), 0o755);
  const saved = { ...process.env };
  Object.assign(process.env, { PATH: pathWith(bin), GH_TOKEN: 'secret', SSH_AUTH_SOCK: '/x', ANTHROPIC_API_KEY: 'key', AWS_SECRET_ACCESS_KEY: 'aws' });
  try {
    const r = await runAgent({ cwd: bin, prompt: 'p', schema: { type: 'object' }, cfg: { ...config, env: { MY_VAR: 'v' } }, port: 4201 });
    assert.equal(r.ok, true, r.reason);
    const env = JSON.parse(readFileSync(dump, 'utf8'));
    for (const k of ['GH_TOKEN', 'SSH_AUTH_SOCK', 'ANTHROPIC_API_KEY', 'AWS_SECRET_ACCESS_KEY']) assert.equal(env[k], undefined, k);
    // On Windows the home folder is USERPROFILE, and claude needs SystemRoot to start.
    const home = process.platform === 'win32' ? ['USERPROFILE', 'SystemRoot'] : ['HOME'];
    for (const k of ['PATH', ...home, 'GIT_AUTHOR_NAME', 'CLAUDE_CODE_DISABLE_CRON']) assert.ok(env[k], k);
    assert.equal(env.MY_VAR, 'v'); assert.equal(env.CI, '1');
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});

test('buildArgs loads the skills plugin when given, before --disallowedTools', () => {
  const a = buildArgs({ ...base, pluginDir: '/f/skills' });
  assert.equal(a[a.indexOf('--plugin-dir') + 1], '/f/skills');
  assert.ok(a.indexOf('--plugin-dir') < a.indexOf('--disallowedTools'));
  assert.ok(!buildArgs(base).includes('--plugin-dir'));
});
test('agentSettings lets agents read the skills, never write them', () => {
  const s = agentSettings('/r/worktrees/issue-1', { ...config, runDir: '/r', skillsDir: '/f/skills' }, 'linux');
  assert.ok(s.permissions.allow.includes('Read(//f/skills/**)'));
  assert.ok(!s.permissions.allow.some((p) => /^(Edit|Write)\(\/\/f\/skills/.test(p)));
  assert.ok(s.sandbox.filesystem.allowRead.includes('/f/skills'));
  const none = agentSettings('/r/worktrees/issue-1', { ...config, runDir: '/r' });
  assert.ok(!JSON.stringify(none).includes('skills'));
});

test("agentSettings lets agents read the issue's images folder, never write it", () => {
  const s = agentSettings('/r/worktrees/issue-1', { ...config, runDir: '/r', imagesDir: '/r/logs/issue-1/images' });
  assert.ok(s.permissions.allow.includes('Read(//r/logs/issue-1/images/**)'));
  assert.ok(!s.permissions.allow.some((p) => /^(Edit|Write)\(.*images/.test(p)));
  const none = agentSettings('/r/worktrees/issue-1', { ...config, runDir: '/r' });
  assert.deepEqual(none.permissions.allow.filter((r) => /^(Read|Edit|Write)/.test(r)),
    ['Read(//r/worktrees/issue-1/**)', 'Edit(//r/worktrees/issue-1/**)', 'Write(//r/worktrees/issue-1/**)']);
});

test('a budget adds --max-budget-usd and keeps --disallowedTools last', () => {
  const a = buildArgs({ ...base, maxBudgetUsd: 2 });
  assert.equal(a[a.indexOf('--max-budget-usd') + 1], '2');
  assert.equal(a.at(-2), '--disallowedTools');
});

test('no budget, or zero, leaves the arguments as they were', () => {
  for (const maxBudgetUsd of [null, undefined, 0]) assert.deepEqual(buildArgs({ ...base, maxBudgetUsd }), buildArgs(base));
});

// What claude -p --output-format json printed for a session stopped by --max-budget-usd 0.0001 (CLI, 2026-11-19).
const spent = {
  code: 0, timedOut: false, stderr: '',
  stdout: JSON.stringify({ type: 'result', subtype: 'error_max_budget_usd', is_error: true, terminal_reason: 'budget_exhausted', result: null, total_cost_usd: 2.0134, session_id: 's1' }),
};

test('a session that spent its budget fails with a reason that says so', () => {
  const r = interpret(spent, 45);
  assert.equal(r.ok, false);
  assert.match(r.reason, /spent its budget \(≈ \$2\.01\)/);
});

test('stats labels a budget stop as budget cap', () => {
  const reason = `The implement step failed: ${interpret(spent, 45).reason}`;
  assert.equal(stopLabel(stopped('implement', reason, 'agent:needs-human')), 'budget cap');
});

test('buildArgs keeps per-machine details out of the system prompt', () => {
  const a = buildArgs(base);
  assert.ok(a.includes('--exclude-dynamic-system-prompt-sections'));
  assert.equal(a.at(-2), '--disallowedTools');
});

test('buildArgs disallows the tools no stage uses', () =>
  assert.match(buildArgs(base).at(-1), /,ListAgents,ReportFindings,DesignSync,EnterWorktree,ExitWorktree,McpTaskCheck,NotebookEdit,PushNotification,RemoteTrigger,SendMessage,TaskStop$/));

test('runAgent turns off Claude Code\'s memory', async () => {
  const { writeFileSync, readFileSync, chmodSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { runAgent } = await import('../lib/agent.mjs');
  const { config } = await import('../config.mjs');
  const bin = tempDir('trim-claude-'), dump = join(bin, 'env.json');
  writeFileSync(join(bin, 'claude'), `#!/usr/bin/env node
require('fs').writeFileSync(${JSON.stringify(dump)}, JSON.stringify(process.env));
process.stdin.resume(); process.stdin.on('end', () => console.log(JSON.stringify({ type: 'result', terminal_reason: 'completed', is_error: false, structured_output: {} })));
`);
  chmodSync(join(bin, 'claude'), 0o755);
  const saved = process.env.PATH;
  process.env.PATH = pathWith(bin, saved);
  try {
    const r = await runAgent({ cwd: bin, prompt: 'p', schema: { type: 'object' }, cfg: config, port: 4201 });
    assert.equal(r.ok, true, r.reason);
    assert.equal(JSON.parse(readFileSync(dump, 'utf8')).CLAUDE_CODE_DISABLE_AUTO_MEMORY, '1');
  } finally {
    process.env.PATH = saved;
  }
});

async function maxTurnsOf(session, cfg) {
  const { writeFileSync, readFileSync, chmodSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { runAgent } = await import('../lib/agent.mjs');
  const bin = tempDir('turns-claude-'), dump = join(bin, 'args.json');
  writeFileSync(join(bin, 'claude'), `#!/usr/bin/env node
require('fs').writeFileSync(${JSON.stringify(dump)}, JSON.stringify(process.argv.slice(2)));
process.stdin.resume(); process.stdin.on('end', () => console.log(JSON.stringify({ type: 'result', terminal_reason: 'completed', is_error: false, structured_output: {} })));
`);
  chmodSync(join(bin, 'claude'), 0o755);
  const saved = process.env.PATH;
  process.env.PATH = pathWith(bin, saved);
  try {
    const r = await runAgent({ cwd: bin, prompt: 'p', schema: { type: 'object' }, cfg, port: 4201, session });
    assert.equal(r.ok, true, r.reason);
    const args = JSON.parse(readFileSync(dump, 'utf8'));
    return args[args.indexOf('--max-turns') + 1];
  } finally {
    process.env.PATH = saved;
  }
}

test('a gate session is started with the gate\'s turn limit', async () =>
  assert.equal(await maxTurnsOf('gate', config), String(config.turns.gate)));

test('a fix session is started with maxTurns', async () =>
  assert.equal(await maxTurnsOf('fix', config), String(config.maxTurns)));

test('a session type without its own turn limit uses maxTurns', async () =>
  assert.equal(await maxTurnsOf('review', { ...config, turns: { gate: 30 }, maxTurns: 99 }), '99'));

test('the default turn limits per session type', () =>
  assert.deepEqual(config.turns, { gate: 30, review: 60, explore: 80, implement: 80 }));

// The real CLI with --output-format stream-json --verbose: one JSON object per line, the result last.
const stream = (...events) => events.map((e) => JSON.stringify(e)).join('\n') + '\n';
const init = { type: 'system', subtype: 'init', session_id: 's1', cwd: '/w', tools: ['Bash'] };
const toolUse = (name, input) => ({ type: 'assistant', session_id: 's1', message: { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name, input }] } });
const toolResult = { type: 'user', session_id: 's1', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } };
const resultLine = { type: 'result', subtype: 'success', is_error: false, terminal_reason: 'completed', session_id: 's1', result: 'done', structured_output: { status: 'complete' } };

test('buildArgs asks for the stream of events, which needs --verbose', () => {
  const a = buildArgs(base);
  assert.equal(a[a.indexOf('--output-format') + 1], 'stream-json');
  assert.ok(a.includes('--verbose'));
  assert.ok(!a.includes('json'));
});

test('interpret reads the last result line of a stream', () => {
  const r = interpret({ code: 0, timedOut: false, stderr: '', stdout: stream(init, toolUse('Bash', { command: 'ls' }), toolResult, resultLine) });
  assert.equal(r.ok, true, r.reason);
  assert.deepEqual(r.output, { status: 'complete' });
  assert.equal(r.sessionId, 's1');
});

test('interpret: a stream that ends without a result line is a failure that shows the output', () => {
  const r = interpret({ code: null, timedOut: false, stderr: 'killed', stdout: stream(init, toolUse('Bash', { command: 'ls' })) });
  assert.equal(r.ok, false);
  assert.match(r.reason, /failed \(exit null\): killed/);
});

test('interpret: a session stopped by hand says so, whatever it printed', () => {
  const r = interpret({ code: null, timedOut: false, stopped: true, stderr: '', stdout: stream(init) }, 45);
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'stopped by you');
  assert.equal(r.stopped, true);
});

test('stepOf maps the stream to steps, paths relative to the worktree', () => {
  const w = '/r/worktrees/issue-7';
  assert.equal(stepOf(init, w), '🧠 thinking');
  assert.equal(stepOf(toolResult, w), '🧠 thinking');
  assert.equal(stepOf(toolUse('Bash', { command: 'npm test\nnpm run lint', description: 'x' }), w), '⚙ npm test');
  // As the system writes a relative path: lib\a.mjs on Windows.
  assert.equal(stepOf(toolUse('Read', { file_path: `${w}/lib/a.mjs` }), w), `📖 ${join('lib', 'a.mjs')}`);
  assert.equal(stepOf(toolUse('Read', { file_path: '/etc/hosts' }), w), '📖 /etc/hosts');
  assert.equal(stepOf(toolUse('Grep', { pattern: 'runAgent', path: w }), w), '📖 runAgent');
  assert.equal(stepOf(toolUse('Glob', { pattern: 'test/**/*.mjs' }), w), '📖 test/**/*.mjs');
  assert.equal(stepOf(toolUse('Edit', { file_path: `${w}/lib/stages.mjs` }), w), `✏ ${join('lib', 'stages.mjs')}`);
  assert.equal(stepOf(toolUse('Write', { file_path: `${w}/new.mjs` }), w), '✏ new.mjs');
  assert.equal(stepOf(toolUse('NotebookEdit', { notebook_path: `${w}/n.ipynb` }), w), '✏ n.ipynb');
  assert.equal(stepOf(toolUse('Skill', { skill: 'x' }), w), '🔧 Skill');
  assert.equal(stepOf(toolUse('Bash', {}), w), '⚙ ');
});

test('stepOf gives nothing for events that are not a step', () => {
  for (const e of [resultLine, { type: 'assistant', message: { content: [{ type: 'text', text: 'hi' }] } }, { type: 'user', message: { content: 'plain' } }, null, 'x', { type: 'system', subtype: 'other' }])
    assert.equal(stepOf(e, '/w'), null, JSON.stringify(e));
});

test('stepOf takes the last tool call of a message', () => {
  const e = { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: '/w/a' } }, { type: 'tool_use', name: 'Bash', input: { command: 'ls' } }] } };
  assert.equal(stepOf(e, '/w'), '⚙ ls');
});

test('stepOf strips escape codes and control characters, and cuts long text', () => {
  const evil = 'echo \x1b]0;owned\x07hi\x1b[2J\x1b[1A\x07\x08\x9b31m‮done';
  const s = stepOf(toolUse('Bash', { command: evil }), '/w');
  assert.equal(s, '⚙ echo hi31mdone');
  assert.doesNotMatch(s, /[\x00-\x1f\x7f-\x9f]/);
  const long = stepOf(toolUse('Bash', { command: 'x'.repeat(500) }), '/w');
  assert.equal([...long].length, 2 + 100);
  assert.ok(long.endsWith('…'));
  assert.equal(stepOf(toolUse('\x1b[31mEvil', {}), '/w'), '🔧 Evil');
});

test('runAgent hands each step to onStep and writes the whole stream to the log', async () => {
  const { writeFileSync, readFileSync, chmodSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { runAgent } = await import('../lib/agent.mjs');
  const bin = tempDir('stream-claude-'), logFile = join(bin, 'logs', 's.json');
  const out = stream(init, toolUse('Bash', { command: 'npm test' }), toolResult, resultLine);
  writeFileSync(join(bin, 'claude'), `#!/usr/bin/env node
process.stdin.resume(); process.stdin.on('end', () => process.stdout.write(${JSON.stringify(out)}));
`);
  chmodSync(join(bin, 'claude'), 0o755);
  const saved = process.env.PATH;
  process.env.PATH = pathWith(bin, saved);
  try {
    const steps = [];
    const r = await runAgent({ cwd: bin, prompt: 'p', schema: { type: 'object' }, cfg: config, port: 4201, logFile, onStep: (s) => steps.push(s) });
    assert.equal(r.ok, true, r.reason);
    assert.deepEqual(steps, ['🧠 thinking', '⚙ npm test', '🧠 thinking']);
    assert.ok(readFileSync(logFile, 'utf8').startsWith(out));
  } finally {
    process.env.PATH = saved;
  }
});

test('runAgent stops the session when its signal is aborted', async () => {
  const { writeFileSync, chmodSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { runAgent } = await import('../lib/agent.mjs');
  const bin = tempDir('stop-claude-');
  writeFileSync(join(bin, 'claude'), `#!/usr/bin/env node
process.stdin.resume(); process.stdin.on('end', () => { console.log(${JSON.stringify(JSON.stringify(init))}); setTimeout(() => {}, 60000); });
`);
  chmodSync(join(bin, 'claude'), 0o755);
  const saved = process.env.PATH;
  process.env.PATH = pathWith(bin, saved);
  try {
    const ac = new AbortController();
    const r = await runAgent({ cwd: bin, prompt: 'p', schema: { type: 'object' }, cfg: config, port: 4201, signal: ac.signal, onStep: () => ac.abort() });
    assert.equal(r.reason, 'stopped by you');
  } finally {
    process.env.PATH = saved;
  }
});

// A fake claude in its own folder, first on PATH while fn runs. script: the body of a node program.
async function withFakeClaude(prefix, script, fn) {
  const { writeFileSync, chmodSync } = await import('node:fs');
  const { join } = await import('node:path');
  const bin = tempDir(prefix);
  writeFileSync(join(bin, 'claude'), `#!/usr/bin/env node\n${script}\n`);
  chmodSync(join(bin, 'claude'), 0o755);
  const saved = { ...process.env };
  process.env.PATH = pathWith(bin);
  try { return await fn(bin); } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
}
const DONE = "console.log(JSON.stringify({ type: 'result', terminal_reason: 'completed', is_error: false, structured_output: {} }))";

async function sessionEnv(cfg) {
  const { readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { runAgent } = await import('../lib/agent.mjs');
  return withFakeClaude('cmd-max-claude-', `require('fs').writeFileSync(require('path').join(__dirname, 'env.json'), JSON.stringify(process.env));
process.stdin.resume(); process.stdin.on('end', () => ${DONE});`, async (bin) => {
    process.env.BASH_DEFAULT_TIMEOUT_MS = '1000';
    const r = await runAgent({ cwd: bin, prompt: 'p', schema: { type: 'object' }, cfg, port: 4201 });
    assert.equal(r.ok, true, r.reason);
    return JSON.parse(readFileSync(join(bin, 'env.json'), 'utf8'));
  });
}

test('runAgent gives the session the command ceiling in milliseconds, and no default command limit', async () => {
  const env = await sessionEnv(config);
  assert.equal(env.BASH_MAX_TIMEOUT_MS, String(config.commandMaxMin * 60_000));
  assert.equal(env.BASH_DEFAULT_TIMEOUT_MS, undefined);
});

test('a target\'s own command ceiling wins', async () =>
  assert.equal((await sessionEnv({ ...config, commandMaxMin: 45 })).BASH_MAX_TIMEOUT_MS, '2700000'));

test('the default limits: 20 min per command, 25 min without a new step, 120 min per session', () => {
  assert.equal(config.commandMaxMin, 20);
  assert.equal(config.sessionIdleMin, 25);
  assert.equal(config.sessionTimeoutMin, 120);
});

// A fake session: init, then `steps` npm test calls `everyMs` apart; then it either ends or waits.
const stepping = (steps, everyMs, end) => `const say = (e) => console.log(JSON.stringify(e));
say({ type: 'system', subtype: 'init', session_id: 's1' });
let n = 0;
const t = setInterval(() => {
  say({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'npm test' } }] } });
  if (++n < ${steps}) return;
  clearInterval(t);
  ${end}
}, ${everyMs});`;
const hang = `const c = require('child_process').spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
  require('fs').writeFileSync(require('path').join(__dirname, 'grandchild'), String(c.pid)); setTimeout(() => {}, 60000);`;

async function session(script, limits) {
  const { runAgent } = await import('../lib/agent.mjs');
  return withFakeClaude('idle-claude-', script, async (bin) =>
    ({ bin, r: await runAgent({ cwd: bin, prompt: 'p', schema: { type: 'object' }, cfg: { ...config, ...limits }, port: 4201 }) }));
}

test('a session that keeps stepping runs past sessionIdleMin', async () => {
  const { r } = await session(stepping(10, 100, DONE), { sessionIdleMin: 0.005, sessionTimeoutMin: 1 }); // 300 ms idle, 1 s of steps
  assert.equal(r.ok, true, r.reason);
});

test('a session with no new step for sessionIdleMin is stopped, its process group killed, and the reason names the limit and the last step', async () => {
  const { readFileSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { bin, r } = await session(stepping(2, 50, hang), { sessionIdleMin: 0.05, sessionTimeoutMin: 1 });
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'no new step for 0.05 min (last: ⚙ npm test)');
  await new Promise((res) => setTimeout(res, 100));
  assert.throws(() => process.kill(Number(readFileSync(join(bin, 'grandchild'), 'utf8')), 0), /ESRCH/, 'the grandchild is gone too');
});

test('sessionTimeoutMin still stops a session that keeps stepping, with its own reason', async () => {
  const { r } = await session(stepping(1e6, 50, ''), { sessionIdleMin: 0.05, sessionTimeoutMin: 0.01 }); // 600 ms in all
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'timed out after 0.01 min');
});

test('interpret: an idle session without any step says so', () =>
  assert.equal(interpret({ code: null, stdout: '', stderr: '', timedOut: false, idle: true }, 120, { idleMin: 25 }).reason, 'no new step for 25 min'));

// Fewer tools on every call: none of these is used by a factory session.
const UNUSED_TOOLS = ['DesignSync', 'EnterWorktree', 'ExitWorktree', 'McpTaskCheck', 'NotebookEdit', 'PushNotification', 'RemoteTrigger', 'SendMessage', 'TaskStop'];
const disallowed = (a) => a[a.indexOf('--disallowedTools') + 1].split(',');
test('buildArgs disallows the tools a session never uses, read-only or writing', () => {
  for (const readOnly of [false, true]) {
    const d = disallowed(buildArgs({ ...base, readOnly }));
    for (const t of UNUSED_TOOLS) assert.ok(d.includes(t), `${t} (readOnly: ${readOnly})`);
  }
});
test('buildArgs keeps Skill and ToolSearch', () => {
  for (const readOnly of [false, true]) {
    const d = disallowed(buildArgs({ ...base, readOnly }));
    assert.ok(!d.includes('Skill') && !d.includes('ToolSearch'), `readOnly: ${readOnly}`);
  }
});

// The conversation is cached for 5 minutes, not 1 hour; Claude Code's bundled skills stay out.
test('runAgent asks for a 5-minute conversation cache and no bundled skills', async () => {
  const { writeFileSync, readFileSync, chmodSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { runAgent } = await import('../lib/agent.mjs');
  const bin = tempDir('cache-claude-'), dump = join(bin, 'env.json');
  writeFileSync(join(bin, 'claude'), `#!/usr/bin/env node
require('fs').writeFileSync(${JSON.stringify(dump)}, JSON.stringify(process.env));
process.stdin.resume(); process.stdin.on('end', () => console.log(JSON.stringify({ type: 'result', terminal_reason: 'completed', is_error: false, structured_output: {} })));
`);
  chmodSync(join(bin, 'claude'), 0o755);
  const saved = process.env.PATH;
  process.env.PATH = pathWith(bin, saved);
  try {
    const r = await runAgent({ cwd: bin, prompt: 'p', schema: { type: 'object' }, cfg: config, port: 4201 });
    assert.equal(r.ok, true, r.reason);
    const env = JSON.parse(readFileSync(dump, 'utf8'));
    assert.equal(env.CLAUDE_CODE_MESSAGES_PROMPT_CACHE_TTL, '5m');
    assert.equal(env.CLAUDE_CODE_DISABLE_BUNDLED_SKILLS, '1');
  } finally {
    process.env.PATH = saved;
  }
});
