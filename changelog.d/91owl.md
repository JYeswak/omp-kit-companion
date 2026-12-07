### Fixed
- The create and update bead lint now reports an acceptance the conveyor would not admit, in the conveyor's own words, and refuses a box whose command starts a CPU busy loop. Admission mode (`--admission`) refuses the role-less case instead of only advising it. An unchanged acceptance is reported, not refused.
