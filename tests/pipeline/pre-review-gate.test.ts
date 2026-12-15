import { expect, test } from "bun:test";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { exactParentRun, exactParentSetup, writeExactParentGate } from "../cli/land-exact-parent.helpers.ts";
import type { ExactParentSetup } from "../cli/land-exact-parent.helpers.ts";
import { cliPath, command, commandEnvironment, git, remoteHead, responseCode, scratch, stringEnvironment } from "../cli/private-index-land.helpers.ts";
import { fixtureDeadlineS, runFixtureAsync } from "../cli/fixture-process.ts";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { makeHarness } from "./harness.ts";
import type { Harness } from "./harness.ts";

// Both invocations write only to the same fixture-owned bare remote. The first
// parent gate's real HTTP request establishes ordering without a timing guess.
test("publication lease lets a ready sibling land while trusted admission is blocked", async () => {
	const entering = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const latch = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch() {
		entering.resolve();
		await release.promise;
		return new Response("released\n");
	} });
	try {
		const allow = join(scratch, `preview-sibling-${globalThis.fixtureNumber++}`);
		const invocations = `${allow}.calls`;
		const setup = exactParentSetup(null, [
			"# omp-kit land-admission v1",
			"[ \"$1\" = --admission ] && [ \"$2\" = --commit ] && [ \"$4\" = --base ] || exit 2",
			`{ read -r slow; read -r ready; } < ${JSON.stringify(allow)}`,
			`printf '%s %s\\n' "$3" "$5" >> ${JSON.stringify(invocations)}`,
			`if [ "$3" = "$slow" ]; then curl --fail --silent --max-time 26 http://127.0.0.1:${latch.port}/wait > /dev/null || exit 3`,
			"elif [ \"$3\" != \"$ready\" ]; then printf 'FRESH-GATE: RED: unreviewed exact pair\\n' >&2; exit 4; fi",
			"printf 'FRESH-GATE: ADMISSION PASS commit=%s base=%s\\n' \"$3\" \"$5\"",
		].join("\n"));
		git(setup.work, ["switch", "-q", "-c", "sibling", setup.base]);
		writeFileSync(join(setup.work, "sibling.txt"), "independent sibling\n");
		git(setup.work, ["add", "sibling.txt"]);
		git(setup.work, ["commit", "-m", "ready exact sibling [test]"]);
		const sibling = git(setup.work, ["rev-parse", "HEAD"]).trim();
		git(setup.work, ["switch", "-q", "main"]);
		writeFileSync(allow, `${setup.reviewed}\n${sibling}\n`);
		const holds = [...setup.hold, { agent: "DarkFern", path: "sibling.txt", exclusive: true, remaining_seconds: 3600 }];
		const env = stringEnvironment(commandEnvironment(setup.work, holds, {
			amDir: setup.fakeBin, gitEnv: { ...setup.env, OMP_KIT_RELEASE_VERDICT: "" },
		}));
		const run = (sha: string) => runFixtureAsync(
			["bun", cliPath, "land", "--exact-parent", sha, "--apply", "--yes", "--json"],
			{ cwd: setup.work, env, floor_s: 34 },
		);
		const blocked = run(setup.reviewed);
		try {
			await Promise.race([entering.promise, blocked.then(({ rc, stderr }) => {
				throw new Error(`first exact gate did not reach its latch: ${rc} ${new TextDecoder().decode(stderr)}`);
			})]);
			const ready = await Promise.race([run(sibling), blocked.then(() => {
				throw new Error("the slow gate exited before its sibling could publish under the same lease");
			})]);
			const stdout = new TextDecoder().decode(ready.stdout);
			expect(ready.rc, stdout).toBe(0);
			const published = JSON.parse(stdout).data;
			expect(published.pushed_sha).toBe(sibling);
			expect(remoteHead(setup.work)).toBe(sibling);
			expect(published.timing_ms.tip_lock_held).toBeGreaterThan(0);
			expect(published.timing_ms.tip_lock_held).toBeLessThan(published.timing_ms.total);
			console.log(`GATEPREVIEW1 native sibling total_ms=${published.timing_ms.total} lease_held_ms=${published.timing_ms.tip_lock_held}`);
		} finally {
			release.resolve();
			await blocked;
		}
		const stale = await blocked;
		expect(stale.rc, new TextDecoder().decode(stale.stdout)).not.toBe(0);
		expect(remoteHead(setup.work)).toBe(sibling);
		const gates = readFileSync(invocations, "utf8").trim().split("\n");
		expect(gates.slice(0, 2)).toEqual([`${setup.reviewed} ${setup.base}`, `${sibling} ${setup.base}`]);
		expect(gates.filter(pair => pair === `${sibling} ${setup.base}`)).toHaveLength(1);
		const events = readFileSync(join(setup.work, ".git", "omp-kit", "land-tip-events.jsonl"), "utf8").trim()
			.split("\n").map(line => JSON.parse(line));
		expect(events.filter(entry => entry.event === "PUBLISHED").map(entry => entry.candidate)).toEqual([sibling]);
		expect(events).toContainEqual(expect.objectContaining({
			event: "TIP_MOVED_DURING_GATE", base: setup.base, candidate: setup.reviewed,
		}));
	} finally {
		release.resolve();
		latch.stop(true);
	}
}, fixtureDeadlineS(65) * 1_000);

