"""WATCHTOPLIVE1 (ompkit-o721n) harness: drive `bounded_top` against a stubbed reader.

A checked-in fixture rather than a generated one, because the staged-pysafe checker refuses a dynamic python
script argument - the executable path must be a literal. The mode arrives in WATCHTOP_MODE for the same
reason: no argv mode to read.
"""
import contextlib
import datetime as dt
import importlib.util
import io
import os
import pathlib
import sys
import time

sys.path.insert(0, "scripts")  # writewatch.py imports its kitlib siblings by bare module name
spec = importlib.util.spec_from_file_location("ww", "scripts/writewatch.py")
ww = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ww)

now = time.time()
mode = os.environ.get("WATCHTOP_MODE", "")
if mode == "row":
    rows = [(now - 60, 4096, "/Users/josh/observed.bin")]
    state, started, hours = "ADVISORY", now - 25 * 3600, 24.0
elif mode == "legacy-only":
    rows = []
    state, started, hours = "ADVISORY", now - 25 * 3600, 24.0
elif mode == "fresh-heartbeat":
    rows = []
    state, started, hours = "ADVISORY", now - 2, 24.0
elif mode == "degraded-empty":
    rows = []
    state, started, hours = "DEGRADED", now - 25 * 3600, 24.0
elif mode == "future-only":
    rows = [(now + 3600, 4096, "/Users/josh/future.bin")]
    state, started, hours = "ADVISORY", now - 25 * 3600, 24.0
elif mode == "degraded-nonempty":
    rows = [(now - 60, 4096, "/Users/josh/observed.bin")]
    state, started, hours = "DEGRADED", now - 25 * 3600, 24.0
else:
    raise SystemExit("unknown mode " + mode)

setattr(ww, "observed_rows", lambda root, days, legacy=None: ((*row, b"Created") for row in rows))
setattr(ww, "coverage", lambda root, at: {
    "state": state, "omitted": 0, "evicted_bytes": 0, "gaps": [],
    "started": dt.datetime.fromtimestamp(started, dt.timezone.utc).isoformat(),
})

buf = io.StringIO()
with contextlib.redirect_stdout(buf):
    rc = ww.bounded_top(hours, 5, pathlib.Path("/nonexistent"), pathlib.Path("/nonexistent"))
print("RC=" + str(rc))
print(buf.getvalue())