import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import { run } from "../../src/kitlib/run.ts";
import { makeHarness, type Harness } from "./harness.ts";

const usage = { input: 300_000, output: 200_000, cacheWrite: 100_000, cacheRead: 5_000_000, totalTokens: 5_600_000 };
const message = { role: "assistant", content: [{ type: "text", text: "done" }], usage };
const events = JSON.stringify([{ type: "message_end", message }, { type: "turn_end", message }, { type: "agent_end", messages: [message] }]);
const flags = (h: Harness, bead: string) => ({ "--bead": bead, "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, "--board-channel": "testchan" });
const ledger = (h: Harness, bead: string): PipelineLedger => JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineLedger;

test("cache reads do not park a normal typed builder; the reviewer sees the exact candidate", async () => {
	const h = await makeHarness();
	const bead = "kit-token-cache";
	h.mkBead(bead);
	const result = await h.run("run", flags(h, bead), { OMP_BUILDER_USAGE_EVENTS: events });
	if (process.env["PIPELINE_MODULE"] && result.data["state"] === "PARKED:budget-exhausted") {
		console.log("TOKENBUDGET1_PARENT_ASSERTION observed=PARKED:budget-exhausted");
	}
	expect(result.data["state"]).toBe("CLOSED");
	const proof = ledger(h, bead);
	expect(proof.roles.builder).toMatchObject({ calls: 1, tokens: 5_600_000, uncachedTokens: 600_000 });
	expect(proof.roles.reviewer.candidateSha).toBe(proof.shas.candidate);
	expect(h.calls("omp").filter((line) => line.includes("--agent-name TestSeat-reviewer"))).toHaveLength(1);
	console.log("TOKENBUDGET1_CACHE=within_budget,raw_preserved,reviewed");
}, fixtureDeadlineS(90) * 1000);

test("uncached runaway stays parked; exact work is private until a fresh review", async () => {
	const h = await makeHarness();
	const bead = "kit-token-runaway";
	h.mkBead(bead);
	const stop = { OMP_BUILDER_USAGE_EVENTS: events, PIPELINE_BUILDER_MAX_TOKENS: "599999" };
	const result = await h.run("run", flags(h, bead), { ...stop, OMP_BUILDER_SHORT_SHA: "1" });
	expect(result.data["state"]).toBe("PARKED:budget-exhausted");
	expect(result.data["detail"]).toContain("600000 uncached");
	const proof = ledger(h, bead);
	expect(proof.reservation.released).toBe(true);
	expect(proof.shas.candidate).toBeNull();
	expect(proof.shas.landed).toBeNull();
	const saved = proof.parkedBuilder;
	expect(saved?.sha).toMatch(/^[a-f0-9]{40}$/);
	if (saved === undefined) throw new Error("parked proof did not identify its private committed bytes");
	const cwd = proof.checkouts.find((entry) => entry.name === saved.checkout)?.path;
	if (cwd === undefined) throw new Error("parked checkout is no longer independently replayable");
	const replay = { cwd, env: h.env, deadline_s: fixtureDeadlineS(10) };
	const diff = await run(["git", "diff", "--full-index", "--binary", h.parent, saved.sha, "--"], replay);
	expect(diff.rc).toBe(0);
	expect(new Bun.CryptoHasher("sha256").update(diff.stdout).digest("hex")).toBe(saved.diff);
	expect((await run(["git", "grep", "-q", "pipeline build", saved.sha, "--", "src"], replay)).rc).toBe(0);
	expect((await run(["git", "grep", "-q", "pipeline build", h.parent, "--", "src"], replay)).rc).toBe(1);
	expect((await run(["false"], replay)).rc).toBe(1);
	for (const [suffix, invalid] of [["label", "agent=SomeoneElse"], ["ancestry", `candidateSha=${"b".repeat(40)}`]]) {
		const other = `kit-token-${suffix}`;
		h.mkBead(other);
		const parked = await h.run("run", flags(h, other), { ...stop, OMP_RESULT_SET: `builder:${invalid}` });
		expect(parked.data["state"]).toBe("PARKED:budget-exhausted");
		const rejected = ledger(h, other);
		expect(rejected.parkedBuilder).toBeUndefined();
		expect(rejected.shas.candidate).toBeNull();
		expect(rejected.reservation.released).toBe(true);
	}
	for (const [suffix, override] of [
		["numeric-sha", { OMP_BUILDER_MALFORMED_SHA: "1" }],
		["shadowed-sha", { OMP_BUILDER_SHADOW_SHA: "1" }],
		["null-control", { OMP_BUILDER_NULL_EVIDENCE: "control" }],
		["null-planted", { OMP_BUILDER_NULL_EVIDENCE: "planted" }],
		["object-rc", { OMP_BUILDER_OBJECT_EVIDENCE: "control" }],
		["object-verdict", { OMP_BUILDER_OBJECT_EVIDENCE: "verdict" }],
	] as [string, Record<string, string>][]) {
		const malformed = `kit-token-${suffix}`;
		h.mkBead(malformed);
		const bad = await h.run("run", flags(h, malformed), { ...stop, ...override });
		expect(bad.data["state"]).toBe("PARKED:budget-exhausted");
		const malformedProof = ledger(h, malformed);
		expect(malformedProof.parkedBuilder).toBeUndefined();
		expect(malformedProof.reservation.released).toBe(true);
	}
	const flawed = "kit-token-replay-fails";
	h.mkBead(flawed, { boxes: [
		"- [ ] [a] [build] first: the acceptance runs: `true` -> rc 0",
		"- [ ] [b] [build] control: required marker exists: `git grep -q 'required-unwritten-marker' -- src` -> rc 0",
		"- [ ] [c] [build] planted: the planted command fails: `false` -> rc 1",
	] });
	expect((await h.run("run", flags(h, flawed), stop)).data["state"]).toBe("PARKED:budget-exhausted");
	const failed = ledger(h, flawed);
	const privateCheckout = failed.checkouts.find((entry) => entry.name === failed.parkedBuilder?.checkout)?.path;
	if (privateCheckout === undefined) throw new Error("fixture needs the unreviewed bytes for independent replay");
	const unsafeToPromote = await run(["git", "grep", "-q", "required-unwritten-marker", "HEAD", "--", "src"], { ...replay, cwd: privateCheckout });
	expect(unsafeToPromote.rc).toBe(1);
	expect((await h.run("resume", { "--bead": flawed, "--result-dir": h.resultDir })).data["state"]).toBe("PARKED:budget-exhausted");
	expect(ledger(h, flawed).shas.candidate).toBeNull();
	expect(h.calls("omp").filter((line) => line.includes("--agent-name TestSeat-reviewer"))).toHaveLength(0);
	expect(h.calls("kit").filter((line) => /(^| )(?:land|verify) /.test(line))).toHaveLength(0);
	console.log("TOKENBUDGET1_RUNAWAY=parked,valid_saved,invalid_not_promotable,no_publish");
}, fixtureDeadlineS(90) * 1000);

test("legacy budget measures the aggregate, and partial evidence does not become zero", async () => {
	const h = await makeHarness();
	const partial = { ...message, usage: { ...usage, cacheWrite: undefined } };
	const specimens: [string, Record<string, string>][] = [
		["kit-token-legacy", { OMP_ROLE_TOKENS: "5600000", PIPELINE_BUILDER_MAX_TOKENS: "4000000" }],
		["kit-token-partial", { OMP_BUILDER_USAGE_EVENTS: JSON.stringify([{ type: "message_end", message: partial }]), PIPELINE_BUILDER_MAX_TOKENS: "4000000" }],
	];
	for (const [bead, env] of specimens) {
		h.mkBead(bead);
		const old = await h.run("run", flags(h, bead), env);
		expect(old.data["state"]).toBe("PARKED:budget-exhausted");
		expect(old.data["detail"]).toContain("5600000 aggregate");
		expect(ledger(h, bead).roles.builder).toMatchObject({ calls: 1, tokens: 5_600_000, uncachedTokens: null });
	}
	// NOCAP1: the same aggregate usage with no configured cap runs through instead of parking.
	h.mkBead("kit-token-nocap");
	const free = await h.run("run", flags(h, "kit-token-nocap"), { OMP_ROLE_TOKENS: "5600000" });
	expect(free.data["state"]).toBe("CLOSED");
	expect(ledger(h, "kit-token-nocap").roles.builder).toMatchObject({ calls: 1, tokens: 5_600_000, uncachedTokens: null });
	console.log("TOKENBUDGET1_COMPAT=legacy_parked,unknown_not_zero,raw_unchanged,nocap_closes");
}, fixtureDeadlineS(90) * 1000);
