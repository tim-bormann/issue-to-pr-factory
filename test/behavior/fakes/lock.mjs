// The lock the fake gh and claude take on their shared file. The file holds the holder's pid: a lock
// left by a killed fake (the factory's second Ctrl-C, a gh timeout) is cleared by world.start, before a
// factory runs, where nothing else can hold it. Here a call only ever waits for the lock.
import { openSync, writeSync, closeSync, writeFileSync, renameSync } from 'node:fs';

const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Write file whole, through a rename, so readers never see a half-written file. On Windows the rename
 * fails with EPERM, EACCES or EBUSY while a reader without the lock has the file open; it is retried
 * then, as graceful-fs does (https://github.com/isaacs/node-graceful-fs/blob/main/polyfills.js).
 * Throws the last error after timeoutMs.
 * @param {string} file
 * @param {string} text
 * @param {number} [timeoutMs]
 */
export function replaceFile(file, text, timeoutMs = 10_000) {
  writeFileSync(`${file}.tmp`, text);
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try { renameSync(`${file}.tmp`, file); return; } catch (e) {
      if (process.platform !== 'win32' || !['EPERM', 'EACCES', 'EBUSY'].includes(e.code) || Date.now() > deadline) throw e;
      sleep(10);
    }
  }
}

/**
 * Take the lock, waiting up to timeoutMs. Throws the last error when it cannot.
 * @param {string} lockFile
 * @param {number} [timeoutMs]
 */
export function acquireLock(lockFile, timeoutMs = 120_000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      const fd = openSync(lockFile, 'wx');
      try { writeSync(fd, String(process.pid)); } finally { closeSync(fd); }
      return;
    } catch (e) {
      // On Windows a lock file being deleted by its holder cannot be opened for a moment (EPERM): busy, as EEXIST.
      const busy = e.code === 'EEXIST' || (process.platform === 'win32' && e.code === 'EPERM');
      if (!busy || Date.now() > deadline) throw e;
      sleep(10);
    }
  }
}
