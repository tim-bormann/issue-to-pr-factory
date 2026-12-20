import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { config } from '../config.mjs';
import { same } from './text.mjs';
import { approversOf, botOf } from './accounts.mjs';
import { isPrivateAddress } from './web-auth.mjs';
import { privateSourcesRefusal, waysRefusal, unknownWays, WAYS } from './sources.mjs';

const NAME = /^[a-z0-9][a-z0-9-]*$/;

/** The gh folder the bot is logged in to: under ~/.config/gh, which Claude Code's sandbox and the agents' bwrap hide. */
const botGhDir = () => join(homedir(), '.config', 'gh', 'factory');

// Defaults kept here rather than in config.mjs; config.mjs, local.mjs and the target go over them.
// maxParallelChecks: how many check runs (checks, held-out checks, test files on the base) go at once
// across the factory's runs. The full checks use every core, so two at once each take about twice as long.
// webPort: the port of the cockpit page on 127.0.0.1; null = no page, 0 = any free port. One factory serves every
// target, but a second one may serve others: it finds 4711 taken, takes a free port and says so.
// webHost: the page also over HTTPS in the home network (ADR 0011); null = this machine only,
// 'lan' = the machine's one private address, or a private IPv4 address of this machine.
// privateSourceWays: the way the cockpit page chose for a private source, by its URL, over the settings
// files' (ADR 0013); empty unless the page set one.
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

// The keys that are the factory's for every target (ADR 0012): set in local.mjs, not in a target file or a target's part.
export const FACTORY_KEYS = ['owner', 'ownerName', 'bot', 'pollSec', 'maxParallel', 'maxParallelChecks', 'webPort', 'webHost', 'webToken', 'local'];

/** @typedef {'default' | 'config' | 'local' | 'target' | 'localTarget' | 'page'} Source localTarget: the target's part of local.mjs */
/** @typedef {Record<Exclude<Source, 'localTarget'>, Record<string, unknown>> & { localTarget?: Record<string, unknown> }} Layers
 *  the settings each layer sets, from first to last */

/**
 * Which layer set each key: the last one that has it, even as undefined.
 * @param {Layers} layers
 * @returns {Record<string, Source>} keys no layer sets are left out
 */
export function sourcesOf(layers) {
  /** @type {Record<string, Source>} */
  const sources = {};
  for (const source of /** @type {Source[]} */ (['default', 'config', 'local', 'target', 'localTarget', 'page'])) {
    for (const key of Object.keys(layers[source] ?? {})) sources[key] = source;
  }
  return sources;
}

// The file each layer's settings are in, for a message that says where to change one; the target's when unknown.
const fileOf = (source, target) => ({ page: PAGE_FILE, local: 'local.mjs', localTarget: 'local.mjs', config: 'config.mjs' })[source] ?? `targets/${target}.mjs`;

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
  // A way chosen for a private source must name one of the list's sources and be usable there (ADR 0013).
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
 * The settings a run gets: the defaults in config.mjs, then local.mjs, then the target file, then the target's part of local.mjs,
 * then the local block with --local. Fields whose default is null or [] get their real type here.
 * loadSettings always sets repo, baseBranch and target; they are optional for callers that pass only the defaults.
 * bot and approvers are resolved: the owner and [owner] when unset. botGhDir is the bot's gh folder, null when no bot is set
 * (gh and git then go as the owner, as with one account).
 * @typedef {Omit<typeof config, 'owner' | 'ownerName' | 'remoteUrl' | 'runDir' | 'heldOutDir' | 'maxBudgetUsd'
 *   | 'protectedFiles' | 'protectedDirs' | 'testDirs' | 'testSupport' | 'turns' | 'setupHosts' | 'bot' | 'approvers'> & {
 *   owner: string, ownerName: string | null, remoteUrl: string | null, runDir: string, heldOutDir: string | null,
 *   bot?: string | null, approvers?: string[] | null, botGhDir?: string | null,
 *   setupHosts: string[] | null,
 *   maxBudgetUsd: number | null, turns: Record<string, number>,
 *   protectedFiles: string[], protectedDirs: string[], testDirs: string[], testSupport: string[],
 *   repo?: string, baseBranch?: string, target?: string, maxParallelChecks?: number, webPort?: number | null, webHost?: string | null,
 *   privateSourceWays?: Record<string, string>, webToken?: 'memory' | 'file',
 *   skillsDir?: string, imagesDir?: string, localRun?: boolean, paused?: boolean, autoMerge?: boolean, planUsageUrl?: string, longStepMs?: [number, number],
 *   local?: { baseUrl?: string, model?: string, env?: Record<string, string> } & Record<string, unknown>,
 * }} Config
 */

