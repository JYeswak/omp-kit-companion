### Fixed

- After a verified release, the next-version advance no longer fails on every attempt. Its fresh-main clone installed the pre-push gate with a repository argument that installer refuses, so a published release left main stating the released version until someone advanced it by hand.
- The pre-push gate now creates the clone's `var/agent-tmp` before staging its archive. A fresh clone has no `var/`, so the advance commit's gate stopped with "cannot stage archive" and the commit was refused.
- The next-version advance now reserves exactly its commit's paths in the canonical repository before it lands, and releases them afterwards whatever land answered. Land refused the unreserved advance with RESERVATION_REQUIRED, so a verified, reproduced advance still never reached main. A refused reservation exits 5 with `NEXT_VERSION_RESERVE_REFUSED`, never calls land, and prints the resume line.
