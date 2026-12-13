---
name: factory-approve-issues
description: Use when the owner says "approve issues", "factory approve issues", "what can the factory build next", "label issues for the factory" or types /factory-approve-issues. Walks through every open issue of the factory's targets that nothing holds back, recommends implement, explore, sharpen first, leave or close for each, and acts only on approval.
---

# Factory approve issues

Walk the owner through the open issues the factory could build now. For each one, recommend what to do;
**nothing is edited, labelled or closed until the owner approves that exact action.** The
`agent:implement` label is the owner's approval of the work, so never label in bulk.

## Settings

Read `~/.claude/skills/factory-resolve-stops/config.json`, the settings file this skill shares with
`/factory-resolve-stops`:

- `owner`: the GitHub login whose repos the factory works on.
- `factoryDir`: the path to the issue-to-pr-factory checkout.
- `currentTargetOnly`: `true` works only on the target of the folder Claude was started in.
  Missing means `false`.

If the file is missing, say so, show `<factoryDir>/factory-resolve-stops/config.example.json` and stop.

## 1. Collect

```sh
node <factoryDir>/ready.mjs              # every target
node <factoryDir>/ready.mjs --current    # when currentTargetOnly is true; run it in the folder Claude started in
```

It prints JSON, one entry per target: `ready` (issues nothing holds back) and `skipped` (with a
`reason`: a factory label, waits for an open issue or blocked-by link, open sub-issues, an open
pull request). Every entry has `priority` (Urgent, High, Medium, Low) and `effort` (High, Medium, Low)
from GitHub's issue fields, each `null` when unset. `ready` comes sorted: priority Urgent first, then
no priority; within one priority Effort Low first, then no effort; then the lower number.
An entry with `error` could not be read: say so. `--current` outside a target exits 1
with "this folder is not a target": say so and stop.

Say how many are ready and skipped, per target. List the skipped in one line each with the reason.

## 2. Rate priority and effort

Before the walk-through, rate the ready issues that miss a `priority` or an `effort`. For each, read
the issue and the code it touches (as in step 3), then show **one table** for all of them, with a
one-line reason each:

```
| Issue | Priority | Effort | Why |
|---|---|---|---|
| job-search #87 · Clean up findings | Medium | (has High) | Nothing breaks without it; many files, but each change is small |
| job-search #91 · Undo loses the cursor | High | Low | Users lose work; one function in editor.mjs |

approve all / edit rows / skip?
```

- Rate only the missing values; show a value the issue already has as `(has <value>)`. Never overwrite
  a value the owner did not ask to change.
- The owner approves the whole table or edits rows; show it again after an edit and wait.
- Setting a field approves no work: it labels nothing. Labelling stays one issue at a time, in step 5.

Set each approved value. First write the JSON to a temporary file, one per issue:

```json
{"issue_field_values":[{"field_id":<id>,"value":"High"}]}
```

Then one call per issue. Run every `gh` command on its own, never in a pipe, a loop or behind `&&`:
in Claude Code's sandbox `gh` may have its login only as a plain command.

```sh
gh api -X POST repos/<repo>/issues/<n>/issue-field-values -H 'X-GitHub-Api-Version: 2026-03-10' --input <file>
```

Put both fields of one issue in the same `issue_field_values` list. `field_id` is the field's
`fullDatabaseId`; look it up once per repo:

```sh
gh api graphql -f owner=<owner> -f name=<name> -f query='query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) { issueFields(first: 20) { nodes { ... on IssueFieldSingleSelect { name fullDatabaseId } } } } }'
```

A repo without the fields (no `Priority` or `Effort` in that list): say once that they are missing,
skip this step for that repo, and go on as before.

Then run `ready.mjs` again (the same command as in step 1), so the issues just rated sort in by their
new values; the order from step 1 put them last. Show that new ready list with
`priority` and `effort` on each line, and walk it in that order.

## 3. Read one issue

```sh
gh issue view <n> -R <repo> --json title,body,labels,comments
```

Read the code it names or touches in the target's checkout (the issue's repo cloned at
`<factoryDir>/runs/<target>/repo`, or ask the owner where it is). Then pick one:

| Recommend | When |
|---|---|
| **implement** | Clear goal, small, and a test can show it works. |
| **explore** | The goal is clear, the way to do it is not. |
| **sharpen first** | Worth building, but missing what an agent needs: acceptance criteria, the files, `## Tests that change`, `## Protected files that change`. Draft the new body as in "Sharpen an issue" below. |
| **leave** | Too big, unclear in its goal, or not wanted now. Say why in one line. |
| **close** | Done already, such as a tracking issue whose sub-issues are all closed. Draft a one-line closing comment. |

## Sharpen an issue

1. **Read the code** the issue touches before you write a word, read-only: change no file, run
   nothing that writes.
2. **Draft the body** in the sections the factory's issues use, in this order:
   - `## Problem`: what is wrong or missing now, with the file it concerns.
   - `## What to build`: the change, and the files it touches.
   - `## Acceptance criteria`: a `- [ ]` list. Each item is a check a test can make: the behaviour
     the issue asks for, plus at most one failure case. Last item: the repo's checks pass.
   - `## Tests that change` and `## Protected files that change`: only when they apply; name each
     file and why.

   Keep the issue's own text where it still holds.
3. **Check the draft** against the original issue and the owner's comments before you show it. Go
   through every requirement the draft adds: it must come from the issue, its comments or the code.
   If it does not, remove it, or turn it into a question for the owner under the draft. No new
   scope, limits or edge cases the owner did not ask for.

## 4. Show it

Group by target, then go down the ready list in its order (priority, then effort). One issue at a time:

```
job-search #87 · Duplication and dead code: clean up findings · Medium priority, High effort
Recommend: sharpen first — no list of which findings, no test to show it's done
Draft: <the exact text added to the issue>
Then: gh api -X PATCH repos/<repo>/issues/87 -F body=@<file>
      gh api repos/<repo>/issues/87/labels -f 'labels[]=agent:implement'

approve / implement as is / explore / edit / skip?
```

## 5. Act, only on approval of that item

Edit issues with `gh api`, never `gh … edit`: on older `gh` it queries
classic project cards, which GitHub now rejects.

- **implement / explore:** `gh api repos/<repo>/issues/<n>/labels -f 'labels[]=agent:implement'` (or `agent:explore`).
- **sharpen first:** edit the issue first (`gh api -X PATCH repos/<repo>/issues/<n> -F body=@<file>` with the whole new body), then add the label.
  Never the other way round: the factory may start between the two, on the old text.
- **close:** `gh issue close <n> -R <repo> --comment <text>`.
- **"edit":** take the owner's changes, show the result again, wait. **"skip"** and **leave:** touch nothing.

## 6. End

One line each: labelled, sharpened and labelled, closed, left, skipped, with links. Then the fields set, if any.

## Mistakes to avoid

- Acting on "looks fine" for a *different* issue: approval covers only the issue just shown.
- Labelling before the edit is in place.
- Labelling an issue `ready.mjs` skipped: the factory would only wait or stop on it. Say what holds it back instead.
- A comment or edit that starts with 🏭: the factory skips its own comments.
- A sharpened draft that adds scope the issue, its comments and the code do not support.
- Overwriting a priority or effort the issue already has, or taking a set field as approval to label.
