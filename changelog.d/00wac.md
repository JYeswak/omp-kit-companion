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
