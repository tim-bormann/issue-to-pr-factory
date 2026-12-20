import { test } from 'node:test';
import assert from 'node:assert/strict';
import { protectedPathViolations as check, attributionViolations, workflowChanges, additionsOnly, skippedTests, strayDotfiles, secretViolations, addedLines, binaryFiles } from '../lib/brakes.mjs';
import { cleanPng, binaryVersions } from '../lib/brakes.mjs';
import { deflateSync } from 'node:zlib';
import { SIGNATURE, chunk, ihdr, png } from './fakes/png.mjs';
import scorePad from './fixtures/web-app-target.mjs';

// The web app target: its protections must stay exactly what they were.
const protectedPathViolations = (changes) => check(changes, scorePad);

test('adding a test file is clean', () =>
  assert.deepEqual(protectedPathViolations([{ status: 'A', path: 'test/unit/new.test.js' }]), []));
test('adding an e2e spec is clean', () =>
  assert.deepEqual(protectedPathViolations([{ status: 'A', path: 'e2e/new.spec.js' }]), []));
test('modifying an existing test is a violation', () =>
  assert.equal(protectedPathViolations([{ status: 'M', path: 'test/unit/scoring.test.js' }]).length, 1));
test('deleting an e2e spec is a violation', () =>
  assert.equal(protectedPathViolations([{ status: 'D', path: 'e2e/game.spec.js' }]).length, 1));
test('rename of an existing test is a violation', () =>
  assert.equal(protectedPathViolations([{ status: 'R', oldPath: 'test/unit/stats.test.js', path: 'src/x.js' }]).length, 1));
test('renaming a source file into the test folder is clean', () =>
  assert.deepEqual(protectedPathViolations([{ status: 'R', oldPath: 'src/a.js', path: 'test/unit/a.test.js' }]), []));
test('workflow, config and manifest changes are violations', () => {
  for (const path of ['.github/workflows/ci.yml', 'playwright.config.js', 'package.json', 'package-lock.json', 'AGENTS.md', 'CLAUDE.md', '.claude/settings.json'])
    for (const status of ['A', 'M', 'D'])
      assert.equal(protectedPathViolations([{ status, path }]).length, 1, `${status} ${path}`);
});
test('renaming a protected file away is a violation', () =>
  assert.equal(protectedPathViolations([{ status: 'R', oldPath: 'playwright.config.js', path: 'pw.js' }]).length, 1));
test('ordinary source changes are clean', () =>
  assert.deepEqual(protectedPathViolations([{ status: 'M', path: 'src/state.js' }, { status: 'A', path: 'src/new.js' }]), []));
test('a file merely named like a protected one elsewhere is clean', () =>
  assert.deepEqual(protectedPathViolations([{ status: 'A', path: 'src/package.json.js' }, { status: 'M', path: 'src/test/helper.js' }]), []));
test('each violation names the file', () =>
  assert.match(protectedPathViolations([{ status: 'M', path: 'test/unit/scoring.test.js' }])[0], /test\/unit\/scoring\.test\.js/));
test('attribution lines are flagged', () => {
  assert.equal(attributionViolations(['Fix x\n\nCo-Authored-By: Claude <noreply@anthropic.com>']).length, 1);
  assert.equal(attributionViolations(['Fix x\n\n🤖 Generated with Claude Code']).length, 1);
  assert.equal(attributionViolations(['Fix x\n\nClaude-Session: https://claude.ai/code/session_1']).length, 1);
  assert.deepEqual(attributionViolations(['Fix undo on empty ledger']), []);
});

