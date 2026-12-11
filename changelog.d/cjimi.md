- **scratch reaper / doctor:** the users lock now names why it refused (`users-lock-refused:<CODE>`),
  so a permissive state root, a failed close-on-exec or an I/O error is no longer reported as
  `users-lock-busy`; the synchronous acquire verifies FD_CLOEXEC and fails closed, and the two
  affected test files run against their own state root (`ompkit-cjimi`).
