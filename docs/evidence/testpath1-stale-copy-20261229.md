# TESTPATH1: bare relative `bun test` path replays a stale copy

Recorded 2026-12-30 against the TESTPATH1 acceptance lint. Every claim below has a
checked-in replay command.

## Replay commands

```sh
bun test ./tests/cli/testpath1-stale-copy.test.ts
sh tests/cli/commit-preflight.test.sh
```

## Stale-copy fixture and observed results

The first command builds an owned temp root containing
`parent/tests/cli/land-verdict.test.ts` (one passing test) and runs from that temp root:

1. `bun test tests/cli/land-verdict.test.ts` -> rc 0, `1 pass` from the stale nested copy.
2. `bun test ./tests/cli/land-verdict.test.ts` before creating the current path -> rc 1,
   `Test filter "./tests/cli/land-verdict.test.ts" had no matches`.
3. After creating `tests/cli/land-verdict.test.ts`, `bun test ./tests/cli/land-verdict.test.ts`
   -> rc 0, `1 pass` from the current file.

The acceptance lint is the fix: `bun test tests/cli/x.test.ts` is refused with
`bare-test-path`, naming `tests/cli/x.test.ts` and the `./tests/cli/x.test.ts` or absolute
shape; the `./` and absolute shapes remain accepted.

## Acceptance-lint readback through commit-preflight

`sh tests/cli/commit-preflight.test.sh` stages concrete bead JSONL fixtures in its fixture
repo and invokes the literal message+files form:

```sh
sh scripts/commit-preflight.sh --message acceptance-message --files bead-fixture-bad.jsonl
sh scripts/commit-preflight.sh --message acceptance-message --files bead-fixture-good.jsonl
```

- The bad fixture (`bun test tests/cli/x.test.ts`) exits 1 with
  `staged-acceptance: REFUSED bead-fixture-bad.jsonl:fixture-bad box 1 ... runs bun test on a bare relative path (tests/cli/x.test.ts), ... write ./tests/cli/x.test.ts or an absolute path`
  and `REFUSED acceptance (exit 1)`.
- The good fixture (`bun test ./tests/cli/x.test.ts`) exits 0 with
  `staged-acceptance: PASS 1 changed bead acceptance row(s)`.

The exact command was also run on this checkout's rework with a valid message file:
`commit-preflight: 31 checks, 0 refused/unjudged, 13.68s; no fresh gate or tests run`,
rc 0, `verification-level PASS level=test`.