/**
 * The factory's arguments: the targets to serve and --local. A misspelt option throws,
 * so the factory never runs on Claude by mistake.
 * @param {string[]} argv
 * @returns {{ targets: string[], local: boolean }} no targets: every target that is not paused
 */
export function parseFactoryArgs(argv) {
  const { values, positionals } = parseArgs({ args: argv, options: { local: { type: 'boolean', default: false } }, allowPositionals: true, strict: true });
  return { targets: positionals, local: values.local };
}

// A layer without `targets`: only the top of local.mjs holds the targets part, and `targets` never ends up in cfg.
/** @param {Record<string, any>} fields @returns {Record<string, any>} */
const withoutTargets = ({ targets: _, ...fields }) => fields;
// A plain object, or null/undefined for none: what the targets part and each target's part in it must be.
const objectOrNone = (v) => v === null || v === undefined || (typeof v === 'object' && !Array.isArray(v));

// --local: the local block goes over everything, the target too, since its model names
// mean Claude models. claude finds the local server through the environment.
/** @param {Config} cfg @returns {Config} */
function localSettings(cfg) {
  const { baseUrl, ...block } = withoutTargets(cfg.local ?? {});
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
    if (names.length > 1) throw new Error(`more than one target, name one: ${names.join(', ')}`);
    file = join(targetsDir, `${names[0]}.mjs`);
  } else if (arg.includes('/') || arg.endsWith('.mjs')) {
    if (arg.endsWith('.mjs') && existsSync(resolve(arg))) file = resolve(arg);
  } else if (NAME.test(arg) && names.includes(arg)) {
    file = join(targetsDir, `${arg}.mjs`);
  }
  if (!file) throw new Error(`unknown target "${arg}". Available: ${names.join(', ') || '(none)'}`);
  return file;
}

// The factory-wide keys a layer sets, in FACTORY_KEYS order.
const factoryKeysIn = (fields) => FACTORY_KEYS.filter((key) => Object.hasOwn(fields, key));

// Your own settings (owner, Node folder, …) in a git-ignored local.mjs: over the shared defaults, under the target.
// Its targets part holds each target's own settings, over the target file (ADR 0012).
// names: every target there is, to find a part with a misspelt name.
async function readLocal(settingsDir, names) {
  const file = join(settingsDir, 'local.mjs');
  const { targets: parts, ...local } = existsSync(file) ? await importTarget(file) : {};
  // A part of the wrong kind, or a misspelt name, would drop that target's settings, held-out checks among them, without a word.
  if (!objectOrNone(parts)) throw new Error('local.mjs: targets must be an object');
  for (const [name, part] of Object.entries(parts ?? {})) {
    if (!objectOrNone(part)) throw new Error(`local.mjs: targets.${name} must be an object`);
    if (!names.includes(name)) throw new Error(`local.mjs: targets.${name} has no targets/${name}.mjs`);
  }
  const factoryWarnings = [
    // One factory for all targets cannot pick a target's settings from its command line: they would silently not apply.
    ...(existsSync(file) && readFileSync(file, 'utf8').includes('process.argv')
      ? ["local.mjs reads process.argv: move each target's settings into its part of targets in local.mjs (targets: { '<target>': { … } }), as one factory will serve every target"] : []),
  ];
  return { local, parts: parts ?? {}, factoryWarnings };
}

// The layers of one target, not yet checked, and a warning for each factory-wide key they set.
async function readLayers(file, { local, parts }) {
  const target = basename(file, '.mjs');
  const localTarget = withoutTargets(parts[target] ?? {});
  const targetFields = withoutTargets(await importTarget(file));
  const warnings = [
    ...factoryKeysIn(targetFields).map((key) => `targets/${target}.mjs sets ${key}, which is the factory's for every target: set it in local.mjs`),
    ...factoryKeysIn(localTarget).map((key) => `local.mjs targets.${target} sets ${key}, which is the factory's for every target: set it in local.mjs, outside targets`),
  ];
  return { target, local, targetFields, localTarget, warnings };
}

/**
 * Where the settings are. settingsDir: the folder of local.mjs and targets/ (default: factoryRoot); pageDir: the folder of
 * local.web.json (default: factoryRoot). The behaviour tests give the factory its own.
 * @typedef {{ factoryRoot: string, settingsDir?: string, targetsDir?: string, pageDir?: string, local?: boolean }} ReadOpts
 */

// `arg` is a target name (targets/<name>.mjs), a path to an .mjs file, or nothing when exactly one target exists.
// Its fields go on top of the shared defaults in config.mjs. The factory itself reads all it serves with readTargets.
/**
 * Reads local.mjs, one target file and the target's part of local.mjs over the shared defaults, then the cockpit page's local.web.json.
 * @param {string | undefined} arg
 * @param {ReadOpts} opts
 * @returns {Promise<Config>} throws when the target is unknown, a required field is missing or a check fails
 */
