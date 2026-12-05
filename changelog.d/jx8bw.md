### Fixed

- After a verified release, the next-version advance no longer fails on every attempt. Its fresh-main clone installed the pre-push gate with a repository argument that installer refuses, so a published release left main stating the released version until someone advanced it by hand.
- The pre-push gate now creates the clone's `var/agent-tmp` before staging its archive. A fresh clone has no `var/`, so the advance commit's gate stopped with "cannot stage archive" and the commit was refused.
