// verifyBranch judges a real branch in a real temporary git repository.
import { test, beforeEach, describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { run } from '../lib/exec.mjs';
import { workspace } from '../lib/workspace.mjs';
import { verifyBranch } from '../lib/verify.mjs';
import { FAKE_BWRAP_BIN } from './behavior/world.mjs';
import { tempDir } from './fakes/tmp.mjs';
import { pathWith } from './fakes/path.mjs';
import { commitByIndex } from './fakes/index.mjs';
import { chunk, png } from './fakes/png.mjs';

const ID = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid'];

// The factory's git runs under bwrap. Inside an agent's own sandbox bwrap cannot start: the fake runs git unconfined there.
if ((await run('bwrap', ['--ro-bind', '/', '/', '--dev', '/dev', '--unshare-net', 'true'])).code !== 0) process.env.PATH = pathWith(FAKE_BWRAP_BIN);
const git = async (dir, ...args) => {
  const r = await run('git', ['-C', dir, ...ID, ...args]);
  assert.equal(r.code, 0, `git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};

describe('protected files and tests', () => {
  const write = (dir, name, content) => { mkdirSync(dirname(join(dir, name)), { recursive: true }); writeFileSync(join(dir, name), content); };
  const commit = async (dir, files, message = 'change') => {
    for (const [name, content] of Object.entries(files)) write(dir, name, content);
    await git(dir, 'add', '-A'); await git(dir, 'commit', '-q', '-m', message);
    return git(dir, 'rev-parse', 'HEAD');
  };

  const cfg = { protectedFiles: ['lib/brakes.mjs'], protectedDirs: ['smoke/'], testDirs: ['test/'] };
  let ws, dir;
  beforeEach(async () => {
    const base = tempDir('factory-verify-');
    const origin = join(base, 'origin.git'), seed = join(base, 'seed'), root = join(base, 'factory');
    await run('git', ['init', '-q', '--bare', '-b', 'master', origin]);
    await run('git', ['init', '-q', '-b', 'master', seed]);
    await commit(seed, { 'a.txt': 'one\n', 'lib/brakes.mjs': 'brakes\n', 'test/a.test.mjs': "test('a', () => {})\n", '.github/workflows/ci.yml': 'on: push\n' }, 'init');
    await git(seed, 'remote', 'add', 'origin', origin); await git(seed, 'push', '-q', 'origin', 'master');
    mkdirSync(root);
    ws = workspace({ root, url: origin, base: 'master' });
    await ws.ensureClone();
    ({ dir } = await ws.ensureWorktree(7));
  });

  test('a plain change neither parks nor flags', async () => {
    await commit(dir, { 'b.txt': 'x' });
    assert.deepEqual(await verifyBranch(ws, cfg, dir), { park: null, flags: [] });
  });

  test('an attribution line parks', async () => {
    await commit(dir, { 'b.txt': 'x' }, 'Add b\n\nCo-Authored-By: x <x@example.invalid>');
    const r = await verifyBranch(ws, cfg, dir);
    assert.equal(r.park, 'Commits must not carry attribution lines:\n- commit message carries an attribution line: "Add b"');
  });

  test('a secret in an added line or a commit message parks without showing it', async () => {
    const token = 'gh' + 'p_' + 'a'.repeat(36);
    await commit(dir, { 'a.txt': 'one\n' + token + '\n' }, 'Add b\n\n' + token);
    const r = await verifyBranch(ws, cfg, dir);
    assert.equal(r.park, 'The branch adds what looks like a secret, so the factory did not push it:\n- a.txt line 2: looks like a GitHub token\n- commit message 1: looks like a GitHub token\n'
      + `Remove it from the files and commits in \`${dir}\`, then remove the label.`);
  });

  test('a secret added in one commit and removed in a later one still parks: every commit is pushed', async () => {
    const token = 'gh' + 'p_' + 'a'.repeat(36);
    await commit(dir, { 'b.txt': token + '\n' }, 'Add b');
    await commit(dir, { 'b.txt': 'clean\n' }, 'Clean b');
    const r = await verifyBranch(ws, cfg, dir);
    assert.match(r.park ?? '', /^The branch adds what looks like a secret.*\n- b\.txt line 1: looks like a GitHub token\n/);
    assert.ok(!r.park.includes(token));
  });

  test('a file whose name looks like a secret parks without showing the name', async () => {
    const token = 'gh' + 'p_' + 'a'.repeat(36);
    await commit(dir, { [`${token}.txt`]: 'harmless\n' });
    const r = await verifyBranch(ws, cfg, dir);
    assert.equal(r.park, 'The branch adds what looks like a secret, so the factory did not push it:\n- (a file whose name looks like a secret): its name looks like a GitHub token\n'
      + `Remove it from the files and commits in \`${dir}\`, then remove the label.`);
  });

  test('renaming a file to a name that looks like a secret parks without showing the name', async () => {
    const token = 'gh' + 'p_' + 'a'.repeat(36);
    await git(dir, 'mv', 'a.txt', `${token}.txt`); await git(dir, 'commit', '-q', '-m', 'Rename a');
    const r = await verifyBranch(ws, cfg, dir);
    assert.match(r.park, /^The branch adds what looks like a secret.*\n- \(a file whose name looks like a secret\): its name looks like a GitHub token\n/);
    assert.ok(!r.park.includes(token));
  });

  test('a binary file holding a token parks without showing the token', async () => {
    const token = 'gh' + 'p_' + 'a'.repeat(36);
    await commit(dir, { 'bin.dat': `\0${token}\n` });
    const r = await verifyBranch(ws, cfg, dir);
    assert.equal(r.park, 'The branch adds or changes files git shows as binary, so the factory could not check them for what looks like a secret and did not push it:\n- bin.dat\n'
      + `Check them in \`${dir}\`; remove them from the branch, or push it yourself if they are right, then remove the label.`);
    assert.ok(!r.park.includes(token));
  });

  test('a text file that .gitattributes hides from the diff parks as binary', async () => {
    const token = 'gh' + 'p_' + 'a'.repeat(36);
    await commit(dir, { '.gitattributes': 'b.txt -diff\n', 'b.txt': `${token}\n` });
    const r = await verifyBranch(ws, cfg, dir);
    assert.match(r.park, /files git shows as binary.*:\n- b\.txt\n/s);
    assert.ok(!r.park.includes(token));
  });

  const binaryPark = (...files) => new RegExp(`^The branch adds or changes files git shows as binary[^\n]*:\n${files.map((f) => `- ${f}\n`).join('')}Check them`);
  const clean = { park: null, flags: [] };

  test('a branch that adds and then changes a clean PNG does not park', async () => {
    await commit(dir, { 'x.png': png('one'), 'screenshots/my é.png': png('one') });
    assert.deepEqual(await verifyBranch(ws, cfg, dir), clean);
    await commit(dir, { 'x.png': png('two'), 'screenshots/my é.png': png('two') });
    assert.deepEqual(await verifyBranch(ws, cfg, dir), clean);
  });

  test('a PNG with a token as pixel values parks without showing the token', async () => {
    const token = 'gh' + 'p_' + 'a'.repeat(36);
    await commit(dir, { 'x.png': png(token) });
    const r = await verifyBranch(ws, cfg, dir);
    assert.match(r.park ?? '', binaryPark('x.png'));
    assert.ok(!r.park.includes(token));
  });

  test('a PNG with a text chunk that a later commit replaces with a clean one parks', async () => {
    await commit(dir, { 'x.png': png('one', { extra: [chunk('tEXt', 'a\0b')] }) });
    await commit(dir, { 'x.png': png('one') });
    assert.match((await verifyBranch(ws, cfg, dir)).park ?? '', binaryPark('x.png'));
  });

  test('a binary file one commit adds and the next removes parks', async () => {
    await commit(dir, { 'bin.dat': '\0x\n' });
    await git(dir, 'rm', '-q', 'bin.dat'); await git(dir, 'commit', '-q', '-m', 'Remove it');
    assert.match((await verifyBranch(ws, cfg, dir)).park ?? '', binaryPark('bin.dat'));
  });

  test('a binary file a merge commit itself adds and the next commit removes parks', async () => {
    const tip = await git(dir, 'rev-parse', 'HEAD');
    await git(dir, 'checkout', '-q', '-b', 'side'); await commit(dir, { 'side.txt': 'x\n' });
    await git(dir, 'checkout', '-q', 'factory/issue-7'); await commit(dir, { 'main.txt': 'x\n' });
    assert.notEqual(await git(dir, 'rev-parse', 'HEAD'), tip);
    await git(dir, 'merge', '-q', '--no-commit', 'side'); await commit(dir, { 'bin.dat': '\0x\n' }, 'Merge side');
    await git(dir, 'rm', '-q', 'bin.dat'); await git(dir, 'commit', '-q', '-m', 'Remove it');
    assert.match((await verifyBranch(ws, cfg, dir)).park ?? '', binaryPark('bin.dat'));
  });

  // A merge commit that itself adds the file, and a second merge commit that itself removes it.
  const mergeAddsAndRemoves = async (file, content) => {
    const changes = { one: () => write(dir, file, content), two: () => git(dir, 'rm', '-q', file) };
    for (const [side, change] of Object.entries(changes)) {
      await git(dir, 'checkout', '-q', '-b', side); await commit(dir, { [`${side}.txt`]: 'x\n' });
      await git(dir, 'checkout', '-q', 'factory/issue-7'); await commit(dir, { [`${side}-main.txt`]: 'x\n' });
      await git(dir, 'merge', '-q', '--no-commit', side); await change(); await commit(dir, {}, `Merge ${side}`);
    }
  };

  test('a binary file one merge commit itself adds and a later merge commit removes parks', async () => {
    await mergeAddsAndRemoves('bin.dat', '\0x\n');
    assert.match((await verifyBranch(ws, cfg, dir)).park ?? '', binaryPark('bin.dat'));
  });

  test('a secret one merge commit itself adds and a later merge commit removes parks', async () => {
    await mergeAddsAndRemoves('notes.txt', `one\n${'gh' + 'p_' + 'a'.repeat(36)}\n`);
    assert.match((await verifyBranch(ws, cfg, dir)).park ?? '', /^The branch adds what looks like a secret[^\n]*:\n- notes\.txt line 2: looks like a GitHub token\n/);
  });

  test('a binary file that came with a merge of the base is not judged', async () => {
    const seed = join(dir, '..', '..', '..', 'seed');
    await commit(dir, { 'x.png': png('one') });
    await commit(seed, { 'base.dat': '\0x\n' }); await git(seed, 'push', '-q', 'origin', 'master');
    assert.equal(await ws.mergeBase(dir), 'clean');
    assert.deepEqual(await verifyBranch(ws, cfg, dir), clean);
  });

  test('with a clean PNG and another binary file, only the other one is listed', async () => {
    await commit(dir, { 'x.png': png(), 'bin.dat': '\0x\n' });
    assert.match((await verifyBranch(ws, cfg, dir)).park ?? '', binaryPark('bin\\.dat'));
  });

  test('a binary file whose name git would quote parks', async () => {
    await commit(dir, { 'bin é.dat': '\0x\n' });
    assert.match((await verifyBranch(ws, cfg, dir)).park ?? '', binaryPark('bin é.dat'));
  });

  test('a binary file with a Unicode line separator in its name parks', async () => {
    await commit(dir, { 'a\u2028b.dat': '\0x\n', 'a\u2029b.dat': '\0y\n' });
    assert.match((await verifyBranch(ws, cfg, dir)).park ?? '', binaryPark('a\u2028b.dat', 'a\u2029b.dat'));
  });

  test('a binary file the patches show but the versions miss parks, also with a quoted name', async () => {
    await commit(dir, { 'bin é.dat': '\0x\n' });
    const blind = { ...ws, againstBase: async (d) => ({ ...await ws.againstBase(d), binaryPatches: async () => '' }) };
    assert.match((await verifyBranch(blind, cfg, dir)).park ?? '', binaryPark('bin [^\n]*\\.dat'));
  });

  test('a text file named .png that .gitattributes hides from the diff parks', async () => {
    await commit(dir, { '.gitattributes': '*.png -diff\n', 'x.png': 'text\n' });
    assert.match((await verifyBranch(ws, cfg, dir)).park ?? '', binaryPark('x.png'));
  });

  test('the committed bytes are judged, not the file in the worktree', async () => {
    await commit(dir, { 'x.png': png('one', { extra: [chunk('tEXt', 'a\0b')] }) });
    write(dir, 'x.png', png('one'));
    assert.match((await verifyBranch(ws, cfg, dir)).park ?? '', binaryPark('x.png'));
  });

  test('a new workflow whose name git would quote still parks', async () => {
    await commit(dir, { '.github/workflows/cié.yml': 'on: push\n' });
    const r = await verifyBranch(ws, cfg, dir);
    assert.match(r.park ?? '', /^The branch changes CI workflow files, so the factory did not push it\. .*\n- \.github\/workflows\/cié\.yml\n/);
  });

  test('a file with a tab in its name in a protected folder is flagged', async () => {
    await commitByIndex(dir, { 'smoke/a\tb.mjs': 'x\n' }, 'change'); // through the index: Windows holds no tab in a name on disk
    const r = await verifyBranch(ws, cfg, dir);
    assert.equal(r.park, null);
    assert.ok(r.flags.some((f) => f.includes('smoke/a\tb.mjs')), JSON.stringify(r.flags));
  });

  test('a workflow change parks and shows the diff', async () => {
    await commit(dir, { '.github/workflows/ci.yml': 'on: pull_request\n' });
    const r = await verifyBranch(ws, cfg, dir);
    assert.match(r.park, /^The branch changes CI workflow files, so the factory did not push it\. .*\n- \.github\/workflows\/ci\.yml\n/);
    assert.match(r.park, /\+on: pull_request/);
  });

  test('before setup, a protected file parks and test folders do not count', async () => {
    const head = await commit(dir, { 'lib/brakes.mjs': 'loose\n', 'test/a.test.mjs': 'changed\n' });
    const r = await verifyBranch(ws, cfg, dir, { before: 'setup', approvals: [] });
    assert.equal(r.park, `The branch changes protected files, so the factory did not run setup with network on it:\n- protected file changed: lib/brakes.mjs\nReview them in \`${dir}\`; to go ahead, merge or revert them, then remove the label.\n\nOr, once you have read them and they are right, approve setup for the branch as it is now, at ${head}, with this comment, then remove the label:\n\n\`\`\`\napprove protected setup ${head}\n\`\`\``);
    assert.deepEqual(r.flags, []);
  });

  test('before setup, a changed test alone does not park', async () => {
    await commit(dir, { 'test/a.test.mjs': 'changed\n' });
    assert.deepEqual(await verifyBranch(ws, cfg, dir, { before: 'setup', approvals: [] }), { park: null, flags: [] });
  });

  // ADR 0007: the owner may approve setup for one commit whose protected change they read.
  test('before setup, an approval naming HEAD lets setup run on a protected change', async () => {
    const head = await commit(dir, { 'lib/brakes.mjs': 'loose\n' });
    assert.deepEqual(await verifyBranch(ws, cfg, dir, { before: 'setup', approvals: [head] }), { park: null, flags: [] });
  });

  test('before setup, an approved commit still counts after changes outside protected files', async () => {
    const approved = await commit(dir, { 'lib/brakes.mjs': 'loose\n', 'smoke/x.mjs': 'x' });
    await commit(dir, { 'b.txt': 'later\n', 'test/a.test.mjs': 'changed\n' });
    assert.deepEqual(await verifyBranch(ws, cfg, dir, { before: 'setup', approvals: [approved] }), { park: null, flags: [] });
  });

  test('before setup, a protected file changed after the approved commit parks again', async () => {
    const approved = await commit(dir, { 'lib/brakes.mjs': 'loose\n' });
    const head = await commit(dir, { 'lib/brakes.mjs': 'looser\n' });
    const r = await verifyBranch(ws, cfg, dir, { before: 'setup', approvals: [approved] });
    assert.match(r.park, /^The branch changes protected files, so the factory did not run setup with network on it:\n- protected file changed: lib\/brakes\.mjs\n/);
    assert.ok(r.park.includes(`approve protected setup ${head}`));
  });

  test('before setup, a protected folder changed after the approved commit parks again', async () => {
    const approved = await commit(dir, { 'lib/brakes.mjs': 'loose\n' });
    await commit(dir, { 'smoke/x.mjs': 'x' });
    const r = await verifyBranch(ws, cfg, dir, { before: 'setup', approvals: [approved] });
    assert.match(r.park, /did not run setup with network/);
  });

  test('before setup, an approval naming a commit the clone does not have parks', async () => {
    await commit(dir, { 'lib/brakes.mjs': 'loose\n' });
    const r = await verifyBranch(ws, cfg, dir, { before: 'setup', approvals: ['0123456789abcdef0123456789abcdef01234567'] });
    assert.match(r.park, /did not run setup with network/);
  });

  // ADR 0010: an approval covers the protected paths the branch changes, not what the base merge brings.
  describe('an approval across a base merge', () => {
    let seed;
    beforeEach(async () => {
      seed = join(tempDir('factory-verify-seed-'), 'seed');
      await run('git', ['clone', '-q', (await git(dir, 'remote', 'get-url', 'origin')), seed]);
    });
    const onBase = async (files) => { await commit(seed, files, 'on base'); await git(seed, 'push', '-q', 'origin', 'HEAD:master'); };
    const mergeBase = async () => { await git(dir, 'fetch', '-q', 'origin'); await git(dir, 'merge', '-q', '--no-edit', 'origin/master'); };

    test('before setup, an approval still holds after a base merge that changes a protected file the branch does not change', async () => {
      const approved = await commit(dir, { 'lib/brakes.mjs': 'loose\n' });
      await onBase({ 'smoke/y.mjs': 'y\n' });
      await mergeBase();
      assert.deepEqual(await verifyBranch(ws, cfg, dir, { before: 'setup', approvals: [approved] }), { park: null, flags: [] });
    });

    test('before setup, an approval does not hold after a base merge that changes a protected file the branch also changes', async () => {
      const approved = await commit(dir, { 'smoke/y.mjs': 'branch\n' });
      await onBase({ 'smoke/y.mjs': 'base\n', 'smoke/z.mjs': 'base\n' });
      await git(dir, 'fetch', '-q', 'origin');
      await run('git', ['-C', dir, ...ID, 'merge', '-q', '--no-edit', 'origin/master']);
      await commit(dir, { 'smoke/y.mjs': 'merged\n' }, 'merge base');
      const r = await verifyBranch(ws, cfg, dir, { before: 'setup', approvals: [approved] });
      assert.match(r.park, /^The branch changes protected files, so the factory did not run setup with network on it:\n- protected file changed: smoke\/y\.mjs\n/);
    });

    test('before setup, an approval does not hold when the branch adds another protected file after it', async () => {
      const approved = await commit(dir, { 'lib/brakes.mjs': 'loose\n' });
      await onBase({ 'smoke/y.mjs': 'y\n' });
      await mergeBase();
      await commit(dir, { 'smoke/x.mjs': 'x\n' });
      const r = await verifyBranch(ws, cfg, dir, { before: 'setup', approvals: [approved] });
      assert.match(r.park, /did not run setup with network/);
    });

    test('before setup, a protected file renamed after the approval parks', async () => {
      const approved = await commit(dir, { 'lib/brakes.mjs': 'brakes\nloose\n' });
      await onBase({ 'smoke/y.mjs': 'y\n' });
      await mergeBase();
      await git(dir, 'mv', 'lib/brakes.mjs', 'lib/moved.mjs'); await git(dir, 'commit', '-q', '-m', 'Rename brakes');
      const r = await verifyBranch(ws, cfg, dir, { before: 'setup', approvals: [approved] });
      assert.match(r.park, /^The branch changes protected files, so the factory did not run setup with network on it:\n- protected file changed: lib\/brakes\.mjs\n/);
    });
  });

  test('a protected path is flagged, not parked', async () => {
    await commit(dir, { 'smoke/x.mjs': 'x' });
    assert.deepEqual(await verifyBranch(ws, cfg, dir), { park: null, flags: ['protected file changed: smoke/x.mjs'] });
  });

  test('a changed existing test is flagged', async () => {
    await commit(dir, { 'test/a.test.mjs': "test('a', () => { changed })\n" });
    assert.deepEqual(await verifyBranch(ws, cfg, dir), { park: null, flags: ['existing test changed (M): test/a.test.mjs'] });
  });

  test('a test moved out of the test folder is flagged by its old path', async () => {
    mkdirSync(join(dir, 'moved'));
    await git(dir, 'mv', 'test/a.test.mjs', 'moved/a.test.mjs'); await git(dir, 'commit', '-q', '-m', 'move');
    assert.deepEqual(await verifyBranch(ws, cfg, dir), { park: null, flags: ['existing test changed (R): test/a.test.mjs'] });
  });

  test('an added skip is flagged', async () => {
    await commit(dir, { 'test/b.test.mjs': "test.skip('b', () => {})\n" });
    assert.deepEqual(await verifyBranch(ws, cfg, dir), { park: null, flags: ["test skipped or singled out: test.skip('b', () => {})"] });
  });

  test('with since, only what changed after it and still differs from the base counts', async () => {
    await commit(dir, { 'smoke/old.mjs': 'x', 'test/old.test.mjs': "test.only('o', () => {})\n", 'lib/brakes.mjs': 'loose\n' });
    const since = await git(dir, 'rev-parse', 'HEAD');
    // Restoring a protected file to its base state is fine; a new protected change and skip count.
    await commit(dir, { 'lib/brakes.mjs': 'brakes\n', 'smoke/new.mjs': 'x', 'test/new.test.mjs': "it.skip('n', () => {})\n" });
    const r = await verifyBranch(ws, cfg, dir, { since });
    assert.equal(r.park, null);
    assert.deepEqual(r.flags, ['protected file changed: smoke/new.mjs', "test skipped or singled out: it.skip('n', () => {})"]);
    // Without since, the whole branch counts.
    assert.equal((await verifyBranch(ws, cfg, dir)).flags.length, 4);
  });

  test('with since, attribution and workflows still park against the base', async () => {
    await commit(dir, { 'b.txt': 'x' }, 'Add b\n\nGenerated with something');
    const since = await commit(dir, { 'c.txt': 'x' });
    assert.match((await verifyBranch(ws, cfg, dir, { since })).park, /^Commits must not carry attribution lines/);
  });

  // The issue's "## Tests that change" section lists the test files it changes on purpose.
  test('a changed test the issue lists is a note, not a draft', async () => {
    await commit(dir, { 'test/a.test.mjs': "test('a', () => { changed })\n" });
    assert.deepEqual(await verifyBranch(ws, cfg, dir, { testsThatChange: ['test/a.test.mjs'] }),
      { park: null, flags: [], notes: ['test changed as the issue asks (M): test/a.test.mjs'] });
  });

  test('a deleted test the issue lists is a note, not a draft', async () => {
    await git(dir, 'rm', '-q', 'test/a.test.mjs'); await git(dir, 'commit', '-q', '-m', 'drop');
    assert.deepEqual(await verifyBranch(ws, cfg, dir, { testsThatChange: ['test/a.test.mjs'] }),
      { park: null, flags: [], notes: ['test changed as the issue asks (D): test/a.test.mjs'] });
  });

  test('lines only added to an existing test are a note, not a draft', async () => {
    await commit(dir, { 'test/a.test.mjs': "test('a', () => {})\ntest('b', () => {})\n" });
    assert.deepEqual(await verifyBranch(ws, cfg, dir), { park: null, flags: [], notes: ['test cases added: test/a.test.mjs'] });
  });

  test('a changed test the issue does not list is still a draft', async () => {
    await commit(dir, { 'test/a.test.mjs': "test('a', () => { changed })\n" });
    assert.deepEqual(await verifyBranch(ws, cfg, dir, { testsThatChange: ['test/other.test.mjs'] }),
      { park: null, flags: ['existing test changed (M): test/a.test.mjs'] });
  });

  test('a skip added to a listed test is still a draft', async () => {
    await commit(dir, { 'test/a.test.mjs': "test.skip('a', () => {})\n" });
    const { flags } = await verifyBranch(ws, cfg, dir, { testsThatChange: ['test/a.test.mjs'] });
    assert.equal(flags.length, 1);
    assert.match(flags[0], /^test skipped or singled out: test\.skip/);
  });

  test('a skip added in new lines of an existing test is still a draft', async () => {
    await commit(dir, { 'test/a.test.mjs': "test('a', () => {})\ntest.only('b', () => {})\n" });
    const { flags } = await verifyBranch(ws, cfg, dir);
    assert.deepEqual(flags, ["test skipped or singled out: test.only('b', () => {})"]);
  });

  test('a listed path does not lift a protected file', async () => {
    await commit(dir, { 'lib/brakes.mjs': 'changed\n' });
    assert.deepEqual(await verifyBranch(ws, cfg, dir, { testsThatChange: ['lib/brakes.mjs'] }),
      { park: null, flags: ['protected file changed: lib/brakes.mjs'] });
  });

  // Each ask is an ls-remote and a confined git call; one verify judges against one base.
  test('the remote base is asked once per verify and every read against the base uses it', async () => {
    await commit(dir, { 'test/a.test.mjs': "test('a', () => {})\ntest('b', () => {})\n", 'test/b.test.mjs': "test('b', () => {})\n" });
    const asked = [], reads = [];
    const spy = {
      ...ws,
      againstBase: async (d, opts) => {
        const view = await ws.againstBase(d, opts);
        asked.push(view.sha);
        return {
          sha: view.sha,
          changes: (since) => { reads.push(['changes', since ?? null, view.sha]); return view.changes(since); },
          diff: (p, since) => { reads.push(['diff', since ?? null, view.sha]); return view.diff(p, since); },
          patches: () => { reads.push(['patches', null, view.sha]); return view.patches(); },
          messages: () => { reads.push(['log', null, view.sha]); return view.messages(); },
        };
      },
    };
    assert.deepEqual(await verifyBranch(spy, cfg, dir), { park: null, flags: [], notes: ['test cases added: test/a.test.mjs'] });
    assert.equal(asked.length, 1);
    assert.deepEqual(reads.map(([what]) => what), ['log', 'diff', 'changes', 'patches', 'diff', 'diff']);
    for (const [what, , at] of reads) assert.equal(at, asked[0], `${what} reads against the base asked once`);
    asked.length = 0; reads.length = 0;
    assert.deepEqual(await verifyBranch(spy, cfg, dir, { before: 'setup', approvals: [] }), { park: null, flags: [] });
    assert.deepEqual([asked.length, reads], [1, [['changes', null, asked[0]]]]);
  });
});

