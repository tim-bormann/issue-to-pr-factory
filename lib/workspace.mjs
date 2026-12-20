import { existsSync, readdirSync, readFileSync, writeFileSync, mkdirSync, mkdtempSync, realpathSync, statSync, lstatSync, chmodSync, cpSync, rmSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname, basename, isAbsolute } from 'node:path';
import { run } from './exec.mjs';
import { bwrapArgs, pick, gitIdentityEnv, resolveGitIdentity } from './confine.mjs';
import { branchFor, worktreeFor, issueOfWorktree } from './names.mjs';

// Agents can write to the clone's .git. These flags make sure nothing they
// left in its hooks or fsmonitor config runs with the factory's rights.
const SAFE = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'advice.graftFileDeprecated=false'];
// Replace refs and a grafts file make git read other commits than the real ones,
// which can hide what a branch changes. The factory's git ignores both.
const SAFE_ENV = { GIT_NO_REPLACE_OBJECTS: '1', GIT_GRAFT_FILE: '/dev/null' };

// The confined upload-pack's command line is long and says nothing useful in an error.
// Nor do git's hint lines, which some git versions print whatever the advice settings say.
const unhinted = (text) => text.split('\n').filter((l) => !l.startsWith('hint:')).join('\n');
const failed = (args, r) => new Error(`git ${args.map((a) => (a.startsWith("'bwrap'") ? '(confined)' : a)).join(' ')} failed: ${unhinted(r.stderr || r.stdout).trim().slice(0, 1000)}`);

// The factory's own clone of the target, next to the agents' clone. Only it talks to GitHub (fetch, ls-remote,
// push), with your git credentials; a push goes out with the bot's when one is set. No agent can write it, so its config is the one git made when it cloned.
const upstreamOf = (root) => join(root, 'upstream.git');
// The run folder of a clone (<root>/repo) or one of its worktrees (<root>/worktrees/<name>).
const rootOf = (dir) => (basename(dirname(dir)) === 'worktrees' ? dirname(dirname(dir)) : dirname(dir));

// Git in a repo only the factory writes: its own clone, a scratch repo.
async function ownGit(dir, args, { allowFail = false, config = [], env = {} } = {}) {
  const r = await run('git', ['-C', dir, ...SAFE, ...config, ...args], { env: { ...SAFE_ENV, ...env }, timeoutMs: 300_000 });
  if (r.code !== 0 && !allowFail) throw failed(args, r);
  return r;
}

// What the factory's confined git sees of its environment: no tokens, no sockets. Its own list, apart from the
// agents' and the checks' (docs/adr/0005-the-factorys-git-runs-confined.md).
const GIT_PASSED_ON = ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TZ'];
// root: the target's run folder, whose identity commits get (confine.mjs gitIdentityEnv).
const gitEnv = async (root) => ({ ...pick(process.env, GIT_PASSED_ON), ...SAFE_ENV, ...(await gitIdentityEnv(root)) });

// Agents can write the clone's git data, and the config check before each command leaves a short window,
// so git in the clone and its worktrees may run whatever that config says. It runs confined: no network,
// home folder and /run hidden, writes only to dir, the clone's git data and `write`.
// On Windows there is no bwrap (ADR 0014): the same git, with the same SAFE flags and only the same variables
// plus what Windows needs to start it. No profile folder, so git reads no global config, as with home hidden.
// raw: the output comes as `bytes`, not text.
const WINDOWS = process.platform === 'win32';
const WINDOWS_GIT_PASSED_ON = ['SystemRoot', 'PATHEXT', 'TEMP', 'TMP'];
async function git(dir, args, { allowFail = false, write = [], raw = false } = {}) {
  const root = rootOf(dir);
  if (WINDOWS) {
    const r = await run('git', ['-C', dir, ...SAFE, ...args], { env: { ...pick(process.env, WINDOWS_GIT_PASSED_ON), ...(await gitEnv(root)) }, inheritEnv: false, timeoutMs: 300_000, raw });
    if (r.code !== 0 && !allowFail) throw failed(args, r);
    return r;
  }
  const box = bwrapArgs({ dir, network: false, read: [upstreamOf(root)], write: [join(root, 'repo', '.git'), ...write], env: await gitEnv(root) });
  const r = await run('bwrap', [...box, '--', 'git', '-C', dir, ...SAFE, ...args], { timeoutMs: 300_000, raw });
  if (r.code !== 0 && !allowFail) throw failed(args, r);
  return r;
}

// Runs share both clones, and two fetches at once fight over their ref locks: one at a time.
// shortcut: one queue for the whole process; per clone if one process ever serves several targets.
let fetchQueue = Promise.resolve();
function queued(fn) {
  const r = fetchQueue.then(fn);
  fetchQueue = r.catch(() => {});
  return r;
}