test("wrong-parent admission completion cannot acquire the lease or publish", () => {
	const setup = exactParentSetup(null, [
		"# omp-kit land-admission v1",
		`printf 'FRESH-GATE: ADMISSION PASS commit=%s base=%s\\n' "$3" ${"0".repeat(40)}`,
	].join("\n"));
	const refusal = exactParentRun(setup, setup.reviewed);
	expect(responseCode(refusal.body)).toBe("LAND_PUBLICATION_REFUSED");
	expect(refusal.body.data).toMatchObject({ timing_ms: { tip_lock: 0, tip_lock_held: 0 } });
	expect(remoteHead(setup.work)).toBe(setup.base);
	expect(readFileSync(setup.calls, "utf8")).toBe("");
}, fixtureDeadlineS(60) * 1000);

/* ------------------------------------------------------------------ */
/* QUALIFYEARLY1 (ompkit-92dci): the exact candidate is qualified by    */
/* the parent's own bounded admission gate before any reviewer.         */
/* ------------------------------------------------------------------ */

/** One ledger field read, narrowed: the qualification record is external JSON. */
function qualificationOf(body: Record<string, unknown>): { outcome: unknown; candidate: unknown; base: unknown; failing: unknown[]; detail: unknown; log: unknown } {
	const data = body["data"];
	if (typeof data !== "object" || data === null || !("qualification" in data)) throw new Error(`no qualification in ${JSON.stringify(body)}`);
	const record = data.qualification;
	if (typeof record !== "object" || record === null) throw new Error(`qualification is not an object: ${JSON.stringify(record)}`);
	return {
		outcome: "outcome" in record ? record.outcome : undefined,
		candidate: "candidate" in record ? record.candidate : undefined,
		base: "base" in record ? record.base : undefined,
		failing: "failing" in record && Array.isArray(record.failing) ? record.failing : [],
		detail: "detail" in record ? record.detail : undefined,
		log: "log" in record ? record.log : undefined,
	};
}

/** The read-only native qualification of one exact pair in the fixture repository. */
function qualifyRun(setup: ExactParentSetup, sha: string) {
	return command(setup.work, ["--exact-parent", sha], setup.hold, {
		amDir: setup.fakeBin, gitEnv: { ...setup.env, OMP_KIT_RELEASE_VERDICT: "" }, subcommand: "qualify",
	});
}

/** A parent-owned admission gate that logs every invocation and decides from a control file of admitting SHAs. */
function controlledGate(log: string, control: string): string {
	return [
		"# omp-kit land-admission v1",
		`printf '%s\\n' "$*" >> ${JSON.stringify(log)}`,
		`if grep -qx "$3" ${JSON.stringify(control)}; then printf 'FRESH-GATE: ADMISSION PASS commit=%s base=%s\\n' "$3" "$5"; exit 0; fi`,
		"printf 'staged-members: REFUSED: check-staged-pysafe.sh\\n' >&2",
		"printf 'FRESH-GATE: RED: required admission check staged refused the candidate\\n' >&2",
		"exit 1",
	].join("\n");
}

