LESSONCLASS1: a close lesson carries a failure class and a checked target.

WHAT: `omp-kit verify` records a close lesson on every CLOSED verdict as the
fixed class `OTHER:verify_close` with no target, so the learning loop cannot
group by class and no lesson names the gate, test, tool or skill line it
changes (395 of 434 recorded lessons carry the one catch-all class). The close
now takes `--lesson-class CLASS` from the fixed list and `--lesson-target
path:line` (or `NONE: <reason>`) and validates both with the lessons writer's
own `prepareCloseLesson` BEFORE any tracker act: an invalid class, the
`OTHER:` catch-all, or a cited path:line the exact export does not contain
refuses the close, and a lesson with no typed flags is not recorded at all
(the log says how to record it). `fleet-lessons` then groups by class and files one bead per
target-NONE class seen three or more times.

WHY: measured on the installed kit and on main. `src/verify.ts:1141` appended
`class: "OTHER:verify_close"` with no `target`, before the close's tracker acts
ran, so an unreadable class could not be refused without leaving a closed bead
behind. GapGrill 2026-12-16 (non-author, ompkit-oomwx) measured 234/254 grouped
source entries as `OTHER:verify_close` and 0/254 with a typed target, and this
bead was reopened on that evidence.
