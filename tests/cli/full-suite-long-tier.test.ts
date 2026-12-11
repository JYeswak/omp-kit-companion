import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";

const root = resolve(import.meta.dir, "../..");
const runner = join(root, "scripts/full-suite-verdict.sh");
const store = join(root, "scripts/full-suite-verdict-store.py");
const manifest = ".github/release-test-tiers.json";
const short = "tests/cli/fast.test.sh";
const long = ["tests/cli/slow.test.sh", "tests/cli/slow.test.ts", "tests/scripts/slow_test.py"];
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

// Same scoped candidate in both runs. The parent plant must actually reach its slow test, not just reject the policy.
test("main release set excludes measured slow tests and binds its digest to a complete verdict", async () => {
	const scratch = ownedTmp("full-suite-long-tier", { bead: "ompkit-vsg6s" });
	const repo = join(scratch.path, "repo");
	const cache = join(scratch.path, "cache");
	for (const dir of [".github", "scripts", "tests/cli", "tests/scripts"]) mkdirSync(join(repo, dir), { recursive: true });
	const env = { ...process.env, OMP_KIT_OMP_SRC_FETCH: "0", FULL_SUITE_JOBS: "1", FULL_SUITE_REMOTE: "0" };
	const run = async (argv: string[], cwd = repo) => {
		const result = await runFixtureAsync(argv, { cwd, env, floor_s: 30 });
		return { rc: result.rc, out: text(result.stdout), err: text(result.stderr) };
	};
	const git = async (...args: string[]) => {
		const result = await run(["git", ...args]);
		expect(result.rc, result.err).toBe(0);
		return result.out.trim();
	};
	const judge = async () => run(["sh", process.env.LONGTIER_RUNNER_UNDER_TEST ?? runner,
		"--repo", repo, "--commit", "HEAD", "--judge-role", "main", "--cache-dir", cache]);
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
		const generated = await run(["python3", "-B", "-c", `
from importlib import import_module
import sys
store = import_module('full-suite-verdict-store')
measurements = {sys.argv[1]: 10000, **{path: 10001 for path in sys.argv[2:]}}
sys.stdout.buffer.write(store.tier_bytes(store.tier_document(
    {'commit': 'a' * 40, 'tree': 'b' * 40, 'verdict_sha256': 'c' * 64}, measurements)))`, short, ...long], join(root, "scripts"));
		expect(generated.rc, generated.err).toBe(0);
		expect(JSON.parse(generated.out).long).toEqual([...long].sort());
		writeFileSync(join(repo, manifest), generated.out);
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
		expect(record.evidence.long_tier_manifest_sha256).toBe(createHash("sha256").update(generated.out).digest("hex"));
		const args = ["python3", store, "require-pass", "--repo", repo, "--tree", await git("rev-parse", "HEAD^{tree}"),
			"--role", "main", "--cache-dir", cache, "--judge-root", root, "--suite-root", repo];
		expect(await run(args)).toEqual({ rc: 0, out: "PASS\n", err: "" });
		writeFileSync(path, JSON.stringify({ ...record, evidence: { ...record.evidence, long_tier_manifest_sha256: "0".repeat(64) } }));
		expect(await run(args)).toEqual({ rc: 1, out: "MISS\n", err: "" });
		const tampered = JSON.parse(generated.out);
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
	} finally {
		scratch.cleanup();
	}
}, fixtureDeadlineS(80) * 1_000);
