# Windows: each run in its own container

Status: design, awaiting approval. Written 2026-12-20. Decision: [ADR 0015](../../adr/0015-on-windows-each-run-is-confined-in-its-own-container.md), superseding [ADR 0014](../../adr/0014-on-windows-the-account-is-the-boundary.md).

## Why

On Windows the factory runs today with no sandbox: its own account is the only boundary (ADR 0014). A review of the
port named what that gives up. Every run can read and change every other run's clone and worktree, every agent can
read the factory's logins, and setup, checks and agents reach any host. On Linux each of these is closed per run.

Microsoft Execution Containers (MXC) close them on Windows, per run, without admin rights. A spike on 2026-12-20 ran
each guarantee below once unconfined (the control) and once in a container, as the user and as the factory's
standard account. Every one held (see *What the spike found*).

**Success:** on Windows, every run of unreviewed code is as confined as on Linux, and in some ways more (the agent's
file tools too); each guarantee is a test that fails when the container is taken away.

## Goals

- One policy description per run in `lib/confine.mjs`, two backends: `bwrap` (Linux) and MXC (Windows).
- Agent sessions whole in a container: `claude.exe`, the PowerShell tool, no Bash.
- Setup, checks, held-out checks, test-file runs and the factory's git in the agents' clone, each in a container.
- The network only through the factory's proxy, which runs in a container of its own: sessions reach
  `api.anthropic.com`, setup its `setupHosts`, everything else nothing.
- The preflight proves the container works before any run starts.
- Linux unchanged.

## Non-goals

- Git Bash for agents on Windows. It waits for Git for Windows 2.98 (MSYS2 in an AppContainer) and git-for-windows#6600.
- Claude Code's own Windows sandbox: not documented, behind a gate.
- A factory without its own account on Windows. The account stays as the outer ring.
- Running the factory as a Windows service.

## Anti-goals

- A run that silently runs unconfined because the container could not start. A run that cannot be contained does not run.
- Anything of one run reaching another run's folders, or the factory's logins (the bot's gh folder, the owner's, the
  Claude token file).
- The cockpit, or any other service on the host's loopback, reachable from a run.
- A Linux guarantee weakened to make the two backends share code.

## Approaches

- **A. The whole session in a container (chosen).** `claude.exe` runs inside; its PowerShell tool and every program
  it starts inherit the container. No wrapper, no MSYS2. Also confines Read, Write and Edit, which on Linux only
  permission rules hold. Cost: the session's own API traffic and its token are inside the container with the agent.
- **B. Only the agent's commands in a container**, through a wrapper Claude Code starts for each command. Claude Code
  takes a wrapper only for Git Bash (`CLAUDE_CODE_GIT_BASH_PATH`, a file named `bash.exe`); the PowerShell tool's
  path cannot be set. Git Bash cannot run in a container before Git for Windows 2.98. Dropped.
- **C. The account alone (today).** No isolation between runs, logins readable, network open. Replaced.

## What the spike found

MXC SDK `@microsoft/mxc-sdk` 1.2.0, Claude Code 2.1.353, PowerShell 7, Git 2.53, Windows 11 build 26300. Each claim
once unconfined (the control), once confined; a claim counts only where the control succeeded.

| Claim | Control | In a container |
|---|---|---|
| PowerShell runs `git` and `node` by name | yes | yes (with `PATHEXT`; without it, no) |
| Read or list a file in the home folder | read | refused |
| Write in the granted folder / outside it | written / written | written / refused |
| Reach a host directly | `200` | no name resolution |
| A grandchild (`node`) reads the home folder | read | refused (`EPERM`) |
| See a variable of the parent's environment | seen | not seen |
| `git init`, `add`, `commit` in the granted folder | works | works |
| `claude.exe` starts, from a read-only folder | yes | yes |
| Through the proxy in its own container: `api.anthropic.com` / another host | — | reached / refused by the proxy |
| Bypassing the proxy / the host's loopback (where the cockpit listens) | — | refused at the socket / refused at the socket |
| Three runs at once read or write each other's folders | read, written | refused, refused |
| The same probes as the factory's standard account (started with `-Credential`) | as above | as above |

