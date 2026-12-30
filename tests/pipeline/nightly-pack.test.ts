import { expect, test } from "bun:test";
import { NIGHTLY_GATE_IDS, validateNightlyEvidencePack, type NightlyEvidencePack, type NightlyGateReceipt } from "../../src/rust-lane.ts";

function gateReceipt(id: string): NightlyGateReceipt {
	return {
		gate: id as NightlyGateReceipt["gate"], status: "PASS",
		command: `RCH_VISIBILITY=verbose rch exec -- cargo test -j 2 -p ${id === "G11" ? "pipeline-harness" : "pipeline-core"}`,
		rc: 0, worker: "contabo-1", remote_finished: true, output_sha256: "a".repeat(64),
	};
}

function completePack(): NightlyEvidencePack {
	return {
		schema: 1,
		run_id: "nightly-1",
		revision: "0123456789abcdef",
		gates: NIGHTLY_GATE_IDS.map((id) => gateReceipt(id)),
		hyperfine: { status: "PASS", command: "RCH_VISIBILITY=verbose rch exec -- cargo test -j 2 -p pipeline-harness --test hyperfine-band", baseline_ms: 100, candidate_ms: 101, band_pct: 5 },
		shards: [
			{ shard: "cargo-test-workspace", status: "PASS", rc: 0, command: "RCH_VISIBILITY=verbose rch exec -- cargo test -j 2 --workspace", output_sha256: "b".repeat(64) },
			{ shard: "conformance", status: "PASS", rc: 0, command: "RCH_VISIBILITY=verbose rch exec -- cargo test -j 2 -p pipeline-harness --test conformance", output_sha256: "c".repeat(64) },
		],
	};
}

test("a complete nightly pack carries G1-G11, hyperfine and every shard receipt", () => {
	const verdict = validateNightlyEvidencePack(completePack());
	expect(verdict).toEqual({ ok: true, complete: true, missing: [], failed: [], reasons: [] });
});

test("a nightly pack missing one gate receipt is rejected incomplete and names that gate", () => {
	const pack = completePack();
	pack.gates = pack.gates.filter((receipt) => receipt.gate !== "G10");
	const verdict = validateNightlyEvidencePack(pack);
	expect(verdict.ok).toBe(false);
	expect(verdict.complete).toBe(false);
	expect(verdict.missing).toContain("G10");
	expect(verdict.reasons.join(" ")).toContain("G10");
});

test("a nightly pack missing hyperfine or per-shard receipts is incomplete", () => {
	const noHyperfine = { ...completePack(), hyperfine: null };
	expect(validateNightlyEvidencePack(noHyperfine).complete).toBe(false);
	expect(validateNightlyEvidencePack(noHyperfine).missing).toContain("hyperfine");
	const noShards = { ...completePack(), shards: [] };
	expect(validateNightlyEvidencePack(noShards).complete).toBe(false);
	expect(validateNightlyEvidencePack(noShards).missing).toContain("shards");
});

test("a gate PASS without remote worker proof or a failed shard is rejected", () => {
	const noProof = completePack();
	noProof.gates = noProof.gates.map((receipt) => receipt.gate === "G2" ? { ...receipt, remote_finished: false } : receipt);
	const verdict = validateNightlyEvidencePack(noProof);
	expect(verdict.complete).toBe(false);
	expect(verdict.failed).toContain("G2");
	const failedShard = completePack();
	failedShard.shards = failedShard.shards.map((shard, index) => index === 1 ? { ...shard, status: "FAIL" as const, rc: 1 } : shard);
	expect(validateNightlyEvidencePack(failedShard).failed.join(" ")).toContain("shard:conformance");
});
