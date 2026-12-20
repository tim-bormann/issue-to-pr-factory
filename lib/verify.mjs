// Judges a branch: every git read and brake call that decides whether the factory
// may go on. It only judges; it never pushes, opens pull requests or changes labels.
import { protectedPathViolations, attributionViolations, workflowChanges, skippedTests, strayDotfiles, additionsOnly, secretViolations, addedLines, binaryFiles, binaryVersions, showsBinary, cleanPng } from './brakes.mjs';
import { approveSetup } from './comments.mjs';
import { fence, list } from './text.mjs';

// The binary files the factory cannot vouch for, of the net diff and of every new commit: all but a PNG it can read
// whole without finding a secret. patches: the net diff and the commits' patches, as text.
async function uncheckedBinaries(base, patches) {
  if (!showsBinary(patches)) return [];
  const versions = binaryVersions(await base.binaryPatches());
  const clean = new Map(); // by content id: the same content is read once
  for (const { id } of versions) {
    if (clean.has(id)) continue;
    const bytes = id && await base.blob(id);
    clean.set(id, !!bytes && cleanPng(bytes));
  }
  // A binary file the patches show but the versions miss was not read, so it counts as unchecked. Compared by content id,
  // which the patches shorten, because they also quote some names; and by name, for a line binaryVersions does not read.
  const read = new Set(versions.map((v) => v.file));
  const missed = binaryVersions(patches).filter(({ id }) => !id || !versions.some((v) => v.id?.startsWith(id)));
  return [...new Set([...versions.filter((v) => !clean.get(v.id)), ...missed].map((v) => v.file).concat(binaryFiles(patches).filter((f) => !read.has(f))))];
}

