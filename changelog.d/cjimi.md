- **scratch reaper / doctor:** the lock now reports why it refused instead of calling every refusal
  `users-lock-busy`, so a permissive state root surfaces as `PERMISSIVE_MODE`; the two affected test
  files run against their own state root, so a neighbouring test can no longer change their verdict
  (`ompkit-cjimi`).
