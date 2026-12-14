- Release: cut 0.2.202 instead of 0.2.201, because that cut's draft could not be
  completed or repaired. It had published its tag and 3 of 5 assets when the
  upload ended; `--resume-from-draft` requires all five present with matching
  digests, and rebuilding the two missing Linux archives produces different
  bytes from the same source commit, so there is no honest repair. Removing the
  tag is refused by the platform guard. The version advance sidesteps the
  orphaned tag without a rewrite.
