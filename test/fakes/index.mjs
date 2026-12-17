// Files put into git's index without a file on disk, for names Windows cannot hold (a tab, a double quote).
// The commit is the same as one made from the working tree; only the working tree lacks the file.
import { run } from '../../lib/exec.mjs';

/**
 * Commit files given as { path: content } through the index, removing the paths in `remove` from it.
 * @param {string} dir
 * @param {Record<string, string>} files
 * @param {string} message
 * @param {string[]} [remove]
 */
export async function commitByIndex(dir, files, message, remove = []) {
  const git = async (/** @type {string[]} */ args, /** @type {string} */ input = '') => {
    // core.protectNTFS is on by default on Windows and refuses such names even in the index.
    const r = await run('git', ['-C', dir, '-c', 'core.protectNTFS=false', '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...args], { input });
    if (r.code !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout.trim();
  };
  for (const path of remove) await git(['update-index', '--force-remove', '--', path]);
  for (const [path, content] of Object.entries(files)) {
    await git(['update-index', '--add', '--cacheinfo', `100644,${await git(['hash-object', '-w', '--stdin'], content)},${path}`]);
  }
  await git(['commit', '-q', '-m', message]);
}
