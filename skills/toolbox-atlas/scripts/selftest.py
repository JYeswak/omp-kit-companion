#!/usr/bin/env python3
"""Selftest for atlas.py: held-out routing precision, abstention, mutants that must fail the eval.

  python3.14 -B skills/toolbox-atlas/scripts/selftest.py       exit 0 all pass, 1 any fail

HELD_OUT is agent-phrased and was written before the first scoring run of this table; a route key
is never added to make a held-out query pass. A miss is fixed with a new DEV query that names the
same gap, never by editing HELD_OUT.
"""
import copy
import importlib.util
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, "..", "..", "..", "scripts"))  # the kit libraries for bounded runs and owned temp dirs
import kitlib_run  # noqa: E402
import kitlib_tmp  # noqa: E402
spec = importlib.util.spec_from_file_location("atlas", os.path.join(HERE, "atlas.py"))
assert spec is not None and spec.loader is not None
atlas = importlib.util.module_from_spec(spec)
sys.modules["atlas"] = atlas
spec.loader.exec_module(atlas)

PRECISION_FLOOR = 0.85
COVERAGE_FLOOR = 0.75

# (query, expected route id)
HELD_OUT = [
    ("who calls parseConfig", "callers"),
    ("find every caller of resolveOmpIdentity", "callers"),
    ("what breaks if I rename this function", "callers"),
    ("blast radius of changing the receipt schema", "callers"),
    ("list references to validateRelease", "callers"),
    ("where is the retry logic implemented", "locate"),
    ("I'm new to this repo, how is the release pipeline structured", "locate"),
    ("locate the entry point for the daemon", "locate"),
    ("show me lines 40 to 80 of src/cli.ts", "read"),
    ("read the contents of package.json", "read"),
    ("rewrite every call to oldApi across the repo with the new signature", "structural-edit"),
    ("codemod to rename a method on all classes", "structural-edit"),
    ("has anyone already solved this timeout error before", "prior-art"),
    ("look in past sessions for how we fixed the lockfile corruption", "prior-art"),
    ("scan my changed files for bugs before I commit", "bug-scan"),
    ("run a static analysis on the diff", "bug-scan"),
    ("which bead should I pick up next", "next-work"),
    ("triage the backlog", "next-work"),
    ("wait for the background build to finish", "wait"),
    ("poll until the job completes", "wait"),
    ("the process hangs at startup, how do I find where", "debug"),
    ("segfault in the parser, need a backtrace", "debug"),
    ("is the new parser faster than the old one", "bench"),
    ("benchmark these two commands", "bench"),
    ("run the full test suite without loading this laptop", "heavy-build"),
    ("offload the cargo build to a remote worker", "heavy-build"),
    ("what is filling up my disk", "disk"),
    ("how much free space do we have before the build", "disk"),
    ("this command is destructive, guard it with approval", "risky-command"),
    ("a zombie process is pinning the cpu", "stuck-process"),
    ("kill the runaway python process safely", "stuck-process"),
    ("I want an isolated copy of the repo to try a risky experiment", "second-checkout"),
    ("make a second checkout to review a branch next to my work", "second-checkout"),
    ("take a screenshot to verify the page renders", "ui-check"),
    ("does the button actually click through in the browser", "ui-check"),
    ("get an independent review of my diff", "second-opinion"),
    ("I want fresh eyes on this change", "second-opinion"),
    ("my account hit the rate limit, switch accounts", "rate-limit"),
    ("how much quota do I have left", "rate-limit"),
    ("prove this inequality", "math"),
    ("compute the closed form of this integral", "math"),
    ("disassemble this firmware image", "binary-analysis"),
    ("what does this Mach-O binary import", "binary-analysis"),
    ("find the literal string 'connection refused' in the logs", "literal-search"),
    ("grep the log for this error message", "literal-search"),
]

# Jobs no installed tool owns: the answer must be no confident match.
ABSTAIN = [
    "write a poem about autumn",
    "what's the weather tomorrow",
    "summarize this email thread for the customer",
    "draft a friendly reply to the vendor",
    "convert this recipe to metric units",
    "tell me a joke",
    "name my new cat",
    "plan a holiday itinerary for Lisbon",
]

DEV = [  # queries that exposed a route gap; routing may be tuned against these
    ("who calls resolveQueue", "callers"),
    ("callers of tool", "callers"),
]


def evaluate(routes, threshold=atlas.THRESHOLD, margin=atlas.MARGIN, queries=HELD_OUT, abstain=ABSTAIN):
    have = lambda _binary: "/bin/present"  # every CLI present: routing is judged, not this machine
    ids = {r["id"] for r in routes}
    answered = correct = 0
    wrong = []
    for query, want in queries:
        result = atlas.route_query(query, routes, have, threshold, margin)
        if result["status"] != "match":
            continue
        answered += 1
        if result["route"]["id"] == want:
            correct += 1
        else:
            wrong.append((query, want, result["route"]["id"]))
    junk = [q for q in abstain if atlas.route_query(q, routes, have, threshold, margin)["status"] == "match"]
    precision = correct / answered if answered else 0.0
    coverage = answered / len(queries)
    ok = precision >= PRECISION_FLOOR and coverage >= COVERAGE_FLOOR and not junk
    return {"ok": ok, "precision": precision, "coverage": coverage, "answered": answered, "of": len(queries),
            "wrong": wrong, "junk_answered": junk, "unknown_expected": sorted({w for _, w in queries} - ids)}


FAILURES = []


def check(name, condition, detail=""):
    print("%s %s%s" % ("ok  " if condition else "FAIL", name, (" -- " + detail) if detail and not condition else ""))
    if not condition:
        FAILURES.append(name)


