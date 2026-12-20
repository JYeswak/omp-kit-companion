#!/bin/sh
set -eu
exec python3 - "$0" "$@" <<'PY'
import json
import os
import pathlib
import shutil
import sys

root = pathlib.Path(sys.argv[1]).resolve().parents[2]
sys.path.insert(0, str(root / "scripts"))
from kitlib_run import run  # noqa: E402
from kitlib_tmp import owned_tmp  # noqa: E402
mutant = sys.argv[2] if len(sys.argv) == 3 else ""
if len(sys.argv) > 3 or mutant not in ("", "stale-convert-guard", "old-output-key"):
    raise SystemExit("Usage: planning-share-name.sh [stale-convert-guard|old-output-key]")
os.chdir(root)
work_parent = root / "var" / "agent-tmp"
work_parent.mkdir(parents=True, exist_ok=True)
work = pathlib.Path(owned_tmp("planning-share-name", root=str(work_parent)).path)
home = work / "home"
home.mkdir()
repo = work / "prose-repo"
repo.mkdir()
env = {key: value for key, value in os.environ.items() if key not in ("BEADS_DB", "BEADS_JSONL", "GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR")}
env.update(HOME=str(home), TMPDIR=str(work), GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_GLOBAL=os.devnull)
bun = shutil.which("bun")
br = shutil.which("br")
if not br or not bun:
    raise SystemExit("A real native br and Bun are required; base-entry cases are never skipped")
env["BR_BIN"] = br
cli = [os.environ["KIT"]] if os.environ.get("KIT") else [bun, str(root / "src" / "cli.ts")]
if mutant:
    if os.environ.get("KIT"):
        raise SystemExit("In-memory mutation requires the source Bun entrypoint, not KIT")
    cli = [bun, "--preload", str(root / "scripts" / "e2e" / "planning-share-name-mutant.ts"), cli[-1]]
    env["PLANNING_SHARE_MUTANT"] = mutant


def execute(command, cwd=repo, child_env=env):
    result = run(command, cwd=cwd, env=child_env, deadline_s=45)
    if result.timed_out or result.truncated or result.rc is None:
        raise SystemExit(f"Fixture command did not finish within its capture budget: {command[:2]}")
    return {"command": command, "exit_code": result.rc, "stdout": result.stdout.decode(), "stderr": result.stderr.decode()}


def git(*args):
    result = execute(["git", *args])
    if result["exit_code"]:
        print(json.dumps(result), flush=True)
        raise SystemExit(1)


def no_test_share(value):
    if isinstance(value, dict):
        return "test_share" not in value and all(no_test_share(item) for item in value.values())
    return not isinstance(value, list) or all(no_test_share(item) for item in value)


def envelopes(result):
    return [json.loads(line)["data"] for line in result["stdout"].splitlines() if line.strip()]


failures = 0
cases = 0


def record(name, result, expected, observed, passed):
    global failures, cases
    cases += 1
    failures += not passed
    (work / (name + ".json")).write_text(json.dumps(result, indent=2) + "\n")
    print(json.dumps({"fixture_id": "prose-only-share", "case": name, "command": result["command"], "exit_code": result["exit_code"], "expected": expected, "observed": observed, "pass": passed}), flush=True)


git("init", "--initial-branch=main")
git("config", "user.name", "Planning share fixture")
git("config", "user.email", "planning-share@example.invalid")
(repo / "src").mkdir()
(repo / "src" / "fixture.ts").write_text("export const fixture = true;\n")
(repo / ".beads").mkdir()
(repo / ".omp").mkdir()
(repo / "PLAN_share.md").write_text("# Prose-presence fixture; no executed tests claimed\n")
issues = repo / ".beads" / "issues.jsonl"
prose = {"id": "prose-only-share", "title": "Prose only", "description": "PLAN_share.md " + "detail " * 60, "acceptance_criteria": "looks good", "status": "open", "labels": ["mission:share"], "dependencies": []}
issues.write_text(json.dumps(prose) + "\n")
normal_override = '[ci]\nmode = "local"\nbranch = "main"\ncheck = "fixture-only-no-execution-claim"\nreceipts = ".omp/receipts"\n[missions.share]\nstage = "build"\n'
override = repo / ".omp" / "planning-score.toml"
override.write_text(normal_override)
git("add", "--", "src/fixture.ts", ".beads/issues.jsonl", ".omp/planning-score.toml", "PLAN_share.md")
git("commit", "-m", "feat: isolated planning share fixture")

