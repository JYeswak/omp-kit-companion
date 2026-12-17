import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { exactParentRun, exactParentSetup, expectUnpublished } from "./land-exact-parent.helpers.ts";
import { exactParentCandidateGate as currentGate, parentAdmission, parentGateDeadlineMs } from "../../src/land.ts";
import { command, git, LAND_DEFAULT_TIMEOUT_MS, remoteHead, responseCode, scratch } from "./private-index-land.helpers.ts";

setDefaultTimeout(LAND_DEFAULT_TIMEOUT_MS);

// The legacy branch records entry into the expensive lane without sleeping through a test timeout.
// A plant must reach that branch; a broken setup or an early refusal does not prove the regression.
function admissionParent(terminal: string): string {
	const heavy = join(scratch, `legacy-gate-${globalThis.fixtureNumber++}`);
	return [
		"# omp-kit land-admission v1",
		"if [ \"$1\" != --admission ]; then",
		`  : > ${JSON.stringify(heavy)}`,
		"  printf 'FRESH-GATE: GREEN commit=%s\\n' \"$2\"",
		"  exit 0",
		"fi",
		"[ \"$2\" = --commit ] && [ \"$4\" = --base ] || exit 2",
		terminal,
	].join("\n");
}

test("bounded-admission publishes the hosted candidate without entering the legacy test lane", () => {
	const heavy = join(scratch, `legacy-gate-${globalThis.fixtureNumber}`);
	const setup = exactParentSetup(null, admissionParent("printf 'FRESH-GATE: ADMISSION PASS commit=%s base=%s\\n' \"$3\" \"$5\""));
	setup.env.OMP_KIT_RELEASE_VERDICT = "";
	// Fixture land runs must not depend on the host's ambient free space; the disk floor stays on for real
	// lands and is covered by tests/cli/disk-stage.test.ts.
	setup.env.OMP_KIT_DISK_FLOOR_PCT = "0";
	const outcome = exactParentRun(setup, setup.reviewed);
	expect(outcome.status, JSON.stringify(outcome.body)).toBe(0);
	expect(remoteHead(setup.work)).toBe(setup.reviewed);
	const data = outcome.body.data as {
		timing_ms: { total: number; tip_lock: number; attempts: Record<string, number>[] };
		convergence: { transport_ms: { push: number; hosted_verify: number } };
		phases: { publication: string; observed_publication_head: string };
		release_qualification: string;
	};
	const { total, tip_lock, attempts } = data.timing_ms;
	expect(data.phases.publication).toBe("APPLIED");
	expect(data.phases.observed_publication_head).toBe(setup.reviewed);
	expect(data.release_qualification).toBe("DEFERRED_TO_RELEASE");
	expect(attempts).toHaveLength(1);
	const attempt = attempts[0]!;
	for (const stage of ["parent_export", "admission", "checkout_construct", "publication", "canonical_catch_up", "post_push_evidence", "checkout_release"]) {
		expect(attempt[stage]).toBeGreaterThan(0);
	}
	expect(total).toBeGreaterThanOrEqual(tip_lock + Object.values(attempt).reduce((sum, elapsed) => sum + elapsed, 0));
	const transport = data.convergence.transport_ms;
	expect(transport.push).toBeGreaterThan(0);
	expect(transport.hosted_verify).toBeGreaterThan(0);
	expect(transport.push + transport.hosted_verify).toBeLessThanOrEqual(attempt.publication!);
	const ledger = join(setup.work, ".git", "omp-kit", "land-tip-events.jsonl");
	const rows = existsSync(ledger)
		? readFileSync(ledger, "utf8").trim().split("\n").map((line) => JSON.parse(line))
		: [];
	const published = rows.filter((row) => row.event === "PUBLISHED");
	expect(published).toHaveLength(1);
	expect(published[0]).toMatchObject({
		base: setup.base, candidate: setup.reviewed, mode: "exact-parent", timing_ms: data.timing_ms, transport_ms: transport,
	});
	expect(published[0].elapsed_ms).toBeGreaterThan(0);
	expect(existsSync(heavy)).toBe(false);
});

