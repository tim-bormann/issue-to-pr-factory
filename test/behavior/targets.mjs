// One factory with several targets, in one world: each target has its own repo in the fake GitHub (so its own #1),
// its own origin, run folder and Claude script. local.mjs and targets/ lie in the world, so a bare start works.
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { world } from './world.mjs';

const OWNER = 'dennis-brutski';

/**
 * @param {string[]} names the files in targets/
 * @param {{ local?: Record<string, unknown>, targets?: Record<string, Record<string, unknown>> }} [opts] local: more for
 *   local.mjs, its `targets` part too; targets: more settings for one target's file, by name
 */
export async function targetsWorld(names, { local = {}, targets = {} } = {}) {
  const w = await world();
  const settingsDir = join(w.dir, 'settings');
  mkdirSync(join(settingsDir, 'targets'), { recursive: true });
  writeFileSync(join(settingsDir, 'local.mjs'), `export default ${JSON.stringify({ owner: OWNER, ownerName: 'Dennis', pollSec: 1, webPort: null, ...local })};\n`);
  const repoOf = (name) => `${OWNER}/${name}`;
  const of = (s, name) => s.repos[repoOf(name)];
  w.change((s) => { s.repos = Object.fromEntries(names.map((n) => [repoOf(n), { items: [], nextNumber: 1, repoLabels: s.repoLabels }])); });

  const target = (name) => {
    const dir = join(w.dir, `target-${name}`), origin = join(dir, 'origin.git'), runDir = join(dir, 'run');
    const script = join(dir, 'claude-script.json'), log = join(dir, 'claude-log.jsonl');
    mkdirSync(dir);
    cpSync(w.origin, origin, { recursive: true });
    writeFileSync(script, '{}'); writeFileSync(log, '');
    writeFileSync(join(settingsDir, 'targets', `${name}.mjs`), `export default ${JSON.stringify({ repo: repoOf(name), baseBranch: 'master', remoteUrl: origin, runDir,
      testDirs: ['test/'], setupHosts: [], checks: [['node', ['--test']]], env: { FAKE_CLAUDE_SCRIPT: script, FAKE_CLAUDE_LOG: log }, ...targets[name] })};\n`);
    return {
      name, runDir,
      /** A new issue with agent:implement, and what its Claude sessions do. Call it before start, or once no session of the target runs. */
      issue(steps, { title = `Change ${name}`, labels = ['agent:implement'] } = {}) {
        let n;
        w.change((s) => {
          const own = of(s, name), at = new Date().toISOString();
          n = own.nextNumber++;
          own.items.push({ number: n, kind: 'issue', title, body: 'Do it.', author: OWNER, state: 'OPEN', labels,
            labelEvents: labels.map((label) => ({ label, actor: OWNER, at })), comments: [], assignees: [OWNER] });
          const all = JSON.parse(readFileSync(script, 'utf8'));
          writeFileSync(script, JSON.stringify({ ...all, [n]: steps }));
        });
        return n;
      },
      item: (n) => of(w.state(), name).items.find((i) => i.number === n),
      has: (n, label) => of(w.state(), name).items.find((i) => i.number === n).labels.includes(label),
      calls: () => readFileSync(log, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)),
    };
  };
  return { ...w, settingsDir, targets: Object.fromEntries(names.map((n) => [n, target(n)])),
    /** Starts the factory with these arguments; none is a bare `npm start`. @param {string[]} [args] */
    serve: (args = []) => w.start([], { args, env: { FACTORY_SETTINGS_DIR: settingsDir } }) };
}