// The dotfile guard is a push brake: verifyBranch (protected) refuses the branch, not the stage code.
describe('dotfiles', () => {
  const commit = async (dir, files) => {
    for (const [name, content] of Object.entries(files)) { mkdirSync(dirname(join(dir, name)), { recursive: true }); writeFileSync(join(dir, name), content); }
    await git(dir, 'add', '-A'); await git(dir, 'commit', '-q', '-m', 'change');
  };

  let ws, dir;
  beforeEach(async () => {
    const base = tempDir('factory-verify-dot-');
    const origin = join(base, 'origin.git'), seed = join(base, 'seed'), root = join(base, 'factory');
    await run('git', ['init', '-q', '--bare', '-b', 'master', origin]);
    await run('git', ['init', '-q', '-b', 'master', seed]);
    await commit(seed, { 'a.txt': 'one\n', '.gitignore': 'node_modules/\n' });
    await git(seed, 'remote', 'add', 'origin', origin); await git(seed, 'push', '-q', 'origin', 'master');
    mkdirSync(root);
    ws = workspace({ root, url: origin, base: 'master' });
    await ws.ensureClone();
    ({ dir } = await ws.ensureWorktree(7));
  });

  test('a branch adding .bashrc or .idea/ at the root is refused', async () => {
    await commit(dir, { '.bashrc': 'export X=1\n', '.idea/workspace.xml': '<x/>\n', 'b.txt': 'x' });
    const v = await verifyBranch(ws, {}, dir);
    assert.match(v.park ?? '', /dotfiles or editor folders/);
    assert.match(v.park, /\.bashrc/);
    assert.match(v.park, /\.idea\/workspace\.xml/);
  });

  test('a branch changing the tracked .gitignore is not refused', async () => {
    await commit(dir, { '.gitignore': 'node_modules/\ndist/\n' });
    assert.equal((await verifyBranch(ws, {}, dir)).park, null);
  });
});