def mutant_swap_keys():
    routes = copy.deepcopy(atlas.ROUTES)
    a = next(r for r in routes if r["id"] == "callers")
    b = next(r for r in routes if r["id"] == "disk")
    for field in ("strong", "support"):
        a[field], b[field] = b[field], a[field]
    return routes


def mutant_misname():
    routes = copy.deepcopy(atlas.ROUTES)
    for r in routes:
        if r["id"] == "callers":
            r["id"] = "literal-search"  # callers queries now route to the wrong tool id
        elif r["id"] == "literal-search":
            r["id"] = "callers"
    return routes


def main():
    control = evaluate(atlas.ROUTES)
    print("held-out: precision@1 %.3f over %d answered of %d; coverage %.3f; junk answered %d"
          % (control["precision"], control["answered"], control["of"], control["coverage"], len(control["junk_answered"])))
    for row in control["wrong"]:
        print("  wrong: %r wanted %s got %s" % row)
    for q in control["junk_answered"]:
        print("  junk: %r answered" % q)
    check("control eval passes the floors", control["ok"])
    check("every expected route id exists", not control["unknown_expected"], str(control["unknown_expected"]))

    # Planted negatives: each mutant must FAIL the same eval the control passes.
    check("mutant: routes swapped keys fails the eval", not evaluate(mutant_swap_keys())["ok"])
    check("mutant: misnamed routes fails the eval", not evaluate(mutant_misname())["ok"])
    no_abstain = evaluate(atlas.ROUTES, threshold=0, margin=0)
    check("mutant: abstention removed answers junk and fails", not no_abstain["ok"] and bool(no_abstain["junk_answered"]))

    dev = evaluate(atlas.ROUTES, queries=DEV, abstain=[])
    check("dev queries route", dev["precision"] == 1.0 and dev["answered"] == len(DEV), str(dev["wrong"]))

    # Abstention is a status, never junk: the CLI says so and exits 1.
    for query in ABSTAIN[:2]:
        out = kitlib_run.run([sys.executable, "-B", os.path.join(HERE, "atlas.py"), "for"] + query.split(), deadline_s=30)
        shown = out.stdout.decode()
        check("cli abstains on %r" % query, out.rc == 1 and shown.startswith("no confident match"), shown)

    # A tool that is not installed is never recommended.
    gone = atlas.route_query("who calls parseConfig", atlas.ROUTES, lambda binary: None)
    check("uninstalled owner is not recommended", gone["status"] == "uninstalled")

    # instead: weak commands route, commands that no stronger tool owns stay quiet.
    for command, want in [
        ("cat src/cli.ts", "read"), ("head -n 20 src/cli.ts", "read"), ("sed -n '5,9p' src/cli.ts", "read"),
        ("git worktree add ../scratch main", "second-checkout"), ("du -sh ~/Library", "disk"),
        ("pkill -f node", "stuck-process"), ("killall python3", "stuck-process"), ("strings ./a.out", "binary-analysis"),
        ("grep -rn resolveQueue src", "callers"), ("sed -i '' 's/a/b/' src/x.ts", "structural-edit"),
        ("for i in 1 2; do sleep 1; done", "wait"), ("HOME=/x cat notes.txt", "read"),
    ]:
        route = atlas.instead(command)
        check("instead %r -> %s" % (command, want), route is not None and route["id"] == want)
    for command in ["grep -n foo log.txt", "rg resolveQueue src", "cat a.txt b.txt | wc -l", "du", "git clone https://x/y.git",
                    "printf '%s' 'du -sh'", "ls -la", "sleep 1", "git worktree list"]:
        check("instead %r -> none" % command, atlas.instead(command) is None)

    # Index build: stat-only scan of a synthetic PATH, symlink resolution, skills frontmatter.
    with kitlib_tmp.owned_tmp("atlas-selftest") as root:
        bindir = os.path.join(root, "bin")
        os.makedirs(bindir)
        tool = os.path.join(bindir, "demo-tool")
        with open(tool, "w") as handle:
            handle.write("#!/bin/sh\n")
        os.chmod(tool, 0o755)
        os.symlink(tool, os.path.join(bindir, "demo-link"))
        data = os.path.join(bindir, "data.txt")
        open(data, "w").close()
        index = atlas.build_index(bindir)
        check("index lists executables, not data files", set(index["commands"]) == {"demo-tool", "demo-link"})
        check("index resolves symlinks", index["commands"]["demo-link"]["resolved"] == os.path.realpath(tool))

        # Launcher: writes an executable wrapper that runs this script; refuses a foreign file.
        target = atlas.install_launcher(root)
        check("launcher is executable", os.access(target, os.X_OK))
        env = {"HOME": root, "PATH": os.path.dirname(sys.executable) + ":/usr/bin:/bin"}
        out = kitlib_run.run([target, "for", "read", "the", "contents", "of", "package.json"], deadline_s=30, env=env)
        check("launcher routes a job from a bare environment", out.rc == 0 and out.stdout.startswith(b"read:"),
              (out.stdout + out.stderr).decode())
        foreign = os.path.join(root, "other")
        os.makedirs(foreign)
        with open(os.path.join(foreign, "atlas"), "w") as handle:
            handle.write("#!/bin/sh\necho mine\n")
        try:
            atlas.install_launcher(foreign)
            refused = False
        except SystemExit:
            refused = True
        check("launcher refuses to overwrite a foreign file", refused)

    print("%d failure(s)" % len(FAILURES) if FAILURES else "all checks pass")
    return 1 if FAILURES else 0


if __name__ == "__main__":
    raise SystemExit(main())
