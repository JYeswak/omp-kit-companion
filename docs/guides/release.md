---
status: current
---

# Cut a release

This is the maintainer route. It assumes a green `origin/main`, the signing Mac,
an owned `TMPDIR`, and the credentials in `docs/release-signing.md`.
`bun test tests/cli/guides.test.ts` re-parses every fenced `sh` step and rejects
an `omp-kit` step whose verb is missing from `omp-kit --help`.

## 1. Confirm the source is green

A cut tags an already-green commit: a successful CI run and a main-role
full-suite verdict on the exact tree are both required.

```sh
git fetch origin
omp-kit full-suite verdict get origin/main --repo .
omp-kit ci status
```

## 2. Read the route

```sh
bash scripts/release-local.sh --help
```

The script cuts from the version already on `origin/main`; it never starts
qualification itself.

## 3. Rehearse

`--dry-run` never creates a commit, tag or GitHub write. It still builds and
signs, so give it an owned scratch directory.

```sh
export TMPDIR="$HOME/.local/state/omp-kit/release-scratch"
mkdir -p "$TMPDIR"
bash scripts/release-local.sh --dry-run
```

## 4. Cut

```sh
bash scripts/release-local.sh --next
```

`--next` derives the next patch. The script tags, drafts, attests, verifies the
public bytes and installs the release; it reports the next-version advance
separately.

## 5. Inspect the installed state

```sh
omp-kit doctor --scope release --json
omp-kit audit --json
```

`doctor --scope release` reads the release, activation and pending-update
receipts without repairing them. For an eligible pending `READY` receipt:

```sh
omp-kit update --reconcile RECEIPT_ID --yes
```

Reconciliation records that the active link and recorded postimages match; it
never relabels a failed postcheck as healthy.

## Next

- [Land a change](land.md) — fix forward on main and ride the next cut.
- [Install omp-kit](install.md) — the consumer side of this release.
