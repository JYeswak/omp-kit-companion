### Fixed

- **The chief seat can use the blocking `ask` tool again inside an explicitly recorded grill session.**
  `CHIEFNOASK1` refused every chief `ask` unconditionally, which also blocked the chief's approved
  grill use. With a recorded grill-ready marker for the session
  (`<config>/omp-kit/grill-ready/<sessionId>`, written after Joshua says he is ready), the guard
  allows the chief's ask through for that session, and the kit extension hides `ask` from the chief
  seat at session start and on every turn until the marker lands. Without a marker the refusal
  stands, and the refusal names the marker path for the session so the rule is known without a
  failed try.

Bead: ompkit-grillready-owpvfo
