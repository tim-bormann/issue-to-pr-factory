# 12. Setup takes private sources by a named way

Date: 2026-12-14 - Status: accepted - Adds to [ADR 0005](0005-the-factorys-git-runs-confined.md) and [ADR 0008](0008-setup-reaches-only-listed-hosts.md)

## Context

Setup gets none of your credentials: it runs the branch's code before anyone has read it, so it must not hold a login it could use or send away (ADR 0001, ADR 0008). A target whose dependencies include a private git repository therefore cannot install them: the fetch asks for a username and fails with `could not read Username`. Making the repository public works, but that is the repository owner's decision, not a factory setting. There is more than one sound way to bring a private repository in, each with its own cost, so the way is chosen per source, not once for the factory.

## Decision

- A target lists the private repositories setup takes dependencies from in `privateSources`, each as `{ url, via }`. `via` names the way it is brought in. A source fails by its own way: no source falls back to another way.
- The list comes from the settings files only (`config.mjs`, `local.mjs`, the target file), never from the branch, and the cockpit page cannot change it. Which repositories setup may reach is trusted configuration, like `setupHosts`.
- The cockpit page may choose another way for a listed source, for the next run: `privateSourceWays`, a map from a source's URL to its way, saved in `local.web.json` like the page's other changes (ADR 0011). The settings refuse a URL that is not in the list and a way the source cannot take there (`token` without `setupTokenFile`). A reset gives back the files' way. Each run's log names the way setup takes each source, and marks a way the page chose.
- `via: 'mirror'`. The factory keeps a bare mirror of the source in `runs/<target>/sources/<name>.git`, where `<name>` is the URL's last part without `.git`. Before each setup the factory clones the mirror, or fetches into it, with your login and outside the sandbox, as it fetches `upstream.git` (ADR 0005). A fetch that fails stops setup and names the source. Setup reads the mirror read-only, and the factory sets git's `url.<mirror>.insteadOf` for the URL with and without `.git`, so setup's `git` (and tools that call it, such as uv and npm) fetches from the mirror. No credential enters the sandbox.
- `via: 'token'`. You make a read-only token for these repositories only (on GitHub a fine-grained token with contents read on the named repositories) and put it in the file `setupTokenFile` names, usually in `local.mjs`. Before each setup the factory reads the file and checks with `git ls-remote`, outside the sandbox and with your own credential helpers cleared, that the token reads each source. A missing or empty file, or a source the token cannot read, stops setup and names the source. Setup gets the token in `FACTORY_SETUP_TOKEN` and a git credential helper that answers with it for the source's URLs only: the URL's path counts (`useHttpPath`), and any helper set before is cleared for them. The source's host must be in `setupHosts`, or setup has the full network. The factory warns at every start that setup gets a token.
- The factory sets the git config in `GIT_CONFIG_COUNT`, `GIT_CONFIG_KEY_<n>` and `GIT_CONFIG_VALUE_<n>`, after the target's `env` and numbered after any entries the target sets there.
- Checks, agents and the factory's confined git never get the rewrite, the helper or the token.
- An unknown `via`, two sources whose mirrors would have the same name, a token source without an https URL, and a token source without `setupTokenFile` are refused when the settings load.

Considered and left for later: a short-lived GitHub App installation token minted per setup, the strongest scoping, but an App to register and keep.

## Consequences

A target with a private git dependency can run setup confined. With a mirror no credential enters the sandbox; the mirror holds the source's whole history in the run folder, which agents can read, and is as fresh as the last setup's fetch. With a token setup's code, which nobody has read, can read the token and send it to any host setup may reach, so make it read-only, for these repositories only, and short-lived, and keep `setupHosts` short. Setup installs the source's code into the worktree either way, so list only sources the target's agents may see. git's `insteadOf` and credential URLs match by path, so give each source its full repository URL. Do not give checks or agents the git config or the token, and do not take `privateSources` from the branch.
