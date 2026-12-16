- A commit is no longer refused because a checkout holds an older copy of the tracker. The commit-msg bead check
  resolved every message token against `$ROOT/.beads/beads.db` only; when that file is a snapshot cut at checkout
  time, a bead created in the source repo afterwards did not resolve and a legitimate `Bead:` commit was refused.
  Before refusing, the check now resolves the checkout registered source (the same `ovnfs ls` rule
  `commit-preflight.py` uses) and retries the same bounded candidate list against that repo tracker; a token found
  there admits the commit, and a token found nowhere is still refused, now naming both trackers. Measured on the
  current ovnfs the checkout shares the tracker inode, so the live case does not reproduce today — the fixture is
  where the two trackers genuinely differ, and `tests/cli/commit-bead-checkout.test.ts` pins both directions.