// The base and every branch, from GitHub into the factory's clone, then from there into the agents' clone.
const fetchAll = (root) => queued(async () => {
  await ownGit(upstreamOf(root), ['fetch', '-q', '--prune', 'origin', '+refs/heads/*:refs/heads/*']);
  await git(join(root, 'repo'), ['fetch', '-q', '--prune', upstreamOf(root), '+refs/heads/*:refs/remotes/origin/*']);
});

// One commit, the same way. A commit's name is its content's hash, so the one that arrives is the right one.
const fetchCommit = (root, sha) => queued(async () => {
  await ownGit(upstreamOf(root), ['fetch', '-q', 'origin', sha]);
  await git(join(root, 'repo'), ['fetch', '-q', upstreamOf(root), sha]);
});

// The factory's clone takes a checked commit from the agents' clone. git serves it with upload-pack, which reads
// the agents' clone's config, so upload-pack runs confined. git appends the clone's path to this command.
// On Windows it runs unconfined, with the SAFE flags (ADR 0014); git runs the command through its own sh there too.
async function confinedUploadPack(root) {
  const box = WINDOWS ? [] : ['bwrap', ...bwrapArgs({ dir: join(root, 'repo'), network: false, env: await gitEnv(root) }), '--'];
  const quote = (a) => `'${String(a).replaceAll("'", "'\\''")}'`;
  return [...box, 'git', ...SAFE, '-c', 'uploadpack.allowAnySHA1InWant=true', 'upload-pack'].map(quote).join(' ');
}

export function paths(root, n) {
  return {
    clone: join(root, 'repo'),
    worktree: join(root, 'worktrees', worktreeFor(n)),
    logs: join(root, 'logs', worktreeFor(n)),
    branch: branchFor(n),
  };
}

// A clone that does not exist yet has no config an agent changed, so it is made unconfined.
async function cloneInto(remoteUrl, dir, flags = []) {
  mkdirSync(dirname(dir), { recursive: true });
  const r = await run('git', [...SAFE, 'clone', '-q', ...flags, remoteUrl, dir], { env: SAFE_ENV, timeoutMs: 600_000 });
  if (r.code !== 0) throw new Error(`git clone failed: ${r.stderr.trim().slice(0, 1000)}`);
}

export async function ensureClone(root, remoteUrl) {
  const clone = join(root, 'repo');
  const fresh = !existsSync(join(clone, '.git'));
  if (!existsSync(join(upstreamOf(root), 'HEAD'))) await cloneInto(remoteUrl, upstreamOf(root), ['--bare']);
  if (fresh) await cloneInto(remoteUrl, clone);
  else await fetchAll(root);
}

// Every file on the remote base branch, and every folder with a trailing slash.
export async function pathsOnBase(clone, baseBranch) {
  const files = (await git(clone, ['ls-tree', '-r', '--name-only', '-z', `origin/${baseBranch}`])).stdout.split('\0').filter(Boolean);
  const out = new Set(files);
  for (const f of files) for (let i = f.indexOf('/'); i !== -1; i = f.indexOf('/', i + 1)) out.add(f.slice(0, i + 1));
  return out;
}