test("bounded-admission refuses an old green, a wrong identity, or a failed required guard", () => {
	for (const terminal of [
		"printf 'FRESH-GATE: GREEN commit=%s\\n' \"$3\"",
		`printf 'FRESH-GATE: ADMISSION PASS commit=%s base=%s\\n' "$3" ${"0".repeat(40)}`,
		"printf 'FRESH-GATE: RED: required contract refused\\n' >&2; exit 1",
	]) {
		const setup = exactParentSetup(null, admissionParent(terminal));
		setup.env.OMP_KIT_DISK_FLOOR_PCT = "0";
		const outcome = exactParentRun(setup, setup.reviewed);
		expect(outcome.status, JSON.stringify(outcome.body)).not.toBe(0);
		expect(JSON.stringify(outcome.body.errors)).toContain("LAND_PUBLICATION_REFUSED");
		expect(remoteHead(setup.work)).toBe(setup.base);
		const data = outcome.body.data as { timing_ms: { attempts: Record<string, number>[] }; convergence?: unknown };
		expect(data.timing_ms.attempts[0]?.admission).toBeGreaterThan(0);
		expect(data.timing_ms.attempts[0]).not.toHaveProperty("publication");
		expect(data.convergence).toBeUndefined();
		expectUnpublished(setup, setup.reviewed);
	}
});

test("bounded-admission refuses a required guard that never completes without opening a publication checkout", () => {
	const setup = exactParentSetup(null, admissionParent([
		"sleep 60",
		"printf 'FRESH-GATE: ADMISSION PASS commit=%s base=%s\\n' \"$3\" \"$5\"",
	].join("\n")));
	const outcome = command(setup.work, ["--exact-parent", setup.reviewed, "--apply", "--yes"], setup.hold, {
		amDir: setup.fakeBin,
		gitEnv: { ...setup.env, OMP_KIT_DISK_FLOOR_PCT: "0", OMP_KIT_LAND_EXACT_GATE_DEADLINE_S: "2" },
	});
	expect(responseCode(outcome.body)).toBe("LAND_PUBLICATION_REFUSED");
	expect(JSON.stringify(outcome.body.errors)).toContain("within the admission budget");
	expect(remoteHead(setup.work)).toBe(setup.base);
	expectUnpublished(setup, setup.reviewed);
	expect(readFileSync(setup.calls, "utf8")).toBe("");
});

// A gate that outlives the old 30 s cap is covered by parentGateDeadlineMs below without sleeping past
// the hosted per-test budget; the end-to-end cases use short gates to prove the deadline reaches the child.
const shortGateParent = (sleepSeconds: number) => admissionParent([
	`sleep ${sleepSeconds}`,
	"printf 'FRESH-GATE: ADMISSION PASS commit=%s base=%s\\n' \"$3\" \"$5\"",
].join("\n"));

test("LANDADMITCAP1: a v1 parent gate gets the caller's declared deadline, not the 30 s policy-read cap", () => {
	// The regression: the old code used min(30 s, requested). A 60 s call is 60 s, not 30 s.
	expect(parentGateDeadlineMs(60)).toBe(60_000);
	expect(parentGateDeadlineMs(60)).toBeGreaterThan(30_000);
	expect(parentGateDeadlineMs(undefined)).toBe(2_400_000);
	expect(parentGateDeadlineMs(0)).toBe(2_400_000);
	expect(parentGateDeadlineMs(99999)).toBe(7_200_000);

	// End to end: a 3 s gate under a 10 s declared deadline publishes.
	const published = exactParentSetup(null, shortGateParent(3));
	const outcome = command(published.work, ["--exact-parent", published.reviewed, "--apply", "--yes"], published.hold, {
		amDir: published.fakeBin,
		// The fixture's land runs must not depend on the host's ambient free space; the floor stays on for real lands.
		gitEnv: { ...published.env, OMP_KIT_RELEASE_VERDICT: "", OMP_KIT_DISK_FLOOR_PCT: "0", OMP_KIT_LAND_EXACT_GATE_DEADLINE_S: "10" },
	});
	expect(outcome.status, JSON.stringify(outcome.body)).toBe(0);
	expect(remoteHead(published.work)).toBe(published.reviewed);
});

