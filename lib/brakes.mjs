// What a factory diff and its commits may contain. Pure: no I/O.
import { crc32, inflateSync } from 'node:zlib';

// changes: [{ status: 'A'|'M'|'D'|'R', path, oldPath? }] from `git diff --name-status -M -z`, paths unquoted.

// Protected on every target; a target can add to these lists, never remove from them.
export const BUILT_IN_FILES = ['AGENTS.md', 'CLAUDE.md'];
export const BUILT_IN_DIRS = ['.github/', '.claude/'];
const WORKFLOWS = '.github/workflows/';

export function protectedPathViolations(changes, cfg = {}) {
  const files = [...BUILT_IN_FILES, ...(cfg.protectedFiles ?? [])];
  const dirs = [...BUILT_IN_DIRS, ...(cfg.protectedDirs ?? [])];
  const testDirs = cfg.testDirs ?? [];
  const isProtected = (p) => files.includes(p) || dirs.some((d) => p.startsWith(d));
  const isTest = (p) => testDirs.some((d) => p.startsWith(d));
  const out = [];
  for (const { status, path, oldPath } of changes) {
    const touched = [path, oldPath].filter(Boolean);
    const prot = touched.find(isProtected);
    if (prot) { out.push(`protected file changed: ${prot}`); continue; }
    // Adding tests is fine; changing, deleting or renaming an existing one is not.
    const existing = status === 'R' ? oldPath : path;
    if (status !== 'A' && isTest(existing)) out.push(`existing test changed (${status}): ${existing}`);
  }
  return out;
}

// CI workflow files the branch adds, changes, deletes or renames. GitHub runs a pushed
// branch's workflows at once, so the factory never pushes these.
export function workflowChanges(changes) {
  return [...new Set(changes.flatMap((c) => [c.oldPath, c.path]).filter((p) => p?.startsWith(WORKFLOWS)))];
}

export function attributionViolations(commitMessages) {
  return commitMessages
    .filter((m) => /co-authored-by|generated with|claude-session/i.test(m))
    .map((m) => `commit message carries an attribution line: "${m.split('\n')[0]}"`);
}