// Which of `list` the base branch's top .gitignore ignores; a folder counts when the files in it are.
// git judges it in an empty scratch repo, so the clone's stale checkout and its .git/info/exclude play no part.
// shortcut: only the top .gitignore; read nested ones too if a target ever relies on them.
export async function ignoredOnBase(clone, baseBranch, list) {
  const r = await git(clone, ['show', `origin/${baseBranch}:.gitignore`], { allowFail: true });
  if (r.code !== 0 || !list.length) return new Set();
  const scratch = mkdtempSync(join(tmpdir(), 'factory-ignore-'));
  try {
    await ownGit(scratch, ['init', '-q']);
    writeFileSync(join(scratch, '.gitignore'), r.stdout);
    const probe = (p) => (p.endsWith('/') ? `${p}x` : p);
    const out = await ownGit(scratch, ['-c', 'core.excludesFile=/dev/null', 'check-ignore', '--no-index', '--', ...list.map(probe)], { allowFail: true });
    const hits = new Set(out.stdout.split('\n').filter(Boolean));
    return new Set(list.filter((p) => hits.has(probe(p))));
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}

export async function hasRemoteBranch(clone, baseBranch) {
  return (await git(clone, ['rev-parse', '-q', '--verify', `refs/remotes/origin/${baseBranch}`], { allowFail: true })).code === 0;
}

export async function ensureWorktree(root, n, baseBranch) {
  const p = paths(root, n);
  // The sandbox also guards the clone's .git/config through a placeholder lock.
  const lock = join(p.clone, '.git', 'config.lock');
  if (isPlaceholder(lock)) rmSync(lock);
  await fetchAll(root);
  if (existsSync(p.worktree)) { await checkGitLink(root, n); await removeSandboxLeftovers(p.worktree); return { dir: p.worktree, created: false }; }
  mkdirSync(join(root, 'worktrees'), { recursive: true });
  const worktrees = { write: [join(root, 'worktrees')] };
  // One at a time: a prune while another run's add is half done removes that worktree's git data.
  await queued(async () => {
    await git(p.clone, ['worktree', 'prune'], worktrees);
    const remote = await git(p.clone, ['rev-parse', '-q', '--verify', `refs/remotes/origin/${p.branch}`], { allowFail: true });
    const start = remote.code === 0 ? `origin/${p.branch}` : `origin/${baseBranch}`;
    await git(p.clone, ['worktree', 'add', '-q', '-B', p.branch, p.worktree, start], worktrees);
  });
  return { dir: p.worktree, created: true };
}

const isPlaceholder = (abs) => {
  const st = statSync(abs, { throwIfNoEntry: false });
  return !!st?.isFile() && st.size === 0 && !(st.mode & 0o222);
};

// Every .cc-writes folder under dir, at any depth. .git and node_modules are not searched.
function ccWrites(dir) {
  const found = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (!e.isDirectory() || e.name === '.git' || e.name === 'node_modules') continue;
    const p = join(dir, e.name);
    if (e.name === '.cc-writes') found.push(p); else found.push(...ccWrites(p));
  }
  return found;
}

// The Claude sandbox mounts over dotfiles (.bashrc, .gitconfig, .claude/…) through
// empty read-only placeholders and removes them on exit. A killed session leaves
// them behind; they would park the run as uncommitted changes or end up in a commit.
// It also leaves empty .claude/.cc-writes folders, in subfolders too, even after a normal exit.
export async function removeSandboxLeftovers(dir) {
  const files = (await git(dir, ['ls-files', '-o', '--exclude-standard', '-z'])).stdout.split('\0').filter(Boolean);
  const dirs = new Set([join(dir, '.claude', '.cc-writes'), join(dir, '.claude')]);
  for (const d of ccWrites(dir)) { dirs.add(d); dirs.add(dirname(d)); }
  for (const f of files) {
    const abs = join(dir, f);
    if (!isPlaceholder(abs)) continue;
    rmSync(abs);
    for (let d = dirname(abs); d !== dir; d = dirname(d)) dirs.add(d);
  }
  // Deepest first; rmdir only succeeds on folders that are now empty.
  for (const d of [...dirs].sort((a, b) => b.length - a.length)) try { rmdirSync(d); } catch {}
}

export async function headInfo(dir) {
  return { sha: (await git(dir, ['log', '-1', '--format=%H'])).stdout.trim() };
}

// The base commit as GitHub has it right now, asked through the factory's own clone. The agents' clone's
// origin ref is no good for this: agents commit into the same git data and can move it.
async function remoteBase(dir, baseBranch) {
  const ref = `refs/heads/${baseBranch}`;
  const out = (await ownGit(upstreamOf(rootOf(dir)), ['ls-remote', 'origin', ref])).stdout;
  const sha = out.split('\n').map((l) => l.split('\t')).find(([, r]) => r === ref)?.[0];
  if (!/^[0-9a-f]{40,64}$/.test(sha ?? '')) throw new Error(`the remote has no branch ${baseBranch}`);
  // A commit's name is its content's hash, so one already here is the right one.
  if ((await git(dir, ['cat-file', '-e', `${sha}^{commit}`], { allowFail: true })).code !== 0)
    await fetchCommit(rootOf(dir), sha);
  return sha;
}

// A bigger file is not read: the brakes hold it in memory.
const BLOB_MAX = 100_000_000;