export async function loadSettings(arg, opts) {
  return (await readSettings(arg, opts)).cfg;
}

/** @typedef {{ cfg: Config, file: Config, layers: Layers, warnings: string[] }} TargetSettings one target's settings, as readSettings gives them */

/**
 * The settings as loadSettings gives them, with what the cockpit page needs to show and reset them.
 * @param {string | undefined} arg
 * @param {ReadOpts} opts
 * @returns {Promise<TargetSettings & { factoryWarnings: string[] }>} `file` is the settings without the page's
 *   local.web.json (what a reset goes back to); `layers` what each layer set; `warnings` what the factory says at start
 *   about this target (factory-wide keys set for it), `factoryWarnings` about itself (a local.mjs that reads process.argv). Throws as loadSettings does.
 */
export async function readSettings(arg, { factoryRoot, settingsDir = factoryRoot, targetsDir = join(settingsDir, 'targets'), pageDir = factoryRoot, local: isLocal = false }) {
  const file = targetFile(arg, targetsDir);
  const { factoryWarnings, ...own } = await readLocal(settingsDir, [...targetNames(targetsDir), basename(file, '.mjs')]);
  const layers = await readLayers(file, own);
  return { ...settingsOf(layers, { factoryRoot, page: readPage(pageDir), isLocal }), factoryWarnings };
}

/**
 * The settings of every target one factory serves (ADR 0012).
 * @param {string[]} names target names or paths to .mjs files, served in this order, paused or not;
 *   none: every target in targets/ whose part of local.mjs does not say `paused: true`
 * @param {ReadOpts} opts
 * @returns {Promise<{ targets: TargetSettings[], failed: { target: string, error: string }[], paused: string[], factoryWarnings: string[] }>}
 *   `failed` the targets left out because their own settings are wrong; `paused` the paused targets not served;
 *   `factoryWarnings` as for readSettings
 * @throws when a name is unknown, local.mjs or local.web.json is broken, no target can be served, or, serving several,
 *   a target sets a factory-wide key
 */
export async function readTargets(names, { factoryRoot, settingsDir = factoryRoot, targetsDir = join(settingsDir, 'targets'), pageDir = factoryRoot, local: isLocal = false }) {
  const all = targetNames(targetsDir);
  const named = [...new Set(names.map((name) => targetFile(name, targetsDir)))];
  const nameOf = (file) => basename(file, '.mjs');
  // A target's name is its run folder and its routes: two files cannot share one.
  const twice = named.map(nameOf).find((name, i, list) => list.indexOf(name) !== i);
  if (twice !== undefined) throw new Error(`two targets are named ${twice}: rename one of the files`);
  if (!named.length && !all.length) throw new Error('no targets in targets/');
  const { factoryWarnings, ...own } = await readLocal(settingsDir, [...all, ...named.map(nameOf)]);
  const isPaused = (name) => own.parts[name]?.paused === true;
  const files = named.length ? named : all.filter((name) => !isPaused(name)).map((name) => join(targetsDir, `${name}.mjs`));
  if (!files.length) throw new Error(`every target is paused: ${all.join(', ')}. Name one to serve it: npm start -- ${all[0]}`);
  const page = readPage(pageDir);
  /** @type {{ target: string, error: string }[]} */
  const failed = [];
  // What is wrong with one target's settings leaves out that target only.
  const each = async (list, target, fn) => (await Promise.all(list.map(async (x) => {
    try { return [await fn(x)]; } catch (e) { failed.push({ target: target(x), error: e.message }); return []; }
  }))).flat();
  const layers = await each(files, nameOf, (file) => readLayers(file, own));
  // With one target such a key still applies (a warning); with several, whose would it be?
  const misplaced = files.length > 1 ? layers.flatMap((l) => l.warnings) : [];
  if (misplaced.length) throw new Error(misplaced.join('; '));
  const targets = await each(layers, (l) => l.target, (l) => settingsOf(l, { factoryRoot, page, isLocal }));
  if (!targets.length) {
    // An error every target has (no owner, say) is the factory's: said once.
    const errors = [...new Set(failed.map((f) => f.error))];
    throw new Error(errors.length === 1 ? errors[0] : failed.map((f) => `${f.target}: ${f.error}`).join('; '));
  }
  const order = files.map(nameOf);
  failed.sort((a, b) => order.indexOf(a.target) - order.indexOf(b.target));
  // The page's ways are one file for every target: one for a source no served target lists is said, not refused,
  // since it may be a paused target's (ADR 0013).
  const unknown = unknownWays(/** @type {Record<string, string> | undefined} */ (page.privateSourceWays), targets.map((t) => t.cfg));
  return { targets, failed, paused: all.filter((name) => isPaused(name) && !order.includes(name)), factoryWarnings: unknown ? [...factoryWarnings, `${unknown} this factory serves (${PAGE_FILE}); no run takes it`] : factoryWarnings };
}

