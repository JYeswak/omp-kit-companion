/** Happy path: one bead admit -> build -> review -> replay -> land -> verify -> close as code. */
import { expect, test } from "bun:test";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { makeHarness } from "./harness.ts";

function ledgerOf(h: { resultDir: string }, bead: string): PipelineLedger {
	return JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineLedger;
}

// CLOSEPOINTER1 (ompkit-pozta) [a]+[c]: the one verify the close station runs names its own background identity and the
// verifier's model family, so the close reason joins to a family and the attempt names the verifier label, not the seat.
test("close-pointer close-identity: the close verify runs under the verifier label, the seat as parent, a pipeline session and the verifier model family", async () => {
	const h = await makeHarness();
	h.mkBead("kit-1");
	const out = await h.run("run", { "--bead": "kit-1", "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, "--board-channel": "testchan" });
	expect(out.data["state"]).toBe("CLOSED");
	const ledger = ledgerOf(h, "kit-1");
	const verifies = h.calls("kit").filter((line) => /(^| )verify /.test(line));
	expect(verifies.length).toBe(1);
	const verify = verifies[0] ?? "";
	expect(ledger.labels.verifier).toBe("TestSeat-verifier-kit-1");
	expect(verify).toContain(`--verifier-label ${ledger.labels.verifier}`);
	expect(verify).toContain("--verifier-parent TestSeat");
	expect(verify).toContain(`--verifier-session pipeline-kit-1-${ledger.attempt}`);
	expect(verify).toContain("--actor TestSeat");
	expect(verify).toMatch(/--family test-prov\/test-model( |$)/);
}, fixtureDeadlineS(120) * 1_000);

test("happy path drives all six stations with zero real model calls", async () => {
	const h = await makeHarness();
	h.mkBead("kit-1");
	const out = await h.run("run", {
		"--bead": "kit-1",
		"--repo": h.repo,
		"--parent": h.parent,
		"--result-dir": h.resultDir,
		"--board-channel": "testchan",
	});
	expect(out.code).toBe(0);
	expect(out.data["state"]).toBe("CLOSED");

	// Exactly two bead comments (APPROVE + VERIFY-PASS), zero Board posts on success.
	const comments = h.calls("br").filter((line) => line.includes("comments add"));
	expect(comments.length).toBe(2);
	expect(h.calls("vb").length).toBe(0);

	// Three role spawns, each a one-shot omp -p with an agent label; serve/run never call omp itself.
	const ompCalls = h.calls("omp");
	expect(ompCalls.length).toBe(3);
	for (const line of ompCalls) expect(line).toMatch(/--agent-name TestSeat-(builder|reviewer|verifier)/);

	// One land, one verify, two gate reports (reviewer verdict + verifier replay).
	expect(h.calls("kit").filter((line) => /(^| )land /.test(line)).length).toBe(1);
	const verifies = h.calls("kit").filter((line) => /(^| )verify /.test(line));
	expect(verifies.length).toBe(1);
	// LIFECYCLEJOIN1 (ompkit-pozta): closeStation discloses the verifier's model family so the close reason it
	// produces joins to a family instead of reading `family: unknown`. The harness's verifier model is PIPELINE_MODEL.
	expect(verifies[0]).toMatch(/--family test-prov\/test-model/);
	const gates = h.calls("br").filter((line) => line.includes("gate report"));
	expect(gates.length).toBe(2);
	expect(gates[0]).toMatch(/reviewer:TestSeat-reviewer/);
	expect(gates[1]).toMatch(/reviewer:TestSeat-verifier/);

	const ledger = ledgerOf(h, "kit-1");
	expect(ledger.shas.landed).toBe(h.landed);
	expect(ledger.roles.builder.outcome).toBe("DONE");
	expect(ledger.roles.reviewer.outcome).toBe("APPROVE");
	expect(ledger.roles.verifier.outcome).toBe("PASS");
	// Independence is typed: distinct labels, distinct workspaces, builder file never seen.
	expect(new Set([ledger.labels.builder, ledger.labels.reviewer, ledger.labels.verifier]).size).toBe(3);
	expect(ledger.roles.verifier.workspace).not.toBe(ledger.roles.builder.workspace);
	expect(ledger.roles.verifier.sawBuilderResult).toBe(false);
	expect(ledger.roles.builder.sawBuilderResult).toBe(false);
	// J-2026-12-17-05: roles run with no token cap unless configured, so the default ledger records null budgets;
	// tokens are still measured from the event stream. Explicit caps are covered in token-budget.test.ts.
	expect(ledger.budgets).toEqual({ builder: null, reviewer: null, verifier: null });
	expect(ledger.tokensTotal).toBe(3000);
	// Every box satisfied by driver-replayed evidence; agent reports never satisfy.
	for (const box of ledger.boxes) {
		expect(box.disposition).toBe("satisfied");
		expect(box.evidenceId).toMatch(/^ev-/);
	}
	const replayed = ledger.evidence.filter((record) => record.replayClass === "driver-replayed");
	const reported = ledger.evidence.filter((record) => record.replayClass === "agent-reported");
	expect(reported.length).toBe(3);
	expect(replayed.length).toBe(ledger.boxes.length * 2);
	for (const record of replayed) {
		expect(record.role).toBe("driver");
		expect(record.outcome).toBe("pass");
		expect(record.outputSha256).toMatch(/^[0-9a-f]{64}$/);
	}
}, fixtureDeadlineS(120) * 1000);

test("seat-assigned bead is reassigned to the builder label before claim, then closes", async () => {
	const h = await makeHarness();
	h.mkBead("kit-seat", { assignee: "TestSeat" });
	const out = await h.run("run", {
		"--bead": "kit-seat",
		"--repo": h.repo,
		"--parent": h.parent,
		"--result-dir": h.resultDir,
		"--board-channel": "testchan",
	});
	expect(out.code).toBe(0);
	expect(out.data["state"]).toBe("CLOSED");

	// The reassign (as the seat) lands before any builder-actor claim.
	const updates = h.calls("br").filter((line) => line.includes("update kit-seat"));
	const reassignIdx = updates.findIndex((line) => line.includes("--assignee TestSeat-builder"));
	expect(reassignIdx).toBeGreaterThanOrEqual(0);
	expect(updates[reassignIdx]).toMatch(/--actor TestSeat(?:\t|$|~)/);
	const claimIdx = updates.findIndex((line) => line.includes("--claim") && line.includes("--actor TestSeat-builder"));
	expect(claimIdx).toBeGreaterThanOrEqual(0);
	expect(claimIdx).toBeGreaterThan(reassignIdx);

	// The builder-actor preflight claim runs once; the shim refuses it while
	// the assignee is still the seat, so CLOSED proves it ran after the reassign.
	const preflights = h.calls("kit").filter((line) => line.includes("preflight claim kit-seat"));
	expect(preflights.length).toBe(1);
	expect(preflights[0]).toMatch(/--actor TestSeat-builder/);

	// Verify runs with parent TestSeat while the assignee is no longer the seat.
	const verifies = h.calls("kit").filter((line) => /(^| )verify /.test(line));
	expect(verifies.length).toBe(1);
	expect(verifies[0]).toMatch(/--verifier-parent TestSeat/);
	const bead = JSON.parse(readFileSync(h.beadFile("kit-seat"), "utf8")) as { assignee: string | null }[];
	expect(bead[0]?.assignee).toBe("TestSeat-builder-kit-seat");
}, fixtureDeadlineS(120) * 1000);