// The branch judged against one base commit, asked for once: every read of the view uses the same `sha`.
// The brakes need the remote base. `local` reads the clone's ref instead, for notes that decide nothing
// and must not reach the network.
export async function againstBase(dir, baseBranch, { local = false } = {}) {
  const sha = local
    ? (await git(dir, ['rev-parse', '--verify', '-q', `refs/remotes/origin/${baseBranch}^{commit}`])).stdout.trim()
    : await remoteBase(dir, baseBranch);
  // With `since` (a commit), only what changed after it.
  const range = (since) => (since ? `${since}..HEAD` : `${sha}...HEAD`);
  return {
    sha,
    // -z: without it git quotes an unusual file name ("ci\303\251.yml"), and the brakes, which match
    // path prefixes such as .github/, would miss it.
    async changes(since = null) {
      const fields = (await git(dir, ['diff', '--name-status', '-M', '-z', range(since)])).stdout.split('\0');
      const out = [];
      for (let i = 0; i < fields.length && fields[i]; ) {
        const status = fields[i][0];
        if (status === 'R' || status === 'C') {
          out.push({ status: status === 'C' ? 'A' : 'R', ...(status === 'R' ? { oldPath: fields[i + 1] } : {}), path: fields[i + 2] });
          i += 3;
        } else {
          out.push({ status, path: fields[i + 1] });
          i += 2;
        }
      }
      return out;
    },
    // paths: one path or a list.
    async diff(paths, since = null) {
      return (await git(dir, ['diff', range(since), '--', ...[paths].flat()])).stdout;
    },
    // Every new commit's own patch: the push sends them all, so what a later commit removed is still sent.
    // -c: also what a merge commit changed itself, not what it brought from a parent.
    async patches() {
      return (await git(dir, ['log', '-p', '-c', '--format=', `${sha}..HEAD`])).stdout;
    },
    async messages() {
      const out = (await git(dir, ['log', '--format=%B%x00', `${sha}..HEAD`])).stdout;
      return out.split('\0').map((m) => m.trim()).filter(Boolean);
    },
    // The net diff and every new commit's patch with full content ids, for binaryVersions. -c: as in
    // patches(). quotePath: names with é stay readable.
    async binaryPatches() {
      const cfg = ['-c', 'core.quotePath=false'];
      const net = (await git(dir, [...cfg, 'diff', '--full-index', range(null)])).stdout;
      return `${net}\n${(await git(dir, [...cfg, 'log', '-p', '-c', '--full-index', '--format=', `${sha}..HEAD`])).stdout}`;
    },
    // A file's bytes by its content id, as they are pushed. null when git cannot give them or they are over 100 MB.
    async blob(id) {
      if (!/^[0-9a-f]{40,64}$/.test(id)) return null;
      const size = await git(dir, ['cat-file', '-s', id], { allowFail: true });
      if (size.code !== 0 || Number(size.stdout) > BLOB_MAX) return null;
      const r = await git(dir, ['cat-file', 'blob', id], { allowFail: true, raw: true });
      return r.code === 0 ? r.bytes : null;
    },
  };
}

const DIFF_MAX = 200 * 1024;

/**
 * The diff the owner reads before approving setup (ADR 0007): `paths` only, from the commit where `sha` left the clone's
 * `origin/<baseBranch>` to `sha`. Read-only: it changes nothing in the worktree. Over 200 KB it is cut at a line
 * break and ends with a line `… diff cut at 200 KB`.
 * @param {string} dir the worktree
 * @param {string} baseBranch
 * @param {string} sha the commit to show
 * @param {string[]} paths files, and folders with a trailing slash
 * @returns {Promise<string | null>} null when the clone does not have `sha`, it is not a sha, or there is no merge base
 *   (the clone has no `origin/<baseBranch>`, or `sha` shares no history with it)
 * @throws when git itself fails; through `workspace()`, also when the worktree's .git link is gone or changed, or the clone's config was planted
 */
async function protectedDiff(dir, baseBranch, sha, paths) {
  if (!/^[0-9a-f]{40,64}$/.test(sha)) return null;
  if ((await git(dir, ['cat-file', '-e', `${sha}^{commit}`], { allowFail: true })).code !== 0) return null;
  if (!paths.length) return '';
  const base = await git(dir, ['merge-base', `refs/remotes/origin/${baseBranch}`, sha], { allowFail: true });
  if (base.code !== 0) return null; // origin/<baseBranch> is not in the clone, or `sha` shares no history with it
  const from = base.stdout.trim();
  const diff = (await git(dir, ['--literal-pathspecs', 'diff', from, sha, '--', ...paths])).stdout;
  const bytes = Buffer.from(diff);
  if (bytes.length <= DIFF_MAX) return diff;
  const cut = bytes.subarray(0, DIFF_MAX);
  const end = cut.lastIndexOf(0x0a);
  return `${cut.subarray(0, end + 1).toString()}… diff cut at 200 KB\n`;
}

export async function isClean(dir) {
  return (await git(dir, ['status', '--porcelain'])).stdout.trim() === '';
}

async function mergeInProgress(dir) {
  return (await git(dir, ['rev-parse', '-q', '--verify', 'MERGE_HEAD'], { allowFail: true })).code === 0;
}

async function unmerged(dir) {
  return (await git(dir, ['diff', '--name-only', '--diff-filter=U'])).stdout.trim() !== '';
}