result = execute(cli + ["planning", "score", "--repo", str(repo), "--json"], root)
(work / "score-producer.json").write_text(json.dumps(result, indent=2) + "\n")
try:
    rows = envelopes(result)
    quality = next(row for row in rows if row.get("kind") == "mission")["metrics"]["bead_self_contained"]
except (KeyError, ValueError, StopIteration):
    print(json.dumps({"kind": "INVALID", "case": "score-startup", "producer": result}), flush=True)
    raise SystemExit(2)
observed = {"metric": quality, "no_test_share_at_any_depth": no_test_share(rows)}
record("score-prose", result, {"acceptance_present_share": 1, "deps_per_bead": 0, "metric_status": "PASS", "no_test_share_at_any_depth": True}, observed,
       result["exit_code"] == 3 and quality["value"].get("acceptance_present_share") == 1
       and quality["value"].get("deps_per_bead") == 0 and quality["status"] == "PASS" and no_test_share(rows))
# Exit3 is deliberately retained: this fixture has NO local CI receipt. Presence is not execution.

# Padded edges and a legacy threshold cannot admit an incomplete cohort.
padded_edges = [{"depends_on_id": "missing-target", "type": "blocks"}] * 4
missing = dict(prose, id="missing-acceptance", acceptance_criteria="", dependencies=padded_edges)
issues.write_text(json.dumps(dict(prose, dependencies=padded_edges)) + "\n" + json.dumps(missing) + "\n")
override.write_text(normal_override + "[targets]\nbead_self_contained_acceptance_present_share = 0.0\n")
result = execute(cli + ["planning", "score", "--repo", str(repo), "--json"], root)
quality = next(row for row in envelopes(result) if row.get("kind") == "mission")["metrics"]["bead_self_contained"]
observed = {"status": quality["status"], "applicable": quality["value"].get("applicable_beads"),
            "density": quality["value"].get("deps_per_bead"), "missing": quality.get("evidence", {}).get("missing_acceptance_ids")}
record("score-padded-missing", result, {"status": "FAIL", "applicable": 2, "minimum_density": 1, "missing": ["missing-acceptance"]}, observed,
       result["exit_code"] != 0 and observed["status"] == "FAIL" and observed["applicable"] == 2
       and isinstance(observed["density"], (float, int)) and observed["density"] >= 1 and observed["missing"] == ["missing-acceptance"])
issues.write_text(json.dumps(prose) + "\n")
override.write_text(normal_override)

witness = repo / "tests" / "planned.test.ts"
witness.parent.mkdir()
witness.write_text('import {expect, test} from "bun:test";\ntest("planned value", () => expect(false).toBe(true));\n')
git("add", "--", str(witness))
git("commit", "-m", "test: pin the planning share rehearsal")
pin = execute(["git", "rev-parse", "HEAD"])
if pin["exit_code"]:
    raise SystemExit("Could not read the committed fixture parent")
