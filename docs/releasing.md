# Releasing

## Versions

Releases are git tags (`v0.1.0`, `v0.2.0`, …) with GitHub release notes. Versions follow [semantic versioning](https://semver.org/), still 0.x:

- A minor bump (0.2 → 0.3) may need users to change something.
- A patch bump (0.2.0 → 0.2.1) never does.

"Something" means anything a user's setup depends on: fields in `local.mjs` and target files, labels, command-line options, what agents may do.

## How to release

Every change goes through a pull request, releases too. The owner does this, with `<version>` as the new number, like `0.4.0`:

1. From a clean, up-to-date `main`, create a branch: `git switch -c release-<version>`.
2. Bump the version, without committing or tagging:

   ```sh
   npm version minor --no-git-tag-version     # or patch
   ```

   This changes `package.json` and `package-lock.json`. It may rewrap lines in `package.json` (such as `engines`); that is fine.
3. If the cockpit page changed since the last release, make its pictures again, so the README and `docs/cockpit.md` show the page as it is. `<last>` is the last release's version:

   ```sh
   git diff --stat v<last>..main -- web/src     # any output: the page changed
   npm --prefix web run docshots                # writes docs/img/cockpit-*.png
   ```

   The new pictures go into the release commit.
4. Run `npm test`, `npm run lint` and `npm run typecheck`. Commit as "Release <version>", push the branch and open a pull request.
5. After CI passes, squash-merge it.
6. Update `main`, then tag the merge commit and push the tag:

   ```sh
   git switch main
   git pull --ff-only
   git tag -a v<version> -m "Release <version>"     # on the merge commit
   git push origin v<version>
   ```

   The tag goes on the merge commit, not on the branch: a squash merge leaves the branch's commits out of `main`.
7. Create the GitHub release. `<notes>` is a file with any change users must act on; it goes at the top of the notes:

   ```sh
   gh release create v<version> --title v<version> --notes-file <notes> --generate-notes
   ```

Then rewrite the generated notes by hand, in the shape of the earlier releases:

- `## Before you upgrade`: each change users must act on, with what to do, as a bullet that starts with a bold lead.
- `## What's new`: merged pull requests grouped by topic, one bullet per group, each ending with its numbers, like `(#284, #285)`. The factory's own development (tests, refactors, Dependabot) goes into one last bullet. Leave out the release pull request itself.
- No "by @login", no "New Contributors" and no "Full Changelog" link.

## Which release built a pull request

Pull requests name the release that built them: the output of `git describe --tags --always --dirty` in the factory checkout. On a tag that is `v0.2.0`; after it, `v0.2.0-3-g268a2d9`; with local changes, a `-dirty` suffix. The start line shows the same version.
