- feat(gate): reuse an exact fresh-gate decision instead of re-running the focused stage (PUSHVERDICTREUSE1 ompkit-ey4i2.6)

The fresh-gate ledger already records the decision a push needs (commit, base, changed files, judge, rc, complete evidence); a new reuse reader matches all of them within PRE_PUSH_VERDICT_MAX_AGE_S (12 h default) and the push hook skips the focused stage on a match. Every inexact or unreadable case falls through to the gate, so the path can only skip work, never refuse a push.
