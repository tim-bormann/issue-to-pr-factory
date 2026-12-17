// A run folder that cannot be made, for unit tests whose fakes stand in for git and the clone: what the factory
// would write there (session logs, a passing gate's answer) fails and is ignored, as on any run folder it cannot
// write, so nothing carries over from one test to the next. On Linux that is /f: / is not writable. On Windows
// /f is C:\f, which a user may make, so there the folder lies under this file instead.
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const FAKE_ROOT = process.platform === 'win32' ? join(fileURLToPath(import.meta.url), 'f') : '/f';

/** A path in the fake run folder, as the factory joins it. @param {string[]} parts */
export const inRoot = (...parts) => join(FAKE_ROOT, ...parts);
