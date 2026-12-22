# Oracle: directions render (frozen 2026-12-21)

- Bake-off for a new design (SKILL.md step 3, J-2026-12-05-13): 2-4
  genuinely different full-page directions (composition, type, palette),
  each shown full-page beside the reference picture with one line on how
  it differs.
- One direction per ranked preset (asupersync, flywheel, frankentui,
  frankenchemistry), derived through derive_presets.py with brand
  substitution; 2-4 render at 390x844 and 1440x900 for the pick.
- There is no `omp-kit site directions` verb (unregistered, exit 2):
  directions render through the repo-owned pipeline script, which calls
  the installed render, review and score verbs. The pilot subset renders
  first (admitted rows from chunk-asupersync-01 and
  chunk-agent-flywheel-01 only); the full set waits for later waves.
- Every direction carries score rows against the reference on all six
  axes as JSONL (one row per axis, each naming axis, viewport width and
  substitution); a missing direction or a failed axis makes the command
  exit nonzero.
- Score rows span the ranked genres: hero-led, figure-led, diagram-led
  and plate-led composition all appear across the set.
- The owner picks one; the pick records by, reason, date,
  board_message_id and story_digest. No build before the pick.
