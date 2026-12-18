LESSONSCORE1 (ompkit-dwdd5): fleet-lessons treated any non-zero `omp-kit planning score --fleet` exit as
`planning-score-unavailable`, but that command exits 1 by design when the fleet's plan grades FAIL. A report that parses is
now data, whatever its verdict: its rows feed score_snapshot and scoreChanges and only a missing, empty or unparseable
report - or the scorer's own explicit unavailability error - keeps the blocker. The blocked learning loop resumes.
