// PATH for tests that put fakes first: joined as the system joins it (`;` on Windows, `:` elsewhere).
import { delimiter } from 'node:path';

/**
 * @param {string | string[]} dirs the folders that go first
 * @param {string} [path] what follows them; the factory's own PATH by default
 * @returns {string}
 */
export const pathWith = (dirs, path = process.env.PATH ?? '') => [...[dirs].flat(), path].join(delimiter);
