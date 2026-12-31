import { expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";

const root = resolve(import.meta.dir, "../..");
const runner = join(root, "scripts/full-suite-verdict.sh");
const store = join(root, "scripts/full-suite-verdict-store.py");
const manifest = ".github/release-test-tiers.json";
const short = "tests/cli/br-create-guard-lockfd.test.sh"; // Canonically local-required.
const linux = "tests/scripts/remote_guard_witness_test.py";
const long = ["tests/cli/slow.test.sh", "tests/cli/slow.test.ts", "tests/scripts/slow_test.py"];
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

test("JUNITWALL1 uses elapsed file clocks and keeps mixed, invalid and failed rows attributable", async () => {
	const scratch = ownedTmp("junit-wall-time", { bead: "ompkit-junit-wall-murkg" });
	try {
		const junit = join(scratch.path, "reports");
		const out = join(scratch.path, "timings.json");
		mkdirSync(junit);
		const fallback = ["", 'time="NaN"', 'time="inf"', 'time="-1"'].map((attr, index) =>
			`<testsuite name="tests/cli/fallback-${index}.test.ts" ${attr}>
				<testcase time="0.125"/><testcase time="0.250"><error/></testcase>
			</testsuite>`).join("");
		writeFileSync(join(junit, "test.xml"), `<testsuites>
			<testsuite name="tests/cli/overlap.test.ts" time="3.666697269">
				<testcase file="./tests/cli/overlap.test.ts" time="15.125"/>
				<testcase file="tests/cli/overlap.test.ts" time="18.707"><failure/></testcase>
			</testsuite>
			<testsuite file="tests/cli/zero.test.ts" time="0" failures="1">
				<testcase time="0.250"/>
			</testsuite>
			<testsuite name="mixed" time="9">
				<testcase file="tests/cli/sibling.test.ts" time="0.250"/>
				<testcase file="tests/cli/red.test.ts" time="0.500"><failure/></testcase>
			</testsuite>
			${fallback}
		</testsuites>`);
		const result = await runFixtureAsync(
			["python3", "-B", join(root, ".github/long-tier-tools.py"), "timings", "--junit-dir", junit, "--out", out],
			{ cwd: root, floor_s: 10 },
		);
		expect(result.rc, text(result.stderr)).toBe(0);
		expect(JSON.parse(readFileSync(out, "utf8")).files).toEqual({
			"tests/cli/overlap.test.ts": { ms: 3667, rc: 1 },
			"tests/cli/zero.test.ts": { ms: 0, rc: 1 },
			"tests/cli/sibling.test.ts": { ms: 250, rc: 0 },
			"tests/cli/red.test.ts": { ms: 500, rc: 1 },
			"tests/cli/fallback-0.test.ts": { ms: 375, rc: 1 },
			"tests/cli/fallback-1.test.ts": { ms: 375, rc: 1 },
			"tests/cli/fallback-2.test.ts": { ms: 375, rc: 1 },
			"tests/cli/fallback-3.test.ts": { ms: 375, rc: 1 },
		});
	} finally {
		scratch.cleanup();
	}
});

test("tier-timing-audit reports missing and double-off timings and refresh updates measured times", async () => {
	const scratch = ownedTmp("tier-timing-audit", { bead: "ompkit-874acy" });
	try {
		const script = process.env.TIER_AUDIT_SCRIPT ?? join(root, ".github/long-tier-tools.py");
		const scriptsDir = join(scratch.path, "scripts");
		mkdirSync(scriptsDir, { recursive: true });
		copyFileSync(script, join(scriptsDir, "long-tier-tools.py"));
		copyFileSync(join(root, "scripts/pysafe.py"), join(scriptsDir, "pysafe.py"));
		const junit = join(scratch.path, "junit");
		mkdirSync(junit);
		writeFileSync(join(junit, "junit-timing.xml"), `<testsuites>
			<testsuite file="tests/cli/new-slow.test.ts" time="40.0"><testcase file="tests/cli/new-slow.test.ts" time="40.0"/></testsuite>
			<testsuite file="tests/cli/matched.test.ts" time="1.0"><testcase file="tests/cli/matched.test.ts" time="1.0"/></testsuite>
			<testsuite file="tests/cli/drift.test.ts" time="30.0"><testcase file="tests/cli/drift.test.ts" time="30.0"/></testsuite>
		</testsuites>`);
		const tiers = join(scratch.path, "tiers.json");
		writeFileSync(tiers, JSON.stringify({
			version: 1,
			threshold_ms: 10000,
			source: { commit: "a".repeat(40), tree: "b".repeat(40), verdict_sha256: "c".repeat(64) },
			measured_ms: { "tests/cli/matched.test.ts": 1000, "tests/cli/drift.test.ts": 10000 },
			long: [],
		}, null, 2) + "\n");
		const audit = await runFixtureAsync(
			["python3", "-I", "-B", "scripts/long-tier-tools.py", "timing-audit", "--junit-dir", junit,
				"--tiers", tiers, "--fail-on-unmeasured"],
			{ cwd: scratch.path, floor_s: 10 },
		);
		const auditOut = text(audit.stdout) + text(audit.stderr);
		expect(audit.rc, auditOut).toBe(1);
		expect(auditOut).toContain("UNMEASURED tests/cli/new-slow.test.ts actual_ms=40000");
		expect(auditOut).toContain("DRIFT tests/cli/drift.test.ts measured_ms=10000 actual_ms=30000");
		const refresh = await runFixtureAsync(
			["python3", "-I", "-B", "scripts/long-tier-tools.py", "refresh-timings", "--junit-dir", junit,
				"--tiers", tiers, "--source-commit", "d".repeat(40), "--source-tree", "e".repeat(40)],
			{ cwd: scratch.path, floor_s: 10 },
		);
		expect(refresh.rc, text(refresh.stderr)).toBe(0);
		const refreshed = JSON.parse(readFileSync(tiers, "utf8")) as {
			source: { commit: string; tree: string; verdict_sha256: string };
			measured_ms: Record<string, number>;
			long: string[];
		};
		expect(refreshed.measured_ms["tests/cli/new-slow.test.ts"]).toBe(40000);
		expect(refreshed.measured_ms["tests/cli/matched.test.ts"]).toBe(1000);
		expect(refreshed.measured_ms["tests/cli/drift.test.ts"]).toBe(30000);
		expect(refreshed.long).toEqual(["tests/cli/drift.test.ts", "tests/cli/new-slow.test.ts"]);
		expect(refreshed.source.commit).toBe("d".repeat(40));
		expect(refreshed.source.tree).toBe("e".repeat(40));
		expect(refreshed.source.verdict_sha256).toMatch(/^[0-9a-f]{64}$/);
		const clean = await runFixtureAsync(
			["python3", "-I", "-B", "scripts/long-tier-tools.py", "timing-audit", "--junit-dir", junit,
				"--tiers", tiers, "--fail-on-unmeasured", "--fail-on-drift"],
			{ cwd: scratch.path, floor_s: 10 },
		);
		expect(clean.rc, text(clean.stderr)).toBe(0);
	} finally {
		scratch.cleanup();
	}
});

test("FASTPLAN1 fast plan uses artifact timings once, falls back for missing and half artifacts, and schedules a new test without a time", async () => {
	const scratch = ownedTmp("fast-plan-artifact", { bead: "ompkit-fr929r" });
	try {
		const repo = join(scratch.path, "repo");
		const scriptSource = process.env.FAST_PLAN_SCRIPT ?? join(root, ".github/long-tier-tools.py");
		for (const dir of [".github", "scripts", "tests/cli", "tests/fleet-guard"]) {
			mkdirSync(join(repo, dir), { recursive: true });
		}
		copyFileSync(scriptSource, join(repo, ".github/long-tier-tools.py"));
		copyFileSync(join(root, "scripts/pysafe.py"), join(repo, "scripts/pysafe.py"));
		const files = ["tests/cli/a.test.ts", "tests/cli/b.test.ts", "tests/cli/c.test.ts", "tests/fleet-guard/d.test.ts"];
		for (const file of files) writeFileSync(join(repo, file), 'import { test } from "bun:test"; test("fixture", () => {});\n');
		const tiers = join(repo, ".github/release-test-tiers.json");
		writeFileSync(tiers, JSON.stringify({
			version: 1, threshold_ms: 10000,
			source: { commit: "a".repeat(40), tree: "b".repeat(40), verdict_sha256: "c".repeat(64) },
			measured_ms: {
				"tests/cli/a.test.ts": 20000,
				"tests/cli/b.test.ts": 10000,
				"tests/fleet-guard/d.test.ts": 30000,
			},
			long: [],
		}, null, 2) + "\n");
		const git = async (...args: string[]) => {
			const result = await runFixtureAsync(["git", ...args], { cwd: repo, floor_s: 10 });
			expect(result.rc, text(result.stderr)).toBe(0);
		};
		await git("init", "-q");
		await git("add", "-A");
		await git("-c", "user.name=Fast plan fixture", "-c", "user.email=fast-plan@example.invalid", "commit", "-qm", "[test] fast plan fixture");
		const plan = async (name: string, artifact?: string) => {
			const out = join(scratch.path, `${name}.json`);
			const argv = ["python3", "-I", "-B", ".github/long-tier-tools.py", "plan-fast", "--root", repo,
				"--tiers", tiers, "--shards", "2", "--out", out];
			if (artifact !== undefined) argv.push("--junit-dir", artifact);
			const result = await runFixtureAsync(argv, { cwd: repo, floor_s: 10 });
			expect(result.rc, text(result.stderr)).toBe(0);
			return { out, data: JSON.parse(readFileSync(out, "utf8")) as {
				artifact_used: boolean; missing_from_artifact: string[];
				weights_ms: Record<string, number>; sources: Record<string, string>; shards: string[][];
			} };
		};
		const assertPlan = async (out: string, data: { shards: string[][] }) => {
			const listed: string[] = [];
			for (const shard of [1, 2]) {
				const result = await runFixtureAsync(["python3", "-I", "-B", ".github/long-tier-tools.py",
					"plan-shard", "--plan", out, "--shard", String(shard)], { cwd: repo, floor_s: 10 });
				expect(result.rc, text(result.stderr)).toBe(0);
				const lines = text(result.stdout).split("\n").filter(Boolean);
				expect(lines).toEqual([...data.shards[shard - 1]!].sort());
				listed.push(...lines);
			}
			expect(listed.sort()).toEqual([...files].sort());
		};
		const missing = await plan("missing");
		expect(missing.data.artifact_used).toBe(false);
		expect(missing.data.sources).toEqual({
			"tests/cli/a.test.ts": "committed",
			"tests/cli/b.test.ts": "committed",
			"tests/cli/c.test.ts": "default",
			"tests/fleet-guard/d.test.ts": "committed",
		});
		expect(missing.data.weights_ms["tests/cli/c.test.ts"]).toBe(10000);
		await assertPlan(missing.out, missing.data);
		const halfDir = join(scratch.path, "half-junit");
		mkdirSync(halfDir);
		writeFileSync(join(halfDir, "junit-fast-1.xml"), `<testsuites>
			<testsuite file="tests/cli/a.test.ts" time="4.0"><testcase file="tests/cli/a.test.ts" time="4.0"/></testsuite>
			<testsuite file="tests/cli/b.test.ts" time="2.0"><testcase file="tests/cli/b.test.ts" time="2.0"/></testsuite>
		</testsuites>`);
		const half = await plan("half", halfDir);
		expect(half.data.artifact_used).toBe(true);
		expect(half.data.sources).toEqual({
			"tests/cli/a.test.ts": "junit",
			"tests/cli/b.test.ts": "junit",
			"tests/cli/c.test.ts": "default",
			"tests/fleet-guard/d.test.ts": "committed",
		});
		expect(half.data.weights_ms).toEqual({
			"tests/cli/a.test.ts": 4000,
			"tests/cli/b.test.ts": 2000,
			"tests/cli/c.test.ts": 10000,
			"tests/fleet-guard/d.test.ts": 30000,
		});
		expect(half.data.missing_from_artifact).toEqual(["tests/cli/c.test.ts", "tests/fleet-guard/d.test.ts"]);
		await assertPlan(half.out, half.data);
	} finally {
		scratch.cleanup();
	}
});

// Same scoped candidate in both runs. The parent plant must actually reach its slow test, not just reject the policy.
test("main release set excludes measured slow tests and binds its digest to a complete verdict", async () => {
	const scratch = ownedTmp("full-suite-long-tier", { bead: "ompkit-vsg6s" });
	const repo = join(scratch.path, "repo");
	const cache = join(scratch.path, "cache");
	for (const dir of [".github", "scripts", "tests/cli", "tests/scripts"]) mkdirSync(join(repo, dir), { recursive: true });
	const env = { ...process.env, OMP_KIT_OMP_SRC_FETCH: "0", FULL_SUITE_JOBS: "1", FULL_SUITE_REMOTE: "0" };
	const run = async (argv: string[], cwd = repo, executionEnv: Record<string, string | undefined> = env) => {
		const result = await runFixtureAsync(argv, { cwd, env: executionEnv, floor_s: 30 });
		return { rc: result.rc, out: text(result.stdout), err: text(result.stderr) };
	};
	const git = async (...args: string[]) => {
		const result = await run(["git", ...args]);
		expect(result.rc, result.err).toBe(0);
		return result.out.trim();
	};
	const judge = async (remote: string | null = "0", judgePath = process.env.LONGTIER_RUNNER_UNDER_TEST ?? runner, verdicts = cache) => {
		const executionEnv: Record<string, string | undefined> = { ...env };
		if (remote === null) delete executionEnv.FULL_SUITE_REMOTE;
		else executionEnv.FULL_SUITE_REMOTE = remote;
		return run(["sh", judgePath, "--repo", repo, "--commit", "HEAD", "--judge-role", "main", "--cache-dir", verdicts],
			repo, executionEnv);
	};
	const tiers = async (...fast: string[]) => {
		const result = await run(["python3", "-B", "-c", `
from importlib import import_module
import json, sys
store = import_module('full-suite-verdict-store')
fast, slow = json.loads(sys.argv[1])
measurements = {**dict.fromkeys(fast, 10000), **dict.fromkeys(slow, 10001)}
sys.stdout.buffer.write(store.tier_bytes(store.tier_document(
    {'commit': 'a' * 40, 'tree': 'b' * 40, 'verdict_sha256': 'c' * 64}, measurements)))`, JSON.stringify([fast, long])], join(root, "scripts"));
		expect(result.rc, result.err).toBe(0);
		expect(JSON.parse(result.out).long).toEqual([...long].sort());
		return result.out;
	};
	const commit = async (message: string) => {
		await git("add", "-A");
		await git("-c", "user.name=LongTier fixture", "-c", "user.email=long-tier@example.invalid", "commit", "-qm", `[test] ${message}`);
	};
	try {
		// The archived runner advertises the tier protocol; the full judge executes from the source checkout.
		writeFileSync(join(repo, "scripts/full-suite-verdict.sh"), readFileSync(runner));
		writeFileSync(join(repo, "scripts/kitlib-tmp.sh"), readFileSync(join(root, "scripts/kitlib-tmp.sh")));
		writeFileSync(join(repo, short), "#!/bin/sh\nprintf 'SHORT_TIER_RAN\\n'\n");
		writeFileSync(join(repo, long[0]!), "#!/bin/sh\nprintf 'LONG_TIER_PLANT_SHELL\\n'\nexit 4\n");
		writeFileSync(join(repo, long[1]!), 'import { test } from "bun:test"; test("slow Bun", () => { throw Error("LONG_TIER_PLANT_BUN"); });\n');
		writeFileSync(join(repo, long[2]!), "raise ValueError('LONG_TIER_PLANT_PYTHON')\n");
		const generated = await tiers(short);
		writeFileSync(join(repo, manifest), generated);
		await git("init", "-q");
		await commit("exact tier fixture");
		const execution = await judge();
		if (process.env.LONGTIER_RUNNER_UNDER_TEST) {
			const log = readdirSync(cache).filter(file => file.endsWith(".log")).map(file => readFileSync(join(cache, file), "utf8")).join("\n");
			expect(log).toContain("LONG_TIER_PLANT_BUN");
			throw new Error("LONGTIER_PARENT_RAN_EXCLUDED_FILE");
		}
		expect(execution.rc, execution.out + execution.err).toBe(0);
		const verdict = readdirSync(cache).find(file => file.endsWith(".json"))!;
		const path = join(cache, verdict);
		const record = JSON.parse(readFileSync(path, "utf8"));
		expect(record.evidence.files.map((file: { path: string }) => file.path)).toEqual([short]);
		expect(record.evidence.declared_files).toEqual([short]);
		expect(record.evidence.long_tier_manifest_sha256).toBe(createHash("sha256").update(generated).digest("hex"));
		const args = ["python3", store, "require-pass", "--repo", repo, "--tree", await git("rev-parse", "HEAD^{tree}"),
			"--role", "main", "--cache-dir", cache, "--judge-root", root, "--suite-root", repo];
		expect(await run(args)).toEqual({ rc: 0, out: "PASS\n", err: "" });
		writeFileSync(path, JSON.stringify({ ...record, evidence: { ...record.evidence, long_tier_manifest_sha256: "0".repeat(64) } }));
		expect(await run(args)).toEqual({ rc: 1, out: "MISS\n", err: "" });
		const tampered = JSON.parse(generated);
		tampered.long.push(short);
		writeFileSync(join(repo, manifest), JSON.stringify(tampered, null, 2) + "\n");
		await commit("tampered tier fixture");
		const refused = await judge();
		expect(refused.rc).toBe(2);
		expect(refused.err).toContain("release tier manifest differs from the generated timing projection");
		await git("rm", "-q", manifest);
		await commit("tier-aware source with missing manifest");
		const missing = await judge();
		expect(missing.rc).toBe(2);
		expect(missing.err).toContain("RELEASE_TIER_INVALID");

		const witness = join(scratch.path, "linux-entered");
		writeFileSync(join(repo, linux), `from pathlib import Path\nPath(${JSON.stringify(witness)}).write_text("entered")\n`);
		mkdirSync(join(repo, ".github"), { recursive: true });
		writeFileSync(join(repo, manifest), await tiers(short, linux));
		await commit("exact release set with one Linux test");
		const before = readdirSync(cache).filter(file => file.endsWith(".json") || file.endsWith(".log")).sort();
		const guardParent = process.env.LONGTIER_GUARD_UNDER_TEST;
		if (guardParent) {
			const planted = await judge("0", guardParent);
			expect(readFileSync(witness, "utf8"), planted.out + planted.err).toBe("entered");
			throw new Error("REMOTE_OFF_PARENT_STARTED_LINUX");
		}
		// The source is sealed and the three environment cases are independent. Distinct stores
		// also isolate their suite leases; wait for all children before cleaning the fixture.
		const modes = ["0", null, "unexpected"];
		const refusals = await Promise.allSettled(modes.map(async (value, index) => {
			const verdicts = join(cache, `refusal-${index}`);
			return { verdicts, stopped: await judge(value, runner, verdicts) };
		}));
		for (const refusal of refusals) {
			if (refusal.status === "rejected") throw refusal.reason;
			const { verdicts, stopped } = refusal.value;
			expect(stopped.rc, stopped.out + stopped.err).toBe(75);
			expect(stopped.err).toContain(`RELEASE_WORKER_UNAVAILABLE: remote execution is required for ${linux}; no local fallback`);
			expect(existsSync(witness)).toBe(false);
			expect(readdirSync(verdicts).filter(file => file.endsWith(".json") || file.endsWith(".log"))).toEqual([]);
			expect(readdirSync(cache).filter(file => file.endsWith(".json") || file.endsWith(".log")).sort()).toEqual(before);
		}
	} finally {
		scratch.cleanup();
	}
}, fixtureDeadlineS(80) * 1_000);