// Merges the base branch, as GitHub has it, into the worktree's branch: not the clone's
// origin ref, which agents can move. A merge left half-done by an earlier attempt is continued, not restarted.
export async function mergeBase(dir, baseBranch) {
  if (await mergeInProgress(dir)) return 'conflict';
  await fetchAll(rootOf(dir));
  const sha = await remoteBase(dir, baseBranch);
  const r = await git(dir, ['merge', '--no-edit', '-m', `Merge ${baseBranch} (${sha.slice(0, 12)})`, sha], { allowFail: true });
  if (r.code === 0) return 'clean';
  if (await mergeInProgress(dir)) return 'conflict';
  throw new Error(`git merge failed: ${(r.stderr || r.stdout).trim().slice(0, 1000)}`);
}

// Puts the worktree back as it was before a merge that conflicted.
export async function abortMerge(dir) {
  await git(dir, ['merge', '--abort']);
}

export async function mergeResolved(dir) {
  return !(await mergeInProgress(dir)) && !(await unmerged(dir));
}

/**
 * What git needs to push as the factory's bot: gh, logged in as the bot in its own folder, as the only credential helper.
 * The empty helper first drops every helper the person's git config sets, for github.com too, so the push never
 * goes out with the person's credentials.
 * @param {string} configDir the bot's gh folder (GH_CONFIG_DIR)
 * @returns {{ config: string[], env: Record<string, string> }} `-c` options for git, and the environment for gh
 */
export function botCredential(configDir) {
  return { config: ['-c', 'credential.helper=', '-c', 'credential.helper=!gh auth git-credential'], env: { GH_CONFIG_DIR: configDir } };
}

// Never forces: a rewritten branch is a reason to stop, not to overwrite.
// Pushes exactly `sha` — the commit the brakes and checks looked at — never
// whatever the branch ref has been moved to since. The push goes out from the
// factory's own clone: nothing an agent wrote into the clone's config takes part.
// botGhDir: the bot's gh folder, so the push goes out as the bot; without it, with the person's own git credentials.
export async function push(dir, branch, sha, botGhDir = null) {
  const root = rootOf(dir), upstream = upstreamOf(root);
  await queued(async () => ownGit(upstream, ['fetch', '-q', '--upload-pack', await confinedUploadPack(root), join(root, 'repo'), sha]));
  await ownGit(upstream, ['push', '-q', 'origin', `${sha}:refs/heads/${branch}`], botGhDir ? botCredential(botGhDir) : {});
}

async function currentBranch(dir) {
  const r = await git(dir, ['symbolic-ref', '-q', '--short', 'HEAD'], { allowFail: true });
  return r.code === 0 ? r.stdout.trim() : null;
}

// What a push needs first. An agent may detach HEAD and commit on top of its branch; that work is
// still the branch's, so the branch is put at HEAD and checked out (`reattached`). The sessions may
// have left sandbox leftovers; they are not the agent's work. Returns { sha, reattached }: `sha` is
// what the brakes and checks look at and what gets pushed. Or { refused, branch }: 'not-on-branch'
// or 'uncommitted', with the branch HEAD is on (null when detached).
export async function preparePush(dir, branch) {
  let on = await currentBranch(dir), reattached = false;
  if (on === null) {
    const ahead = await git(dir, ['merge-base', '--is-ancestor', `refs/heads/${branch}`, 'HEAD'], { allowFail: true });
    if (ahead.code === 0) {
      await git(dir, ['checkout', '-q', '-B', branch, 'HEAD']);
      on = await currentBranch(dir);
      reattached = true;
    }
  }
  if (on !== branch) return { refused: 'not-on-branch', branch: on };
  const { sha } = await headInfo(dir);
  await removeSandboxLeftovers(dir);
  if (!(await isClean(dir))) return { refused: 'uncommitted', branch: on };
  return { sha, reattached };
}

/**
 * Keeps what a stopped run left in the worktree: removes the sandbox leftovers, then commits everything else
 * as one commit with the factory's git identity. A half-done merge is left as it is: committing would keep its
 * conflict markers.
 * @param {string} dir the worktree
 * @returns {Promise<string | null>} the new commit's sha, or null when nothing was left to commit or a merge is half done
 */
export async function keepLeftovers(dir) {
  await removeSandboxLeftovers(dir);
  if ((await mergeInProgress(dir)) || (await isClean(dir))) return null;
  await git(dir, ['add', '-A']);
  await git(dir, ['commit', '-q', '--no-verify', '-m', 'Keep work left by a stopped run']);
  return (await headInfo(dir)).sha;
}