/** A commit with exactly `tree` whose sole parent is `parent`: a different SHA over identical bytes. */
function twinOf(setup: ExactParentSetup, sha: string, message: string): string {
	const tree = git(setup.work, ["rev-parse", `${sha}^{tree}`]).trim();
	const parent = git(setup.work, ["rev-parse", `${sha}^`]).trim();
	const twin = git(setup.work, ["commit-tree", tree, "-p", parent, "-m", message]).trim();
	git(setup.work, ["update-ref", `refs/heads/twin-${twin.slice(0, 12)}`, twin]);
	return twin;
}

function gateCalls(log: string): string[] {
	try {
		const text = readFileSync(log, "utf8").trim();
		return text === "" ? [] : text.split("\n");
	} catch {
		return [];
	}
}

// (a) [build] control: the unchanged exact candidate under a complete parent gate reaches one real native published
// ref, with exactly one early gate invocation and the normal push checks; publication still gates its own run.
test("pre-review-order: one complete parent gate qualifies the exact pair once and publication gates its own run", () => {
	const id = globalThis.fixtureNumber++;
	const log = join(scratch, `qualify-native-${id}.calls`);
	const setup = exactParentSetup(null, [
		"# omp-kit land-admission v1",
		`printf '%s\\n' "$*" >> ${JSON.stringify(log)}`,
		`printf 'FRESH-GATE: ADMISSION PASS commit=%s base=%s\\n' "$3" "$5"`,
	].join("\n"));
	const early = qualifyRun(setup, setup.reviewed);
	expect(early.status, JSON.stringify(early.body)).toBe(0);
	expect(qualificationOf(early.body).outcome).toBe("qualified");
	expect(qualificationOf(early.body).candidate).toBe(setup.reviewed);
	expect(qualificationOf(early.body).base).toBe(setup.base);
	// Read-only: no publication, no lease, no timing envelope, and exactly one early invocation.
	expect(remoteHead(setup.work)).toBe(setup.base);
	expect(early.body.data).not.toMatchObject({ timing_ms: expect.anything() });
	const earlyCalls = gateCalls(log);
	expect(earlyCalls).toEqual([`--admission --commit ${setup.reviewed} --base ${setup.base}`]);
	// The normal publication route still runs the parent gate on its own attempt: no proof crosses the boundary.
	const published = exactParentRun(setup, setup.reviewed);
	expect(published.status, JSON.stringify(published.body)).toBe(0);
	expect(published.body.data).toMatchObject({ pushed_sha: setup.reviewed });
	expect(remoteHead(setup.work)).toBe(setup.reviewed);
	const allCalls = gateCalls(log);
	expect(allCalls).toEqual([`--admission --commit ${setup.reviewed} --base ${setup.base}`, `--admission --commit ${setup.reviewed} --base ${setup.base}`]);
	// The publication took the lease; the early qualification never did.
	expect(published.body.data).toMatchObject({ timing_ms: { tip_lock_held: expect.any(Number) } });
}, fixtureDeadlineS(120) * 1000);

