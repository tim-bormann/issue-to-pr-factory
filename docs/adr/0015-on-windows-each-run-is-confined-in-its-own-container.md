# 15. On Windows each run is confined in its own container

Date: 2026-12-20 · Status: proposed · Supersedes [ADR 0014](0014-on-windows-the-account-is-the-boundary.md)

## Context

ADR 0014 made the factory's own Windows account the boundary, because Windows has no `bwrap` and Claude Code's Bash sandbox does not run there. A review of that port found what it gave up: nothing confines one run from another, every agent can read the factory's logins (the bot's gh folder, the owner's, the Claude login), and setup, checks and agents can reach any host. On Linux each of these is closed per run (ADR 0005, 0008, 0009, and Claude Code's sandbox in `lib/agent.mjs`).

Microsoft Execution Containers (MXC, `@microsoft/mxc-sdk`, MIT, version 1.0) confine one Windows process tree without admin rights: the AppContainer-based `processcontainer` backend. A spike on 2026-12-20 checked every guarantee below against an unconfined control, as the user and as the factory's standard account. The design and the spike's results are in `docs/superpowers/specs/2026-12-20-windows-containers-design.md`.

## Decision

- On Windows every process the factory starts for code nobody has reviewed yet runs in an MXC `processcontainer` of its own: each agent session, each setup and check step, each held-out check, and the factory's git in the agents' clone. A run reads only what it is granted, writes only its own folders, sees only the variables it is given, and cannot see another run's folders.
- **An agent session runs whole in its container**: `claude.exe` with the PowerShell tool, Bash disallowed. Claude Code's own sandbox is not used on Windows. The session's login is a long-lived token of the factory's own, passed in its environment.
- **The network goes only through the factory's proxy, which runs in a container of its own**, named as the run's only loopback peer. Sessions reach `api.anthropic.com`; setup reaches its `setupHosts`; checks and the factory's git reach nothing. The host's own loopback (the cockpit) stays out of reach.
- `lib/confine.mjs` describes one run once (reads, writes, network, proxy, environment) and has two backends: `bwrap` on Linux, MXC on Windows.
- The factory's own account stays, as the outer ring: the preflight still refuses an administrator. It is no longer the boundary.

Considered and not taken: the account alone (ADR 0014); only the agent's commands in a container, behind a wrapper (Claude Code's PowerShell path cannot be set, and the whole session in a container also confines its file tools); Git Bash in the container (MSYS2 only runs in an AppContainer from Git for Windows 2.98, a pre-release, and still crashes when a standard handle is a file, git-for-windows#6600); Codex's sandbox (its Windows default is MXC, with one layer more); the agents in WSL2 (the target would build on Linux).

## Consequences

- An agent can read its own session token from its environment and use it through the proxy, which must let `api.anthropic.com` through for the session itself. The token must be the factory's own and revocable.
- MXC requires `ingress.default: 'allow'` for a run that names a proxy peer: a run that listens can be reached from the LAN.
- Agents work in PowerShell, not Bash. A target whose scripts need bash waits for Git Bash in the container.
- The factory on Windows needs Node 26.8 or later (the SDK's streaming spawn) and MXC's `processcontainer`; the preflight checks both and proves a container refuses the account's home folder before any run starts.
- Each guarantee has a test against its control on Windows; the `bwrap` tests stay on Linux.