test('built-in protected paths cannot be removed by a target', () => {
  const cfg = { protectedFiles: [], protectedDirs: [], testDirs: [] };
  assert.equal(check([{ status: 'M', path: 'AGENTS.md' }, { status: 'M', path: '.claude/x' }, { status: 'A', path: '.github/x.yml' }, { status: 'M', path: 'CLAUDE.md' }], cfg).length, 4);
});
test('target lists add to the built-ins', () => {
  assert.equal(check([{ status: 'M', path: 'Makefile' }], { protectedFiles: ['Makefile'] }).length, 1);
  assert.equal(check([{ status: 'M', path: 'gradle/x' }], { protectedDirs: ['gradle/'] }).length, 1);
  assert.equal(check([{ status: 'M', path: 'Makefile' }], {}).length, 0);
});
test('test folders come from the target', () => {
  assert.equal(check([{ status: 'M', path: 'spec/a.js' }], { testDirs: ['spec/'] }).length, 1);
  assert.equal(check([{ status: 'M', path: 'spec/a.js' }], { testDirs: ['test/'] }).length, 0);
});
test('workflowChanges finds added, changed, deleted and renamed workflows', () => {
  assert.deepEqual(workflowChanges([
    { status: 'A', path: '.github/workflows/a.yml' }, { status: 'M', path: '.github/workflows/b.yml' },
    { status: 'D', path: '.github/workflows/c.yml' }, { status: 'R', oldPath: '.github/x.yml', path: '.github/workflows/d.yml' },
    { status: 'R', oldPath: '.github/workflows/e.yml', path: 'old/e.yml' }, { status: 'M', path: '.github/CODEOWNERS' },
  ]), ['.github/workflows/a.yml', '.github/workflows/b.yml', '.github/workflows/c.yml', '.github/workflows/d.yml', '.github/workflows/e.yml']);
});

const head = 'diff --git a/f.mjs b/f.mjs\nindex 1..2 100644\n--- a/f.mjs\n+++ b/f.mjs\n';

test('a diff that only adds lines is additions only', () => {
  assert.equal(additionsOnly(`${head}@@ -1,2 +1,3 @@\n a\n+b\n c\n`), true);
});
test('a removed line is not additions only', () => {
  assert.equal(additionsOnly(`${head}@@ -1,2 +1,2 @@\n a\n-b\n+c\n`), false);
});
test('a removed line that starts with "--" is still a removed line', () => {
  assert.equal(additionsOnly(`${head}@@ -1,2 +1,1 @@\n a\n---i;\n`), false);
});
test('a change with no text hunk (binary, mode only, or empty) is not additions only', () => {
  assert.equal(additionsOnly(`${head.replace(/--- .*\n\+\+\+ .*\n/, '')}Binary files a/f.mjs and b/f.mjs differ\n`), false);
  assert.equal(additionsOnly(''), false);
});

const diff = (...added) => ['diff --git a/test/x.test.mjs b/test/x.test.mjs', '+++ b/test/x.test.mjs', ...added.map((l) => `+${l}`)].join('\n');

test('added skip, only and todo calls are flagged', () => {
  for (const line of ["test.skip('x', () => {})", "it.only('x', () => {})", "describe.todo('x')", "xit('x', () => {})", "test('x', { skip: true }, () => {})", '@pytest.mark.skip'])
    assert.equal(skippedTests(diff(line)).length, 1, line);
});

test('removed or unchanged lines and plain tests are clean', () => {
  assert.deepEqual(skippedTests("-test.skip('x', () => {})\n test.only('y')"), []);
  assert.deepEqual(skippedTests(diff("test('skips nothing', () => {})", 'const only = 1;')), []);
});

