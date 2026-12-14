### Fixed

- A release upload that dies part-way no longer strands a version. The cut now checkpoints the signed bytes
  before it creates the draft, and uploads one asset per call, so a failure names the exact asset that failed
  instead of leaving a half-populated draft. `v0.2.200` stranded this way: tagged, drafted, holding only
  `release-index.json` and `SHA256SUMS`, with no local bytes anywhere and no recovery path.
- `release-local --resume-from-draft` now completes a partial draft instead of refusing it. It uploads only the
  missing assets from the checkpoint, verifies the ones already present against it, and refuses to build on a
  draft asset whose bytes disagree with the signed copy.
- The availability preflight accepts this run's own draft for the tag. It previously refused any release row for
  the version, including the draft the same run had just created, so a seat could not re-cut or finish its own
  interrupted release. A published release, a prerelease, another source's draft, or more than one row is still
  refused.
- `OMP_KIT_RELEASE_EXPECTED_SOURCE`, exported by the scheduled cutter for the cut it launched, can no longer
  change a seat's resume verdict: the checkpoint's recorded source decides, and a disagreement refuses naming both.
- A draft that NAMES an asset whose bytes exist nowhere - not served by the draft, not held by the checkpoint -
  is now refused by name (`REBUILD_OR_ABORT <asset>`) instead of failing as a missing download, and the refusal
  happens before the run uploads anything, so the version stays re-cuttable from its untouched tag.
- A tag that already carries a draft never gets a second one. The draft stage counts the release rows the
  availability preflight just fetched and refuses `DRAFT_EXISTS`, naming the resume command to use instead, so a
  `--source` run cannot create a duplicate row that would make every later resume ambiguous.
- That refusal happens before the signed bytes are checkpointed. Refusing after the checkpoint copy would overwrite
  the bytes the existing draft was built from and leave it failing `DIGEST_MISMATCH` on the next resume, which is the
  stranded version this change exists to remove.
- The resume suite no longer depends on the caller shell: `scripts/autocut.sh` exports `OMP_KIT_RELEASE_EXPECTED_SOURCE` for the cut it launched, and the fixture used to copy the caller environment wholesale, so a seat whose shell still carried an unrelated value got a different verdict from the same command. The fixture now scrubs that name, and a planted case proves an exported value cannot mask the rebuild-or-abort refusal.