// The branch's new and changed tests against the code without the change: every other file the branch changed
// is put back as it is at the base commit `sha` (files the branch added go), then `run(tests)` gets the test files
// and the branch is restored. What the checks left in the tree before it is removed first. Returns what run returns, or null when the branch adds or changes no test.
// Throws when the branch cannot be restored to the same HEAD and a clean tree.
export async function testsOnBase(dir, sha, testDirs, run) {
  const branch = await currentBranch(dir), { sha: head } = await headInfo(dir);
  // preparePush found the tree clean; what is left now the checks wrote (a coverage report, a results file).
  await git(dir, ['reset', '-q', '--hard']);
  await git(dir, ['clean', '-q', '-f', '-d']);
  const lit = ['--literal-pathspecs'];
  const out = (await git(dir, ['diff', '--name-status', '--no-renames', '-z', `${sha}...HEAD`])).stdout.split('\0').filter(Boolean);
  const changes = [];
  for (let i = 0; i + 1 < out.length; i += 2) changes.push({ status: out[i], path: out[i + 1] });
  const isTest = (p) => testDirs.some((d) => p.startsWith(d));
  const tests = changes.filter((c) => c.status !== 'D' && isTest(c.path)).map((c) => c.path);
  if (!tests.length) return null;
  const others = changes.filter((c) => !isTest(c.path)).map((c) => c.path);
  let result, failure = null;
  try {
    if (others.length) {
      const atBase = new Set((await git(dir, [...lit, 'ls-tree', '-r', '-z', '--name-only', sha, '--', ...others])).stdout.split('\0').filter(Boolean));
      const back = others.filter((p) => atBase.has(p)), gone = others.filter((p) => !atBase.has(p));
      if (back.length) await git(dir, [...lit, 'checkout', '-q', sha, '--', ...back]);
      if (gone.length) await git(dir, [...lit, 'rm', '-q', '-f', '--ignore-unmatch', '--', ...gone]);
    }
    result = await run(tests);
  } catch (e) { failure = e; }
  // Restored whatever happened above; a branch that is not back as it was stops the run before anything else.
  await git(dir, ['reset', '-q', '--hard']);
  await git(dir, ['clean', '-q', '-f', '-d']);
  if ((await currentBranch(dir)) !== branch || (await headInfo(dir)).sha !== head || !(await isClean(dir)))
    throw new Error(`after its tests ran on the base, the worktree could not be put back: HEAD is not ${branch} at ${head.slice(0, 12)} with a clean tree`);
  if (failure) throw failure;
  return result;
}

/**
 * The folder for a run folder's throwaway copies: next to the run folder, so agent sessions, which may read only the
 * run folder in the home folder, cannot read it, and hidden by its dot (ADR 0009).
 * @param {string} root the run folder
 */
export const copiesOf = (root) => join(dirname(root), `.${basename(root)}-copies`);

/**
 * Runs `fn` on a throwaway copy of the worktree, ignored files (node_modules, .venv) included, then deletes the copy,
 * whatever fn did. The copy sits in `under`, which only the factory may enter (mode 0700). cp runs confined: no
 * network, home hidden, writes only to the copy. A reflink where the filesystem has one, else a plain copy; never
 * hardlinks, through which a write would reach the worktree (docs/adr/0009-held-out-checks-run-in-a-throwaway-copy.md).
 * @template T
 * @param {string} dir the worktree
 * @param {(copy: string) => Promise<T>} fn gets the copy's path
 * @param {string} under the copies folder (copiesOf the run folder)
 * @returns {Promise<T>} what fn returns. Throws what fn throws, or when the copy cannot be made.
 */
export async function inCopy(dir, fn, under) {
  // cp -a gives the copy the worktree's mode; the folder around it keeps everyone else out.
  mkdirSync(under, { recursive: true, mode: 0o700 });
  chmodSync(under, 0o700);
  const copy = mkdtempSync(join(under, 'factory-copy-'));
  try {
    // Windows has neither bwrap nor cp -a: node copies, links kept as links (ADR 0014).
    if (WINDOWS) { cpSync(dir, copy, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true }); return await fn(copy); }
    const box = bwrapArgs({ dir: copy, network: false, read: [dir], env: pick(process.env, ['PATH', 'LANG', 'LC_ALL']) });
    const r = await run('bwrap', [...box, '--', 'cp', '-a', '--reflink=auto', '--', `${dir}/.`, copy], { timeoutMs: 600_000 });
    if (r.code !== 0) throw new Error(`copying the worktree failed: ${(r.stderr || r.stdout).trim().slice(0, 1000)}`);
    return await fn(copy);
  } finally { removeCopy(copy); }
}

