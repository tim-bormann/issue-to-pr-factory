// What the tests skip on Windows, and why: there the factory runs under an account of its own, and that account
// is the boundary, not bwrap (docs/adr/0014-on-windows-the-account-is-the-boundary.md). A test that checks what
// bwrap guarantees on Linux skips there; one that checks what the factory does with a run's result does not.
export const WINDOWS = process.platform === 'win32';

/** For a test of bwrap's own guarantees. */
export const BWRAP_ONLY = WINDOWS ? 'bwrap is Linux-only; on Windows the account is the boundary' : false;

/** Whether files have POSIX modes. Windows has none: there a test checks everything else, not the mode. */
export const POSIX_MODES = !WINDOWS;