// Added lines that skip a test or run only some: checks that pass that way prove nothing.
const SKIP = /\b(?:it|test|describe)\.(?:skip|only|todo)\b|\bx(?:it|describe)\(|[{,]\s*(?:skip|only|todo)\s*:|@pytest\.mark\.skip/;

// What is inside quotes is data (a test that commits a skipped test as its fixture), not code.
const STRINGS = /'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"|`(?:[^`\\]|\\.)*`/g;

export function skippedTests(diff) {
  return diff.split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++') && SKIP.test(l.replace(STRINGS, "''")))
    .map((l) => `test skipped or singled out: ${l.slice(1).trim().slice(0, 120)}`);
}

// Home dotfiles and editor folders a branch adds at the repo root.
// The agents' sandbox puts stand-ins for these in the worktree (bound over /dev/null),
// so `git status` shows them; committed, they could carry the user's settings or logins.
// changes: from changesAgainstBase, so 'A' (or a rename's new path) is not on the base branch.
const FILES = ['.bashrc', '.bash_profile', '.bash_login', '.bash_logout', '.profile', '.zshrc', '.zprofile', '.zshenv',
  '.gitconfig', '.git-credentials', '.netrc', '.ripgreprc', '.mcp.json'];
const DIRS = ['.claude', '.idea', '.vscode', '.config', '.ssh', '.gnupg', '.aws'];

const stray = (path) => (path.includes('/') ? DIRS.includes(path.split('/')[0]) : FILES.includes(path) || DIRS.includes(path));

export function strayDotfiles(changes) {
  return changes.filter((c) => (c.status === 'A' || c.status === 'R') && stray(c.path)).map((c) => c.path);
}

// True when a `git diff` only adds lines. A removed line, or a change with no text hunk
// (binary, mode only), is not. A removed "--i;" shows as "---i;": only lines before the
// first hunk of a file are headers.
export function additionsOnly(diff) {
  let inHunk = false, hunks = 0;
  for (const l of diff.split('\n')) {
    if (l.startsWith('diff --git ')) inHunk = false;
    else if (l.startsWith('@@')) { inHunk = true; hunks++; }
    else if (!inHunk && /^(Binary files|GIT binary patch)/.test(l)) return false;
    else if (inHunk && l.startsWith('-')) return false;
  }
  return hunks > 0;
}

// Known token shapes. The agent has no network: a pushed branch is its only way out.
/** @type {[string, RegExp][]} */
const SECRETS = [
  ['Anthropic key', /sk-ant-[A-Za-z0-9_-]{20,}/],
  ['GitHub token', /gh[pousr]_[A-Za-z0-9]{36}/],
  ['GitHub fine-grained token', /github_pat_[A-Za-z0-9_]{22,}/],
  ['private key', /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/],
];

// Shown instead of a path that looks like a secret: the findings are posted on GitHub.
const SECRET_NAME = '(a file whose name looks like a secret)';
const kinds = (text) => SECRETS.filter(([, re]) => re.test(text)).map(([kind]) => kind);
const shown = (path) => (kinds(path).length ? SECRET_NAME : path);

/**
 * Secrets in the lines a branch adds, in its commit messages and in the names of the files it adds or changes.
 * @param {{ file: string, line: number, text: string }[]} added from addedLines
 * @param {string[]} commitMessages as `messages()` returns them; a finding names its place in this list, from 1
 * @param {string[]} [paths] the files the branch adds or changes; the files of `added` count too
 * @returns {string[]} where each is and what kind; never the secret itself, and never a path that looks like one. Empty when none.
 */
export function secretViolations(added, commitMessages, paths = []) {
  const names = [...new Set([...paths, ...added.map(({ file }) => file)])].filter(Boolean);
  return [
    ...added.flatMap(({ file, line, text }) => kinds(text).map((k) => `${shown(file)} line ${line}: looks like a ${k}`)),
    ...names.flatMap((p) => kinds(p).map((k) => `${SECRET_NAME}: its name looks like a ${k}`)),
    ...commitMessages.flatMap((m, i) => kinds(m).map((k) => `commit message ${i + 1}: looks like a ${k}`)),
  ];
}

/**
 * The files a `git diff` shows only as "Binary files ... differ", so their content was not scanned.
 * @param {string} diff
 * @returns {string[]} the files the branch adds or changes (not deletes); a path that looks like a secret is replaced. Empty when none.
 */
export function binaryFiles(diff) {
  const out = [];
  let inHunk = false;
  for (const l of diff.split('\n')) {
    if (l.startsWith('diff --git ')) inHunk = false;
    else if (l.startsWith('@@')) inHunk = true;
    const m = !inHunk && /^Binary files (?:a\/.*?|\/dev\/null) and (b\/.*|\/dev\/null) differ$/s.exec(l);
    if (m && m[1] !== '/dev/null') out.push(shown(m[1].slice(2)));
  }
  return out;
}

// For one line. The s flag, here and below: git prints U+2028 and U+2029 in a file name as they are, and `.` skips them without it.
const BINARY_LINE = /^Binary files .*differ$/s;

/**
 * Whether a diff or patch shows any file as binary, a deleted one or one with a quoted name included.
 * @param {string} diff
 * @returns {boolean}
 */
export const showsBinary = (diff) => diff.split('\n').some((l) => BINARY_LINE.test(l));

/**
 * Every binary version a patch adds, merge commits' combined patches included.
 * @param {string} patch
 * @returns {{ file: string, id: string | null }[]} not deletes. id: the content's id, shortened unless the patch was made
 *   with `--full-index`; null when the patch names none.
 *   A path that looks like a secret is replaced. The same content can come more than once.
 */
export function binaryVersions(patch) {
  const out = [];
  let header = '', id = null, inHunk = false;
  for (const l of patch.split('\n')) {
    const head = /^diff --(?:git|cc|combined) (.*)$/s.exec(l);
    if (head) { header = head[1]; id = null; inHunk = false; }
    else if (l.startsWith('@@')) inHunk = true;
    else if (inHunk) continue;
    else if (l.startsWith('index ')) id = /\.\.([0-9a-f]+)/.exec(l)?.[1] ?? null;
    else if (BINARY_LINE.test(l) && !/^0+$/.test(id ?? '')) {
      // A merge's combined patch names the file only in its header.
      const name = /^Binary files (?:"?a\/.*?|\/dev\/null) and "?b\/(.*?)"? differ$/s.exec(l)?.[1] ?? header;
      out.push({ file: shown(name), id });
    }
  }
  return out;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_CHUNKS = ['IHDR', 'PLTE', 'tRNS', 'sBIT', 'sRGB', 'gAMA', 'cHRM', 'pHYs', 'IDAT', 'IEND'];
const PNG_MAX = 100_000_000; // unpacked bytes
// Colour type → values per pixel and the bit depths it may have.
const PNG_COLORS = { 0: [1, [1, 2, 4, 8, 16]], 2: [3, [8, 16]], 3: [1, [1, 2, 4, 8]], 4: [2, [8, 16]], 6: [4, [8, 16]] };

// The unpacked size the IHDR data asks for, or null when the picture is not one the factory reads.
function pngSize(ihdr) {
  if (ihdr.length !== 13) return null;
  const width = ihdr.readUInt32BE(0), height = ihdr.readUInt32BE(4);
  const [depth, color, compression, filter, interlace] = ihdr.subarray(8);
  const [values, depths] = PNG_COLORS[color] ?? [0, []];
  if (!width || !height || !depths.includes(depth) || compression || filter || interlace) return null;
  const size = height * (1 + Math.ceil((width * values * depth) / 8)); // each row starts with a filter byte
  return size <= PNG_MAX ? size : null;
}

/**
 * Whether a file is a PNG the factory can read whole and finds no secret in.
 * @param {Buffer} bytes the file's content
 * @returns {boolean} false for anything else, also for what cannot be read; never throws
 */
export function cleanPng(bytes) {
  // This does not find a secret hidden on purpose, such as in the lowest bits of the pixels.
  // The text check has the same limit: a token in base64 passes.
  try {
    if (!bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return false;
    const idat = [];
    let size = null, type = '';
    for (let at = 8; at < bytes.length;) {
      if (type === 'IEND') return false; // bytes after the end
      const end = at + 8 + bytes.readUInt32BE(at);
      type = bytes.toString('latin1', at + 4, at + 8);
      if (!PNG_CHUNKS.includes(type) || (type === 'IHDR') !== (at === 8)) return false;
      if (bytes.readUInt32BE(end) !== crc32(bytes.subarray(at + 4, end))) return false;
      const data = bytes.subarray(at + 8, end);
      if (type === 'IHDR') size = pngSize(data);
      if (size === null) return false;
      if (type === 'IDAT') idat.push(data);
      at = end + 4;
    }
    if (type !== 'IEND') return false;
    const packed = Buffer.concat(idat);
    // inflateSync ignores bytes after the compressed data; bytesWritten is how many it used.
    const { buffer, engine } = /** @type {{ buffer: Buffer, engine: { bytesWritten: number } }} */ (
      /** @type {unknown} */ (inflateSync(packed, { info: true, maxOutputLength: size })));
    if (buffer.length !== size || engine.bytesWritten !== packed.length) return false;
    return ![bytes, buffer].some((b) => kinds(b.toString('latin1')).length);
  } catch { return false; } // cut off, damaged, or more data than IHDR says
}

/**
 * The lines a `git diff` adds, with their file and line number in the new version. Of a merge commit's combined patch,
 * only the lines none of its parents has.
 * @param {string} diff
 * @returns {{ file: string, line: number, text: string }[]}
 */
export function addedLines(diff) {
  const out = [];
  let file = null, line = 0, inHunk = false, parents = 1;
  for (const l of diff.split('\n')) {
    if (/^diff --(?:git|cc|combined) /.test(l)) { inHunk = false; file = null; }
    else if (!inHunk && l.startsWith('+++ ')) file = l.slice(4).replace(/^b\//, '');
    else if (l.startsWith('@@')) {
      inHunk = true;
      line = Number(/\+(\d+)/.exec(l)?.[1] ?? 0);
      parents = /^@+/.exec(l)[0].length - 1; // a combined patch has one more @, and one more +/- column, per parent
    } else if (inHunk) {
      const marks = l.slice(0, parents);
      if (marks === '+'.repeat(parents)) out.push({ file, line: line++, text: l.slice(parents) });
      else if (!marks.includes('-') && !l.startsWith('\\')) line++;
    }
  }
  return out;
}
