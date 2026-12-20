import { afterAll, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { cpus } from "node:os";
import { join } from "node:path";
import { cleanupAllOwnedTmp } from "../../src/kitlib/tmp.ts";
import { configure, entry, fixture, forgeHealthyStatfs, heavyEnv, invoke, seedJob, waitForLedgerState } from "./heavy-fixtures.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";

const deadline = fixtureDeadlineS(30) * 1_000;

afterAll(cleanupAllOwnedTmp);

async function runProbe(root: string, load1: number, priority?: "release") {
	const flags = priority === undefined ? [] : ["--priority", priority];
	const result = await runFixtureAsync([process.execPath, "--preload", forgeHealthyStatfs, entry,
		"heavy", ...flags, "--no-wait", "--", "sh", "-c", "printf admitted"], {
		cwd: root, env: heavyEnv(root, { OMP_KIT_HEAVY_FAKE_LOAD1: String(load1), OMP_KIT_HEAVY_MAX_WAIT_S: "" }),
		floor_s: 30, label: "release-priority scheduler fixture",
	});
	const output = new TextDecoder().decode(result.stdout);
	return { code: result.rc, timeout: result.timed_out, ran: output.includes("admitted"), stderr: new TextDecoder().decode(result.stderr) };
}

test("RELPRIORITY1 admits a release below its ceiling and refuses it at the ceiling", async () => {
	const root = fixture();
	configure(root, { slots: 1 });
	const allowed = await runProbe(root, 100, "release");
	expect(allowed).toMatchObject({ code: 0, timeout: false, ran: true });
	for (const load1 of [120, 125]) {
		const refused = await runProbe(root, load1, "release");
		expect(refused).toMatchObject({ code: 75, timeout: false, ran: false, stderr: expect.stringContaining("release ceiling 120.00") });
	}
}, deadline);

test("RELPRIORITY1 configuration may lower, but never raise, the release ceiling", async () => {
	const root = fixture();
	configure(root, { slots: 1, release_load1_max: 200 });
	const unsafe = await runProbe(root, 125, "release");
	expect(unsafe).toMatchObject({ code: 2, timeout: false, ran: false });
	expect(unsafe.stderr).toContain("release_load1_max must be greater than 0 and at most 120");

	configure(root, { slots: 1, release_load1_max: 100 });
	const below = await runProbe(root, 99, "release");
	expect(below).toMatchObject({ code: 0, timeout: false, ran: true });
	const boundary = await runProbe(root, 100, "release");
	expect(boundary).toMatchObject({ code: 75, timeout: false, ran: false });
	expect(boundary.stderr).toContain("release ceiling 100.00");
}, deadline);

test("RELPRIORITY1 native lease check admits only a real ancestor with the requested label", async () => {
	const root = fixture();
	configure(root, { slots: 1 });
	const absent = await invoke(root, ["heavy", "check-lease", "local-release"], { OMP_KIT_HEAVY_SLOT: "" });
	expect(absent.code, absent.stderr).toBe(4);
	expect(absent.stderr).toContain("HEAVY_LEASE_UNPROVED");
	// The ledger records the admitted shell. The verifier is its child, not the
	// recorded process itself, so the real ancestor check must pass.
	const check = ["sh", "-c", '"$@"; rc=$?; exit "$rc"', "check", process.execPath, entry,
		"heavy", "check-lease", "local-release"];
	const sameLease = await invoke(root, ["heavy", "--label", "local-release", "--", ...check], { OMP_KIT_HEAVY_SLOT: "" });
	expect(sameLease.code, sameLease.stderr).toBe(0);
	const wrongLabel = await invoke(root, ["heavy", "--label", "ordinary", "--", ...check], { OMP_KIT_HEAVY_SLOT: "" });
	expect(wrongLabel.code, wrongLabel.stderr).toBe(4);
	expect(wrongLabel.stderr).toContain("HEAVY_LEASE_UNPROVED");
	const requireRelease = [...check, "--priority", "release"];
	const ordinary = await invoke(root, ["heavy", "--label", "local-release", "--", ...requireRelease], { OMP_KIT_HEAVY_SLOT: "" });
	expect(ordinary.code, ordinary.stderr).toBe(4);
	expect(ordinary.stderr).toContain("HEAVY_LEASE_UNPROVED");
	const invalid = await invoke(root, ["heavy", "check-lease", "local-release", "--priority", "ordinary"]);
	expect(invalid.code, invalid.stderr).toBe(2);
	expect(invalid.stderr).toContain("INVALID_HEAVY_PRIORITY");
	// An empty label used to match a lease-less process and exit 0 (a fail-open guard).
	const empty = await invoke(root, ["heavy", "check-lease", ""], { OMP_KIT_HEAVY_SLOT: "" });
	expect(empty.code, empty.stderr).toBe(2);
	expect(empty.stderr).toContain("MISSING_ARGUMENT");
	const blank = await invoke(root, ["heavy", "check-lease", "   "], { OMP_KIT_HEAVY_SLOT: "" });
	expect(blank.code, blank.stderr).toBe(2);
	expect(blank.stderr).toContain("MISSING_ARGUMENT");
	const release = await invoke(root, ["heavy", "--priority", "release", "--label", "local-release", "--", ...requireRelease], { OMP_KIT_HEAVY_SLOT: "" });
	expect(release.code, release.stderr).toBe(0);
	await waitForLedgerState(root, "empty", 1_000);
}, deadline);

test("RELPRIORITY1 keeps the ordinary machine load ceiling", async () => {
	const root = fixture();
	configure(root, { slots: 1 });
	const result = await runProbe(root, Math.ceil(cpus().length * 3.75));
	expect(result).toMatchObject({ code: 75, timeout: false, ran: false });
	expect(result.stderr).toContain("at or above hard bound");
}, deadline);

test("RELPRIORITY1 takes the free slot ahead of older normal waiters without widening capacity", async () => {
	const root = fixture();
	configure(root, { slots: 1 });
	await seedJob(root, { id: "earlier-1", state: "queued" });
	await seedJob(root, { id: "earlier-2", state: "queued" });
	const ordinary = await runProbe(root, 0.5);
	expect(ordinary).toMatchObject({ code: 75, timeout: false, ran: false });
	const release = await runProbe(root, 0.5, "release");
	expect(release).toMatchObject({ code: 0, timeout: false, ran: true });
	await seedJob(root, { id: "running", state: "running" });
	const occupied = await runProbe(root, 0.5, "release");
	expect(occupied).toMatchObject({ code: 75, timeout: false, ran: false, stderr: expect.stringContaining("all 1 heavy-work slot") });
}, deadline);

test("RELPRIORITY1 a release above its configured ceiling cannot block an eligible ordinary job", async () => {
	const root = fixture();
	configure(root, { slots: 1, release_load1_max: 1 });
	const jobs = await seedJob(root, { id: "release-first", state: "queued" });
	const row = join(jobs, "release-first.json");
	const release = JSON.parse(readFileSync(row, "utf8"));
	writeFileSync(row, JSON.stringify({ ...release, priority: "release" }));
	const ordinary = await runProbe(root, 2);
	expect(ordinary).toMatchObject({ code: 0, timeout: false, ran: true });
	const refused = await runProbe(root, 2, "release");
	expect(refused).toMatchObject({ code: 75, timeout: false, ran: false, stderr: expect.stringContaining("release ceiling 1.00") });
}, deadline);