// Fakes and contract tests the rules ask agents to extend: lines only added there are a note, not a draft.
describe('test support files', () => {
  const commit = async (dir, files) => {
    for (const [name, content] of Object.entries(files)) { mkdirSync(dirname(join(dir, name)), { recursive: true }); writeFileSync(join(dir, name), content); }
    await git(dir, 'add', '-A'); await git(dir, 'commit', '-q', '-m', 'change');
    return git(dir, 'rev-parse', 'HEAD');
  };

  const FAKE = 'export const a = 1;\nlet i = 2;\n--i;\n';
  const cfg = { testDirs: ['test/'], testSupport: ['test/fakes/'] };
  let ws, dir;
  beforeEach(async () => {
    const base = tempDir('factory-verify-support-');
    const origin = join(base, 'origin.git'), seed = join(base, 'seed'), root = join(base, 'factory');
    await run('git', ['init', '-q', '--bare', '-b', 'master', origin]);
    await run('git', ['init', '-q', '-b', 'master', seed]);
    await commit(seed, { 'test/fakes/gh.mjs': FAKE, 'test/a.test.mjs': "test('a', () => {})\n" });
    await git(seed, 'remote', 'add', 'origin', origin); await git(seed, 'push', '-q', 'origin', 'master');
    mkdirSync(root);
    ws = workspace({ root, url: origin, base: 'master' });
    await ws.ensureClone();
    ({ dir } = await ws.ensureWorktree(7));
  });

  test('lines only added to a test support file are a note, not a flag', async () => {
    await commit(dir, { 'test/fakes/gh.mjs': `${FAKE}export const b = 2;\n` });
    assert.deepEqual(await verifyBranch(ws, cfg, dir), { park: null, flags: [], notes: ['test support extended, lines only added: test/fakes/gh.mjs'] });
  });

  test('a removed line in a test support file is still flagged', async () => {
    await commit(dir, { 'test/fakes/gh.mjs': FAKE.replace('--i;\n', '') });
    assert.deepEqual(await verifyBranch(ws, cfg, dir), { park: null, flags: ['existing test changed (M): test/fakes/gh.mjs'] });
  });

  test('lines only added to an ordinary existing test are a note, not a draft', async () => {
    await commit(dir, { 'test/a.test.mjs': "test('a', () => {})\ntest('b', () => {})\n" });
    assert.deepEqual(await verifyBranch(ws, cfg, dir), { park: null, flags: [], notes: ['test cases added: test/a.test.mjs'] });
  });

  test('an added skip in a test support file is still flagged', async () => {
    await commit(dir, { 'test/fakes/gh.mjs': `${FAKE}test.skip('x', () => {});\n` });
    const v = await verifyBranch(ws, cfg, dir);
    assert.equal(v.flags.length, 1);
    assert.match(v.flags[0], /skipped or singled out/);
  });

  test('with since, only lines added after it count', async () => {
    const first = await commit(dir, { 'test/fakes/gh.mjs': FAKE.replace('--i;\n', '') });
    await commit(dir, { 'test/fakes/gh.mjs': `${FAKE.replace('--i;\n', '')}export const b = 2;\n` });
    assert.deepEqual(await verifyBranch(ws, cfg, dir, { since: first }),
      { park: null, flags: [], notes: ['test support extended, lines only added: test/fakes/gh.mjs'] });
  });

  test('an extended file that is also protected is still flagged', async () => {
    await commit(dir, { 'test/fakes/gh.mjs': `${FAKE}export const b = 2;\n` });
    const v = await verifyBranch(ws, { ...cfg, protectedDirs: ['test/fakes/'] }, dir);
    assert.deepEqual(v.flags, ['protected file changed: test/fakes/gh.mjs']);
  });
});