test('each finding quotes the line', () =>
  assert.match(skippedTests(diff("it.only('focus', () => {})"))[0], /test skipped or singled out: it\.only\('focus'/));

test('skips inside string literals are test data, not skips', () => {
  assert.deepEqual(skippedTests(diff(
    `await commit(dir, { 'test/b.test.mjs': "test.skip('b', () => {})\\n" });`,
    "const fixture = 'it.only(\"x\")';",
    'const t = `describe.todo(\'y\')`;',
  )), []);
});

test('a real skip next to a string is still flagged', () => {
  assert.equal(skippedTests(diff("test.skip('has a \"quoted\" name', () => {})", "test('x', { skip: 'needs bwrap' }, () => {})")).length, 2);
});

test('a commit adding a home dotfile at the root is refused', () => {
  assert.deepEqual(strayDotfiles([{ status: 'A', path: '.bashrc' }]), ['.bashrc']);
  assert.deepEqual(strayDotfiles([{ status: 'A', path: '.profile' }]), ['.profile']);
});
test('a commit adding a file in an editor or agent folder at the root is refused', () => {
  const changes = ['.claude/settings.json', '.idea/workspace.xml', '.vscode/settings.json', '.config/gh/hosts.yml'].map((path) => ({ status: 'A', path }));
  assert.deepEqual(strayDotfiles(changes), ['.claude/settings.json', '.idea/workspace.xml', '.vscode/settings.json', '.config/gh/hosts.yml']);
});
test('a rename onto a dotfile counts as adding it', () => {
  assert.deepEqual(strayDotfiles([{ status: 'R', oldPath: 'notes.txt', path: '.zshrc' }]), ['.zshrc']);
});
test('changing an already-tracked dotfile is allowed', () => {
  assert.deepEqual(strayDotfiles([{ status: 'M', path: '.gitignore' }, { status: 'M', path: '.vscode/settings.json' }, { status: 'D', path: '.bashrc' }]), []);
});
test('dotfiles below the root and ordinary project dotfiles are allowed', () => {
  const changes = ['src/.bashrc', 'docs/.idea/x', '.gitignore', '.editorconfig', '.nvmrc'].map((path) => ({ status: 'A', path }));
  assert.deepEqual(strayDotfiles(changes), []);
});

// Test tokens are built from parts, so this file never holds a string the brake would stop.
const TOKENS = {
  'Anthropic key': 'sk-' + 'ant-' + 'api03-' + 'A'.repeat(30),
  'GitHub token': 'gh' + 'p_' + 'a'.repeat(36),
  'GitHub fine-grained token': 'github' + '_pat_' + 'B'.repeat(22),
  'private key': '-----BEGIN ' + 'OPENSSH PRIVATE' + ' KEY-----',
};
const secretLine = (text, file = 'src/a.js', line = 3) => ({ file, line, text });

test('each kind of secret is found in an added line, by file and line', () => {
  for (const [kind, token] of Object.entries(TOKENS))
    assert.deepEqual(secretViolations([secretLine(`const t = "${token}";`)], []), [`src/a.js line 3: looks like a ${kind}`], kind);
});
test('each kind of secret is found in a commit message, by its place in the list', () => {
  for (const [kind, token] of Object.entries(TOKENS))
    assert.deepEqual(secretViolations([], ['Fix a', `Add b\n\ntoken ${token}`]), [`commit message 2: looks like a ${kind}`], kind);
});
test('every gh token prefix counts', () => {
  for (const p of 'pousr') assert.equal(secretViolations([secretLine('gh' + p + '_' + 'z'.repeat(36))], []).length, 1, p);
});
test('a too-short Anthropic key and a bare gh prefix are not secrets', () => {
  assert.deepEqual(secretViolations([secretLine('sk-' + 'ant-x'), secretLine('gh' + 'p_ alone'), secretLine('gh' + 'p_' + 'a'.repeat(10))], ['gh' + 'p_']), []);
});
test('a finding never holds the secret', () => {
  const found = secretViolations(Object.values(TOKENS).map((t) => secretLine(t)), Object.values(TOKENS)).join('\n');
  for (const token of Object.values(TOKENS)) assert.ok(!found.includes(token), token);
  assert.ok(!found.includes('sk-' + 'ant'));
});
test('addedLines gives each added line with its file and line number', () => {
  const diff = ['diff --git a/x.js b/x.js', '--- a/x.js', '+++ b/x.js', '@@ -1,2 +1,3 @@', ' keep', '-gone', '+new one', '+new two',
    '@@ -10 +11,2 @@', ' ctx', '+later', 'diff --git a/y.js b/y.js', 'new file mode 100644', '--- /dev/null', '+++ b/y.js', '@@ -0,0 +1 @@', '++plus'].join('\n');
  assert.deepEqual(addedLines(diff), [
    { file: 'x.js', line: 2, text: 'new one' }, { file: 'x.js', line: 3, text: 'new two' },
    { file: 'x.js', line: 12, text: 'later' }, { file: 'y.js', line: 1, text: '+plus' },
  ]);
});
test('a file whose name looks like a secret is a finding, and its name is never shown', () => {
  for (const [kind, token] of Object.entries(TOKENS)) {
    const file = `${token}.txt`;
    const found = secretViolations([secretLine('harmless', file, 1)], [], []);
    assert.deepEqual(found, [`(a file whose name looks like a secret): its name looks like a ${kind}`], kind);
  }
});
test('a changed path whose name looks like a secret is a finding, even with no added lines', () => {
  const token = TOKENS['GitHub token'];
  assert.deepEqual(secretViolations([], [], [`docs/${token}`, 'src/a.js']), ['(a file whose name looks like a secret): its name looks like a GitHub token']);
});
test('a line finding in a file whose name looks like a secret does not show the name', () => {
  const token = TOKENS['GitHub token'];
  const found = secretViolations([secretLine(token, `${token}.txt`, 2)], [], [`${token}.txt`]);
  assert.deepEqual(found, [
    '(a file whose name looks like a secret) line 2: looks like a GitHub token',
    '(a file whose name looks like a secret): its name looks like a GitHub token',
  ]);
  assert.ok(!found.join('\n').includes(token));
});
test('binaryFiles lists the files a diff shows only as binary, added or changed, not deleted', () => {
  const token = TOKENS['GitHub token'];
  const diff = ['diff --git a/bin.dat b/bin.dat', 'new file mode 100644', 'index 0000000..1111111', 'Binary files /dev/null and b/bin.dat differ',
    'diff --git a/my img.png b/my img.png', 'Binary files a/my img.png and b/my img.png differ',
    'diff --git a/old.bin b/old.bin', 'deleted file mode 100644', 'Binary files a/old.bin and /dev/null differ',
    `diff --git a/${token} b/${token}`, `Binary files /dev/null and b/${token} differ`,
    'diff --git a/x.js b/x.js', '--- a/x.js', '+++ b/x.js', '@@ -1 +1 @@', '+Binary files a/q and b/q differ'].join('\n');
  assert.deepEqual(binaryFiles(diff), ['bin.dat', 'my img.png', '(a file whose name looks like a secret)']);
});

const PNG_TOKEN = 'gh' + 'p_' + 'a'.repeat(36);
test('a plain PNG is accepted, also with several IDAT chunks and the harmless chunks', () => {
  assert.equal(cleanPng(png()), true);
  assert.equal(cleanPng(png('abc', { extra: [chunk('sRGB', '\0'), chunk('gAMA', '\0\0\0\x01'), chunk('pHYs', '\0'.repeat(9))] })), true);
  const z = deflateSync(Buffer.from('\0plain'));
  assert.equal(cleanPng(Buffer.concat([SIGNATURE, ihdr(5, 1), chunk('IDAT', z.subarray(0, 4)), chunk('IDAT', z.subarray(4)), chunk('IEND')])), true);
});
test('the size of a PNG is counted per row and colour type', () => {
  const make = (head, size) => Buffer.concat([SIGNATURE, head, chunk('IDAT', deflateSync(Buffer.alloc(size))), chunk('IEND')]);
  for (const [color, depth, size] of [[2, 8, 2 * 10], [6, 8, 2 * 13], [4, 16, 2 * 13], [3, 1, 2 * 2], [0, 4, 2 * 3]]) {
    assert.equal(cleanPng(make(ihdr(3, 2, { color, depth }), size)), true, `colour ${color}, depth ${depth}`);
    assert.equal(cleanPng(make(ihdr(3, 2, { color, depth }), size - 1)), false, `colour ${color}, one byte short`);
    assert.equal(cleanPng(make(ihdr(3, 2, { color, depth }), size + 1)), false, `colour ${color}, one byte over`);
  }
  assert.equal(cleanPng(make(ihdr(3, 2, { color: 5 }), 8)), false, 'a colour type that does not exist');
  assert.equal(cleanPng(make(ihdr(3, 2, { color: 2, depth: 4 }), 12)), false, 'a depth the colour type does not have');
});
test('a PNG with a text, metadata or unknown chunk is refused', () => {
  for (const type of ['tEXt', 'zTXt', 'iTXt', 'eXIf', 'iCCP', 'abCd']) assert.equal(cleanPng(png('plain', { extra: [chunk(type, 'a\0b')] })), false, type);
});
test('a PNG with bytes after IEND or left over inside IDAT is refused', () => {
  assert.equal(cleanPng(Buffer.concat([png(), Buffer.from('x')])), false);
  assert.equal(cleanPng(Buffer.concat([png(), chunk('IEND')])), false);
  assert.equal(cleanPng(png('plain', { idat: Buffer.concat([deflateSync(Buffer.from('\0plain')), Buffer.from('left over')]) })), false);
});
test('a PNG with a wrong checksum is refused', () => {
  const bad = png();
  bad[bad.length - 1] ^= 1;
  assert.equal(cleanPng(bad), false);
});
test('a PNG cut off anywhere is refused, never an error', () => {
  const whole = png();
  for (let n = 0; n < whole.length; n++) assert.equal(cleanPng(whole.subarray(0, n)), false, `cut at ${n}`);
});
test('a PNG without IHDR first or without image data is refused', () => {
  assert.equal(cleanPng(Buffer.concat([SIGNATURE, chunk('gAMA', '\0\0\0\x01'), png().subarray(8)])), false);
  assert.equal(cleanPng(Buffer.concat([SIGNATURE, ihdr(5, 1), chunk('IEND')])), false);
  assert.equal(cleanPng(png('plain', { extra: [ihdr(5, 1)] })), false, 'a second IHDR');
});
test('an interlaced PNG is refused', () => assert.equal(cleanPng(png('plain', { interlace: 1 })), false));
test('a PNG over the size limit is refused', () => {
  const side = 10_001, idat = chunk('IDAT', deflateSync(Buffer.alloc((side + 1) * side)));
  assert.equal(cleanPng(Buffer.concat([SIGNATURE, ihdr(side, side), idat, chunk('IEND')])), false);
});
test('a token in a PNG, as pixel values or in the bytes of a chunk, is refused', () => {
  const asPixels = png(PNG_TOKEN);
  assert.ok(!asPixels.includes(PNG_TOKEN), 'the token shows only in the unpacked data');
  assert.equal(cleanPng(asPixels), false);
  assert.equal(cleanPng(png('plain', { extra: [chunk('PLTE', PNG_TOKEN)] })), false);
});
test('a text file is not a clean PNG, whatever its name', () => assert.equal(cleanPng(Buffer.from('just text in x.png\n')), false));

test('binaryVersions gives each binary version with its content id, from ordinary and merge commits, not deletes', () => {
  const id = (c) => c.repeat(40), none = id('0');
  const patch = ['diff --git a/a.png b/a.png', 'new file mode 100644', `index ${none}..${id('1')}`, 'Binary files /dev/null and b/a.png differ',
    'diff --git a/my img.png b/my img.png', `index ${id('1')}..${id('2')} 100644`, 'Binary files a/my img.png and b/my img.png differ',
    'diff --git "a/t\\tb.png" "b/t\\tb.png"', `index ${none}..${id('3')}`, 'Binary files /dev/null and "b/t\\tb.png" differ',
    'diff --git a/old.bin b/old.bin', 'deleted file mode 100644', `index ${id('4')}..${none}`, 'Binary files a/old.bin and /dev/null differ',
    'diff --combined m.bin', `index ${id('5')},${id('6')}..${id('7')}`, 'Binary files differ',
    `diff --git a/${PNG_TOKEN} b/${PNG_TOKEN}`, `index ${none}..${id('8')}`, `Binary files /dev/null and b/${PNG_TOKEN} differ`,
    'diff --git a/x.js b/x.js', `index ${id('a')}..${id('b')} 100644`, '--- a/x.js', '+++ b/x.js', '@@ -1 +1 @@', '+Binary files a/q and b/q differ'].join('\n');
  assert.deepEqual(binaryVersions(patch), [{ file: 'a.png', id: id('1') }, { file: 'my img.png', id: id('2') }, { file: 't\\tb.png', id: id('3') },
    { file: 'm.bin', id: id('7') }, { file: '(a file whose name looks like a secret)', id: id('8') }]);
});
test('binaryVersions reads a name that holds a Unicode line separator', () => {
  for (const c of ['\u2028', '\u2029']) {
    const file = `a${c}b.dat`, id = '1'.repeat(40);
    const patch = `diff --git a/${file} b/${file}\nindex ${'0'.repeat(40)}..${id}\nBinary files /dev/null and b/${file} differ\n`
      + `diff --combined ${file}\nindex ${id},${id}..${id}\nBinary files differ\n`;
    assert.deepEqual(binaryVersions(patch), [{ file, id }, { file, id }]);
  }
});

test('addedLines gives the lines a merge commit adds itself, not those one of its parents has', () => {
  const patch = ['diff --git a/a.txt b/a.txt', '--- a/a.txt', '+++ b/a.txt', '@@ -1 +1,2 @@', ' one', '+two',
    'diff --combined m.txt', 'index 1,2..3', '--- a/m.txt', '+++ b/m.txt', '@@@ -4,3 -4,3 +4,5 @@@ x', '  both', '+ from parent two', ' +from parent one', '- gone', ' -gone', '++own', '  both', '++last'].join('\n');
  assert.deepEqual(addedLines(patch), [{ file: 'a.txt', line: 2, text: 'two' }, { file: 'm.txt', line: 7, text: 'own' }, { file: 'm.txt', line: 9, text: 'last' }]);
});
