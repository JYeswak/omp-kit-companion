### Changed

- Tests: the operator-snapshot bulk fixture and the kitlib-lock FIFO wait no longer time out on a loaded host, so a main-role verdict no longer fails on them and the release cut is not held by a flake (PR #990).