A real logged-in `claude -p` in a container, Bash disallowed, ran the probes through its PowerShell tool (all
refused), committed with git, and wrote and edited a file in its worktree: 4 turns, 11 s. The proxy let through only
`api.anthropic.com` and refused Claude Code's telemetry host. Its token appeared in no saved output.

## Design

### The policy and its two backends

Today `runConfined` (`lib/confine.mjs:116-122`) builds `bwrap` arguments (`bwrapArgs`, `lib/confine.mjs:84-100`)
and on Windows falls through to `runUnconfined` (`lib/confine.mjs:117`, `:140-144`). `lib/workspace.mjs:47-58`
(`git`) and `lib/agent.mjs:165-180` (`runAgent`) each start their own process.

One description of a run, built where the run is decided and handed to a backend:

| Field | Linux (`bwrap`) | Windows (MXC `processcontainer`) |
|---|---|---|
| reads | `/` read-only, home and `/run` hidden, `read` bound | `filesystem.readonlyPaths`: `read`, plus the programs the run needs (below). Everything else is closed, apart from what Windows grants every AppContainer (the Windows folder) |
| writes | `--bind` of `dir` (or `source`) and `write` | `filesystem.readwritePaths`: the same folders, plus the run's own temp folder |
| network | `--unshare-net`, or the bridge to the proxy socket | none: `egress` and `ingress.hostLoopback` denied (the default); with a proxy: `runtimeConfig.networkProxy` and `processcontainer.network.allowedProxyPeer`, which MXC accepts only with `ingress.default: 'allow'` |
| environment | `--clearenv`, then the given variables | `inheritDefaultEnvironment: false`, then the given variables, plus `SystemRoot`, `PATHEXT`, `LOCALAPPDATA`, and `TEMP`, `TMP`, `APPDATA`, `USERPROFILE` pointing into the run's temp folder |
| process tree | `--unshare-pid`, `--die-with-parent` | the container: its processes end with it |
| UI | none | `ui: { disable: false, allowInputInjection: false }` (without it `node`, `git` and `pwsh` die at start, `0xC0000142`) |