// (c) [build] control: same tree in another commit is a different exact pair and needs the actual native gate.
test("exact-proof-and-custody: same tree in another commit re-runs the parent gate instead of reusing the earlier pass", () => {
	const id = globalThis.fixtureNumber++;
	const log = join(scratch, `qualify-twin-${id}.calls`);
	const control = join(scratch, `qualify-twin-${id}.control`);
	writeFileSync(control, "");
	const setup = exactParentSetup(null, controlledGate(log, control));
	const twin = twinOf(setup, setup.reviewed, "same tree, other commit [test]");
	expect(git(setup.work, ["rev-parse", `${twin}^{tree}`]).trim()).toBe(git(setup.work, ["rev-parse", `${setup.reviewed}^{tree}`]).trim());
	writeFileSync(control, `${setup.reviewed}\n${twin}\n`);
	const first = qualifyRun(setup, setup.reviewed);
	expect(first.status, JSON.stringify(first.body)).toBe(0);
	expect(qualificationOf(first.body).outcome).toBe("qualified");
	const second = qualifyRun(setup, twin);
	expect(second.status, JSON.stringify(second.body)).toBe(0);
	expect(qualificationOf(second.body).outcome).toBe("qualified");
	// Identical bytes, two exact pairs: the producer ran once per pair, never once per tree.
	expect(gateCalls(log)).toEqual([
		`--admission --commit ${setup.reviewed} --base ${setup.base}`,
		`--admission --commit ${twin} --base ${setup.base}`,
	]);
	// Effective policy is bound per attempt: the same tree under a new parent with a new judge is judged again.
	const newJudge = join(scratch, `qualify-twin-${id}.judge`);
	writeFileSync(newJudge, "");
	git(setup.work, ["switch", "-q", "-c", "new-parent", setup.base]);
	// The parent's judge changes, so the pair's effective policy changes with it.
	writeExactParentGate(setup.work, controlledGate(log, newJudge));
	git(setup.work, ["add", "--", "scripts/fresh-gate.sh"]);
	git(setup.work, ["commit", "-m", "a new parent judge [test]"]);
	git(setup.work, ["-c", "core.hooksPath=/dev/null", "push", "-q", "origin", "HEAD:refs/heads/main"]);
	const newBase = git(setup.work, ["rev-parse", "HEAD"]).trim();
	writeFileSync(join(setup.work, "reviewed.txt"), "reviewed bytes\n");
	git(setup.work, ["add", "--", "reviewed.txt"]);
	git(setup.work, ["commit", "-m", "same change on the new parent [test]"]);
	const rebased = git(setup.work, ["rev-parse", "HEAD"]).trim();
	git(setup.work, ["switch", "-q", "main"]);
	// The same change, under a new parent and a new judge: the bytes the reviewer would see are unchanged.
	expect(git(setup.work, ["diff", "--no-renames", newBase, rebased])).toBe(git(setup.work, ["diff", "--no-renames", setup.base, setup.reviewed]));
	// The new judge admits nothing: the earlier pass over the same change does not qualify this pair.
	const stale = qualifyRun(setup, rebased);
	expect(stale.status, JSON.stringify(stale.body)).toBe(1);
	expect(qualificationOf(stale.body).outcome).toBe("red");
	expect(qualificationOf(stale.body).base).toBe(newBase);
	expect(gateCalls(log).at(-1)).toBe(`--admission --commit ${rebased} --base ${newBase}`);
}, fixtureDeadlineS(240) * 1000);

// (c) [build] control: a RED fallback leaves real hosted main unchanged, and a second attempt cannot consume a prior PASS.
test("exact-proof-and-custody: a RED never changes hosted main and a second attempt cannot consume a prior PASS", () => {
	const id = globalThis.fixtureNumber++;
	const log = join(scratch, `qualify-red-${id}.calls`);
	const control = join(scratch, `qualify-red-${id}.control`);
	writeFileSync(control, `${""}`);
	const setup = exactParentSetup(null, controlledGate(log, control));
	const twin = twinOf(setup, setup.reviewed, "identical bytes, unadmitted [test]");
	writeFileSync(control, `${setup.reviewed}\n`);
	const admitted = qualifyRun(setup, setup.reviewed);
	expect(admitted.status, JSON.stringify(admitted.body)).toBe(0);
	expect(qualificationOf(admitted.body).outcome).toBe("qualified");
	// The twin shares every byte with the admitted commit and is still refused, and the refusal names its check.
	const red = qualifyRun(setup, twin);
	expect(red.status, JSON.stringify(red.body)).toBe(1);
	expect(responseCode(red.body)).toBe("LAND_PUBLICATION_REFUSED");
	expect(qualificationOf(red.body).outcome).toBe("red");
	expect(qualificationOf(red.body).failing).toContain("staged-members: REFUSED: check-staged-pysafe.sh");
	expect(remoteHead(setup.work)).toBe(setup.base);
	// A second attempt re-runs the producer: the earlier PASS is never consumed as this pair's proof.
	const again = qualifyRun(setup, twin);
	expect(again.status, JSON.stringify(again.body)).toBe(1);
	expect(qualificationOf(again.body).outcome).toBe("red");
	expect(gateCalls(log).filter((call) => call === `--admission --commit ${twin} --base ${setup.base}`)).toHaveLength(2);
	// The publication route is untouched: it refuses the same pair and publishes nothing.
	const refused = exactParentRun(setup, twin);
	expect(refused.status, JSON.stringify(refused.body)).not.toBe(0);
	expect(remoteHead(setup.work)).toBe(setup.base);
	// The control now admits the twin; the actual native gate publishes it on its own run.
	writeFileSync(control, `${setup.reviewed}\n${twin}\n`);
	const published = exactParentRun(setup, twin);
	expect(published.status, JSON.stringify(published.body)).toBe(0);
	expect(remoteHead(setup.work)).toBe(twin);
}, fixtureDeadlineS(240) * 1000);

