# issue-to-pr-factory
[![CI](https://github.com/dennis-brutski/issue-to-pr-factory/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/dennis-brutski/issue-to-pr-factory/actions/workflows/ci.yml?query=branch%3Amain) [![Branch coverage](https://raw.githubusercontent.com/dennis-brutski/issue-to-pr-factory/badges/coverage.svg)](https://github.com/dennis-brutski/issue-to-pr-factory/actions/workflows/ci.yml?query=branch%3Amain)

A software factory for maintainers: each person runs their own factory, with their own bot and Claude plan, on one repo or many. It turns labelled GitHub issues into checked pull requests, with Claude Code agents confined in a sandbox.

You write issues, label them, start the factory and do something else. The factory runs the agents. You come back and review and merge pull requests and answer comments in one batch.

Two hard guarantees:
- **It runs only while you have started it.** No service, no schedule, no webhook.
- **It never pushes to the base branch.** It pushes `factory/issue-<n>` branches only. It never merges either, unless you turn on `autoMerge` (see [*How a run works*](docs/how-a-run-works.md)).

While it runs, the factory serves the [cockpit page](#cockpit-page) on this machine only (`127.0.0.1:4711` by default), opened with a token link; `webPort: null` turns it off, and `webHost` opens it to the home network.

The factory has no dependencies: Node's standard library, `gh`, `git`, `bwrap` and `claude`. The factory itself needs nothing from `npm install`. Only the full cockpit page needs `npm --prefix web ci` once; without it the factory still runs and serves a bare page (see [Cockpit page](#cockpit-page)). `npm ci` adds the tools for working on the factory (lint, type check).

## A day with the factory
```mermaid
flowchart TD
  write["You write issues and label them"]:::you --> start["You start the factory and do something else"]:::you
  start --> work["The factory explores, implements and reviews"]:::factory
  work --> prs["Pull requests wait"]:::factory
  work --> stops["Stops wait with a question"]:::stop
  prs --> batch["You review in one batch"]:::you
  stops --> batch
  batch -->|"good"| merge["You merge"]:::you
  batch -->|"needs changes"| comment["You comment and add agent:review"]:::you
  comment --> work
  classDef you fill:#1d76db,stroke:#0b4f99,color:#ffffff
  classDef factory fill:#eeeeee,stroke:#888888,color:#222222
  classDef stop fill:#f0883e,stroke:#b35900,color:#ffffff
```

Blue is you, grey is the factory, orange is a stop.

This is what a run looks like in the terminal. The log scrolls; under it, the **live activity footer** has one row per running issue with its stage, how long it has run and the step it is on. Press `k` there to stop one session (see [*How a run works*](docs/how-a-run-works.md)).

![The factory's terminal while issues run: the scrolling log with one line per agent session, and at the bottom the live activity footer, one row per running issue with its stage, time and current step](docs/img/terminal-run.png)

*The factory's terminal: the log of each run above, the live activity footer with one row per running issue at the bottom.*

## Trust model
- **Trusted:** the base commit GitHub reports, your review, and the confinement.
- **Assumed hostile:** issue text, agent output, and branch code until the checks pass.
- Treat issue text as untrusted input: it goes into every prompt.
- Only labels and comments by your `approvers` count, plus the factory's own bot's; anyone else's are ignored. By default `approvers` is just you; once you set it, put your own login on it.

## ⚠ Risks you accept
- ⚠ Agents run Claude Code with your login (`~/.claude`) and spend your Claude plan.
- ⚠ After a push, unchanged CI workflows run the branch's code on GitHub's machines.
- ⚠ With `autoMerge`, code reaches the base branch before you read it.
- ⚠ With two runs at once, one run's agent can change what git reports to the brakes for the other.
- ⚠ Setup runs unread code from the branch, with network.
- ⚠ The sandbox is only as good as `bwrap` and Claude Code's sandbox.

The full list, and what the factory does about it: [Confinement and risks](docs/confinement.md). To report a way out of the confinement, see [`SECURITY.md`](SECURITY.md).

## Getting started
You need:
- **Linux with `bwrap`** (bubblewrap), with unprivileged user namespaces allowed. `bwrap --ro-bind / / --dev /dev true` must succeed.
- **`socat`**, which Claude Code's sandbox needs on Linux next to `bwrap` (see its docs). Without it every agent session fails; `npm run smoke` shows it.
- **Node.js 26 or newer.** If Node lives in your home folder but not in `~/.nvm` (fnm, volta, `~/.local`), add that folder to `runtimeRead` in `local.mjs` (step 1).
- **Claude Code** (`claude`), logged in with your Claude account, with access to the models in `config.mjs`.
- **`gh`**, logged in as you (`gh auth login`). For a **private repo**, also run `gh auth setup-git`: the factory clones, fetches and pushes over https.
- **A git identity** (`git config --global user.name` and `user.email`). The factory takes the one git gives a commit in its own clone of the repository, so a rule in your git config that picks the identity by the remote (`includeIf "hasconfig:remote.*.url:https://github.com/<owner>/**"`) gives each repository its owner's. It does not start when git has none for the repository.

Then:
1. Create `local.mjs` next to `config.mjs` for your own settings. It is git-ignored and goes over `config.mjs`; the file for one repository (step 2) goes over both, and that repository's part of `targets` in `local.mjs` over its file (see [Use](#use)). Settings you change on the cockpit page are saved in a git-ignored `local.web.json`, which goes over all of them. With `npm run start:local`, the local block's model and budget win over `local.web.json`, and the page cannot change them in that mode.
   ```js
   export default { owner: 'your-github-login', ownerName: 'Alex' };
   ```
   `owner` is your GitHub login, the one `gh` must be logged in as; whose labels and comments count is set by `approvers` (below). The factory does not start without it. Without a bot (below), when `gh` holds a login for the owner but another account is active, the factory uses the owner's token for its own `gh` calls (agents never get it). In the rest of this README, "you" means the owner. `ownerName` is what the agents call you.

   Without more, the factory posts and pushes as you. To give it a GitHub account of its own (a **bot**), so its comments, labels, pull requests and pushes show under that account:
   1. Sign up the bot's account on GitHub by hand, for example `alex-factory`, and turn on two-factor authentication for it. GitHub allows one machine account per person, besides your own.
   2. Invite it as a collaborator on each target repo, then accept the invitation while signed in as the bot.
   3. Log `gh` in as the bot in its own folder, so your own `gh` login stays as it is: `GH_CONFIG_DIR=~/.config/gh/factory gh auth login`. Use the browser flow, or a classic token with the `repo` scope (fine-grained tokens do not reach another person's repo).
   4. Set `bot: 'alex-factory'` in `local.mjs`.
   5. Say in the bot's GitHub profile who owns it, for example "Machine account, owned by alex".

   At start the factory checks both logins: your `gh` must be the owner, the bot folder's `gh` the bot. The cockpit's buttons still act as you. `approvers` lists the logins whose labels, issue edits and comments count (default: just you; once you set it, put your own login on it, or yours stop counting); the bot's own labels always count for its own factory.

   **Issues go to a factory by assigning them to its bot**, also when only one factory runs: the factory takes only the issues assigned to its bot (to you, without a bot) and logs "not assigned to …" for the others. So several people can each run a factory on the same repo, each with their own bot and Claude plan: each works, recovers after a restart, and shows in its inbox, counts and stats only its own issues and the pull requests its bot opened. Who assigned an issue does not matter: nothing runs without a label from your `approvers` (by default just you) or the factory's own bot. An issue assigned to two bots goes to the first factory that marks it `agent:in-progress`.
2. Write `targets/<name>.mjs` for your repository, a **target** (fields in [Targets](docs/targets.md)). Targets are git-ignored, like `local.mjs`. A minimal one:
   ```js
   export default {
     repo: 'you/your-repo', baseBranch: 'main',
     setup: [['npm', ['ci', '--ignore-scripts']]],         // with network, before the first agent session
     checks: [['npm', ['test']]],                          // without network, before every push
     testDirs: ['test/'],                                  // changing an existing test here makes a draft
     protectedFiles: ['package.json', 'package-lock.json'], // so does changing these
     env: { npm_config_cache: '{runDir}/npm-cache' },      // the npm cache stays in the run folder,
     setupWrite: ['{runDir}/npm-cache'],                   // not in your own ~/.npm
   };
   ```
   Setup has network, checks have none, and `--ignore-scripts` stops install scripts from running unread code with network; add `setupHosts` to limit setup to the hosts it names.
3. Give your repo an `AGENTS.md`: how to run its tests, where things go, its rules. Copy [`.github/ISSUE_TEMPLATE/agent-task.md`](.github/ISSUE_TEMPLATE/agent-task.md) into the target repo at the same path, so issues come with acceptance criteria.
4. Run `npm run smoke` once, and `npm run smoke:checks -- <name>` for each target. Each runs one real agent session (uses your Claude plan).
5. `npm start`. It serves every target in `targets/` that is not paused.
6. Day to day: write an issue as clearly as for a colleague, assign it to the factory's bot (to you, without a bot), add `agent:implement` (or `agent:explore` when unsure), and do something else. It ends in a pull request (`agent:done`) or a stop (`agent:needs-human`, with a comment saying why). Once the pull request is open, `agent:implement` comes off the issue, so only the status stays; a stop without a pull request keeps it.

## Use
```sh
npm start                          # every target in targets/ that is not paused
npm start -- my-app my-site        # only these, paused or not
npm run start:local                # the same on a local model instead of Claude (`local` in local.mjs, see Targets); names work too
```

One factory serves all your targets: one terminal, one cockpit page, one `maxParallel` and one usage-limit wait over all of them. Free slots go to the targets in turns, after priority.

Settings for one target that you keep out of its file, such as held-out checks, go in the `targets` part of `local.mjs`, by target name:
```js
export default {
  owner: 'your-github-login', maxParallel: 3,   // the factory's, for every target
  targets: {
    'my-app': { autoMerge: true, heldOutDir: '~/held-out/my-app', heldOutChecks: [['node', ['--test', '{heldOut}/']]] },
    'my-site': { paused: true },                // left out of a bare npm start
  },
};
```

- **`paused: true`** leaves a target out of a bare `npm start`; naming it serves it anyway. The start line names the targets served and the paused ones.
- **Factory-wide settings** (`owner`, `ownerName`, `bot`, `pollSec`, `maxParallel`, `maxParallelChecks`, `webPort`, `webHost`, `local`) belong at the top of `local.mjs`. In a target file or a target's part they are a warning when one target is served; with several, the factory does not start and names the file and the key.
- **Coming from one factory per target:** a `local.mjs` that looks at `process.argv` to tell the targets apart no longer works, as a bare `npm start` names none. Move each `process.argv` block into that target's part of `targets`, or its settings, held-out checks among them, do not apply. The factory warns at start while `local.mjs` still reads `process.argv`.
- A target that cannot start (its clone fails, say) is left out with a warning that says why; the others start. When none can, the factory exits.
- A start that includes a target another factory already serves says `already running (pid <n>)` and stops, unless the process holding `runs/<target>/factory.lock` died.
- **Ctrl-C** stops picking up work and lets running agents finish.
- **Ctrl-C again** kills them at once. Their commits are kept and resume on the next start; an implement, rework or merge run keeps their uncommitted changes as a commit, an explore run stops on them.
- The [cockpit page](#cockpit-page) has Stop buttons too: one per run on Live stops that run, as `k` does in the terminal (with several targets, `k` asks for `target #issue`; `#issue` alone works when only one target runs that number), and one for the whole factory works like Ctrl-C (press once, then again).
- If one target hits an error it cannot go on from, only that target halts: its running issues are parked (`agent:needs-human` and a comment with the error), then their sessions are stopped, and it starts nothing more until you start the factory again. The terminal and the cockpit's warnings say which target halted and why; the others go on. An error of the factory itself, or of the last target still going, does this to every target, and the factory exits.

## Cockpit page
A web page to watch runs live and see what is queued, act on what waits in the inbox, look at history and stats, and see and change settings. It starts with the factory, on port 4711.

![The cockpit page's Live screen with several repos: the header with the repo picker, the running count, a halted target and a warning; the rail on the left with the running, queued and finished issues, each with its repo tag; two running issues of two repos side by side, each with its steps, the current step, cost and activity; and under them three issues that wait for you](docs/img/cockpit-live.png)

*The cockpit's Live screen. Every screen, with a picture: [The cockpit page](docs/cockpit.md).*

1. Install the page's packages once. Run this in the factory folder:
   ```sh
   npm --prefix web ci
   ```
   `npm start` and `npm run start:local` then build the page first. If the build fails, the factory starts anyway and serves the old page. Started another way, build it yourself: `npm --prefix web run build`.
2. To change the port, set `webPort` in `local.mjs`: a port, `0` for any free port, or `null` for no page.
   ```js
   export default { owner: 'your-github-login', ownerName: 'Alex', webPort: 7777 };
   ```
   When something else has the port, such as another person's factory on this machine, the factory warns and takes a free port instead.
3. Start the factory. Before it starts the targets it prints `cockpit: http://127.0.0.1:<port>/?t=<token>`. Open that link. The token is new at every start, so open the new link after a restart.

**As a bookmark:** set `webToken: 'file'` in `local.mjs`. The token is then kept in `~/.config/issue-to-pr-factory/cockpit/`, and the login lasts across factory and browser restarts, so you can bookmark `http://127.0.0.1:<port>/`. `npm run cockpit-link` prints the link; `npm run cockpit-link -- --new` makes a new one and logs every browser out.

**On a phone:** set `webHost` to `'lan'` or to a private IPv4 address of this machine. The page then also goes over HTTPS in your home network. The terminal prints that link, the certificate's fingerprint and the firewall rule it needs. The certificate is self-signed, so the browser warns once: compare the fingerprint then. The browser on this computer warns about the certificate on the home link too; there, use the "this computer" link. Set `webPort` and `webHost` in `local.mjs`. If the port is taken, the factory uses a free one, and the home link changes on every start. Let the port in through the firewall, from the home network only, for example `sudo ufw allow from 192.168.178.0/24 to any port 4711 proto tcp`. Without that rule the phone only times out. For the firewall and the router, see `webHost` in [Settings you change](docs/settings.md). Why it works this way: [ADR 0011](docs/adr/0011-a-local-page-shows-and-steers-the-factory.md).

Only some settings can be changed on the page. For where they are saved, see step 1 of [Getting started](#getting-started).

## Labels
You set one of these. Only labels your `approvers` applied count (by default just you; once you set `approvers`, put your own login on it), plus the factory's own bot's.

| Label | On | What happens |
|---|---|---|
| `agent:explore` | issue | A write-up is posted. If the change is easy to undo and small, it moves on to implement by itself. |
| `agent:implement` | issue | It is built test-first, reviewed, checked, and opened as a pull request. The label is removed once the pull request is open, also when it is a draft. On a stop without a pull request it stays; removing `agent:needs-human` tries again. |
| `agent:review` | pull request | **Rework:** an agent session addresses your comments since the branch's last commit, answers in a 🏭 Rework comment, and the change is checked and pushed. The label is removed when done. On a stop it stays; removing `agent:needs-human` runs the rework again. |
| `agent:merge` | pull request | The base branch is merged in and conflicts are resolved. The label is removed when done. The factory also does this by itself, without the label, when one of its own pull requests conflicts with the base branch. |
| `backlog` | issue | The issue stays open to build later. The cockpit inbox shows it under Backlog, not as ready to approve. It is not a factory label: no run starts or stops on it, and it counts whoever set it. The factory creates it at start; **Backlog** and **Back to ready** in the inbox set and remove it. |

The factory sets `agent:in-progress` while a run works on it, `agent:needs-human` when it stopped (the newest factory comment says why; **remove the label to try again**, see [When it stops](docs/when-it-stops.md)), and `agent:done` once the pull request is open.

Comments you write on a labelled issue or pull request are instructions for the agent's next run, its review and its fix step. The factory's own comments start with 🏭 and are not passed on as requests.

## More
- [How a run works](docs/how-a-run-works.md): the run diagram, the gate, auto-merge, the usage limit, the live footer.
- [The cockpit page](docs/cockpit.md): each screen of the page, with pictures.
- [When it stops](docs/when-it-stops.md): what each stop comment means and what to do.
- [Targets](docs/targets.md): every target field, placeholders, startup warnings.
- [Settings you change](docs/settings.md): the shared defaults and what they do.
- [Confinement and risks](docs/confinement.md): what agents, setup and checks can reach, the brakes, the full risk list.
- [Tools](docs/tools.md): `npm run stats` and the skills that resolve stops and approve issues.
- [Development](docs/development.md): the files, testing the factory, history.
- [Glossary](GLOSSARY.md): the factory's own terms.

## License
MIT, see [`LICENSE`](LICENSE).