/**
 * Deletes the copies a factory that was killed during held-out checks left in `under`, and nothing else there.
 * The factory calls it at startup, holding the run folder's lock, so no other factory's copy is in use.
 * @param {string} under the copies folder
 */
export function removeLeftoverCopies(under) {
  if (!existsSync(under)) return;
  for (const e of readdirSync(under)) if (e.startsWith('factory-copy-')) removeCopy(join(under, e));
}

// What ran in the copy may have taken the write permission off its folders; give it back and try again.
function removeCopy(copy) {
  try { rmSync(copy, { recursive: true, force: true }); return; } catch {}
  const open = (p) => {
    const st = lstatSync(p, { throwIfNoEntry: false });
    if (!st?.isDirectory()) return;
    chmodSync(p, 0o700);
    for (const e of readdirSync(p)) open(join(p, e));
  };
  open(copy);
  rmSync(copy, { recursive: true, force: true });
}

// A worktree's .git file says where its git data is. Agents can write it; if it
// no longer points into the factory's clone, the factory's own (unconfined) git
// commands would use a repo — and a config — the agent made.
// Agents commit in the clone, so they can write its .git/config, and every git
// command the factory runs there (unconfined, as the user) reads it: credential
// helpers, external diffs, merge drivers and filters would run. A plain clone
// holds only these keys; anything else means the clone can no longer be used.
const CONFIG_ALLOWED = [/^core\.(repositoryformatversion|filemode|bare|logallrefupdates)$/, /^remote\.origin\.(url|fetch)$/, /^branch\..+\.(remote|merge)$/];
// Git for Windows writes these two at every clone and init, with these values: the file system has no
// symlinks for it and ignores case. Anywhere else, or with another value, they are as foreign as any key.
const WINDOWS_CONFIG = { 'core.symlinks': 'false', 'core.ignorecase': 'true' };

// A plain clone's refspec; another one could keep a fetch from repairing origin refs.
const FETCH = '+refs/heads/*:refs/remotes/origin/*';

export async function checkCloneConfig(root, url, platform = process.platform) {
  const file = join(root, 'repo', '.git', 'config');
  // --file and --no-includes: only this file is read, nothing in it is acted on.
  // On Windows a file that git config is replacing (config.lock renamed over it, as an agent's own git config does)
  // cannot be opened for a moment: Permission denied. There it is read again, a few times, before the run stops.
  let r;
  for (let attempt = 1; ; attempt++) {
    r = await run('git', ['config', '--file', file, '--no-includes', '--list', '-z'], { cwd: root, timeoutMs: 60_000 });
    if (r.code === 0 || platform !== 'win32' || attempt === 5 || !/Permission denied/.test(r.stderr)) break;
    await new Promise((res) => setTimeout(res, 200));
  }
  if (r.code !== 0) throw new Error(`the clone's git config at ${file} cannot be read: ${r.stderr.trim()}`);
  const bad = [];
  for (const entry of r.stdout.split('\0').filter(Boolean)) {
    const [key, value = ''] = entry.split(/\n(.*)/s);
    if (platform === 'win32' && Object.hasOwn(WINDOWS_CONFIG, key) && WINDOWS_CONFIG[key] === value) continue;
    if (!CONFIG_ALLOWED.some((re) => re.test(key))) bad.push(key);
    else if (key === 'remote.origin.url' && value !== url) bad.push(`remote.origin.url (origin is ${value}, not ${url})`);
    else if (key === 'remote.origin.fetch' && value !== FETCH) bad.push(`remote.origin.fetch (${value})`);
    else if (/^branch\..+\.remote$/.test(key) && value !== 'origin') bad.push(key);
  }
  if (bad.length) throw new Error(`the clone's git config at ${file} was changed: ${bad.join(', ')}. The factory stops using it; remove those lines (or delete the clone) before starting again.`);
}

// Windows spells one folder in several ways: git writes the long form with forward slashes (C:/Users/…), while the root
// may come in its 8.3 short form (TEMP of an account whose name is longer than 8 characters) or in another case.
// Both sides are resolved to the folder's one real path. A link to nowhere, or a relative one (git writes it absolute), is a changed link.
const sameFolder = (link, dir) => {
  const target = link.startsWith('gitdir: ') ? link.slice('gitdir: '.length) : '';
  if (!isAbsolute(target)) return false;
  try { return realpathSync.native(target) === realpathSync.native(dir); } catch { return false; }
};

