// RELEASEK1: exact main-role release qualification K evidence. Kept in its own module so the
// remote suite test file stays inside the module-size ceiling; full-suite-remote.test.ts imports it.
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { createHistoricalReleaseFixture, createKFixture, requirePassWithStore, runKFixture } from "./release-k-fixture.ts";

const repoRoot = resolve(import.meta.dir, "../..");
const verdict = join(repoRoot, "scripts", "full-suite-verdict.sh");
const storeUnderTest = process.env.FULL_SUITE_STORE ?? join(repoRoot, "scripts", "full-suite-verdict-store.py");
const CASE_MS = fixtureDeadlineS(240) * 1_000;
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

test("exact release K: mixed-platform authenticated proof passes and missing, mismatched, duplicated, batched-away, RED and incomplete proofs refuse", async () => {
	const scratch = ownedTmp("release-k-exact", { root: join(repoRoot, "var", "agent-tmp"), bead: "ompkit-release-k-proof-xblfu" });
	const full = await createKFixture("full", "full", storeUnderTest, scratch.path);
	const clone = (label: string, mutate: (record: Record<string, any>) => void): string => {
		const cache = join(scratch.path, `cache-${label}`);
		mkdirSync(cache, { recursive: true });
		const record = JSON.parse(readFileSync(full.recordPath, "utf8"));
		mutate(record);
		const name = full.recordPath.split("/").pop()!;
		writeFileSync(join(cache, name), JSON.stringify(record));
		writeFileSync(join(cache, name.slice(0, -5) + ".log"), readFileSync(full.recordPath.slice(0, -5) + ".log"));
		return cache;
	};
	expect(await requirePassWithStore(storeUnderTest, full)).toEqual({ rc: 0, out: "PASS" });
	const missing = clone("missing", record => { delete record.evidence.k; });
	// The same K-absent record stays valid for the legacy/unenrolled reader.
	expect(await requirePassWithStore(storeUnderTest, full, { cache: missing })).toEqual({ rc: 0, out: "PASS" });
	const refusedMissing = await requirePassWithStore(storeUnderTest, full, { cache: missing, enrolled: true });
	expect(refusedMissing.out).toContain("K_EVIDENCE_MISSING");
	expect(refusedMissing.rc).toBe(1);
	expect(await requirePassWithStore(storeUnderTest, full, { enrolled: true })).toEqual({ rc: 0, out: "PASS" });

	const mismatched = clone("mismatched", record => { record.evidence.k.parent = "0".repeat(40); });
	const refusedMismatch = await requirePassWithStore(storeUnderTest, full, { cache: mismatched, enrolled: true });
	expect(refusedMismatch.rc).toBe(1);
	expect(refusedMismatch.out).toContain("K_EVIDENCE_MISMATCHED");

	const linuxWrongPlatform = clone("platform", record => { record.evidence.k.rows[0].origin = "local"; });
	const refusedPlatform = await requirePassWithStore(storeUnderTest, full, { cache: linuxWrongPlatform, enrolled: true });
	expect(refusedPlatform.rc).toBe(1);
	expect(refusedPlatform.out).toContain("K_EVIDENCE_MISMATCHED");

	const duplicated = clone("duplicated", record => { record.evidence.k.rows.push({ ...record.evidence.k.rows[0] }); });
	const refusedDuplicate = await requirePassWithStore(storeUnderTest, full, { cache: duplicated, enrolled: true });
	expect(refusedDuplicate.rc).toBe(1);
	expect(refusedDuplicate.out).toContain("K_EVIDENCE_DUPLICATED");

	const batchedAway = clone("batched-away", record => {
		record.evidence.k.selection = record.evidence.k.selection.filter((path: string) => path !== "tests/cli/base.test.ts");
		record.evidence.k.obligations = record.evidence.k.obligations.filter((row: any) => row.commit === full.commit);
		record.evidence.k.rows = record.evidence.k.rows.filter((row: any) => row.path !== "tests/cli/base.test.ts");
	});
	const refusedBatched = await requirePassWithStore(storeUnderTest, full, { cache: batchedAway, enrolled: true });
	expect(refusedBatched.rc).toBe(1);
	expect(refusedBatched.out).toContain("K_EVIDENCE_BATCHED_AWAY");

	const red = clone("red", record => { record.evidence.k.rows[0].rc = 1; });
	const refusedRed = await requirePassWithStore(storeUnderTest, full, { cache: red, enrolled: true });
	expect(refusedRed.rc).toBe(1);
	expect(refusedRed.out).toContain("K_EVIDENCE_RED");

	const incomplete = clone("incomplete", record => { record.evidence.k.rows.pop(); });
	const refusedIncomplete = await requirePassWithStore(storeUnderTest, full, { cache: incomplete, enrolled: true });
	expect(refusedIncomplete.rc).toBe(1);
	expect(refusedIncomplete.out).toContain("K_EVIDENCE_INCOMPLETE");

	const empty = await createKFixture("empty", "empty", storeUnderTest, scratch.path);
	expect(await requirePassWithStore(storeUnderTest, empty, { enrolled: true })).toEqual({ rc: 0, out: "PASS" });
	const emptyCache = join(scratch.path, "cache-empty-untrusted");
	mkdirSync(emptyCache, { recursive: true });
	const untrustedEmpty = JSON.parse(readFileSync(empty.recordPath, "utf8"));
	untrustedEmpty.evidence.k.explicit_empty = false;
	const emptyName = empty.recordPath.split("/").pop()!;
	writeFileSync(join(emptyCache, emptyName), JSON.stringify(untrustedEmpty));
	writeFileSync(join(emptyCache, emptyName.slice(0, -5) + ".log"), readFileSync(empty.recordPath.slice(0, -5) + ".log"));
	const refusedEmpty = await requirePassWithStore(storeUnderTest, empty, { cache: emptyCache, enrolled: true });
	expect(refusedEmpty.rc).toBe(1);
	expect(refusedEmpty.out).toContain("K_EVIDENCE_INCONSISTENT");

	// The exact main-role producer composes the explicit trusted empty selection when no copies are owed.
	const producedCache = join(scratch.path, "cache-produced-empty");
	mkdirSync(producedCache, { recursive: true });
	const produced = await runKFixture(["sh", verdict, "--repo", empty.repo, "--commit", empty.commit, "--judge-role", "main",
		"--cache-dir", producedCache], empty.repo, { ...empty.env, FULL_SUITE_REMOTE: "0" }, 120);
	expect(produced.rc, `${text(produced.stdout)}\n${text(produced.stderr)}`).toBe(0);
	const producedName = readdirSync(producedCache).find(name => name.endsWith(".json") && !name.startsWith("."));
	expect(producedName).toBeDefined();
	const producedRecord = JSON.parse(readFileSync(join(producedCache, producedName!), "utf8"));
	expect(producedRecord.evidence.k).toMatchObject({
		commit: empty.commit, tree: empty.tree, parent: empty.parent, selection: [], explicit_empty: true, rows: [],
	});
	expect(await requirePassWithStore(storeUnderTest, empty, { cache: producedCache, enrolled: true }))
		.toEqual({ rc: 0, out: "PASS" });
}, CASE_MS);

