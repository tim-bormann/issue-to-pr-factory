[← Back to the README](../README.md)

## Targets
One file per repo in `targets/`, on top of the shared defaults in `config.mjs` and your `local.mjs`:

| Field | Example (a web app) |
|---|---|
| `repo`, `baseBranch` (required) | `you/my-app`, `master` |
| `setup`, `setupHosts` — run before the first agent session; the only hosts it may reach, on port 443, through the factory's proxy (ADR 0008). `setupHosts` default `null`: the full network, and the startup warning `setup runs with the full network` | `[['npm', ['ci']]]`, `['registry.npmjs.org']` |
| `checks` — run before every push; agents are told to run them too | `[['npm', ['test']], ['npm', ['run', 'e2e']]]` |
| `env` — for setup, checks and agent sessions | `{ E2E_PORT: '{port}', npm_config_cache: '{runDir}/npm-cache' }` |
| `testDirs` — changing or deleting an existing test there is flagged, unless the issue lists it under `## Tests that change` or only lines were added; adding a skip or `.only` is always flagged | `['test/', 'e2e/']` |
| `testSupport` — fakes and contract tests in `testDirs` that agents may extend: lines only added there are a note, not a draft | `['test/fakes/']` |
| `heldOutChecks`, `heldOutDir` — checks with tests agents never see. A failure stops the issue without its output, which goes to the terminal. `heldOutDir` must lie in your home folder, which setup and checks cannot see, and outside the run folder, the `runtimeRead` and `sandboxRead` folders and the factory's `skills/`, which agents, setup or checks can read; the held-out checks refuse to run otherwise and say which rule refused it | `[['node', ['--test', '{heldOut}/']]]`, `'~/held-out/score-pad'` |
| `testFiles` — a command that runs only the given test files, `{files}` standing for one. Default `null`: off. When set, after the checks pass and before the push, each test file in `testDirs` the branch adds or changes (named as a test, like `a.test.js`, `a_test.py` or `test_a.py`; not `testSupport`) runs alone, confined and without network, with every other file the branch changed put back as on the base. A file whose run passes there is listed under `## Tests that pass without the change`: a note, not a draft, but no auto-merge. Any failure there is fine. A file that times out there (after `checkTimeoutMin`) counts as not passing, the terminal says `#<n> <file> timed out on the base; counted as not passing`, and the other files still run; only a branch that cannot be put back stops the run. Only `implement` runs do this | `[['node', ['--test', '{files}']]]` |
| `protectedFiles`, `protectedDirs` — flagged when changed | `['playwright.config.js', 'package.json', …]` |
| `runtimeRead` — home folders everything may read: the Node install. Default `['~/.nvm']`; usually set in `local.mjs`, since it is about your machine | `['~/.local/share/fnm']` |
| `sandboxRead` — extra home folders agents, setup and checks may read | `['~/.cache/ms-playwright']` |
| `setupWrite` — caches setup may write; keep them in `{runDir}`, never your own (`~/.npm`) | `['{runDir}/npm-cache']` |
| `privateSources` - private git repositories setup takes dependencies from, each with the way it is brought in, since setup has none of your credentials (ADR 0012). `via: 'mirror'`: the factory keeps a bare mirror in `runs/<target>/sources/`, fetches it with your login before each setup, and points setup's git at it. `via: 'token'`: setup's git gets the token in `setupTokenFile` for that URL only; its host must be in `setupHosts`. From the settings files only, never the page. Default `[]` | `[{ url: 'https://github.com/you/private-lib', via: 'mirror' }]` |
| `setupTokenFile` - the file holding a read-only token for the `privateSources` with `via: 'token'`; make it for those repositories only. Usually set in `local.mjs`, since it is about your machine. Default `null` | `'~/.config/factory/setup-token'` |
| `autoMerge` — *experimental*. Hand small, simple, cleanly reviewed pull requests to GitHub's auto-merge (see [*How a run works*](how-a-run-works.md)). Needs `heldOutChecks` and `testFiles`; without both nothing is auto-merged. Off unless set; turn it on in `local.mjs` | `true` |
| `local` — used only with `npm run start:local <target>` (a bare `npm start <target> --local` runs on Claude: npm drops the flag): `baseUrl` of an Anthropic-compatible server and `model`; anything else in it (`gateModel`, `maxParallel`, …) goes over the target. Its model and budget (`maxBudgetUsd: null`) also win over the cockpit's `local.web.json`, and the page cannot change them in local mode. Set it in `local.mjs`. Known to work: lemonade with `Qwen3-Coder-30B-A3B-Instruct-GGUF`; it sends no token counts while streaming, so its sessions show `local, no token counts`. Ollama, llama.cpp or LiteLLM may count. A local run shows `local`, never a `≈ $` cost | `{ baseUrl: 'http://localhost:11434', model: 'qwen3-coder' }` |

Placeholders, and where each one works:

| Placeholder | Becomes | Works in |
|---|---|---|
| `{port}` | the run's own free port | `env` values, `setupWrite` |
| `{runDir}` | the target's run folder, `runs/<target>` | `env` values, `setupWrite` |
| `{heldOut}` | `heldOutDir` | `heldOutChecks` arguments |

They are not filled in anywhere else, not even in `setup` and `checks` arguments: pass a port to those through `env`.

`AGENTS.md`, `CLAUDE.md`, `.github/` and `.claude/` are protected on every target; a target can add to that list, never remove from it.

To add a repo, follow [*Getting started*](../README.md#getting-started). Missing `agent:*` labels are created on the first start, with their colours.

## Startup warnings
- `` warning: `spec/` is in targets/<name>.mjs but not on main — update the target file `` — the target file no longer matches the repo; a protection or test folder does nothing until you fix it.
- `` warning: setup runs with the full network: set `setupHosts` in targets/<name>.mjs to the hosts it needs (ADR 0008) `` — the target has `setup` but no `setupHosts`, so setup can reach any host until you list the ones it needs.
- `` warning: setup gets the token in setupTokenFile for <urls>: setup's code, which nobody has read, can read it and send it to the hosts it may reach (ADR 0012) `` - a private source has `via: 'token'`. Keep the token read-only, for those repositories only, and `setupHosts` short; a mirror needs no token.