// (c) [build] control: partial, inconsistent, missing and wrong-base terminals are a miss, never a PASS.
test("exact-proof-and-custody: partial, inconsistent, missing or wrong-base terminals are not a qualification", () => {
	const cases: Array<{ name: string; body: string }> = [
		{ name: "partial", body: `printf 'FRESH-GATE: ADMISSION PASS commit=%s\\n' "$3"` },
		{ name: "inconsistent", body: `printf 'FRESH-GATE: ADMISSION PASS commit=%s base=%s\\n' "$3" "$5"; printf 'FRESH-GATE: GREEN commit=%s\\n' "$3"` },
		{ name: "missing", body: "exit 0" },
		{ name: "wrong-base", body: `printf 'FRESH-GATE: ADMISSION PASS commit=%s base=%s\\n' "$3" ${"0".repeat(40)}` },
	];
	for (const shape of cases) {
		const setup = exactParentSetup(null, ["# omp-kit land-admission v1", shape.body].join("\n"));
		const qualified = qualifyRun(setup, setup.reviewed);
		expect(qualified.status, `${shape.name}: ${JSON.stringify(qualified.body)}`).toBe(1);
		expect(qualificationOf(qualified.body).outcome, `${shape.name} must not qualify`).toBe("unavailable");
		expect(responseCode(qualified.body)).toBe("LAND_QUALIFICATION_UNAVAILABLE");
		expect(remoteHead(setup.work)).toBe(setup.base);
	}
}, fixtureDeadlineS(240) * 1000);

// (c) [build] control: a parent that is not the hosted tip's history, or a parent with no admission contract, is not
// qualified early and the parent gate is never invoked; publication keeps its original gate.
test("exact-proof-and-custody: an unhosted parent or an older gate is not qualified early and never invokes the gate", () => {
	const id = globalThis.fixtureNumber++;
	const log = join(scratch, `qualify-hosted-${id}.calls`);
	const setup = exactParentSetup(null, [
		"# omp-kit land-admission v1",
		`printf '%s\\n' "$*" >> ${JSON.stringify(log)}`,
		`printf 'FRESH-GATE: ADMISSION PASS commit=%s base=%s\\n' "$3" "$5"`,
	].join("\n"));
	git(setup.work, ["switch", "-q", "-c", "local-only", setup.base]);
	writeFileSync(join(setup.work, "local-parent.txt"), "local only\n");
	git(setup.work, ["add", "--", "local-parent.txt"]);
	git(setup.work, ["commit", "-m", "a parent that was never hosted [test]"]);
	writeFileSync(join(setup.work, "local-candidate.txt"), "candidate\n");
	git(setup.work, ["add", "--", "local-candidate.txt"]);
	git(setup.work, ["commit", "-m", "candidate on the unhosted parent [test]"]);
	const unhosted = git(setup.work, ["rev-parse", "HEAD"]).trim();
	git(setup.work, ["switch", "-q", "main"]);
	const skipped = qualifyRun(setup, unhosted);
	expect(skipped.status, JSON.stringify(skipped.body)).toBe(0);
	expect(qualificationOf(skipped.body).outcome).toBe("not-early");
	expect(gateCalls(log)).toEqual([]);
	// An older parent (no admission contract) is not qualified early either: no full gate runs before review.
	const older = exactParentSetup(null, null);
	const noContract = qualifyRun(older, older.reviewed);
	expect(noContract.status, JSON.stringify(noContract.body)).toBe(0);
	expect(qualificationOf(noContract.body).outcome).toBe("not-early");
}, fixtureDeadlineS(180) * 1000);