export async function checkGitLink(root, n) {
  const p = paths(root, n);
  const gitdir = join(p.clone, '.git', 'worktrees', basename(p.worktree));
  const actual = readFileSync(join(p.worktree, '.git'), 'utf8').trim();
  if (!(WINDOWS ? sameFolder(actual, gitdir) : actual === `gitdir: ${gitdir}`)) throw new Error(`the worktree's .git link at ${p.worktree} was changed — it no longer points into the factory's clone`);
  const commondir = readFileSync(join(p.clone, '.git', 'worktrees', basename(p.worktree), 'commondir'), 'utf8').trim();
  if (commondir !== '../..') throw new Error(`the worktree's commondir for ${p.worktree} was changed to ${commondir} — it no longer points into the factory's clone`);
}

export async function removeWorktree(root, n) {
  const p = paths(root, n);
  const worktrees = { write: [join(root, 'worktrees')] };
  if (existsSync(p.worktree)) await git(p.clone, ['worktree', 'remove', '--force', p.worktree], worktrees);
  await git(p.clone, ['worktree', 'prune'], worktrees);
  await git(p.clone, ['branch', '-D', p.branch], { allowFail: true });
}

export async function listWorktrees(root) {
  const dir = join(root, 'worktrees');
  if (!existsSync(dir)) return [];
  // issue-0 is a smoke run's worktree, not a GitHub issue: the loop must not look it up or remove it
  return readdirSync(dir).map(issueOfWorktree).filter((n) => n !== null && n !== 0);
}

// One target's workspace, bound to its run folder, clone URL and base branch. Every
// method that runs git first checks the clone's config and, for a worktree, its .git
// link: agents can write both, and the factory's own git acts on what they say.
// Callers cannot forget the check, because there is no way to run git around it.
/** @typedef {ReturnType<typeof workspace>} Ws the handle factory.mjs passes as `ws` */
// botGhDir: the bot's gh folder, so pushes go out as the bot; null pushes with the person's own git credentials.
export function workspace({ root, url, base, botGhDir = null }) {
  const clone = join(root, 'repo');
  const checkClone = () => checkCloneConfig(root, url);
  const inWorktree = (fn) => async (dir, ...args) => {
    const n = issueOfWorktree(basename(dir));
    if (n === null || paths(root, n).worktree !== dir) throw new Error(`${dir} is not one of the factory's worktrees`);
    await checkClone();
    await checkGitLink(root, n);
    return fn(dir, ...args);
  };
  return {
    paths: (n) => paths(root, n),
    checkClone,
    ensureClone: async () => { if (existsSync(join(clone, '.git'))) await checkClone(); return ensureClone(root, url); },
    hasRemoteBranch: async () => { await checkClone(); return hasRemoteBranch(clone, base); },
    pathsOnBase: async () => { await checkClone(); return pathsOnBase(clone, base); },
    ignoredOnBase: async (list) => { await checkClone(); return ignoredOnBase(clone, base, list); },
    ensureWorktree: async (n) => { await checkClone(); return ensureWorktree(root, n, base); },
    removeWorktree: async (n) => {
      await checkClone();
      if (existsSync(paths(root, n).worktree)) await checkGitLink(root, n);
      return removeWorktree(root, n);
    },
    listWorktrees: async () => listWorktrees(root), // reads a folder, runs no git
    // The factory's own clone, which no agent writes, so git reads only the config it made at the clone, and yours.
    resolveIdentity: async () => resolveGitIdentity(upstreamOf(root), root),
    headInfo: inWorktree(headInfo),
    // Each read of the view checks again: an agent's session may come between asking and reading.
    againstBase: inWorktree(async (dir, opts = {}) => {
      const view = await againstBase(dir, base, opts);
      const checked = (fn) => inWorktree((d, ...args) => fn(...args)).bind(null, dir);
      return { sha: view.sha, changes: checked(view.changes), diff: checked(view.diff), patches: checked(view.patches), messages: checked(view.messages),
        binaryPatches: checked(view.binaryPatches), blob: checked(view.blob) };
    }),
    protectedDiff: inWorktree((dir, sha, list) => protectedDiff(dir, base, sha, list)),
    isClean: inWorktree(isClean),
    mergeBase: inWorktree((dir) => mergeBase(dir, base)),
    abortMerge: inWorktree(abortMerge),
    mergeResolved: inWorktree(mergeResolved),
    push: inWorktree((dir, branch, sha) => push(dir, branch, sha, botGhDir)),
    preparePush: inWorktree(preparePush),
    keepLeftovers: inWorktree(keepLeftovers),
    testsOnBase: inWorktree(testsOnBase),
    inCopy: inWorktree((dir, fn) => inCopy(dir, fn, copiesOf(root))),
    removeLeftoverCopies: () => removeLeftoverCopies(copiesOf(root)), // reads and deletes folders, runs no git
  };
}
