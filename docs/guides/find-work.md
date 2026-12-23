---
status: current
---

# Find your next piece of work

By the end you have asked `next` for a recommendation and seen the JSON
action it printed.

`next` recommends one next loop action for the repository you are in,
without changing anything. It does not modify tracked repository files or
claim work; it may write dry-run cache files under the kit scratch/temp
directory.

## 1. Confirm the command exists

Check the command description and flags first:

```sh
omp-kit next --help
omp-kit capabilities --command next --json
```

Success looks like help text from `next` and JSON from `capabilities` that
lists `next`. `capabilities --command next` reports whether `next` is
presently runnable on this build.

## 2. Ask for the next action

From a repository that has a plan or kit config, ask as a worker:

```sh
omp-kit next --role worker --repo . --json
```

Success looks like the command exiting 0 and printing a JSON action
describing the recommended next step.

## 3. Prove tracked files are untouched

Run it twice in a row and confirm the repository's tracked files are untouched:

```sh
omp-kit next --role worker --repo . --json
git status --short
```

Success looks like a JSON action from `next` and no output from
`git status --short`. If `git status` shows no new changes from the run,
the tracked repository files are untouched. This does not prove no writes
anywhere: `next` may write dry-run cache files under the kit scratch/temp
directory.

## Next

- [Plan a change](plan.md) — score a plan and convert it to beads.
- [Land a change](land.md) — isolate, land, and close with a verifier.
- [Install omp-kit](install.md) — prerequisites and the first safe check.
