---
status: current
---

# Land a change

By the end you have one reviewed change published, with proof that it
landed. `omp-kit land` needs a GitHub remote, an existing bead ID, and a
pull request whose tests passed. This guide gives two paths.

## Path A: GitHub project with tests

Nobody outside our team has tested this path yet. The steps are plain, but
treat the path as unproven by outside readers.

### 1. Branch and commit with plain git

Create a feature branch and edit a file you actually have, such as
`README.md` (or `src/index.ts` if the project has one). The commit subject
ends `[test]` and the body carries a `Bead:` trailer with the bead ID:

```sh
git switch -c feature-x
git add README.md
git commit -m "docs: update README [test]" -m "Bead: example-1"
```

Success looks like `git commit` reporting the new commit hash, with
`[test]` in the subject and `Bead: example-1` in the body.

### 2. Open the pull request

```sh
omp-kit pr open --bead example-1
```

Success looks like `pr open` reporting the pull request it opened or
updated. This pushes the exact `HEAD` commit. Wait for the PR checks to go
green before landing.

### 3. Land the reviewed commit

```sh
omp-kit land --exact-parent "$(git rev-parse HEAD)" \
  --apply --yes
```

Success looks like `land` reporting the commit published to shared main.
`--exact-parent` publishes the reviewed commit whose sole parent is fresh
`origin/main`.

## Path B: Anything else

No GitHub, or no tests on GitHub? Use this path. You need a second agent.

The prerequisite is an existing tracker bead with acceptance boxes:
`verify` replays a bead's acceptance at an exact exported commit, and
without a bead there is nothing to replay, so it cannot prove the change.

### 1. Author claims the bead and commits everything

The author claims the bead and commits **all** files the acceptance boxes
reference — `script.sh`, `broken.sh`, and `oracle.txt`, not just
`README.md`:

```sh
git switch -c feature-x
git add script.sh broken.sh oracle.txt
git commit -m "feat: greet script [test]" -m "Bead: example-1"
```

Success looks like `git commit` reporting the new commit hash, with all
three files in it.

### 2. Second agent approves the exact commit

The same second agent may be both the approver and the verifier; the
author/assignee cannot approve their own bead, and a non-author approval
is required before any close. The second agent approves the exact commit,
on the branch, before any push:

```sh
omp-kit review approve example-1 \
  --export "$(git rev-parse HEAD)" --project . \
  --actor fresh-reviewer --json
```

Success looks like an approval record for that exact commit. If it is
refused with `GATE_APPROVAL_REQUIRED`, rerun with exactly the classes the
refusal names.

### 3. Push the same commit, fast-forward only

Push that same commit to `main` as a fast-forward. Do not merge: a merge
commit is a different commit from the approved one, so `verify` would
refuse it as `APPROVAL_BINDS_OTHER_DIFF`. A branch-only push is also
refused as `NOT_PUBLISHED` — the export must be reachable from
`origin/main`:

```sh
git switch main
git merge --ff-only feature-x
git push origin main
```

Success looks like `git push` reporting `main` updated with the same
commit hash that was approved.

### 4. Prove it with verify

`verify` needs a seat identity. Pass `--actor fresh-verifier` (or set
`AGENT_NAME`); without either it refuses with
`NO_SEAT_IDENTITY: no --actor and no AGENT_NAME`:

```sh
omp-kit verify example-1 \
  --export "$(git rev-parse HEAD)" \
  --actor fresh-verifier --project .
```

Success looks like `verify` replaying every acceptance box and reporting
each one met, then closing the bead. It closes only when each box meets
its named outcome and the approval above binds that export. If no second
agent is available, `verify` can replay the boxes and report status, but
its close is refused without approval — it does not close the bead.

Cutting a kit release is a maintainer job, not part of this path; see
[Cut a release](release.md).

## If a land was half-finished or killed

Recover with plain git only. Inspect first:

```sh
git status
git log --oneline -5
```

Success looks like `git status` showing a clean tree or one named operation
in progress, and `git log` showing the last good commits.

Abort any operation that is still in progress, and only the one that is:

```sh
git merge --abort
git rebase --abort
git cherry-pick --abort
```

Then return to a good state: switch to the last good branch and inspect the
diff before touching anything. Do not use a destructive reset to clean up.
If the commit is good and only the push did not happen, push the branch; if
the land did not publish, re-run it from a clean branch state only after the
checks above show a good state.

## Optional: ovnfs checkouts

Plain git is the default and does not need `ovnfs`. If `ovnfs` is installed,
an isolated checkout is available instead:

```sh
ovnfs new --name feature-x --rev origin/main
```

Success looks like `ovnfs new` printing the checkout path. On Linux,
`ovnfs` needs `fuse3` and an accessible `/dev/fuse`; containers need the
device mounted. Without those, use plain git branches.

## Next

- [Plan a change](plan.md) — write and convert the plan this work came from.
- [Install omp-kit](install.md) — prerequisites and the first safe check.