Not used: `enumeratePaths` (it breaks `node`, and on PowerShell's folder stops PowerShell from starting). `PATHEXT` is
required: without it PowerShell finds no program by name.

**The programs a run needs** are read-only grants, not the whole disk: Git for Windows, Node, PowerShell 7 and the
`claude.exe` folder for sessions, from a new factory-wide key `windowsRead` (default: the folders of `git`, `node`,
`pwsh` and `claude` as `PATH` resolves them at start), plus the target's `runtimeRead` and `sandboxRead` as on Linux.

`lib/exec.mjs` stays the one place programs start. A new `runContained(policy, cmd, args, opts)` beside `run()`
(`lib/exec.mjs:92-146`) gives the same result shape (`code`, `stdout`, `stderr`, `timedOut`, `stopped`, `idle`,
`onLine`, `signal`, `idleMs`) through the SDK's streaming `spawn`. A stop, a timeout or going idle terminates the
container, not a `taskkill` tree (`lib/exec.mjs:9-16`); its process registers in `children` so Ctrl-C ends it
(`factory.mjs:125`).

### The agent session

`runAgent` (`lib/agent.mjs:154-186`) starts `claude.exe` through `runContained` on Windows:

- **Grants.** Writes: the worktree, and a fresh `CLAUDE_CONFIG_DIR` for this session inside the run's temp folder,
  deleted afterwards. Reads: the run folder, `skillsDir`, `imagesDir`, `runtimeRead`, `sandboxRead`, `windowsRead`;
  the same set Linux's `allowRead` names (`lib/agent.mjs:40`). The account's profile is not granted, so its gh
  folders (the bot's `~/.config/gh/factory`, `lib/settings.mjs:15`, and the owner's) and the token file are closed:
  this closes the port's open point that agents could read the bot's login.
- **Login.** A long-lived token of the factory's own (`claude setup-token`), read by the factory from a new
  factory-wide key `claudeTokenFile` and passed as `CLAUDE_CODE_OAUTH_TOKEN`. Never the owner's `~/.claude` login: a
  refresh inside a container could rotate it.
- **Network.** Through the sessions proxy (below), which lets only `api.anthropic.com` through.
- **Environment, added on Windows:** `CLAUDE_CODE_USE_POWERSHELL_TOOL=1` (needed once Bash is disallowed),
  `CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC=1` (else the proxy refuses Claude Code's telemetry on every run),
  `DISABLE_AUTOUPDATER=1` (`claude.exe` sits in a read-only folder). `AGENT_ENV` (`lib/agent.mjs:140-141`) stays the
  list taken from the factory's own environment.
- **Tools and rules.** `buildArgs` (`lib/agent.mjs:58-71`) adds `Bash` to `--disallowedTools` on Windows.
  `agentSettings` (`lib/agent.mjs:21-43`) allows `PowerShell` where Linux allows `Bash`, and denies `PowerShell(git
  push*)` and `PowerShell(gh *)` where Linux denies the Bash forms (`lib/agent.mjs:27-28`). As on Linux, these rules
  are a courtesy: the container has no credentials and no route to GitHub. On Windows the settings still ask for no
  Claude Code sandbox (`lib/agent.mjs:30`).
- **Steps on screen.** `stepOf` (`lib/agent.mjs:131`) shows a PowerShell call as it shows a Bash call (`⚙ <command>`).
- **Command time limit.** `BASH_MAX_TIMEOUT_MS` (`lib/agent.mjs:172`) is Claude Code's limit for Bash. Whether the
  PowerShell tool honours it, or has its own, is an open precondition (below).

### The proxy

Today one proxy runs in the factory for each setup run with `setupHosts` (`lib/checks.mjs:37-58`, `startProxy` in
`lib/proxy.mjs:128-137`); on Windows it listens on `127.0.0.1`, and nothing makes setup use it.

On Windows the proxy program (`proxyServer`, unchanged: it already refuses private and loopback addresses and plain
HTTP) runs in a container of its own, with egress allowed and `ingress: { default: 'allow', hostLoopback: 'allow' }`,
a `containerName`, and a writable folder for its report. **Two kinds, chosen over one shared proxy**, because MXC
names a peer by container, not by port, so one proxy could not tell a session's request from setup's:

| | Sessions proxy | Setup proxy |
|---|---|---|
| Lives | as long as the factory; started before the first session, ended at exit | for one setup run, as today |
| Lets through | `api.anthropic.com` | the target's `setupHosts` |
| Reports | refusals in its log | refused hosts, more refused, requests, as `runSetup` returns them today: written to a JSON file in its folder, read by the factory when the run ends |

A run that may use one names it with `allowedProxyPeer` and gets `HTTPS_PROXY` and the rest of `proxyEnv`
(`lib/confine.mjs:74`). A program that ignores the variable gets nothing: the spike's bypass was refused at the
socket. The bridge (`lib/proxy-bridge.mjs`) stays Linux-only.

### Setup, checks, held-out checks, test files

`runSteps`, `runChecks`, `runTestFiles` (`lib/checks.mjs:10-19`, `:107-116`, `:121-134`) call `runConfined`, which
on Windows now builds the policy for MXC instead of falling through. Setup without `setupHosts` keeps the full
network, as on Linux (`lib/checks.mjs:48`).

`heldOutRefusal` (`lib/checks.mjs:68-84`) asks that the held-out folder sit in the home folder, because that is what
`bwrap` hides. On Windows every folder not granted is hidden, so the rule there is: not inside any folder a run is
granted (the run folder, `runtimeRead`, `sandboxRead`, `skillsDir`, `windowsRead`). The copy is still made by node
(`lib/workspace.mjs:462`), outside a container: it only copies files, links as links.

### The factory's git in the agents' clone

`git` (`lib/workspace.mjs:47-58`) runs in a container on Windows: reads the upstream clone, writes the clone's
`.git` and `write`, no network, the same `SAFE` flags and variables. About 36 ms per call (spike, 2026-12-16).
`confinedUploadPack` (`lib/workspace.mjs:84-88`) gives git a command string that git runs itself: on Windows it
becomes `node lib/contained.mjs <policy> -- git upload-pack`, a small entry point that runs one command in a
container with stdin and stdout passed through.

### Preflight

`preflight` (`lib/loop.mjs:398-427`) on Windows, in this order, each failing with what to do:

1. The account is not an administrator (as today).
2. Node is 26.8 or later (the SDK's streaming spawn on Windows; `package.json` asks only for 26).
3. MXC reports `processcontainer` available (`getPlatformSupport()`).
4. **A container proves itself:** one run tries to read a file in the account's profile and to reach a host
   directly, and both must be refused; the same probe unconfined must succeed. This is the Windows form of today's
   `bwrap ... --unshare-net true`.
5. `claudeTokenFile` exists and holds a token.

### Settings

Factory-wide, Windows only: `claudeTokenFile` (required on Windows), `windowsRead` (default from `PATH` at start).
`config.mjs` documents both; `docs/settings.md` and `docs/confinement.md` describe the Windows form beside the Linux one.

## Tests

Each guarantee is a test against its control: the same probe unconfined must succeed, or the test fails as broken.

| Guarantee | Where |
|---|---|
| The policy becomes the right `bwrap` arguments and the right MXC request | unit tests, every platform |
| Home folder unreadable; writes only granted folders; no direct network; a grandchild confined; no parent variables | `test/contained.test.mjs`, Windows |
| Runs cannot read or write each other's folders, three at once | the same |
| Through the proxy: the listed host yes, others refused and reported; bypass refused; host loopback refused | the same, with a fake upstream |
| Stop, timeout and idle end the container | the same |
| The preflight's self-test turns red when the container is not used | unit test with the backend swapped for a plain run |
| A real session: probes through its PowerShell tool, Write and Edit, git, its token in no log | `npm run smoke` on Windows (`smoke/containment.mjs`, today Linux-only) |

The `bwrap` tests stay on Linux. The Windows tests run in CI's `windows` job if its runner supports MXC (open
precondition **P1**); else they run on the factory's machine and CI says so, never a silent skip.

## Steps

1. **The policy and the MXC backend in `lib/confine.mjs` and `lib/exec.mjs` (L).** `runContained`, the policy
   mapping, the tests against controls. Setup without proxy, checks, held-out checks, test files move over.
2. **The proxy in containers (M).** Sessions proxy and setup proxy, the report file, `setupHosts` enforced on Windows.
3. **The factory's git in containers (M).** `git`, `confinedUploadPack` with `lib/contained.mjs`.
4. **The agent session in a container (L).** `runAgent`, `agentSettings`, `buildArgs`, `stepOf`, the token key,
   the smoke test on Windows.
5. **Preflight and settings (S).**
6. **Docs (S).** README, `docs/confinement.md`, `docs/settings.md`, ADR 0015 accepted.

## Open preconditions

Each needs a run that could come back "no" before its step is built:

- **P1.** MXC on GitHub's `windows-latest` runner: `getPlatformSupport()` and one confined probe in a CI job.
- **P2.** The PowerShell tool under `claude -p`: whether it honours `BASH_MAX_TIMEOUT_MS` or a limit of its own, and
  whether `PowerShell(git push*)` matches `git push` written as `& git push` or through a variable.
- **P3.** A full-length session in a container: one real issue, minutes long, the target's tests run by the agent,
  with two other sessions beside it (`maxParallel`). The spike was 4 turns.
- **P4.** The SDK's streaming `spawn` on Node 26.14: stream-json line by line, and terminate ending the tree.
- **P5.** `confinedUploadPack` through `lib/contained.mjs`: a fetch through a contained upload-pack, with git's own
  stdin and stdout.

## Where this is most likely wrong

- **The session's token and its API are inside the container.** On Linux an agent's commands reach no host; here
  they reach `api.anthropic.com`, with a token in their environment. They reach nothing else.
- **`ingress.default: 'allow'`** on every run that names a proxy: the LAN can reach a run that listens.
- **PowerShell instead of Bash.** Prompts and skills were written for Bash; a target whose scripts need bash cannot
  run on Windows until Git Bash can.
- **MXC is new.** Version 1.0, some backends experimental; a Windows update may change what it allows. The preflight's
  self-test and the tests against controls are there to notice.
- **Windows-wide grants.** What Windows grants every AppContainer (the Windows folder, perhaps more of Program Files)
  stays readable; on Linux `/` is read-only too, so this matches, but the exact list has not been read.
- **Cost per run.** Container start is about a second, a confined git call about 36 ms more than a plain one.

## Left to the builder

- The exact shape of the policy object and of `lib/contained.mjs`'s arguments.
- Where the run's temp folder sits (next to the run folder, like the held-out copies, is the default).
- Wording of preflight errors and log lines.