plan = repo / "PLAN_convert.md"
plan.write_text(f"""```text
### share-item — Project a rehearsed acceptance description
type: task   priority: 1
labels: plan:core8, mission:core8
depends-on: (none)
existing: (new)
discovered-from: fixture-plan
repo: {repo.name}
tracker: fixture-tracker
land: reviewed exact-source native land
parent-commit: {pin["stdout"].strip()}
WHAT: (a) The projection stores executable acceptance descriptions without reviving test_share.
WHY: The public report distinguishes presence of acceptance text from test outcomes.
ACCEPTANCE:
- [ ] [a] [build] Check the fixture file: `test -f ./src/fixture.ts` -> rc 0
- [ ] [a] [build] planted: check the planned value: `bun test ./tests/planned.test.ts -t '^planned value$'` -> rc 1
NO-CLAIM: Presence of acceptance text is not a test coverage measurement.
```
""")
# The macOS Docker client needs its host context. The archive still runs with
# a fresh home inside the VM; score and config-migration cases keep their fake home.
convert_env = dict(env, HOME=os.environ["HOME"]) if sys.platform == "darwin" else env
result = execute(cli + ["planning", "convert", "--plan", str(plan), "--mission", "core8", "--dry-run", "--db", str(work / "native-convert"), "--json"], child_env=convert_env)
(work / "convert-producer.json").write_text(json.dumps(result, indent=2) + "\n")
rows = envelopes(result)
report = rows[0]
expected = {"acceptance_share": 1, "overall": "CLEAN", "no_test_share_at_any_depth": True, "item_findings": []}
observed = {"acceptance_share": report["planning_score_bead_metrics"]["acceptance_share"], "overall": report["overall"],
            "no_test_share_at_any_depth": no_test_share(rows), "item_findings": report["item_findings"]}
convert_pass = result["exit_code"] == 0 and observed == expected
if not convert_pass:
    observed["diagnostic"] = report["text"]
record("convert-native", result, expected, observed, convert_pass)

replacement = "bead_self_contained_acceptance_present_share"
for legacy in ("test_share", "bead_self_contained_test_share"):
    for mixed in (False, True):
        override.write_text(normal_override + "[targets]\n" + legacy + " = 0.9\n" + (replacement + " = 0.1\n" if mixed else ""))
        result = execute(cli + ["planning", "score", "--repo", str(repo), "--json"], root)
        diagnostic = result["stdout"] + result["stderr"]
        observed = {"nonzero": result["exit_code"] != 0, "migration_error": "Rename legacy" in diagnostic and replacement in diagnostic}
        record("legacy-override-" + legacy + "-" + str(mixed), result, {"nonzero": True, "migration_error": True}, observed, all(observed.values()))
override.write_text(normal_override)

# The CLI exposes no base-root override. Exercise its real exported entry function
# with isolated base DATA instead; do not copy source or invent a production flag.
original = (root / "config" / "planning-score.toml").read_text()
for legacy in ("test_share", "bead_self_contained_test_share"):
    base = work / ("base-" + legacy)
    (base / "config").mkdir(parents=True)
    (base / "config" / "planning-score.toml").write_text(original.replace(replacement, legacy))
    program = "import {runPlanningScore} from " + json.dumps(str(root / "src" / "planning-score.ts")) + ";const r=runPlanningScore({kitRoot:" + json.dumps(str(base)) + ",repoPath:" + json.dumps(str(repo)) + ",home:" + json.dumps(str(home)) + "});console.log(JSON.stringify(r));process.exit(r.code);"
    result = execute([bun, "--eval", program], root)
    diagnostic = result["stdout"] + result["stderr"]
    observed = {"nonzero": result["exit_code"] != 0, "migration_error": "Rename legacy" in diagnostic and replacement in diagnostic}
    record("legacy-base-entry-function-" + legacy, result, {"nonzero": True, "migration_error": True}, observed, all(observed.values()))

print(json.dumps({"kind": "totals", "cases": cases, "failed": failures, "in_memory_mutant": mutant or None, "limits": ["Native public score+convert over isolated fixture data, not test quality or installed fleet adoption", "Base TOML uses the real exported score entry function because the CLI has no base-root override", "Scratch is an owned_tmp dir removed at exit; per-case evidence is the JSON lines above"]}), flush=True)
raise SystemExit(1 if failures else 0)
PY
