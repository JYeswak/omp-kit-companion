---
description: "DESIGNGATE1: do not claim frontends are ready after UI edits without a current passing check"
condition:
  - '^FRONTEND_CHECK_REQUIRED (?:[Tt]he )?(?:[Pp]ages?|[Ss]creens?) (?:is|are|looks?) (?:ready|pristine|done|polished|world[- ]class)\b'
scope: text
interruptMode: prose-only
---
**Frontend readiness withheld (J-2026-12-02-15).** The session edited UI files, and the current project has no passing frontend check for every look. Run `omp-kit frontend check` in the decisions directory on the exact build before claiming readiness, or report the frontend as UNVERIFIED.

Native text rules cannot read the edit history or evidence on disk. The flywheel guard supplies `FRONTEND_CHECK_REQUIRED` to this condition only for a session with UI edits; the unprefixed phrase is not a global tripwire. The guard rewrites the finalized claim when evidence is absent or stale; text already rendered by a streaming client cannot be recalled.
