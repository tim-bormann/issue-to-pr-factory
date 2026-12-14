import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { config } from '../config.mjs';
import { same } from './text.mjs';
import { isPrivateAddress } from './web-auth.mjs';
import { privateSourcesRefusal, waysRefusal, WAYS } from './sources.mjs';

const NAME = /^[a-z0-9][a-z0-9-]*$/;

// Defaults kept here rather than in config.mjs; config.mjs, local.mjs and the target go over them.
// maxParallelChecks: how many check runs (checks, held-out checks, test files on the base) go at once
// across the factory's runs. The full checks use every core, so two at once each take about twice as long.
// webPort: the port of the cockpit page on 127.0.0.1; null = no page, 0 = any free port. One factory runs per target,
// so a second one finds 4711 taken: it then takes a free port and says so.
// webHost: the page also over HTTPS in the home network (ADR 0011); null = this machine only,
// 'lan' = the machine's one private address, or a private IPv4 address of this machine.
// privateSourceWays: the way the cockpit page chose for a private source, by its URL, over the settings
// files' (ADR 0012); empty unless the page set one.
// webToken: 'memory' = a new cockpit token at every start, held in memory; 'file' = kept in an owner-only file per
// port in ~/.config/issue-to-pr-factory/cockpit/, so a bookmark outlives restarts (ADR 0011). 'file' needs a fixed webPort.
export const DEFAULTS = { maxParallelChecks: 1, webPort: 4711, webHost: null, webToken: 'memory', privateSourceWays: {} };

// The file the cockpit page saves its changes in, in the factory folder (gitignored). It is the last layer.
export const PAGE_FILE = 'local.web.json';