test("LANDADMITCAP1 wiring: parentAdmission gives a v1 parent gate the declared deadline, not the 30 s read limit", () => {
	// A tiny git repo whose parent gate advertises v1: the cap would show up here as 30_000 ms.
	const dir = join(scratch, `admit-deadline-${globalThis.fixtureNumber++}`);
	mkdirSync(join(dir, "scripts"), { recursive: true });
	writeFileSync(join(dir, "scripts", "fresh-gate.sh"), "#!/bin/sh\n# omp-kit land-admission v1\nexit 0\n", { mode: 0o755 });
	git(dir, ["init", "-q", "-b", "main"], true);
	git(dir, ["add", "scripts/fresh-gate.sh"], true);
	git(dir, ["-c", "user.name=Fixture", "-c", "user.email=fixture@invalid.example", "-c", "core.hooksPath=/dev/null", "commit", "-qm", "parent gate [test]"], true);
	const base = git(dir, ["rev-parse", "HEAD"], true).trim();
	const prior = process.env.OMP_KIT_LAND_EXACT_GATE_DEADLINE_S;
	process.env.OMP_KIT_LAND_EXACT_GATE_DEADLINE_S = "60";
	try {
		const startedAt = Math.floor(performance.now());
		const verdict = parentAdmission(dir, base, startedAt);
		expect(verdict.readable).toBe(true);
		expect(verdict.deadlineAt! - startedAt).toBe(60_000);
	} finally {
		if (prior === undefined) delete process.env.OMP_KIT_LAND_EXACT_GATE_DEADLINE_S;
		else process.env.OMP_KIT_LAND_EXACT_GATE_DEADLINE_S = prior;
	}
});

test("LANDADMITCAP1 plant: the same gate under a 2 s declared deadline still refuses on the budget", () => {
	const refusedSetup = exactParentSetup(null, shortGateParent(8));
	const refused = command(refusedSetup.work, ["--exact-parent", refusedSetup.reviewed, "--apply", "--yes"], refusedSetup.hold, {
		amDir: refusedSetup.fakeBin,
		gitEnv: { ...refusedSetup.env, OMP_KIT_RELEASE_VERDICT: "", OMP_KIT_DISK_FLOOR_PCT: "0", OMP_KIT_LAND_EXACT_GATE_DEADLINE_S: "2" },
	});
	expect(responseCode(refused.body)).toBe("LAND_PUBLICATION_REFUSED");
	expect(JSON.stringify(refused.body.errors)).toContain("within the admission budget");
	expect(remoteHead(refusedSetup.work)).toBe(refusedSetup.base);
	expectUnpublished(refusedSetup, refusedSetup.reviewed);
});

test.each([true, false])("admission timeout retains bounded progress without publication (matching terminal: %s)", matches => {
	const setup = exactParentSetup(null, admissionParent([
		"printf '%s\\n' '== notes' '== staged' 'fixture-output-do-not-return'",
		`printf 'FRESH-GATE: ADMISSION PASS commit=%s base=%s\\n' "$3" ${matches ? '"$5"' : "0".repeat(40)}`,
		"sleep 60",
	].join("\n")));
	const outcome = command(setup.work, ["--exact-parent", setup.reviewed, "--apply", "--yes"], setup.hold, {
		amDir: setup.fakeBin, gitEnv: { ...setup.env, OMP_KIT_DISK_FLOOR_PCT: "0", OMP_KIT_LAND_EXACT_GATE_DEADLINE_S: "2" },
	});
	expect(responseCode(outcome.body)).toBe("LAND_PUBLICATION_REFUSED");
	expect(outcome.body.data).toMatchObject({
		admission_timeout: {
			step: "parent_gate", last_observed_stage: "staged", matching_terminal_seen: matches, child_timed_out: true,
			child_elapsed_ms: expect.any(Number), parent_cleanup_ms: expect.any(Number),
		},
	});
	expect(JSON.stringify(outcome.body)).not.toContain("fixture-output-do-not-return");
	expect(readFileSync(setup.calls, "utf8")).toBe("");
	expect(remoteHead(setup.work)).toBe(setup.base);
	expectUnpublished(setup, setup.reviewed);
});