/* ------------------------------------------------------------------ */
/* The pipeline runs that gate before the reviewer, not after it.      */
/* ------------------------------------------------------------------ */

function pipelineFlags(h: Harness, bead: string): Record<string, string | true> {
	return { "--bead": bead, "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, "--board-channel": "testchan" };
}

function ledgerOf(h: Harness, bead: string): PipelineLedger {
	return JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineLedger;
}

function spawns(h: Harness, bead: string, role: "builder" | "reviewer" | "verifier"): number {
	return h.calls("omp").filter((line) => line.includes("--agent-name") && line.includes(`-${role}-${bead}`)).length;
}

/**
 * A stand-in for the native kit that answers the qualification route with a typed outcome and the publication route
 * with a pushed SHA, delegating every other kit verb to the harness shim. KIT_QUALIFY_OUTCOME selects the outcome;
 * `red` refuses only the first candidate it is asked about, so a rework round can be observed.
 */
function writePreReviewKit(h: Harness): { kit: string; sequence: string; qualifications: string } {
	const sequence = join(h.dir, "pre-review-kit.sequence");
	const qualifications = join(h.dir, "pre-review-kit.qualifications");
	const kit = join(h.dir, "pre-review-kit");
	writeFileSync(kit, [
		"#!/bin/sh",
		`Seq=${JSON.stringify(sequence)}`,
		`Qual=${JSON.stringify(qualifications)}`,
		`OmpLog=${JSON.stringify(join(h.dir, "omp.log"))}`,
		`Shim=${JSON.stringify(join(h.bin, "omp-kit"))}`,
		"if [ \"$1\" = \"qualify\" ]; then",
		"  sha=\"\"; prev=\"\"",
		"  for a in \"$@\"; do if [ \"$prev\" = \"--exact-parent\" ]; then sha=\"$a\"; fi; prev=\"$a\"; done",
		"  reviewers=$(grep -c -- \"-reviewer-\" \"$OmpLog\" 2>/dev/null || :); reviewers=${reviewers:-0}",
		"  printf '%s\\n' \"$sha\" >> \"$Qual\"",
		"  printf 'qualify %s reviewers=%s\\n' \"$sha\" \"$reviewers\" >> \"$Seq\"",
		"  mode=${KIT_QUALIFY_OUTCOME:-qualified}",
		"  first=$(cat \"${Qual}.first\" 2>/dev/null || :)",
		"  if [ -z \"$first\" ]; then printf '%s' \"$sha\" > \"${Qual}.first\"; first=$sha; fi",
		"  if [ \"$mode\" = \"red\" ] && [ \"$sha\" = \"$first\" ]; then",
		"    printf '{\"data\":{\"overall\":\"RED\",\"qualification\":{\"outcome\":\"red\",\"candidate\":\"%s\",\"base\":null,\"elapsed_ms\":3,\"detail\":\"FRESH-GATE: RED: required admission check staged refused the candidate\",\"log\":null,\"failing\":[\"staged-members: REFUSED: check-staged-pysafe.sh\"]}},\"errors\":[{\"code\":\"LAND_PUBLICATION_REFUSED\",\"message\":\"refused before review\",\"remediation\":\"fix the named check\"}]}\\n' \"$sha\"",
		"    exit 1",
		"  fi",
		"  if [ \"$mode\" = \"unavailable\" ]; then",
		"    printf '{\"data\":{\"overall\":\"UNAVAILABLE\",\"qualification\":{\"outcome\":\"unavailable\",\"candidate\":\"%s\",\"base\":null,\"elapsed_ms\":3,\"detail\":\"bounded admission did not finish within its budget\",\"log\":null,\"failing\":[]}},\"errors\":[{\"code\":\"LAND_QUALIFICATION_UNAVAILABLE\",\"message\":\"no verdict\",\"remediation\":\"retry\"}]}\\n' \"$sha\"",
		"    exit 1",
		"  fi",
		"  printf '{\"data\":{\"overall\":\"QUALIFIED\",\"qualification\":{\"outcome\":\"qualified\",\"candidate\":\"%s\",\"base\":null,\"elapsed_ms\":3,\"detail\":null,\"log\":null,\"failing\":[]}}}\\n' \"$sha\"",
		"  exit 0",
		"fi",
		"if [ \"$1\" = \"land\" ] && [ \"$2\" = \"--exact-parent\" ]; then",
		"  sha=\"$3\"; prev=\"\"",
		"  for a in \"$@\"; do if [ \"$prev\" = \"--exact-parent\" ]; then sha=\"$a\"; fi; prev=\"$a\"; done",
		"  reviewers=$(grep -c -- \"-reviewer-\" \"$OmpLog\" 2>/dev/null || :); reviewers=${reviewers:-0}",
		"  printf 'publish %s reviewers=%s\\n' \"$sha\" \"$reviewers\" >> \"$Seq\"",
		"  printf '{\"data\":{\"pushed_sha\":\"%s\"}}' \"${KIT_LANDED_SHA:-}\"",
		"  exit 0",
		"fi",
		"exec \"$Shim\" \"$@\"",
		"",
	].join("\n"));
	chmodSync(kit, 0o755);
	return { kit, sequence, qualifications };
}

function sequenceLines(path: string): string[] {
	const text = readFileSync(path, "utf8").trim();
	return text === "" ? [] : text.split("\n");
}

// (a) [build] control + (b) plant: a trusted parent RED returns to the builder with no reviewer spawn and no
// publication. The planted negative runs this test against the parent module, whose driver reviews the candidate.
test("pre-review-order: a parent RED returns to the builder without a reviewer spawn or a publication", async () => {
	const h = await makeHarness();
	h.mkBead("kit-gp1");
	const kit = writePreReviewKit(h);
	const packets = join(h.dir, "builder-packets.jsonl");
	const out = await h.run("run", pipelineFlags(h, "kit-gp1"), {
		PIPELINE_KIT: kit.kit, KIT_QUALIFY_OUTCOME: "red", OMP_BUILDER_PACKET_LOG: packets,
	});
	expect(out.data["state"], JSON.stringify(out.data)).toBe("CLOSED");
	const ledger = ledgerOf(h, "kit-gp1");
	// One rework round: the first candidate was refused before review, the rebuilt one reached review.
	expect(spawns(h, "kit-gp1", "builder")).toBe(2);
	expect(spawns(h, "kit-gp1", "reviewer")).toBe(1);
	expect(ledger.roles.reviewer.outcome).toBe("APPROVE");
	expect(ledger.reparents.filter((entry) => entry.outcome === "rework")).toEqual([]);
	const builderPackets = sequenceLines(packets).map((line) => JSON.parse(line));
	expect(builderPackets).toHaveLength(2);
	expect(JSON.stringify(builderPackets[1])).toContain("REWORK REQUIRED");
	expect(JSON.stringify(builderPackets[1])).toContain("check-staged-pysafe.sh");
	expect(JSON.stringify(builderPackets[1])).toContain("before review");
	// Ordering, without a timing guess: no reviewer existed when either qualification ran, and the only
	// publication came after the review.
	const order = sequenceLines(kit.sequence);
	expect(order.map((line) => line.split(" ")[0])).toEqual(["qualify", "qualify", "publish"]);
	const qualifications = sequenceLines(kit.qualifications);
	expect(qualifications[0]).not.toBe(qualifications[1]);
	// The refused candidate was never published, and the only publication names the qualified candidate.
	expect(order[0]).toBe(`qualify ${qualifications[0]} reviewers=0`);
	expect(order[1]).toBe(`qualify ${qualifications[1]} reviewers=0`);
	expect(order[2]).toBe(`publish ${qualifications[1]} reviewers=1`);
	// The candidate that reached review was qualified exactly once.
	expect(qualifications.filter((sha) => sha === qualifications[1])).toHaveLength(1);
	expect(ledger.shas.landed).toBe(h.landed);
}, fixtureDeadlineS(240) * 1000);

// (d) [build] control: a load or worker-unavailable verdict defers as a typed non-rework wait, never RED or PASS.
test("unavailable-is-not-a-verdict: a gate that produced no verdict defers without a rework round", async () => {
	const h = await makeHarness();
	h.mkBead("kit-gp2");
	const kit = writePreReviewKit(h);
	const env = { PIPELINE_KIT: kit.kit, KIT_QUALIFY_OUTCOME: "unavailable" };
	for (const ticks of [1, 2, 3]) {
		const tick = await h.run("run", pipelineFlags(h, "kit-gp2"), env);
		expect(tick.data["state"], JSON.stringify(tick.data)).toBe("DEFERRED:pre-review-gate-unavailable");
		const held = ledgerOf(h, "kit-gp2");
		expect(held.deferredFrom).toBe("REVIEWING");
		expect(held.deferredTicks).toBe(ticks);
		expect(held.reparents.filter((entry) => entry.outcome === "rework")).toEqual([]);
		expect(held.roles.reviewer.outcome).toBe("PENDING");
		expect(held.shas.landed).toBeNull();
		// Every tick re-executes the native qualification on the same candidate: no PASS and no RED is inferred.
		expect(sequenceLines(kit.qualifications)).toHaveLength(ticks);
		expect(new Set(sequenceLines(kit.qualifications)).size).toBe(1);
		expect(spawns(h, "kit-gp2", "builder")).toBe(1);
		expect(spawns(h, "kit-gp2", "reviewer")).toBe(0);
	}
	const blocked = await h.run("run", pipelineFlags(h, "kit-gp2"), env);
	expect(blocked.data["state"], JSON.stringify(blocked.data)).toBe("BLOCKED:pre-review-gate-unavailable");
	expect(String(blocked.data["detail"])).toContain("consecutive-tick cap=3");
	expect(sequenceLines(kit.sequence).filter((line) => line.startsWith("publish "))).toEqual([]);
	expect(spawns(h, "kit-gp2", "reviewer")).toBe(0);
	expect(ledgerOf(h, "kit-gp2").roles.reviewer.outcome).toBe("PENDING");
}, fixtureDeadlineS(300) * 1000);

// (d) [build] control: a lost preview across a resume re-executes the native qualification; it never reads a PASS
// from the missing evidence. A named valid RED stays actionable and distinct from an unavailable gate.
test("unavailable-is-not-a-verdict: a resume re-executes the native qualification and never infers a PASS", async () => {
	const h = await makeHarness();
	h.mkBead("kit-gp3");
	const kit = writePreReviewKit(h);
	const first = await h.run("run", pipelineFlags(h, "kit-gp3"), { PIPELINE_KIT: kit.kit, KIT_QUALIFY_OUTCOME: "unavailable" });
	expect(first.data["state"]).toBe("DEFERRED:pre-review-gate-unavailable");
	const held = ledgerOf(h, "kit-gp3");
	expect(held.roles.reviewer.outcome).toBe("PENDING");
	// The resume reaches review only through a genuinely executed qualification, and closes on the same candidate.
	const resumed = await h.run("run", pipelineFlags(h, "kit-gp3"), { PIPELINE_KIT: kit.kit, KIT_QUALIFY_OUTCOME: "qualified" });
	expect(resumed.data["state"], JSON.stringify(resumed.data)).toBe("CLOSED");
	expect(spawns(h, "kit-gp3", "builder")).toBe(1);
	expect(spawns(h, "kit-gp3", "reviewer")).toBe(1);
	const candidate = held.shas.candidate ?? "";
	expect(candidate).toMatch(/^[0-9a-f]{40}$/);
	const qualifications = sequenceLines(kit.qualifications);
	expect(qualifications).toHaveLength(2);
	expect(new Set(qualifications)).toEqual(new Set([candidate]));
	expect(ledgerOf(h, "kit-gp3").shas.landed).toBe(h.landed);
}, fixtureDeadlineS(240) * 1000);
