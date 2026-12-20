# 14. On Windows the factory's own account is the boundary

Date: 2026-12-17 · Status: superseded by [ADR 0015](0015-on-windows-each-run-is-confined-in-its-own-container.md) · Numbered 0013 in this fork until upstream took 0012 and private sources moved to 0013

## Context

On Linux every process the factory starts for code nobody has reviewed yet runs confined: agents in Claude Code's sandbox, setup and checks under `bwrap` (ADR 0008, 0009), the factory's git in the agents' clone too (ADR 0005). Neither exists on native Windows: there is no `bwrap`, and Claude Code's Bash sandbox refuses to start there ("feature gate off"). Windows also starts programs differently: without a shell, `spawn` finds only `.exe` and `.com` on `PATH`, runs no script, and refuses `.cmd` and `.bat` since CVE-2024-27980; there are no process groups.

## Decision

- On Windows the factory runs under a standard Windows account of its own, which holds nothing else of yours. That account is the boundary: what an agent, setup or a check can read, write or reach is what the account can.
- The preflight refuses to start when the account is an administrator (its token lists `S-1-5-32-544`, elevated or not): such an account reaches everything on the machine, and is the account of a person, not the factory's own.
- `lib/exec.mjs` `run()` is the one place programs start. On Windows it looks the name up in `PATH` with `PATHEXT`, folder by folder; runs an `.exe` or `.com` directly; runs a file whose first line is a node shebang under the factory's node, as cross-spawn does; and refuses a `.cmd` or `.bat` with a clear message, rather than going through `cmd.exe`. A stop, a timeout or going idle kills the whole process tree (`taskkill /T /F`).
- Setup and checks (`lib/confine.mjs`) run without `bwrap`, in the folder (the copy, for held-out checks), with only the passed-on variables plus what Windows needs to start a program. The factory's git in the agents' clone runs directly with the same `SAFE` flags. Held-out copies are made by node.
- Agents' settings ask for no sandbox; their path rules are written as Claude Code matches Windows paths (`C:\x` as `/c/x`). A session also gets what Windows needs to start a program and find its login (`SystemRoot`, the profile and temp folders). The config check accepts the two keys Git for Windows writes at every clone (`core.symlinks=false`, `core.ignorecase=true`).
- With `setupHosts`, the proxy listens on `127.0.0.1` and setup gets the proxy environment, but nothing makes setup use it: on Windows the list is a courtesy, not a limit.

Considered and not taken: running agents and checks in WSL from a Windows factory (the target then builds on Linux, not on Windows), and Windows Sandbox or containers (heavy to start for each command, and not on every edition).

## Consequences

On Windows nothing keeps setup and checks off the network, out of the account's files or from leaving processes behind outside the tree; the account must hold no credentials but the factory's own. Tests that check `bwrap`'s own guarantees skip on Windows and say why. A target whose setup or checks call an npm-style `.cmd` shim (`npm`, `npx`) must call the program it wraps instead (`node <path>/npm-cli.js`).
