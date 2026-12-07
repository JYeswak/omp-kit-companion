### Fixed
- The create and update bead lint now reports an acceptance the conveyor would not admit, in the conveyor's own words, and refuses a box whose command starts a CPU busy loop. Admission mode (`--admission`) refuses the role-less case instead of only advising it. An unchanged acceptance is reported, not refused.
- The lane-portability readback test parses the created bead id from `br create` stdout only, since lint advisories print to stderr and break a merged-stream JSON parse.