/**
 * The targets in targets/ that the factory does not serve, for the cockpit's Repos page. Loads their files.
 * @param {string[]} served the names of the served targets
 * @param {ReadOpts} opts
 * @returns {Promise<{ target: string, paused: boolean, settings: TargetSettings | null, error: string | null }[]>} in name
 *   order; `settings` is null when they cannot be read, and `error` says why
 * @throws when local.mjs or local.web.json is broken
 */
export async function readOthers(served, { factoryRoot, settingsDir = factoryRoot, targetsDir = join(settingsDir, 'targets'), pageDir = factoryRoot, local: isLocal = false }) {
  const all = targetNames(targetsDir);
  const { factoryWarnings: _, ...own } = await readLocal(settingsDir, [...all, ...served]);
  const page = readPage(pageDir);
  return Promise.all(all.filter((name) => !served.includes(name)).map(async (target) => {
    const paused = own.parts[target]?.paused === true;
    try {
      const layers = await readLayers(join(targetsDir, `${target}.mjs`), own);
      return { target, paused, settings: settingsOf(layers, { factoryRoot, page, isLocal }), error: null };
    } catch (e) { return { target, paused, settings: null, error: e.message }; }
  }));
}

// One target's settings from its layers, checked. Throws what is wrong with them.
/** @returns {TargetSettings} */
function settingsOf({ target, local, targetFields, localTarget, warnings }, { factoryRoot, page, isLocal }) {
  const merged = { ...DEFAULTS, ...config, ...local, ...targetFields, ...localTarget, target };
  if (!merged.repo || !merged.baseBranch) throw new Error(`target ${target}: repo and baseBranch are required`);
  if (!merged.owner) throw new Error('owner is not set: put your GitHub login in local.mjs (see "Getting started" in the README)');
  const login = (v) => typeof v === 'string' && v.trim() !== '';
  if (merged.bot !== null && merged.bot !== undefined && !login(merged.bot))
    throw new Error(`bot must be null or a GitHub login, not ${JSON.stringify(merged.bot)}: set it in local.mjs`);
  if (merged.approvers !== null && merged.approvers !== undefined && !(Array.isArray(merged.approvers) && merged.approvers.length && merged.approvers.every(login)))
    throw new Error(`approvers must be null or a list of GitHub logins, not ${JSON.stringify(merged.approvers)}: set it in local.mjs`);
  // git asks a credential helper only over https, so over SSH a push would go out with the person's key, not as the bot.
  // A local path has no GitHub account to push as: this system's absolute path, on Windows C:\... (ADR 0014).
  if (login(merged.bot) && merged.remoteUrl && !/^(https:\/\/|file:\/\/)/.test(merged.remoteUrl) && !isAbsolute(merged.remoteUrl))
    throw new Error(`remoteUrl must be an https URL when bot is set, not ${JSON.stringify(merged.remoteUrl)}: git gives the bot's login to a push only through a credential helper, which it asks only over https, so this push would go out with your own SSH key. Set remoteUrl to https://github.com/${merged.repo}.git or null in local.mjs or the target file`);
  const fromFiles = isLocal ? localSettings(merged) : merged;
  // With --local the page's model and budget are left in the file for the next Claude run, but do not apply.
  const applied = isLocal ? Object.fromEntries(Object.entries(page).filter(([key]) => !LOCAL_KEYS.includes(key))) : page;
  const cfg = { ...fromFiles, ...applied };
  // The list first: the page's choice of ways (checkSettings) is judged against it.
  const sources = privateSourcesRefusal(cfg.privateSources ?? [], cfg);
  if (sources) throw new Error(`target ${target}: ${sources}`);
  checkSettings(cfg, sourcesOf({ default: DEFAULTS, config, local, target: targetFields, localTarget, page: applied }));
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
  // Without a bot, the owner is the bot and the one approver, and gh and git go as the owner, as with one account.
  const accounts = { bot: botOf(cfg), approvers: approversOf(cfg), botGhDir: cfg.bot ? botGhDir() : null };
  const added = { runDir: cfg.runDir ?? join(factoryRoot, 'runs', target), ...accounts, ...(existsSync(skillsDir) ? { skillsDir } : {}) };
  return { cfg: { ...cfg, ...added }, file: { ...fromFiles, ...added }, layers: { default: DEFAULTS, config, local, target: targetFields, localTarget, page }, warnings };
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
