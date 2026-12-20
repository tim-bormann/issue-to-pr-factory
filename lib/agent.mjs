import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, isAbsolute, relative } from 'node:path';
import { run } from './exec.mjs';
import { resultOf } from './usage.mjs';
import { targetEnv, gitIdentityEnv, pick, WINDOWS_PASSED_ON } from './confine.mjs';
/** @import { Config } from './settings.mjs' */

// Settings for one agent session. File-tool rules are absolute (//path) and
// name the worktree itself: a project-relative rule would be resolved against
// wherever the settings come from, and widened the sandbox to the whole
// factory folder (found by smoke/containment.mjs).
// Reads stay in the target's own run folder (its clone, worktrees and logs), never
// the factory folder, which holds every target's. Without one, only the worktree.
// The factory's skills (cfg.skillsDir) are readable, never writable: they sit outside the
// worktree, so an agent cannot change its own instructions.
// The issue's saved images (cfg.imagesDir, set by lib/run.mjs) are readable too, never writable:
// only that folder, not the issue's other logs.
// Claude Code's sandbox does not run on native Windows; asked for, the session refuses to start. There the
// factory's own account is the boundary (ADR 0014), so the settings ask for no sandbox.
// Claude Code matches a Windows path in a rule in its POSIX form: C:\Users\x as /c/Users/x (its permissions docs).
export function agentSettings(worktreeDir, cfg = {}, platform = process.platform) {
  const rule = (p) => (platform === 'win32' ? p.replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`).replaceAll('\\', '/') : p);
  const scope = `/${rule(worktreeDir)}/**`;
  const skills = cfg.skillsDir ? [cfg.skillsDir] : [];
  const readOnly = [...skills, ...(cfg.imagesDir ? [cfg.imagesDir] : [])];
  const permissions = {
    allow: [`Read(${scope})`, `Edit(${scope})`, `Write(${scope})`, 'Glob', 'Grep', 'Bash', ...readOnly.map((d) => `Read(/${rule(d)}/**)`)],
    deny: ['Bash(git push*)', 'Bash(gh *)', 'WebFetch', 'WebSearch'],
  };
  if (platform === 'win32') return { attribution: { commit: '', pr: '' }, permissions };
  return {
    attribution: { commit: '', pr: '' },
    permissions,
    sandbox: {
      enabled: true,
      failIfUnavailable: true,
      autoAllowBashIfSandboxed: true,
      allowUnsandboxedCommands: false,
      network: { allowedDomains: [] },
      filesystem: { denyRead: ['~'], allowRead: [cfg.runDir ?? worktreeDir, ...(cfg.runtimeRead ?? []), ...(cfg.sandboxRead ?? []), ...skills] },
    },
  };
}

// ListAgents and ReportFindings: no stage uses them, and each tool's description costs tokens in every session.
const ALWAYS_DISALLOWED = ['AskUserQuestion', 'Agent', 'Monitor', 'ScheduleWakeup', 'WebFetch', 'WebSearch', 'ListAgents', 'ReportFindings',
  // tools no session uses, re-read on every call
  'DesignSync', 'EnterWorktree', 'ExitWorktree', 'McpTaskCheck', 'NotebookEdit', 'PushNotification', 'RemoteTrigger', 'SendMessage', 'TaskStop'];
const WRITE_TOOLS = ['Write', 'Edit', 'NotebookEdit'];

// The prompt goes in on stdin, so --disallowedTools (variadic) can stay last.
/**
 * The claude command line for one session.
 * @param {{ schema: object, settings: object, maxTurns: number, model: string | null, readOnly: boolean, pluginDir?: string, maxBudgetUsd?: number | null }} opts
 *   no pluginDir: no skills; no maxBudgetUsd (or 0): no budget cap
 * @returns {string[]}
 */
export function buildArgs({ schema, settings, maxTurns, model, readOnly, pluginDir, maxBudgetUsd }) {
  const args = [
    '-p', '--output-format', 'stream-json', '--verbose', '--json-schema', JSON.stringify(schema),
    '--permission-mode', 'dontAsk', '--permission-prompts', 'none',
    '--settings', JSON.stringify(settings), '--setting-sources', 'project',
    '--max-turns', String(maxTurns), '--no-session-persistence',
    '--exclude-dynamic-system-prompt-sections', // worktree path and git status out of the system prompt, so sessions share its cache
  ];
  if (model) args.push('--model', model);
  if (pluginDir) args.push('--plugin-dir', pluginDir);
  if (maxBudgetUsd > 0) args.push('--max-budget-usd', String(maxBudgetUsd)); // Claude Code's own estimate
  args.push('--disallowedTools', [...new Set([...(readOnly ? WRITE_TOOLS : []), ...ALWAYS_DISALLOWED])].join(','));
  return args;
}

/**
 * What a finished claude run means for the stage: its status report, or why it failed.
 * @param {{ code: number | null, stdout: string, stderr: string, timedOut: boolean, stopped?: boolean, idle?: boolean }} exec stdout is the stream; its last result line counts
 * @param {number} [timeoutMin]
 * @param {{ idleMin?: number, lastStep?: string | null }} [idle] for an idle stop: the limit, and the step the session started last (null: none)
 * @returns {{ ok: boolean, output: any, reason: string, sessionId: string | null, stopped?: boolean }} stopped: you stopped it by hand
 */
export function interpret({ code, stdout, stderr, timedOut, stopped = false, idle = false }, timeoutMin, { idleMin, lastStep = null } = {}) {
  const fail = (reason, sessionId = null) => ({ ok: false, output: null, reason, sessionId });
  if (stopped) return { ...fail('stopped by you'), stopped: true };
  if (timedOut) return fail(`timed out after ${timeoutMin} min`);
  if (idle) return fail(`no new step for ${idleMin} min${lastStep ? ` (last: ${lastStep})` : ''}`);
  const r = resultOf(stdout);
  if (!r) return fail(`the agent session failed (exit ${code}): ${((stderr || '') + (stdout || '')).trim().slice(0, 2000)}`);
  const sessionId = r.session_id ?? null;
  if (r.terminal_reason === 'budget_exhausted')
    return fail(`the agent session stopped: it spent its budget${typeof r.total_cost_usd === 'number' ? ` (≈ $${r.total_cost_usd.toFixed(2)})` : ''}`, sessionId);
  if (r.terminal_reason && r.terminal_reason !== 'completed')
    return fail(`the agent session stopped: ${r.terminal_reason}${r.result ? ` — ${String(r.result).slice(0, 2000)}` : ''}`, sessionId);
  if (r.is_error || code !== 0)
    return fail(`the agent session failed: ${String(r.result ?? stderr ?? '').slice(0, 2000)}`, sessionId);
  if (!r.structured_output || typeof r.structured_output !== 'object')
    return fail('the agent session ended without the required status report', sessionId);
  return { ok: true, output: r.structured_output, reason: '', sessionId };
}

// Agent text on its way to the terminal: escape sequences (cursor moves, window titles) and every other
// control character go, as do the marks that turn text around. One line, at most STEP_LENGTH characters.
const STEP_LENGTH = 100;
const ESCAPES = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)?|\x1b[@-_]?/g;
const CONTROLS = /[\x00-\x1f\x7f-\x9f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
function plain(text) {
  const cs = [...String(text ?? '').split('\n')[0].replace(ESCAPES, '').replace(CONTROLS, '')];
  return cs.length > STEP_LENGTH ? `${cs.slice(0, STEP_LENGTH - 1).join('')}…` : cs.join('');
}
const shortPath = (path, cwd) => {
  const p = String(path ?? '');
  const rel = isAbsolute(p) ? relative(cwd, p) : p;
  return rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel : p;
};
const READ_TOOLS = ['Read', 'Grep', 'Glob'];

/**
 * The step one stream event starts, as a line for the screen: an icon, then what the agent does.
 * @param {unknown} event one parsed line of claude's stream-json output
 * @param {string} cwd the worktree; paths in it are shown relative to it
 * @returns {string | null} null when the event starts no step; the text is free of control characters
 */
export function stepOf(event, cwd) {
  if (!event || typeof event !== 'object') return null;
  const { type, subtype, message } = /** @type {any} */ (event);
  if (type === 'system') return subtype === 'init' ? '🧠 thinking' : null;
  const content = Array.isArray(message?.content) ? message.content : [];
  if (type === 'user') return content.some((c) => c?.type === 'tool_result') ? '🧠 thinking' : null;
  if (type !== 'assistant') return null;
  const use = content.findLast((c) => c?.type === 'tool_use');
  if (!use) return null;
  const input = use.input ?? {};
  if (use.name === 'Bash') return `⚙ ${plain(input.command)}`;
  if (READ_TOOLS.includes(use.name)) return `📖 ${plain(input.file_path ? shortPath(input.file_path, cwd) : input.pattern)}`;
  if (WRITE_TOOLS.includes(use.name)) return `✏ ${plain(shortPath(input.file_path ?? input.notebook_path, cwd))}`;
  return `🔧 ${plain(use.name)}`;
}

// What a session sees of the factory's environment: no tokens, API keys or agent sockets,
// since its Bash commands could write them into a commit. claude signs in with the
// login in ~/.claude. A list of its own: confined checks get PASSED_ON in confine.mjs.
const AGENT_ENV = ['PATH', 'HOME', 'USER', 'LOGNAME', 'LANG', 'LC_ALL', 'TERM', 'TZ', 'SHELL', 'TMPDIR',
  'CLAUDE_CONFIG_DIR', 'XDG_CONFIG_HOME', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'no_proxy', 'NODE_EXTRA_CA_CERTS'];

// A session with no new step for cfg.sessionIdleMin is stopped as stuck; sessionTimeoutMin is the outer
// ceiling for one that keeps stepping. A command over cfg.commandMaxMin is ended by Claude Code itself
// (BASH_MAX_TIMEOUT_MS, the longest limit the agent may ask for); the agent sees it timed out.
// session: the prompt's name (gate, implement, …); a type without its own limit in cfg.turns gets maxTurns.
/**
 * Runs one claude session in the worktree and reads its result. Writes the whole stream and stderr to logFile.
 * @param {{ cwd: string, prompt: string, schema: object, readOnly?: boolean, cfg: Config, port?: number, logFile?: string, env?: Record<string, string>, session?: string,
 *   onStep?: (step: string) => void, signal?: AbortSignal }} opts
 *   onStep: gets each step as the session starts it (see stepOf); signal: aborting it stops the session, the result says "stopped by you"
 * @returns {Promise<ReturnType<typeof interpret>>} an idle stop names the last step
 */
export async function runAgent({ cwd, prompt, schema, readOnly = false, cfg, port, logFile, env = {}, session, onStep, signal }) {
  let lastStep = null;
  const onLine = (line) => {
    let event;
    try { event = JSON.parse(line); } catch { return; }
    const step = stepOf(event, cwd);
    if (!step) return;
    lastStep = step;
    onStep?.(step);
  };
  const maxTurns = cfg.turns?.[session] ?? cfg.maxTurns;
  const exec = await run('claude', buildArgs({ schema, settings: agentSettings(cwd, cfg), maxTurns, model: cfg.model, readOnly, pluginDir: cfg.skillsDir, maxBudgetUsd: cfg.maxBudgetUsd }), {
    cwd, input: prompt, timeoutMs: cfg.sessionTimeoutMin * 60_000, idleMs: cfg.sessionIdleMin * 60_000, inheritEnv: false, onLine, signal,
    env: {
      ...pick(process.env, AGENT_ENV),
      // On Windows claude finds its login through the profile folders, and needs SystemRoot to start (ADR 0014).
      ...(process.platform === 'win32' && pick(process.env, WINDOWS_PASSED_ON)),
      ...targetEnv(cfg, port),
      BASH_MAX_TIMEOUT_MS: String(cfg.commandMaxMin * 60_000), // BASH_DEFAULT_TIMEOUT_MS stays Claude Code's own
      CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: '1', CLAUDE_CODE_DISABLE_CRON: '1',
      CLAUDE_CODE_MESSAGES_PROMPT_CACHE_TTL: '5m', // the conversation: calls are seconds apart; system prompt and tools keep the main TTL
      CLAUDE_CODE_DISABLE_BUNDLED_SKILLS: '1', // Claude Code's own skills; the factory's plugin skills stay
      CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1', // agents get no memory instructions pointing into ~/.claude
      ...(await gitIdentityEnv(cfg.runDir)), // the agent cannot read ~/.gitconfig
      ...env,
    },
  });
  if (logFile) {
    mkdirSync(dirname(logFile), { recursive: true });
    writeFileSync(logFile, `${exec.stdout}\n--- stderr ---\n${exec.stderr}\n`);
  }
  return interpret(exec, cfg.sessionTimeoutMin, { idleMin: cfg.sessionIdleMin, lastStep });
}
