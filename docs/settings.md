[← Back to the README](../README.md)

## Settings you change
`config.mjs` holds the shared defaults. Change them in `local.mjs` (for every target), or in a target file or the target's part of `local.mjs` (for one). `maxParallel`, `maxParallelChecks`, `webPort`, `webHost` and `pollSec` are the factory's, for every target together: set them only at the top of `local.mjs` (see [Targets](targets.md)).

| Key | Default | What |
|---|---|---|
| `maxParallel` | 2 | runs at a time |
| `maxParallelChecks` | 1 | check runs at a time across those runs (the checks, held-out checks and `testFiles` on the base); the others wait, logged as `#n waits for a free check slot`. Its default is in `lib/settings.mjs` |
| `webPort` | 4711 | the port of the cockpit page on 127.0.0.1; null = no page, 0 = any free port. The terminal prints the link to open. When the port is taken, such as by another person's factory on this machine, a warning, and the page takes a free port. Its default is in `lib/settings.mjs` |
| `webHost` | null | Where else the cockpit page may be opened: null = this machine only; `'lan'` = also in the home network, on the machine's one private address; or a private IPv4 address of this machine, such as `'192.168.1.20'`. Needs `webPort`. In the home network the page is HTTPS only, with a self-signed certificate kept in `~/.config/issue-to-pr-factory/cockpit/`: the terminal prints the link and the certificate's fingerprint, so compare that fingerprint once on the phone. The browser on this computer warns about the certificate on the home link too; there, use the "this computer" link. When `webPort` is taken, the page falls back to a free port, and the home link then changes on every start. Let the port in through the firewall from the home network only, for example `sudo ufw allow from 192.168.178.0/24 to any port 4711 proto tcp`; the terminal prints this rule for the real address and port. Without it the phone only times out. Never set up port forwarding on the router for it. Its default is in `lib/settings.mjs` |
| `webToken` | `'memory'` | the cockpit's token: `'memory'` = new at every start; `'file'` = kept per port in `~/.config/issue-to-pr-factory/cockpit/`, so a bookmark and its cookie (400 days) outlive restarts. Needs a fixed `webPort`. `npm run cockpit-link` prints the link, `--new` rotates it (ADR 0011). Its default is in `lib/settings.mjs` |
| `confidenceThreshold` | 70 | the gate score an issue needs before it is built |
| `maxTurns` | 150 | turns per agent session, unless `turns` sets one for its type |
| `turns` | `{ gate: 30, review: 60, explore: 80, implement: 80 }` | turns per session type; fix, rework and merge get `maxTurns` |
| `privateSourceWays` | `{}` | the way the next run takes a private source, by its URL, over the target's `privateSources` (`mirror` or `token`; ADR 0013). Set on the cockpit page, which saves it in `local.web.json`; a reset gives back the target's way. Each run's log says `setup takes <url> by <way>`. Its default is in `lib/settings.mjs` |
| `commandMaxMin` | 20 | the longest time limit an agent may ask for on one command (Claude Code's `BASH_MAX_TIMEOUT_MS`); a command over it is ended and the agent is told it timed out. A target with slow tests (Playwright) can raise it |
| `sessionIdleMin` | 25 | minutes without a new step before a session is stopped as stuck. Must be above `commandMaxMin`, since a running command shows no new step; the factory refuses to start otherwise |
| `sessionTimeoutMin` | 120 | minutes per agent session in all, for one that keeps stepping without end |
| `checkTimeoutMin` | 15 | minutes per setup or check command |
| `model` | `opus` | every session except the gate and the first draft of simple issues |
| `gateModel` | `sonnet` | the gate (it only reads and scores); unset, the gate uses `model` |
| `simpleModel` | `sonnet` | the first draft of `simple` issues; unset, `model` |
| `pollSec` | 300 | seconds between polls |
| `autoMerge` | off | experimental; see [*How a run works*](how-a-run-works.md) |
| `maxBudgetUsd` | `null` | what one agent session may spend, by Claude Code's own estimate; `null` means no cap |
