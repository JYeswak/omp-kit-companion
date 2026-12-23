- CI runs the short shell and Python suites on Ubuntu in a new parallel `short-shell-python` job: the release tier's short set filtered to `tests/cli/*.test.sh` and `tests/{cli,scripts,kit-gate}` `*_test.py`/`.test.py`, minus the macOS-only `local-required` set, all listed at run time from `scripts/full-suite-verdict-store.py` so new suites are picked up without workflow edits. The macOS-only suites stay on the macOS release lane, which judges `local-required` on the host.

Bead: ompkit-vsg6s