// Returns { park, flags }. park: why to stop, or null. flags: why the pull request is a draft.
// before: 'setup' (the branch as the run found it, before setup runs with network) or 'push'.
// since: a commit; only what changed after it and still differs from the base is flagged.
// testsThatChange: the test files the issue lists under "## Tests that change".
// approvals: the commits the owner approved setup for in their own comments (ADR 0007).
export async function verifyBranch(ws, cfg, dir, { since = null, before = 'push', testsThatChange = [], approvals = [] } = {}) {
  // Asked once: every read below judges against the same base commit.
  const base = await ws.againstBase(dir);
  if (before === 'setup') {
    // No test folders: tests do not run in setup, so only protected files and folders count here.
    const setupCfg = { ...cfg, testDirs: [] };
    const protectedChanges = (await base.changes()).filter((c) => protectedPathViolations([c], setupCfg).length);
    const found = protectedPathViolations(protectedChanges, setupCfg);
    if (!found.length) return { park: null, flags: [] };
    // An approval holds while the protected paths the branch still changes against the base are exactly as in the approved
    // commit (ADR 0010): what the base merge brought to other protected files is reviewed work on the base. A sha git does not know fails the diff: not approved.
    const branchPaths = new Set(protectedChanges.flatMap((c) => [c.path, c.oldPath]).filter(Boolean));
    for (const sha of approvals) {
      if (!/^[0-9a-f]{40}$/.test(sha)) continue;
      const after = await base.changes(sha).catch(() => null);
      const moved = after?.filter((c) => branchPaths.has(c.path) || branchPaths.has(c.oldPath));
      if (moved && !protectedPathViolations(moved, setupCfg).length) return { park: null, flags: [] };
    }
    const { sha: head } = await ws.headInfo(dir);
    return {
      park: `The branch changes protected files, so the factory did not run setup with network on it:\n${list(found)}\nReview them in \`${dir}\`; to go ahead, merge or revert them, then remove the label.`
        + `\n\nOr, once you have read them and they are right, approve setup for the branch as it is now, at ${head}, with this comment, then remove the label:\n\n${fence(approveSetup(head))}`,
      flags: [],
    };
  }

  const messages = await base.messages();
  const attribution = attributionViolations(messages);
  if (attribution.length) return { park: `Commits must not carry attribution lines:\n${list(attribution)}`, flags: [] };
  // The findings name where and what kind, never the matched text or a path that looks like a secret: the park message is posted on GitHub.
  const diff = await base.diff([]);
  const changes = await base.changes();
  // Each commit's patch as well as the net diff: a secret a later commit removed is still pushed.
  const patches = await base.patches();
  const added = [...new Map([...addedLines(diff), ...addedLines(patches)].map((a) => [`${a.file}\0${a.line}\0${a.text}`, a])).values()];
  const secrets = secretViolations(added, messages, changes.filter((c) => c.status !== 'D').map((c) => c.path));
  if (secrets.length) return { park: `The branch adds what looks like a secret, so the factory did not push it:\n${list(secrets)}\nRemove it from the files and commits in \`${dir}\`, then remove the label.`, flags: [] };
  // git diff shows no content for a file it takes as binary (a NUL byte, or `-diff` in .gitattributes), so nothing above saw it.
  const binary = await uncheckedBinaries(base, `${diff}\n${patches}`);
  if (binary.length) return { park: `The branch adds or changes files git shows as binary, so the factory could not check them for what looks like a secret and did not push it:\n${list(binary)}\nCheck them in \`${dir}\`; remove them from the branch, or push it yourself if they are right, then remove the label.`, flags: [] };
  const dotfiles = strayDotfiles(changes);
  if (dotfiles.length) return { park: `The branch adds dotfiles or editor folders at the repo root that the base branch does not have, so the factory did not push it. They may hold your settings or logins:\n${list(dotfiles)}\nRemove them from the branch in \`${dir}\`, then remove the label.`, flags: [] };
  const workflows = workflowChanges(changes);
  if (workflows.length) {
    const diff = await base.diff('.github/workflows/');
    return { park: `The branch changes CI workflow files, so the factory did not push it. Read the change and push it yourself if it is right:\n${list(workflows)}\n\n${fence(diff.slice(-4000))}`, flags: [] };
  }

  let judged = changes;
  if (since) {
    // Earlier flags are already on the pull request, and restoring a file to its base state is fine.
    const differ = new Set(changes.flatMap((c) => [c.path, c.oldPath]).filter(Boolean));
    judged = (await base.changes(since)).filter((c) => differ.has(c.path) || differ.has(c.oldPath));
  }
  // Existing tests that may change without a draft, each with the note that says why:
  // test files the issue lists under "## Tests that change", and files that only gained lines
  // (new test cases; fakes and contract tests the rules ask agents to extend).
  const inside = (p, dirs) => (dirs ?? []).some((d) => p.startsWith(d));
  const lifted = new Map();
  for (const c of judged) {
    const existing = c.status === 'R' ? c.oldPath : c.path;
    if (!inside(existing, cfg.testDirs) && !inside(existing, cfg.testSupport)) continue;
    if (c.status !== 'A' && testsThatChange.some((p) => p === c.path || p === c.oldPath)) lifted.set(c, `test changed as the issue asks (${c.status}): ${existing}`);
    else if (c.status === 'M' && additionsOnly(await base.diff(c.path, since)))
      lifted.set(c, inside(c.path, cfg.testSupport) ? `test support extended, lines only added: ${c.path}` : `test cases added: ${c.path}`);
  }
  // Skips and focused tests added in the test folders, test support included, listed or not.
  const skips = cfg.testDirs?.length ? skippedTests(await base.diff(cfg.testDirs, since)) : [];
  // A lifted file that is also protected stays flagged.
  const flags = [...protectedPathViolations(judged.filter((c) => !lifted.has(c)), cfg), ...protectedPathViolations([...lifted.keys()], { ...cfg, testDirs: [] }), ...skips];
  // notes only when there are some, so the result stays { park, flags } otherwise.
  return { park: null, flags, ...(lifted.size ? { notes: [...lifted.values()] } : {}) };
}