test.each(["absent", "expired-required", "failed-required"] as const)("LANDNOSCRIPT1: %s preserves the exact push decision after admission", state => {
	const marker = join(scratch, `land-required-${globalThis.fixtureNumber++}`);
	const pushCheck = state === "absent" ? undefined : `#!/bin/sh\nprintf started > ${JSON.stringify(marker)}\nexit 1\n`;
	const setup = exactParentSetup(null, admissionParent("printf 'FRESH-GATE: ADMISSION PASS commit=%s base=%s\\n' \"$3\" \"$5\""), pushCheck);
	const late = state !== "failed-required";
	if (late) {
		const ovnfs = join(setup.fakeBin, "ovnfs");
		writeFileSync(ovnfs, readFileSync(ovnfs, "utf8").replace("  new)\n", "  new)\n    sleep 5\n"));
	}
	const outcome = command(setup.work, ["--exact-parent", setup.reviewed, "--apply", "--yes"], setup.hold, {
		amDir: setup.fakeBin,
		gitEnv: { ...setup.env, OMP_KIT_RELEASE_VERDICT: "", OMP_KIT_DISK_FLOOR_PCT: "0", OMP_KIT_LAND_EXACT_GATE_DEADLINE_S: late ? "4" : "30" },
	});
	const data = outcome.body.data as {
		check: { status: string; reason?: string; candidate_sha: string | null; checked_sha: string | null };
		phases: { observed_publication_head: string };
		release_qualification?: string;
		timing_ms: { attempts: { checkout_construct: number }[] };
	};
	if (late) expect(data.timing_ms.attempts[0]?.checkout_construct).toBeGreaterThan(4000);
	if (state === "absent") {
		expect(outcome.status, JSON.stringify(outcome.body.errors)).toBe(0);
		expect(data.check).toMatchObject({ status: "SKIP", reason: "unregistered", candidate_sha: setup.reviewed, checked_sha: null });
		expect(data.release_qualification).toBe("DEFERRED_TO_RELEASE");
		expect(data.phases.observed_publication_head).toBe(setup.reviewed);
		expect(remoteHead(setup.work)).toBe(setup.reviewed);
	} else {
		expect(outcome.status).toBe(late ? 77 : 1);
		expect(responseCode(outcome.body)).toBe(late ? "LAND_CHECK_UNRUN" : "LAND_CHECK_FAILED");
		expect(data.check.status).toBe(late ? "UNRUN" : "FAIL");
		expect(existsSync(marker)).toBe(!late);
		expect(remoteHead(setup.work)).toBe(setup.base);
		expectUnpublished(setup, setup.reviewed);
	}
});

test("parent-admission never enters the retired synchronous test lane", async () => {
	const heavy = join(scratch, `legacy-gate-${globalThis.fixtureNumber}`);
	const setup = exactParentSetup(null, admissionParent("printf 'FRESH-GATE: ADMISSION PASS commit=%s base=%s\\n' \"$3\" \"$5\""));
	// plant-parent.sh supplies the actual predecessor module for this replay.
	const gate = process.env.LAND_MODULE
		? (await import(process.env.LAND_MODULE)).exactParentCandidateGate as typeof currentGate
		: currentGate;
	const refused = await gate(setup.work, setup.reviewed, setup.base);
	expect(refused).toBeNull();
	expect(existsSync(heavy), "LEGACY_TEST_LANE_ENTERED").toBe(false);
});

async function admissionCapsule(kind: "exact" | "wrong-base" | "outside") {
	const outside = kind === "outside" ? "/outside" : "";
	const setup = exactParentSetup(null, admissionParent([
		"capsule=\"$FRESH_GATE_REPO/.git/omp-kit/capsules" + outside + "/20261211T093352Z-23359-staged-$(printf '%.12s' \"$3\")\"",
		"printf 'capsule: %s\\n' \"$capsule\" >&2",
		"printf 'FRESH-GATE: RED: required admission check staged refused the candidate\\n' >&2",
		"exit 1",
	].join("\n")));
	const dir = join(setup.work, ".git", "omp-kit", "capsules" + outside, `20261211T093352Z-23359-staged-${setup.reviewed.slice(0, 12)}`);
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "meta.json"), JSON.stringify({ gate: "staged",
		tree: setup.reviewed, base: kind === "wrong-base" ? "0".repeat(40) : setup.base, log: "log" }));
	writeFileSync(join(dir, "log"), "not returned: PRIVATE_STAGE_LOG_SENTINEL\n");
	const gate = process.env.LAND_MODULE
		? (await import(process.env.LAND_MODULE)).exactParentCandidateGate as typeof currentGate
		: currentGate;
	const refusal = await gate(setup.work, setup.reviewed, setup.base);
	expect(refusal?.code).toBe(1);
	expect(refusal?.errors?.[0]?.code).toBe("LAND_PUBLICATION_REFUSED");
	expect(remoteHead(setup.work)).toBe(setup.base);
	expectUnpublished(setup, setup.reviewed);
	expect(JSON.stringify(refusal)).not.toContain("PRIVATE_STAGE_LOG_SENTINEL");
	return { message: refusal?.errors?.[0]?.remediation, path: join(dir, "log") };
}

test("admission-capsule: a retained witness names the exact log without emitting it", async () => {
	const result = await admissionCapsule("exact");
	expect(result.message).toContain(result.path);
});

test.each(["wrong-base", "outside"] as const)("forged-capsule: %s remains a refusal without a false diagnostic", async kind => {
	const result = await admissionCapsule(kind);
	expect(result.message).not.toContain(result.path);
});