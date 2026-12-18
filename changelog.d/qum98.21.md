- The install postcheck no longer rolls back a healthy release when a live pre-push gate writes its work
  tree under `<stateRoot>/gate-work` while the isolated test runs. `KIT_PRODUCER_NAMESPACES` now includes
  `gate-work`, so the isolated test is write-fenced off it and changes under it are attributed only under
  that fence for the same state root; look-alike names and unfenced changes still fail. Measured on the
  0.2.217 install (job `02aa6ee4`, receipt `f29f21f0`), whose 20 isolated-test failures were 20 paths under
  one concurrent `pre-push-gate-base.57131` tree.
