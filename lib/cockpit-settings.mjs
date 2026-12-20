// The cockpit's settings routes (ADR 0011): what the page reads and changes in the settings.
import { renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EDITABLE, FACTORY_KEYS, LOCAL_KEYS, PAGE_FILE, checkSettings, sourcesOf } from './settings.mjs';
import { unknownWays } from './sources.mjs';

/** @typedef {import('./cockpit-types.mjs').TargetRoutes} TargetRoutes */
/** @typedef {import('./cockpit-types.mjs').Settings} Settings */
/** @import { Config, Layers } from './settings.mjs' */

export const ERROR_MAX = 300;
/**
 * A 400 answer.
 * @param {string} error
 * @returns {{ status: 400, body: { error: string } }}
 */
export const bad = (error) => ({ status: 400, body: { error } });
/**
 * Whether a request body is anything but a JSON object.
 * @param {unknown} body
 * @returns {boolean}
 */
export const notObject = (body) => body === null || typeof body !== 'object' || Array.isArray(body);

const fileOnly = (key) => bad(`${key} can only be changed in the file`);
const localOnly = (key) => bad(`${key} is set by the local block in local.mjs while the factory runs with --local`);
/** The same JSON text: settings values are plain data. */
const sameValue = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Env values may hold secrets, so only its keys are shown.
const shownValue = (key, value) => (key === 'env' ? Object.fromEntries(Object.keys(value ?? {}).map((k) => [k, '…'])) : value);
// The page knows local.mjs as one source: a key from a target's part of it is local too.
const shownSource = (source) => (source === 'localTarget' ? 'local' : source ?? 'default');
// Every setting but the local block and functions.
const shownEntries = (cfg) => Object.entries(cfg).filter(([key, value]) => key !== 'local' && typeof value !== 'function');

// What the Repos page shows on a target's row already.
const ON_ROW = ['target', 'repo', 'baseBranch'];
/**
 * Whether a setting is a target's own that the page only shows: not one it may change, nor a factory-wide one.
 * @param {string} key
 * @returns {boolean}
 */
const perTarget = (key) => !Object.hasOwn(EDITABLE, key) && !FACTORY_KEYS.includes(key);
/**
 * One target's settings that the page only shows: not those it may change, nor the factory-wide ones.
 * @param {Config} cfg
 * @param {Layers} layers what each layer set
 * @returns {import('./cockpit-types.mjs').TargetInfo['settings']} env with its keys only
 */
export function targetSettings(cfg, layers) {
  const sources = sourcesOf(layers);
  return shownEntries(cfg).filter(([key]) => perTarget(key) && !ON_ROW.includes(key))
    .map(([key, value]) => ({ key, value: shownValue(key, value), source: shownSource(sources[key]) }));
}

/**
 * Writes `text` to `file` whole or not at all: first a temp file next to it, then a rename over it.
 * @param {string} file @param {string} text
 * @param {(path: string, text: string) => void} writeFile
 */
function writeWhole(file, text, writeFile) {
  const temp = `${file}.${process.pid}.tmp`;
  try {
    writeFile(temp, text);
    renameSync(temp, file);
  } catch (e) {
    rmSync(temp, { force: true });
    throw e;
  }
}

/**
 * The settings routes. A change writes local.web.json and goes on `cfg` itself unless its key applies only after a restart.
 * With several targets a change goes on every one's cfg, and is refused when one of them cannot take it.
 * @param {{ cfg: Config, settings?: { dir: string, file: Config, layers: Layers, others?: { cfg: Config, file: Config, layers: Layers }[] }, writeFile?: (path: string, text: string) => void,
 *   log: (line: string) => void }} deps
 *   `settings` is what readSettings gave: `dir` is the factory folder, where local.web.json is written;
 *   `others` the other targets' settings. The list shows this target's.
 *   `writeFile` writes a file, writeFileSync when left out.
 * @returns {Pick<TargetRoutes, 'GET /api/settings' | 'PATCH /api/settings' | 'DELETE /api/settings/:key'>}
 */
