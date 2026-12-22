# Oracle: story approval binding (frozen 2026-12-21)

- Story before pixels (SKILL.md step 0, J-2026-12-18-27): thesis, 3-7
  beats each with finding, evidence, turningPoint, cost and visual; the
  owner says yes to the spine before step 2.
- The sealed copies live at `frontend-plan/story/btp-story.json` and
  `frontend-plan/story/btp-story.md`; the seal file
  `frontend-plan/story/story-seal.sha256` pins both digests
  (70bfc191c7d8c57be414fdc8271f339f15153d21ded8aa8faafd15394255045a and
  da597c716f30a5e54f23b659a3a5533dbd508a2c4ff58c3ed4b4c9f9f3b1dffe).
- Observed 2026-12-21 from the repo root: `sha256sum -c` over the seal
  exits 0 with both lines OK; over
  `frontend-plan/fixtures/defective-seal.sha256` exits 1 with both lines
  FAILED.
- The approval gate is three inline node predicates, no new script:
  - the gate records a valid owner yes (owner, decision yes, date, story
    digests) and prints APPROVAL_RECORDED with exit 0; with no
    approval*.json in `frontend-plan/story` it prints APPROVAL_MISSING
    with exit 1 (observed 2026-12-21);
  - a non-yes decision prints APPROVAL_NOT_YES with exit 1, replayed over
    the permanent fixture `frontend-plan/fixtures/approval-non-yes.json`;
  - digests that do not match the seal print DIGEST_MISMATCH with exit 1,
    replayed over the permanent fixture
    `frontend-plan/fixtures/approval-mismatched.json`; the same comparison
    prints APPROVAL_RECORDED with exit 0 for matching digests, so the gate
    opens and is not a stuck refusal.
- The owner yes arrives through hold B04 as a recorded approval file with
  owner, date, decision yes and story digests; the bead records it and the
  gate flips to exit 0, and reseals when Joshua amends the spine.
- Addendum (2026-12-21 revision; observations above unchanged): the
  acceptance carries one shared inline node predicate across five boxes:
  the recorded-approval path, the gate-open proof fixture
  `frontend-plan/fixtures/approval-valid.json` (test data only, never the
  recorded approval), the non-yes fixture, the mismatched fixture, and the
  harness replay. The predicate requires owner Joshua, decision yes, a
  parseable date, and both digests exactly equal to the seal with
  basename-consistent keys; absence prints APPROVAL_MISSING, other
  refusals print their named code, every refusal carries a `1 fail` prefix
  and the match prints APPROVAL_RECORDED with a `1 pass` prefix. No
  recorded approval is committed: the owner yes arrives only through hold
  B04 at `frontend-plan/story/approval.json`.