test("exact release K: tier-aware main selection and platforms exclude long-tier files and validate enrolled records", async () => {
	const scratch = ownedTmp("release-k-tiered", { root: join(repoRoot, "var", "agent-tmp"), bead: "ompkit-release-k-proof-xblfu" });
	const tiered = await createKFixture("tiered", "tiered", storeUnderTest, scratch.path);
	const required = await runKFixture(["python3", "-B", storeUnderTest, "k-required", "--repo", tiered.repo,
		"--commit", tiered.commit], tiered.repo, tiered.env, 30);
	expect(required.rc, text(required.stderr)).toBe(0);
	const requirements = JSON.parse(text(required.stdout).trim()) as { selection: string[]; platforms: Record<string, string> };
	expect(requirements.selection).toEqual(["tests/cli/linux.test.ts", "tests/cli/release-local.test.ts"]);
	expect(requirements.platforms).toEqual({
		"tests/cli/linux.test.ts": "linux",
		"tests/cli/release-local.test.ts": "darwin",
	});
	expect(tiered.record.evidence.k.selection).toEqual(requirements.selection);
	expect(await requirePassWithStore(storeUnderTest, tiered)).toEqual({ rc: 0, out: "PASS" });
	expect(await requirePassWithStore(storeUnderTest, tiered, { enrolled: true })).toEqual({ rc: 0, out: "PASS" });
}, CASE_MS);

test("exact release K: historical release tree readback and cached-verdict reuse keep the legacy reader call", async () => {
	const scratch = ownedTmp("release-k-historical", { root: join(repoRoot, "var", "agent-tmp"), bead: "ompkit-release-k-proof-xblfu" });
	const historical = await createHistoricalReleaseFixture("historical", scratch.path);
	const env = { ...historical.env, FULL_SUITE_VERDICT_CACHE_DIR: historical.cache,
		TMPDIR: scratch.path, HISTORICAL_RUN_MARKER: historical.marker };
	const readback = await runKFixture(["sh", historical.releaseVerdict, "--commit", historical.commit,
		"--no-fetch", "--readback"], historical.repo, env, 60);
	expect(readback.rc, `${text(readback.stdout)}\n${text(readback.stderr)}`).toBe(0);
	const lines = text(readback.stdout).trim().split("\n");
	expect(JSON.parse(lines[lines.length - 1]!)).toEqual({ result: "PASS" });
	const reuse = await runKFixture(["sh", historical.releaseVerdict, "--commit", historical.commit,
		"--no-fetch"], historical.repo, env, 60);
	expect(reuse.rc, `${text(reuse.stdout)}\n${text(reuse.stderr)}`).toBe(0);
	expect(text(reuse.stdout)).toContain("VERDICT reusing exact-tree main PASS");
	expect(existsSync(historical.marker)).toBe(false);
}, CASE_MS);
