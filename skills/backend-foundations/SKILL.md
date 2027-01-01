---
name: backend-foundations
description: Use when building, changing or reviewing any back-end service — APIs, workers, jobs, storage, deploys — to decide all 24 foundations first, build from the defaults, and verify before ship.
---

# Back-end foundations

Decide first, then build. Every service must answer the same 24
questions (B0–B23 in `references/foundations.md`) before it ships.

Run the `omp-kit` commands from the project. Only the repository tree named
in the decisions file and the optional service URL are project-specific;
the Kit loads its own foundation reference.

## The workflow, in order

1. **Decide all foundations first.** Run
   `omp-kit backend init [--out backend.foundations.json] [--repo-dir .] [--service-url URL]`
   in the project. It writes `backend.foundations.json`: every foundation
   listed as `"default"` or `"override: <value>"`, each with either a
   `verifier` command (`verifiers/<ID>.mjs`, which you implement) or a
   `judge` note where only human judgment counts (budget owner, threat-model
   and incident reviews). Fill in every override before building. The file
   also names `repoDir`: the repository tree the results bind to, and
   `serviceUrl`: the running service verifiers may probe (passed through the
   environment, never trusted as evidence).
2. **Build from the defaults.** One schema file per boundary; deny by
   default; timeouts on every external call; bounded retries with quarantine;
   tiers enforced by a sweeper; rollback tested before first deploy. The
   duplicate-pair owners are fixed: deploy B21, storage B4, events B11
   (pipeline) / F22 (page), freshness B5 (transport) / F11 (display),
   incident ladder B19 / modes B10, budget object B12 / measurement B13.
3. **Review immutable inputs before signing.** Implement each
   `verifiers/<ID>.mjs` inside the source export. Run
   `omp-kit backend check --prepare-approval --in PATH` to print the exact
   approval payload (repository, criteria and reference digests), without
   running any verifier. Review that export, the verifier commands, the
   service endpoint and any `judge` entries. Judge items, including B14
   cost, B15 threat-model and B19 incident review, remain `NEEDS_JUDGE`.
   Execution approval is not a human verdict. If the machine checks pass
   but any decision needs judgment, the public JSON reports
   `data.overall: "NEEDS_JUDGE"` (exit 0 means the check completed, not
   that the project is verified). Require `VERIFIED` before shipping.
4. **Sign and verify from separate, trusted contexts.** The authorized
   reviewer signs the compact UTF-8 JSON payload as printed, including the
   final LF, with an Ed25519 private key stored outside the export and
   the execution runner. Save the payload object plus a `signature` field
   containing the 64-byte signature in standard Base64. For example, on
   the reviewer's system, with OpenSSL 3 and an already provisioned key:

   ```sh
   openssl pkeyutl -sign -rawin -inkey "$REVIEW_KEY" -in request.json -out request.sig
   jq --arg signature "$(openssl base64 -A -in request.sig)" \
     '. + {signature: $signature}' request.json > backend.approval.json
   ```

   The trusted runner supplies the reviewer's **public** PEM key as
   `OMP_KIT_BACKEND_APPROVAL_PUBLIC_KEY`, independently of the project,
   then calls `omp-kit backend check --in PATH --approval backend.approval.json`.
   The checker will not execute without a signature from that configured
   key over all three current digests. Do not obtain the key from a
   candidate, project environment, or client request. Use the installed
   Kit (or launch trusted source via `bun run --no-env-file --config=/dev/null`)
   and a disposable least-privilege runner with no credentials, a read-only
   export, trusted toolchain and access to only the approved service. A
   successful signature check authorizes execution; it is not a sandbox
   or a defense against the runner's own OS principal.
5. **Keep results separate from inputs.** Verifiers run with the export as
   cwd, bounded argv, time and output, and no inherited environment.
   They receive a fixed tool `PATH`, `LC_ALL=C`, `BACKEND_REPO_DIR` and
   `BACKEND_SERVICE_URL`. The result includes observed exit/status,
   timings and an output hash, never argv, stdout/stderr or judge text.
   Sealing creates a new `backend.evidence.json` beside the criteria by
   default; choose `--write-evidence PATH` outside the export if needed.
   `--evidence PATH` replays the verifier under the same approval and
   compares live results. Inputs changing during the run refuse a seal.
   Do not call a fixture run proof of a deployed service.
6. **Show the owner the running service, never words.** Probe the service
   URL beside the reference; judge items by review, not by assertion.

To regenerate the reference from the checks' own source:
`node <skill>/scripts/build-reference.mjs --check` refuses drift; without
`--check` it rewrites `references/foundations.md`. The `.md` is generated,
never hand-edited — a removed source link fails the drift gate by design.

Use `omp-kit backend check --selftest` to prove the checker against planted
fixture defects. The source replay is `bun skills/backend-foundations/scripts/check.mjs --selftest`
from the Kit checkout; use Node on PATH for its fixture verifiers.

## Rules

- Transport crypto terminates at the access provider, never in the service;
  the service binds loopback regardless (B2 states the assumption once).
- Sanitization lives in B0/B10: emit only schema fields, drop unknown fields
  before any other handling.
- No request handler keeps in-memory state past the request except bounded
  queues; a restart loses nothing because the event log is the state.
- Automation drafts every check; a named human reviews and commits the
  verdict (B17). Cost, threat-model and incident reviews are owner reviews,
  never commands.
- The static server serves only the sealed build directory, with explicit
  content types, no directory listing, and no dotfiles (B20).
- Verifiers must be deterministic: same repo, same output bytes. The gate
  hashes bounded stdout and stderr separately framed and refuses evidence
  that disagrees with a live run.
- **Never fork.** A client needing a new pattern contributes it back to the
  shared service instead.
- (2027-01-01, PeachLeopard via CrimsonHorizon backend-foundations survey)
  Before filing a gap in a two-system path, take one look at real data: has
  it happened (count, date, record id), what did it cost, how often could it
  trigger? Subtract a bulk import before calling a duplicate real.
- "Not looked yet" (a named blocked source) is not zero, and a zero counts
  only when the field or log can show it. A missing optional field or missing
  note proves nothing unless the read path shows that field when set and the
  trigger (a card press, a retry) actually happened.
- Every finding ends as did-not-happen (count checked), cannot tell (no
  record exists), or happened; build only at the first real case or when the
  trigger is used, except where money or a client inquiry is lost and nobody
  is told.
