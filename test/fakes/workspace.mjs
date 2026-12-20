// An in-memory stand-in for the workspace handle (`workspace()` in lib/workspace.mjs),
// for unit tests of the stages and the loop. Every method returns a plain default;
// a test passes `over` to replace the ones it cares about. A contract test keeps its
// method names equal to the real handle's.
// shortcut: fixed answers, not a model of the branch; grow one if tests keep faking state by hand.
import { paths } from '../../lib/workspace.mjs';
import { FAKE_ROOT } from './root.mjs';

export const BASE = 'b'.repeat(40);

// What againstBase gives: the branch judged against one base commit. `over` replaces
// changes(since), diff(paths, since), patches() or messages(); `sha` is the base it was made with.
export function fakeView(over = {}, sha = BASE) {
  return {
    sha,
    changes: async () => [{ status: 'M', path: 'src/state.js' }],
    diff: async () => '',
    patches: async () => '',
    messages: async () => ['Fix undo'],
    binaryPatches: async () => '',
    blob: async (_id) => null,
    ...over,
  };
}

export function fakeWorkspace(over = {}, root = FAKE_ROOT) {
  return {
    paths: (n) => paths(root, n),
    checkClone: async () => {},
    ensureClone: async () => {},
    hasRemoteBranch: async () => true,
    pathsOnBase: async () => new Set(),
    ignoredOnBase: async () => new Set(),
    ensureWorktree: async (n) => ({ dir: paths(root, n).worktree, created: true }),
    removeWorktree: async () => {},
    listWorktrees: async () => [],
    resolveIdentity: async () => ({ GIT_AUTHOR_NAME: 'Fake', GIT_AUTHOR_EMAIL: 'fake@example.invalid', GIT_COMMITTER_NAME: 'Fake', GIT_COMMITTER_EMAIL: 'fake@example.invalid' }),
    headInfo: async () => ({ sha: 'abc' }),
    againstBase: async () => fakeView(),
    protectedDiff: async (_dir, _sha, _paths) => '',
    isClean: async () => true,
    mergeBase: async () => 'clean',
    abortMerge: async () => {},
    mergeResolved: async () => true,
    push: async () => {},
    preparePush: async () => ({ sha: 'abc', reattached: false }),
    keepLeftovers: async () => null,
    testsOnBase: async (_dir, _sha, _testDirs, _run) => null,
    inCopy: async (dir, fn) => fn(dir),
    removeLeftoverCopies: () => {},
    ...over,
  };
}
