# 12. Setup takes private sources by a named way

Date: 2026-12-14 - Status: accepted - Adds to [ADR 0005](0005-the-factorys-git-runs-confined.md) and [ADR 0008](0008-setup-reaches-only-listed-hosts.md)

## Context

Setup gets no credentials: it runs the branch's code before anyone has read it, so it must not hold a login it could use or send away (ADR 0001, ADR 0008). A target whose dependencies include a private git repository therefore cannot install them: the fetch asks for a username and fails with `could not read Username`. Making the repository public works, but that is the repository owner's decision, not a factory setting. There is more than one sound way to bring a private repository in, and each fits a different situation, so the way is chosen per source, not once for the factory.

## Decision

- A target lists the private repositories setup takes dependencies from in `privateSources`, each as `{ url, via }`. `via` names the way it is brought in. Each source fails on its own way's terms: no source falls back to another way.
- The list comes from the settings files only (`config.mjs`, `local.mjs`, the target file), never from the branch, and the cockpit page cannot change it. Which repositories your login fetches is trusted configuration, like `setupHosts`.
- `via: 'mirror'`, the first way. The factory keeps a bare mirror of the source in `runs/<target>/sources/<name>.git`, where `<name>` is the URL's last part without `.git`. Before each setup the factory clones the mirror, or fetches into it, with your login and outside the sandbox, as it fetches `upstream.git` (ADR 0005). A fetch that fails stops setup and names the source. Setup reads the mirror read-only. The factory sets git's `url.<mirror>.insteadOf` for the URL with and without `.git` in `GIT_CONFIG_COUNT`, `GIT_CONFIG_KEY_<n>` and `GIT_CONFIG_VALUE_<n>`, after the target's `env` and numbered after any entries the target sets there, so setup's `git` (and tools that call it, such as uv and npm) fetches from the mirror. No credential enters the sandbox.
- Two sources whose mirrors would have the same name are refused when the settings load, as is an unknown `via`.
- Checks, agents and the factory's confined git never get the rewrite.

Considered and left for later: a read-only token handed to setup (a credential inside the sandbox, so a separate way with its own warning), and a short-lived GitHub App token per setup (the strongest scoping, but an App to register).

## Consequences

A target with a private git dependency can run setup confined, with `setupHosts` and without a credential. The mirror holds the source's whole history in the run folder, which agents can read; setup installs the same code into the worktree in any case, so list only sources the target's agents may see. A mirror is as fresh as the last setup's fetch. git's `insteadOf` matches by prefix, so a source URL that is a prefix of another repository's URL also rewrites that one; give each source its full repository URL. Do not give checks or agents the rewrite, and do not take `privateSources` from the branch.
