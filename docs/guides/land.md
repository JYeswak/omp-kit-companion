---
status: current
---

# Land a change

A change lands through one owned checkout, a non-author review, a shared-main
commit and a non-author verifier. This guide is the walked path; `bun test
tests/cli/guides.test.ts` re-parses every fenced `sh` step and rejects an
`omp-kit` step whose verb is missing from `omp-kit --help`.

## 1. Isolate the work

Create an ovnfs checkout from the published commit. Never edit the shared
checkout while another seat may be working.

```sh
ovnfs new --name feature-x --rev origin/main
cd feature-x
```

## 2. Commit inside the checkout

Exactly one commit on the parent, a subject that ends `[test]`, and a bead id in
the message.

```sh
git status --short
git add docs/guides/land.md
git commit -m "docs: walkthrough guides [test]" -m "Bead: ompkit-abc"
```

## 3. Land with review

`land --review auto` runs the bead acceptance, takes one independent review,
reserves the paths and publishes them.

```sh
omp-kit land --checkout feature-x --bead ompkit-abc --review auto \
  --message "docs: walkthrough guides [test]" --apply --yes
```

Without `--review`, pass the exact paths or a patch. Publication is refused
until `--apply --yes` names the effect you want.

## 4. Prove the push

```sh
omp-kit push-check --commit HEAD
omp-kit full-suite verdict get HEAD
```

`push-check` runs the repository's committed `.omp/push-check` against that
commit; `full-suite verdict get` reads the stored suite verdict for the tree.
A commit that is not on `origin/main` has no verdict there yet.

## 5. Close with a non-author verifier

```sh
omp-kit verify ompkit-abc --export HEAD
omp-kit audit --json
```

`verify` replays every acceptance box at the exact exported commit and closes
only when each box meets its named outcome. `audit` lists the receipts it
recorded.

## Next

- [Cut a release](release.md) — carry a landed commit into a published archive.
- [Plan a change](plan.md) — write and convert the plan this work came from.
