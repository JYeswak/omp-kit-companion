### Fixed

Every registered pod worker is named with a `-wN` suffix — `RoseSquirrel-w1`, `JadeHorizon-w1` — but the pre-push
identity check accepted only letters and digits, so a pod worker's own `AGENT_NAME` was refused as "not a seat name"
before the push gate read the commit. No w1 seat could publish, and pushing under the shorter name would have
published as a seat that does not exist.

`SEATNAME1` now accepts letters and digits with an interior hyphen or underscore, in both the shell check and the
Kit's own seat-name rule, in lockstep. Leading and trailing separators, a slash, a space and `..` stay refused, so a
malformed name still cannot smuggle a path fragment into the identity files.

Bead: ompkit-txdu8