export function settingsRoutes({ cfg, settings, writeFile = writeFileSync, log }) {
  // The page's changes as local.web.json holds them; the running cfg has all but the `restart` ones on top of the file settings.
  /** @type {Record<string, unknown>} */
  let page = { ...(settings?.layers.page ?? {}) };
  // With --local the local block sets these: the page's values for them stay in the file for a Claude run but do not apply.
  const localOwned = (key) => Boolean(cfg.localRun) && LOCAL_KEYS.includes(key);
  const fileValue = (key) => /** @type {Record<string, unknown> | undefined} */ (settings?.file)?.[key];
  // Which layer sets each key once the page holds `held`.
  const sourcesWith = (/** @type {Record<string, unknown>} */ held, layers = settings?.layers) => sourcesOf({ ...(layers ?? { default: {}, config: {}, local: {}, target: {} }), page: held });
  const others = settings?.others ?? [];
  // The startup checks on every target's settings once the page holds `held`; `running(file)` is what changes on a cfg.
  // Throws what is wrong, naming the target when it is another one's.
  const checkAll = (/** @type {Record<string, unknown>} */ held, /** @type {(file: any) => Record<string, unknown>} */ running) => {
    checkSettings(/** @type {Config} */ ({ ...cfg, ...held, ...running(settings?.file) }), sourcesWith(held));
    for (const o of others) {
      try { checkSettings(/** @type {Config} */ ({ ...o.cfg, ...held, ...running(o.file) }), sourcesWith(held, o.layers)); } catch (e) { throw new Error(`${o.cfg.target}: ${e.message}`); }
    }
    // A way chosen for a private source must name one of some target's sources (ADR 0013).
    const unknown = unknownWays(/** @type {Record<string, string> | undefined} */ (held.privateSourceWays), [cfg, ...others.map((o) => o.cfg)]);
    if (unknown) throw new Error(`${unknown} (${PAGE_FILE})`);
  };
  /** @returns {{ status: 200, body: Settings }} */
  const settingsList = () => {
    const sources = sourcesWith(page);
    const list = shownEntries(cfg).map(([key, value]) => ({
      key, value: shownValue(key, Object.hasOwn(page, key) && !localOwned(key) ? page[key] : value),
      source: localOwned(key) ? 'local' : shownSource(sources[key]), editable: Object.hasOwn(EDITABLE, key) && !localOwned(key), applies: EDITABLE[key]?.applies ?? 'restart',
      ...(Object.hasOwn(EDITABLE, key) ? { fileValue: fileValue(key) } : {}), ...(perTarget(key) ? { perTarget: /** @type {const} */ (true) } : {}),
    }));
    // A change of a `restart` key is saved, and runs only after a restart.
    const restartNeeded = Object.keys(EDITABLE).filter((key) => EDITABLE[key].applies === 'restart'
      && !sameValue(Object.hasOwn(page, key) ? page[key] : fileValue(key), cfg[key]));
    return { status: 200, body: { settings: list, restartNeeded } };
  };
  // Saves the page's changes whole, then puts all but the `restart` ones on every cfg: `running(file)` gives them for a
  // target's file settings. Null when it worked, else the 500 answer.
  const save = (/** @type {Record<string, unknown>} */ next, /** @type {(file: any) => Record<string, unknown>} */ running) => {
    try {
      writeWhole(join(settings?.dir ?? '.', PAGE_FILE), `${JSON.stringify(next, null, 2)}\n`, writeFile);
    } catch (e) {
      return { status: 500, body: { error: `could not save ${PAGE_FILE}: ${e?.message ?? e}`.slice(0, ERROR_MAX) } };
    }
    page = next;
    for (const t of [{ cfg, file: settings?.file }, ...others]) {
      for (const [key, value] of Object.entries(running(t.file))) if (EDITABLE[key].applies !== 'restart') t.cfg[key] = value;
    }
    return null;
  };
  return {
    // Every setting, with its value, the layer that set it, and whether the page may change it (ADR 0011). A target's own
    // that the page only shows carries `perTarget`: the Repos page shows those, Settings the rest.
    'GET /api/settings': () => settingsList(),
    // Changes operating settings only: the server refuses the others, whatever the page sends. The startup checks
    // run on the result, and nothing is saved or changed unless every key passes.
    'PATCH /api/settings': ({ body }) => {
      if (notObject(body) || !Object.keys(body).length) return bad('send the settings to change as a JSON object');
      for (const key of Object.keys(body)) if (!Object.hasOwn(EDITABLE, key)) return fileOnly(key);
      for (const key of Object.keys(body)) if (localOwned(key)) return localOnly(key);
      for (const [key, value] of Object.entries(body)) {
        const wrong = EDITABLE[key].check(value);
        if (wrong) return bad(wrong);
      }
      try {
        checkAll({ ...page, ...body }, () => body);
      } catch (e) {
        return bad(e.message);
      }
      const failed = save({ ...page, ...body }, () => body);
      if (failed) return failed;
      for (const [key, value] of Object.entries(body)) log(`cockpit: set ${key} to ${JSON.stringify(value)}`);
      return settingsList();
    },
    // Takes a page change back: the key leaves local.web.json, and the file settings' value is used again.
    'DELETE /api/settings/:key': ({ params }) => {
      const { key } = params;
      if (!Object.hasOwn(EDITABLE, key)) return fileOnly(key);
      if (localOwned(key)) return localOnly(key);
      if (!Object.hasOwn(page, key)) return { status: 404, body: { error: `${key} is not changed on the page` } };
      const { [key]: _, ...rest } = page;
      try {
        checkAll(rest, (file) => ({ [key]: file?.[key] }));
      } catch (e) {
        return bad(e.message);
      }
      const failed = save(rest, (file) => ({ [key]: file?.[key] }));
      if (failed) return failed;
      log(`cockpit: reset ${key} to ${JSON.stringify(fileValue(key))}`);
      return settingsList();
    },
  };
}
