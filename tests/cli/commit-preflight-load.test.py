#!/usr/bin/env python3
"""LOADSCALED1 (ompkit-13jw7): commit-preflight scales its fixed bound by host load.

The per-command bound grows with the same clamped host-load factor the
fixture lane uses (load1 / ncpu * 4 in [1, 4]): idle hosts keep the exact
old bound, loaded hosts grant headroom instead of flaking, and a wedged
daemon still fails in seconds. Fails when the scaler is absent or wrong.
"""
import importlib.util
import os
import sys

HERE = os.path.dirname(os.path.realpath(__file__))
TARGET = os.path.realpath(os.path.join(HERE, "..", "..", "scripts", "commit-preflight.py"))

passed = 0


def check(name, actual, want):
    global passed
    if actual != want:
        print("FAIL " + name + ": got " + repr(actual) + " want " + repr(want))
        sys.exit(1)
    passed += 1


def check_close(name, actual, low, high):
    global passed
    if not (low <= actual <= high):
        print("FAIL " + name + ": got " + repr(actual) + " want in [" + repr(low) + ", " + repr(high) + "]")
        sys.exit(1)
    passed += 1


spec = importlib.util.spec_from_file_location("commit_preflight_under_test", TARGET)
assert spec is not None and spec.loader is not None, "cannot load " + TARGET
module = importlib.util.module_from_spec(spec)
sys.path.insert(0, os.path.join(HERE, "..", "..", "scripts"))
try:
    spec.loader.exec_module(module)
finally:
    sys.path.pop(0)

check("load_factor idle stays 1", module.load_factor(0.0, 4), 1.0)
check("load_factor one slot stays 1", module.load_factor(1.0, 4), 1.0)
check("load_factor half load doubles", module.load_factor(2.0, 4), 2.0)
check("load_factor full load quadruples", module.load_factor(8.0, 4), 4.0)
check("load_factor clamps extremes", module.load_factor(40.0, 4), 4.0)
check("load_factor clamps tiny core count", module.load_factor(8.0, 1), 4.0)
check("scaled bound idle keeps base", module.scaled_deadline(15, 0.0, 4), 15.0)
check("scaled bound half load doubles", module.scaled_deadline(15, 2.0, 4), 30.0)
check("scaled bound full load quadruples", module.scaled_deadline(15, 8.0, 4), 60.0)
check_close("live factor in range", module.load_factor(), 1.0, 4.0)
check_close("live bound never below base", module.scaled_deadline(15), 15.0, 60.0)

result = module.command(["true"])
check("command judges true", result.rc, 0)

print("commit-preflight-load: %d pass 0 fail" % passed)
