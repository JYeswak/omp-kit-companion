/** Planted negatives: each must refuse or BLOCKED/PARKED as specified. */
import { expect, test } from "bun:test";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import { run } from "../../src/kitlib/run.ts";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildBeadPacket, PacketError } from "../../src/bead-packet.ts";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { makeHarness } from "./harness.ts";
import type { Harness } from "./harness.ts";

function flags(h: Harness, bead: string, extra: Record<string, string | true> = {}): Record<string, string | true> {
	return { "--bead": bead, "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, "--board-channel": "testchan", ...extra };
}

function ledgerOf(h: Harness, bead: string): PipelineLedger {
	return JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineLedger;
}

test("planted: reviewer==builder is refused before any spawn", async () => {
	const h = await makeHarness();
	h.mkBead("kit-neg1");
	const out = await h.run("run", flags(h, "kit-neg1", { "--builder-label": "TestSeat-builder", "--reviewer-label": "TestSeat-builder" }));
	expect(out.code).toBe(0);
	expect(out.data["state"]).toBe("BLOCKED:REVIEWER_EQUALS_BUILDER");
	expect(h.calls("omp").length).toBe(0);
}, fixtureDeadlineS(60) * 1000);

test("planted: verifier==builder is refused before any spawn", async () => {
	const h = await makeHarness();
	h.mkBead("kit-neg2");
	const out = await h.run("run", flags(h, "kit-neg2", { "--builder-label": "TestSeat-builder", "--verifier-label": "TestSeat-builder" }));
	expect(out.data["state"]).toBe("BLOCKED:VERIFIER_NOT_INDEPENDENT");
	expect(h.calls("omp").length).toBe(0);
}, fixtureDeadlineS(60) * 1000);

test("planted: self-close as verifier==seat is refused", async () => {
	const h = await makeHarness();
	h.mkBead("kit-neg3");
	const out = await h.run("run", flags(h, "kit-neg3", { "--verifier-label": "TestSeat" }));
	expect(String(out.data["state"])).toMatch(/BLOCKED:(ROLE_IS_SEAT|VERIFIER_IS_SEAT)/);
}, fixtureDeadlineS(60) * 1000);

test("planted: packet over 4096 bytes fails closed", () => {
	const big = `echo ${"x".repeat(5000)}`;
	let code = "";
	try {
		buildBeadPacket({
			bead: "kit-big", role: "builder", repo: "/r", parentSha: "abc1234",
			ownedPaths: ["src/owned.ts"], excluded: [], acceptance: [big],
			passingControl: "true", plantedFailure: "false", gateContract: "gate", pitfalls: [],
			output: { resultFile: "/tmp/out.json", candidateSha: "" }, // tempsafe: inert packet fixture, never created on disk
		});
	} catch (error) {
		if (error instanceof PacketError) code = error.code;
	}
	expect(code).not.toBe("");
});

test("planted: overlapping reservation at admit is BLOCKED:reservation with one mention", async () => {
	// No declared paths: DERIVEPATHS1 derives src/keep.txt from the acceptance, so the admit reserve is attempted
	// before any builder checkout exists; the refused reserve is BLOCKED:reservation with nothing to release.
	const h = await makeHarness({ files: { "src/keep.txt": "one\n" } });
	h.mkBead("kit-neg5", {
		paths: null,
		boxes: [
			"- [ ] [a] [build] control: the derived file is built: `grep -q 'pipeline build' src/keep.txt` -> rc 0",
			"- [ ] [b] [build] planted: it fails: `false` -> rc 1",
		],
	});
	const out = await h.run("run", flags(h, "kit-neg5"), { KIT_RESERVE_RC: "1" });
	expect(out.data["state"]).toBe("BLOCKED:reservation");
	expect(h.calls("ovnfs").filter((line) => line.includes(" rm ")).length).toBe(0);
	// One Board blocker post mentioning the lead.
	const posts = h.calls("vb");
	expect(posts.length).toBe(1);
	expect(posts[0]).toMatch(/TestLead/);
}, fixtureDeadlineS(60) * 1000);

test("planted: red-main land refusal defers first, then is BLOCKED past the tick limit with one mention", async () => {
	const h = await makeHarness();
	h.mkBead("kit-neg6");
	const red = { KIT_LAND_RC: "1", KIT_LAND_TEXT: "RED MAIN andon: main-role FAIL", PIPELINE_DEFER_MAX_TICKS: "1" };
	const first = await h.run("run", flags(h, "kit-neg6"), red);
	expect(first.data["state"]).toBe("DEFERRED:land-red-main");
	expect(h.calls("vb").length).toBe(0);
	// Past the limit the refusal is the terminal state it always was.
	const out = await h.run("run", flags(h, "kit-neg6"), red);
	expect(out.data["state"]).toBe("BLOCKED:land-red-main");
	expect(h.calls("kit").filter((line) => /(^| )land /.test(line)).length).toBe(2);
	const posts = h.calls("vb");
	expect(posts.length).toBe(1);
	expect(posts[0]).toMatch(/TestLead/);
}, fixtureDeadlineS(120) * 1000);

test("planted: provider refusal parks with custody released and partials kept", async () => {
	const h = await makeHarness();
	h.mkBead("kit-neg7");
	const out = await h.run("run", flags(h, "kit-neg7"), { OMP_REFUSE: "1" });
	expect(out.data["state"]).toBe("PARKED:provider-refusal");
	expect(h.calls("ovnfs").filter((line) => line.includes(" rm ")).length).toBeGreaterThan(0);
	expect(readFileSync(join(h.resultDir, "kit-neg7.json"), "utf8")).toContain("PARKED:provider-refusal");
	const posts = h.calls("vb");
	expect(posts.length).toBe(1);
	expect(posts[0]).toMatch(/TestLead/);
}, fixtureDeadlineS(60) * 1000);

test("planted: crash then resume continues from the ledger", async () => {
	const h = await makeHarness();
	// The stranded run had claimed the bead, so the tracker holds it in_progress (the only status that may move to in_review).
	h.mkBead("kit-neg8", { paths: null, status: "in_progress" });
	// Strand a BUILDING ledger with a real builder checkout, as a crash would leave it.
	const seeded = await run([join(h.bin, "ovnfs"), "new", "--name", "w1-kit-neg8-build-1", "--rev", h.parent], { cwd: h.repo, deadline_s: fixtureDeadlineS(60) });
	expect(seeded.rc).toBe(0);
	const seed: PipelineLedger = {
		v: 1, bead: "kit-neg8", repo: h.repo, parent: h.parent, paths: [],
		seat: "TestSeat", lead: "TestLead", boardChannel: "testchan", attempt: 1,
		labels: { builder: "TestSeat-builder", reviewer: "TestSeat-reviewer", verifier: "TestSeat-verifier" },
		models: { builder: "test-prov/test-model", reviewer: "test-prov/test-model", verifier: "test-prov/test-model" },
		requireDistinctReviewModel: false, state: "BUILDING",
		roles: {
			builder: { label: "TestSeat-builder", model: "m", attempt: 0, outcome: "PENDING", calls: null, tokens: null, candidateSha: null, workspace: null, sawBuilderResult: false, maxTokens: 4000000 },
			reviewer: { label: "TestSeat-reviewer", model: "m", attempt: 0, outcome: "PENDING", calls: null, tokens: null, candidateSha: null, workspace: null, sawBuilderResult: false, maxTokens: 2000000 },
			verifier: { label: "TestSeat-verifier", model: "m", attempt: 0, outcome: "PENDING", calls: null, tokens: null, candidateSha: null, workspace: null, sawBuilderResult: false, maxTokens: 2000000 },
		},
		activeRoles: [], shas: { candidate: null, landed: null, diff: null },
		reservation: { paths: [], released: true },
		checkouts: [{ name: "w1-kit-neg8-build-1", path: join(h.dir, "ovnfs", "w1-kit-neg8-build-1"), role: "builder" }],
		events: ["admitted by TestSeat for lead TestLead; no declared paths, reservation deferred to post-review diff paths"],
		tokensTotal: null, boxes: [], evidence: [],
		budgets: { builder: 4000000, reviewer: 2000000, verifier: 2000000 },
		updatedAt: new Date().toISOString(),
	};
	writeFileSync(join(h.resultDir, "kit-neg8.json"), JSON.stringify(seed));
	const out = await h.run("resume", { "--bead": "kit-neg8", "--result-dir": h.resultDir, "--board-channel": "testchan" });
	expect(out.code).toBe(0);
	expect(out.data["state"]).toBe("CLOSED");
	const ledger = ledgerOf(h, "kit-neg8");
	expect(ledger.events.some((line) => line.includes("resumed from BUILDING"))).toBe(true);
	// Deferred reservation: the diff paths were reserved post-review.
	expect(ledger.reservation.paths.length).toBeGreaterThan(0);
}, fixtureDeadlineS(120) * 1000);

test("planted: APPROVE with a passing planted failure is BLOCKED:replay-fail with no land", async () => {
	const h = await makeHarness();
	// The planted box states rc 1 (it must fail), but its command passes: only the driver's own replay can see that.
	h.mkBead("kit-neg9", { boxes: ["- [ ] [a] [build] first: it runs: `true` -> rc 0", "- [ ] [b] [build] control: the build is present: `git grep -q 'pipeline build' -- src` -> rc 0", "- [ ] [c] [build] planted: the command wrongly passes: `true` -> rc 1"] });
	const out = await h.run("run", flags(h, "kit-neg9"));
	expect(out.data["state"]).toBe("BLOCKED:replay-fail");
	expect(h.calls("kit").filter((line) => /(^| )land /.test(line)).length).toBe(0);
	const ledger = ledgerOf(h, "kit-neg9");
	expect(ledger.boxes.find((box) => box.box === "c")?.disposition).toBe("blocked");
}, fixtureDeadlineS(120) * 1000);

test("planted: token budget overrun parks as BUDGET_EXHAUSTED", async () => {
	const h = await makeHarness();
	h.mkBead("kit-neg10");
	const out = await h.run("run", flags(h, "kit-neg10"), { OMP_ROLE_TOKENS: "5000000", PIPELINE_BUILDER_MAX_TOKENS: "10" });
	expect(out.data["state"]).toBe("PARKED:budget-exhausted");
}, fixtureDeadlineS(60) * 1000);

test("planted: unsatisfied close gate refuses before verify", async () => {
	const h = await makeHarness();
	h.mkBead("kit-neg11");
	const gateFile = join(h.dir, "gates-empty.json");
	// The fixture mimics a strict tracker whose workflow gates in_review -> closed: the edge is
	// declared but no min_reviewers pass is recorded, so the close must refuse before verify.
	writeFileSync(gateFile, JSON.stringify({ issue_id: "kit-neg11", current_status: "in_review", history: [], legacy_results: [], gated_transitions: [{ from: "in_review", to: "closed", gates: [{ gate: "min_reviewers" }] }] }));
	const out = await h.run("run", flags(h, "kit-neg11"), { BR_GATE_LIST_FILE: gateFile });
	expect(out.data["state"]).toBe("BLOCKED:close-gate");
	expect(h.calls("kit").filter((line) => /(^| )verify /.test(line)).length).toBe(0);
}, fixtureDeadlineS(120) * 1000);

test("planted: bead without control is needs-spec with no Board wake", async () => {
	const h = await makeHarness();
	h.mkBead("kit-neg12", { boxes: ["- [ ] [a] [build] first: it runs: `true` -> rc 0"] });
	const out = await h.run("run", flags(h, "kit-neg12"));
	expect(out.data["state"]).toBe("BLOCKED:needs-spec");
	expect(h.calls("vb").length).toBe(0);
	expect(h.calls("omp").length).toBe(0);
}, fixtureDeadlineS(60) * 1000);
