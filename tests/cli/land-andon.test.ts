// Affected-test source dependencies: src/land.ts
// ANDON1 (ompkit-yc5bt): while a repo's hosted main has a recorded red main-role verdict, land refuses a product
// candidate with LAND_MAIN_RED before any ref change. A Fixes-Red candidate lands; PASS and UNKNOWN land.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type * as LandModule from "../../src/land.ts";
import type { ParsedCommand } from "../../src/cli.ts";
import { COMMANDS } from "../../src/commands.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";
import { exactParentSetup, type ExactParentSetup } from "./land-exact-parent.helpers.ts";
import { LAND_DEFAULT_TIMEOUT_MS, commandEnvironment, git, remoteHead, repoRoot, stringEnvironment } from "./private-index-land.helpers.ts";

// The module is runtime-selected so the planted box can run this file against the parent src/land.ts.
const land = (await import(process.env.LAND_MODULE ?? "../../src/land.ts")) as typeof LandModule;

setDefaultTimeout(Math.max(LAND_DEFAULT_TIMEOUT_MS, Math.round(fixtureDeadlineS(90) * 1000)));

const PLANT_PROGRAM = `
import hashlib, importlib.util, json, pathlib, sys
root, repo, directory, base, mode = pathlib.Path(sys.argv[1]), pathlib.Path(sys.argv[2]), pathlib.Path(sys.argv[3]), sys.argv[4], sys.argv[5]
spec = importlib.util.spec_from_file_location("store", root / "scripts/full-suite-verdict-store.py")
store = importlib.util.module_from_spec(spec)
spec.loader.exec_module(store)
tree = store.checked_run(["git", "-C", str(repo), "rev-parse", base + "^{tree}"]).decode().strip()
environment = {"PATH": "/usr/bin:/bin", "LANG": "C", "LC_ALL": "C"}
checks = "a" * 64
metrics = store.load_metrics(root)
runtime = "Darwin/arm64/fixture/env-" + metrics.environment_digest(environment)
judge = store.default_producer(metrics.JUDGE_SHA256, metrics.suite_environment())
names = ["tests/cli/broken.test.sh"]
files = [{"path": name, "runner": "sh", "elapsed_ms": 1, "started_ms": 1, "finished_ms": 2, "wait_ms": 0, "setup_ms": 0,
          "run_ms": 1, "phase_basis": "stage-queue+exec-marker", "cpu_user_ms": 0, "cpu_system_ms": 0,
          "rc": int(mode == "FAIL"), "command": ["sh", name], "complete": True, "judge": judge,
          "output_sha256": hashlib.sha256(b"fixture").hexdigest(), "closure": {"kind": "whole-source-tree", "tree": tree}}
         for name in names]
log = b"planted andon main-role verdict\\n"
path = directory / (store.record_key(tree, "main", checks, runtime) + ".json")
entry = {"version": 3, "tree": tree, "judge_role": "main", "checks": checks, "runtime": runtime,
         "judge": {"role": "main", "checks_sha256": checks, "runtime": runtime}, "verdict": mode,
         "exit_code": int(mode == "FAIL"), "timing": {"started_ms": 1, "wall_ms": 1},
         "evidence": {"complete": True, "files": files, "declared_files": names, "bun_files": 0, "bun_ran": 0,
                      "bun_fail": 0, "shell_suites": len(files), "shell_fail": len(files) if mode == "FAIL" else 0,
                      "py_suites": 0, "py_fail": 0, "log_sha256": hashlib.sha256(log).hexdigest()}}
path.with_suffix(".log").write_bytes(log)
path.write_text(json.dumps(entry))
valid, reason = store.validate_record(path, judge_root=root, historical=True)
assert valid is not None, reason
`;

function plantVerdict(f: ExactParentSetup, mode: "PASS" | "FAIL"): void {
	const directory = join(f.work, "var", "agent-tmp", "full-suite-verdicts");
	mkdirSync(directory, { recursive: true });
	const result = runFixture(["python3", "-B", "-c", PLANT_PROGRAM, repoRoot, f.work, directory, f.base, mode], {
		cwd: f.work, env: stringEnvironment(process.env), floor_s: 30, label: "ANDON1 plant verdict",
	});
	if (result.rc !== 0) throw new Error(`plant verdict failed (${result.rc}): ${new TextDecoder().decode(result.stderr)}`);
}

async function landIn(cwd: string, env: NodeJS.ProcessEnv, flags: [string, string | true][]) {
	const before = process.cwd();
	const saved = { ...process.env };
	for (const key of Object.keys(process.env)) delete process.env[key];
	for (const [key, value] of Object.entries(env)) if (value !== undefined) process.env[key] = value;
	try {
		process.chdir(cwd);
		const command = COMMANDS.find((entry) => entry.name === "land");
		if (command === undefined) throw new Error("land is not registered");
		const request: ParsedCommand = { command, flags: new Map(flags), json: true, robot: false };
		return await land.landCommand(request);
	} finally {
		process.chdir(before);
		for (const key of Object.keys(process.env)) delete process.env[key];
		Object.assign(process.env, saved);
	}
}

function runLand(f: ExactParentSetup, sha: string) {
	const env = commandEnvironment(f.work, f.hold, { amDir: f.fakeBin, gitEnv: f.env });
	return landIn(f.work, env, [["--exact-parent", sha], ["--apply", true], ["--yes", true]]);
}

test("ANDON1 a red main-role verdict refuses a product land with LAND_MAIN_RED before any ref change", async () => {
	const f = exactParentSetup();
	plantVerdict(f, "FAIL");
	const refsBefore = git(f.work, ["for-each-ref", "--format=%(refname) %(objectname)"]).trim();
	const result = await runLand(f, f.reviewed);
	const error = result.errors?.[0];
	expect(result.code, JSON.stringify(result)).toBe(1);
	expect(error?.code).toBe("LAND_MAIN_RED");
	expect(error?.message).toContain("tests/cli/broken.test.sh");
	expect(error?.message).toContain(f.base);
	expect(remoteHead(f.work)).toBe(f.base);
	expect(git(f.work, ["for-each-ref", "--format=%(refname) %(objectname)"]).trim()).toBe(refsBefore);
	expect(readFileSync(f.calls, "utf8")).toBe("");
});

test("ANDON1 a Fixes-Red candidate lands on a red main-role verdict", async () => {
	const f = exactParentSetup();
	plantVerdict(f, "FAIL");
	const tree = git(f.work, ["rev-parse", `${f.reviewed}^{tree}`]).trim();
	const repair = git(f.work, ["commit-tree", tree, "-p", f.base, "-m", "fix(land): repair red main [test]\n\nFixes-Red: ompkit-yc5bt"]).trim();
	const result = await runLand(f, repair);
	expect(result.code, JSON.stringify(result)).toBe(0);
	expect(remoteHead(f.work)).toBe(repair);
});

test("ANDON1 a PASS main-role verdict lands", async () => {
	const f = exactParentSetup();
	plantVerdict(f, "PASS");
	const result = await runLand(f, f.reviewed);
	expect(result.code, JSON.stringify(result)).toBe(0);
	expect(remoteHead(f.work)).toBe(f.reviewed);
});

test("ANDON1 an UNKNOWN main-role verdict lands", async () => {
	const f = exactParentSetup();
	const result = await runLand(f, f.reviewed);
	expect(result.code, JSON.stringify(result)).toBe(0);
	expect(remoteHead(f.work)).toBe(f.reviewed);
});