const whole = (min) => (key) => (v) => Number.isInteger(v) && v >= min ? null : `${key} must be a whole number of at least ${min}`;
const above0 = (key) => (v) => typeof v === 'number' && Number.isFinite(v) && v > 0 ? null : `${key} must be a number above 0`;
const modelName = (key) => (v) => typeof v === 'string' && v.trim() !== '' ? null : `${key} must be a model name`;
const turnsMap = (key) => (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
  && Object.values(v).every((n) => Number.isInteger(n) && n >= 1) ? null : `${key} must map session types to whole numbers of at least 1`;
const budget = (key) => (v) => v === null || (typeof v === 'number' && Number.isFinite(v) && v > 0) ? null : `${key} must be null or a number above 0`;
const percent = (key) => (v) => Number.isInteger(v) && v >= 0 && v <= 100 ? null : `${key} must be a whole number from 0 to 100`;
const waysMap = (key) => (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
  && Object.values(v).every((w) => WAYS.includes(w)) ? null : `${key} must map private source URLs to a way: ${WAYS.join(' or ')}`;
const editable = (rules) => Object.fromEntries(Object.entries(rules).map(([key, [check, applies]]) => [key, { check: check(key), applies }]));

/** @typedef {'now' | 'next session' | 'next run' | 'restart'} Applies when a change takes effect */

/**
 * The settings the cockpit page may change (ADR 0011), each with its type check and when a change applies.
 * `check` gives the plain reason a value is refused, or null. Every key but the `restart` ones is put on the running cfg:
 * `now` keys are read at each poll or check, `next session` ones when a session starts, `next run` ones when a run starts.
 * `restart` keys are not: maxParallelChecks' slots are made once at start.
 * @type {Record<string, { check: (v: unknown) => string | null, applies: Applies }>}
 */
export const EDITABLE = editable({
  pollSec: [above0, 'now'], maxParallel: [whole(1), 'now'], maxParallelChecks: [whole(1), 'restart'],
  model: [modelName, 'next session'], gateModel: [modelName, 'next session'], simpleModel: [modelName, 'next session'], turns: [turnsMap, 'next session'],
  sessionIdleMin: [above0, 'now'], sessionTimeoutMin: [above0, 'now'], checkTimeoutMin: [above0, 'now'],
  maxBudgetUsd: [budget, 'next session'], confidenceThreshold: [percent, 'next session'],
  privateSourceWays: [waysMap, 'next run'],
});

// The settings the local block in local.mjs sets with --local: the page never changes them there, as its values
// mean Claude models and a Claude budget, which the local server refuses.
export const LOCAL_KEYS = ['model', 'gateModel', 'simpleModel', 'maxBudgetUsd'];

/** @typedef {'default' | 'config' | 'local' | 'target' | 'page'} Source */
/** @typedef {Record<Source, Record<string, unknown>>} Layers the settings each layer sets, from first to last */

/**
 * Which layer set each key: the last one that has it, even as undefined.
 * @param {Layers} layers
 * @returns {Record<string, Source>} keys no layer sets are left out
 */
export function sourcesOf(layers) {
  /** @type {Record<string, Source>} */
  const sources = {};
  for (const source of /** @type {Source[]} */ (['default', 'config', 'local', 'target', 'page'])) {
    for (const key of Object.keys(layers[source] ?? {})) sources[key] = source;
  }
  return sources;
}

// The file each layer's settings are in, for a message that says where to change one; the target's when unknown.
const fileOf = (source, target) => ({ page: PAGE_FILE, local: 'local.mjs', config: 'config.mjs' })[source] ?? `targets/${target}.mjs`;

/**
 * The checks the settings must pass to start, also run on a change from the cockpit page.
 * @param {Pick<Config, 'sessionIdleMin' | 'commandMaxMin' | 'maxParallelChecks' | 'target'> & Partial<Pick<Config, 'privateSources' | 'privateSourceWays' | 'setupTokenFile'>>} cfg
 * @param {Record<string, Source>} [sources] which layer set each key (sourcesOf), to name the file to change; without it, the target file
 * @throws a plain sentence naming the setting, its value and the file to change it in
 */
export function checkSettings(cfg, sources = {}) {
  // 0 or less would make every check run wait forever; a non-number would let them all go at once.
  if (!Number.isInteger(cfg.maxParallelChecks) || cfg.maxParallelChecks < 1) {
    throw new Error(`maxParallelChecks must be a whole number of at least 1, not ${JSON.stringify(cfg.maxParallelChecks) ?? 'undefined'}`);
  }
  // A long command shows no new step while it runs: an idle limit at or under the ceiling would stop it as stuck.
  if (!(cfg.sessionIdleMin > cfg.commandMaxMin)) {
    throw new Error(`sessionIdleMin (${cfg.sessionIdleMin}) must be above commandMaxMin (${cfg.commandMaxMin}): a command that runs prints no new step, so the session would be stopped as stuck. Raise sessionIdleMin in ${fileOf(sources.sessionIdleMin, cfg.target)}`);
  }
  // A way chosen for a private source must name one of the list's sources and be usable there (ADR 0012).
  const ways = waysRefusal(cfg);
  if (ways) throw new Error(`${ways} (${fileOf(sources.privateSourceWays, cfg.target)})`);
}

// The page's changes, or {} without the file. Throws a plain sentence when the file is broken or sets a key it may not.
function readPage(pageDir) {
  const file = join(pageDir, PAGE_FILE);
  if (!existsSync(file)) return {};
  let page;
  try {
    page = JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) { throw new Error(`${PAGE_FILE} is not valid JSON: ${e.message}`); }
  if (page === null || typeof page !== 'object' || Array.isArray(page)) throw new Error(`${PAGE_FILE} is not valid JSON: it must hold one object`);
  for (const [key, value] of Object.entries(page)) {
    if (!Object.hasOwn(EDITABLE, key)) throw new Error(`${PAGE_FILE} may only set: ${Object.keys(EDITABLE).join(', ')} (not ${key})`);
    const wrong = EDITABLE[key].check(value);
    if (wrong) throw new Error(`${PAGE_FILE}: ${wrong}`);
  }
  return page;
}

/**
 * The settings a run gets: the defaults in config.mjs, then local.mjs, then the target file,
 * then the local block with --local. Fields whose default is null or [] get their real type here.
 * loadSettings always sets repo, baseBranch and target; they are optional for callers that pass only the defaults.
 * @typedef {Omit<typeof config, 'owner' | 'ownerName' | 'remoteUrl' | 'runDir' | 'heldOutDir' | 'maxBudgetUsd'
 *   | 'protectedFiles' | 'protectedDirs' | 'testDirs' | 'testSupport' | 'turns' | 'setupHosts'> & {
 *   owner: string, ownerName: string | null, remoteUrl: string | null, runDir: string, heldOutDir: string | null,
 *   setupHosts: string[] | null,
 *   maxBudgetUsd: number | null, turns: Record<string, number>,
 *   protectedFiles: string[], protectedDirs: string[], testDirs: string[], testSupport: string[],
 *   repo?: string, baseBranch?: string, target?: string, maxParallelChecks?: number, webPort?: number | null, webHost?: string | null,
 *   privateSourceWays?: Record<string, string>, webToken?: 'memory' | 'file',
 *   skillsDir?: string, imagesDir?: string, localRun?: boolean, autoMerge?: boolean, planUsageUrl?: string, longStepMs?: [number, number],
 *   local?: { baseUrl?: string, model?: string, env?: Record<string, string> } & Record<string, unknown>,
 * }} Config
 */

// The factory's arguments: one target (or none) and --local. A misspelt option stops it,
// so it never runs on Claude by mistake.
export function parseFactoryArgs(argv) {
  const { values, positionals } = parseArgs({ args: argv, options: { local: { type: 'boolean', default: false } }, allowPositionals: true, strict: true });
  if (positionals.length > 1) throw new Error('one target at a time');
  return { target: positionals[0], local: values.local };
}

// --local: the local block goes over everything, the target too, since its model names
// mean Claude models. claude finds the local server through the environment.
/** @param {Config} cfg @returns {Config} */
function localSettings(cfg) {
  const { baseUrl, ...block } = cfg.local ?? {};
  if (!baseUrl || !block.model) throw new Error('--local needs a local block with baseUrl and model in local.mjs');
  return {
    ...cfg, gateModel: block.model, simpleModel: block.model, ...block, maxBudgetUsd: null, localRun: true,
    env: { ...cfg.env, ANTHROPIC_BASE_URL: baseUrl, ANTHROPIC_AUTH_TOKEN: 'local', // a placeholder; the block's env may set a real key
      ANTHROPIC_DEFAULT_HAIKU_MODEL: block.model, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', ...block.env },
  };
}

async function importTarget(file) {
  try {
    const mod = await import(pathToFileURL(file).href);
    return mod.default ?? mod.settings ?? {};
  } catch (e) { throw new Error(`cannot load settings ${file}: ${e.message}`); }
}

// The target names in a targets folder (targets/<name>.mjs), in name order.
export function targetNames(targetsDir) {
  return existsSync(targetsDir)
    ? readdirSync(targetsDir).filter((f) => f.endsWith('.mjs')).map((f) => f.slice(0, -4)).sort() : [];
}

/**
 * The GitHub repo a git remote points at.
 * @param {string} url an https, ssh or scp-style remote
 * @returns {string | null} `owner/name`, or null when it is not a GitHub remote
 */
export function repoOfRemote(url) {
  const m = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([^/]+\/[^/]+?)(?:\.git)?\/?$/.exec(String(url).trim());
  return m ? m[1] : null;
}

// The file of a target: `arg` is a name, a path to an .mjs file, or nothing when exactly one target exists.
// Throws when there is no such target.
function targetFile(arg, targetsDir) {
  const names = targetNames(targetsDir);
  let file;
  if (arg === undefined) {
    if (!names.length) throw new Error('no targets in targets/');
    if (names.length > 1) throw new Error(`choose a target: ${names.join(', ')} (npm start -- <target>)`);
    file = join(targetsDir, `${names[0]}.mjs`);
  } else if (arg.includes('/') || arg.endsWith('.mjs')) {
    if (arg.endsWith('.mjs') && existsSync(resolve(arg))) file = resolve(arg);
  } else if (NAME.test(arg) && names.includes(arg)) {
    file = join(targetsDir, `${arg}.mjs`);
  }
  if (!file) throw new Error(`unknown target "${arg}". Available: ${names.join(', ') || '(none)'}`);
  return file;
}

// One target per factory: `arg` is a target name (targets/<name>.mjs), a path to
// an .mjs file, or nothing when exactly one target exists. Its fields go on top
// of the shared defaults in config.mjs.
/**
 * Reads local.mjs and one target file over the shared defaults, then the cockpit page's local.web.json.
 * @param {string | undefined} arg
 * @param {{ factoryRoot: string, targetsDir?: string, pageDir?: string, local?: boolean }} opts pageDir: the folder of
 *   local.web.json (default: factoryRoot); the behaviour tests give the factory an empty one of its own
 * @returns {Promise<Config>} throws when the target is unknown, a required field is missing or a check fails
 */
export async function loadSettings(arg, opts) {
  return (await readSettings(arg, opts)).cfg;
}

/**
 * The settings as loadSettings gives them, with what the cockpit page needs to show and reset them.
 * @param {string | undefined} arg
 * @param {{ factoryRoot: string, targetsDir?: string, pageDir?: string, local?: boolean }} opts as for loadSettings
 * @returns {Promise<{ cfg: Config, file: Config, layers: Layers }>} `file` is the settings without the page's
 *   local.web.json (what a reset goes back to); `layers` what each layer set. Throws as loadSettings does.
 */
export async function readSettings(arg, { factoryRoot, targetsDir = join(factoryRoot, 'targets'), pageDir = factoryRoot, local: isLocal = false }) {
  const file = targetFile(arg, targetsDir);
  const target = basename(file, '.mjs');
  // Your own settings (owner, Node folder, …) in a git-ignored local.mjs: over the shared defaults, under the target.
  const localFile = join(factoryRoot, 'local.mjs');
  const local = existsSync(localFile) ? await importTarget(localFile) : {};
  const targetFields = await importTarget(file);
  const page = readPage(pageDir);
  const merged = { ...DEFAULTS, ...config, ...local, ...targetFields, target };
  if (!merged.repo || !merged.baseBranch) throw new Error(`target ${target}: repo and baseBranch are required`);
  if (!merged.owner) throw new Error('owner is not set: put your GitHub login in local.mjs (see "Getting started" in the README)');
  const fromFiles = isLocal ? localSettings(merged) : merged;
  // With --local the page's model and budget are left in the file for the next Claude run, but do not apply.
  const applied = isLocal ? Object.fromEntries(Object.entries(page).filter(([key]) => !LOCAL_KEYS.includes(key))) : page;
  const cfg = { ...fromFiles, ...applied };
  // The list first: the page's choice of ways (checkSettings) is judged against it.
  const sources = privateSourcesRefusal(cfg.privateSources ?? [], cfg);
  if (sources) throw new Error(`target ${target}: ${sources}`);
  checkSettings(cfg, sourcesOf({ default: DEFAULTS, config, local, target: targetFields, page: applied }));
  if (cfg.webToken !== 'memory' && cfg.webToken !== 'file') throw new Error(`webToken must be 'memory' or 'file', not ${JSON.stringify(cfg.webToken)}`);
  if (cfg.webToken === 'file' && !(Number.isInteger(cfg.webPort) && cfg.webPort > 0)) {
    throw new Error(`webToken 'file' keeps the token per port, so it needs a fixed webPort, not ${JSON.stringify(cfg.webPort)}`);
  }
  // The page must never be reachable from the internet: only a private address in the home network.
  if (cfg.webHost !== null && cfg.webHost !== undefined) {
    if (!isHomeHost(cfg.webHost)) {
      throw new Error(`webHost must be null, 'lan' or a private IPv4 address of this machine (10.x, 172.16-31.x, 192.168.x), not ${JSON.stringify(cfg.webHost)}`);
    }
    if (cfg.webPort === null || cfg.webPort === undefined) throw new Error('webHost needs webPort: set webPort too, or webHost to null');
  }
  const skillsDir = join(factoryRoot, 'skills'); // the skills agents may use, loaded as a plugin
  const added = { runDir: cfg.runDir ?? join(factoryRoot, 'runs', target), ...(existsSync(skillsDir) ? { skillsDir } : {}) };
  return { cfg: { ...cfg, ...added }, file: { ...fromFiles, ...added }, layers: { default: DEFAULTS, config, local, target: targetFields, page } };
}

/**
 * Runs one report for each target a script works on: every target, one named target, or the one
 * whose repo the folder's origin remote points at. A target whose file cannot be loaded, or whose
 * report throws, gets `{ target, error }` and the others still run, one after another.
 * @template R
 * @param {string[]} argv `[]`, `[<target>]` or `['--current']`
 * @param {{ factoryRoot: string, remote: () => Promise<string> }} deps `remote` gives the origin URL; it is called only for --current
 * @param {(cfg: Config) => Promise<R>} reportOf one target's report
 * @returns {Promise<{ ok: boolean, report: (R | { target: string, error: string })[] }>} in name order; ok is false when any target failed
 * @throws when the target is unknown, or --current runs outside a target's folder
 */
export async function forEachTarget(argv, { factoryRoot, remote }, reportOf) {
  const targetsDir = join(factoryRoot, 'targets');
  const load = async (arg, target) => {
    try { return { target, cfg: await loadSettings(arg, { factoryRoot }) }; } catch (e) { return { target, error: e.message }; }
  };
  const all = () => Promise.all(targetNames(targetsDir).map((n) => load(n, n)));
  let chosen;
  if (argv[0] === '--current') {
    const url = await remote();
    const repo = repoOfRemote(url);
    const one = repo === null ? undefined : (await all()).find((t) => t.cfg && same(t.cfg.repo, repo));
    if (!one) throw new Error(`this folder is not a target: ${url || '(no origin remote)'}`);
    chosen = [one];
  } else if (argv[0] !== undefined) {
    chosen = [await load(argv[0], basename(targetFile(argv[0], targetsDir), '.mjs'))];
  } else {
    chosen = await all();
  }
  let ok = true;
  const report = [];
  for (const { target, cfg, error } of chosen) {
    try {
      if (!cfg) throw new Error(error);
      report.push(await reportOf(cfg));
    } catch (e) { ok = false; report.push({ target, error: e.message }); }
  }
  return { ok, report };
}

// 'lan', or an IPv4 address in 10/8, 172.16/12 or 192.168/16: not loopback, not link-local, not public.
function isHomeHost(host) {
  if (host === 'lan') return true;
  return typeof host === 'string' && /^\d+\.\d+\.\d+\.\d+$/.test(host) && isPrivateAddress(host)
    && !host.startsWith('127.') && !host.startsWith('169.254.');
}

/** @param {Pick<Config, 'repo' | 'remoteUrl'>} cfg */
export const cloneUrl = (cfg) => cfg.remoteUrl ?? `https://github.com/${cfg.repo}.git`;
