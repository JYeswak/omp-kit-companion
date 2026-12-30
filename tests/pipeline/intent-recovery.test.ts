import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import {
	appendIntent, readCheckpointArtifact, readIntentJournal, reconcileIntent,
	type NextSafeAction, type PendingIntent,
} from "../../src/pipeline-intent.ts";

const binding = { operationKey: "a".repeat(64), proofDigest: "b".repeat(64) };
const action: NextSafeAction = "verify-checkpoint-then-recover";

function checkpoint(path: string): string {
	const bytes = Buffer.from(JSON.stringify({
		role: "builder", bead: "kit-recovery", verdict: "DONE", candidateSha: "c".repeat(40),
	}));
	writeFileSync(path, bytes);
	return createHash("sha256").update(bytes).digest("hex");
}

test("pending intent carries a checkpoint digest and typed next safe action", () => {
	const fixture = ownedTmp("intent-recovery");
	try {
		const journalPath = join(fixture.path, "bead.intents.jsonl");
		const checkpointPath = join(fixture.path, "bead.builder.result.json");
		const resultDigest = checkpoint(checkpointPath);

		const initial = appendIntent(journalPath, null, { ...binding, state: "pending" });
		expect(initial.kind).toBe("written");
		if (initial.kind !== "written") return;
		const before = readIntentJournal(journalPath);
		const preRecovery = reconcileIntent(before, binding);
		expect(preRecovery).toMatchObject({ kind: "recover", next_safe_action: action });
		if (preRecovery.kind !== "recover" || !("revision" in preRecovery)) throw new Error("expected pending recovery");
		expect(preRecovery.revision).toBe(before.kind === "ready" ? before.revision : "");
		expect(preRecovery.receipt.next_safe_action).toBe(action);

		const enriched = appendIntent(journalPath, preRecovery.revision, { ...binding, state: "pending", resultDigest, next_safe_action: action });
		expect(enriched.kind).toBe("written");
		const journal = readIntentJournal(journalPath);
		if (journal.kind !== "ready") throw new Error(`expected ready journal, got ${journal.kind}`);
		const row = journal.current.get(binding.operationKey);
		expect(row).toMatchObject({ ...binding, state: "pending", resultDigest, next_safe_action: action });
		expect(Object.keys(row as PendingIntent).sort()).toEqual(["next_safe_action", "operationKey", "proofDigest", "resultDigest", "schema", "state"]);

		const decision = reconcileIntent(journal, binding);
		expect(decision).toMatchObject({ kind: "recover", next_safe_action: action, revision: journal.revision });
		if (decision.kind !== "recover" || !("revision" in decision)) throw new Error("expected pending recovery");
		expect(decision.receipt.resultDigest).toBe(resultDigest);
		const artifact = readCheckpointArtifact(checkpointPath, 4 << 20);
		expect(artifact.kind).toBe("ready");
		if (artifact.kind === "ready") expect(artifact.artifact.sha256).toBe(decision.receipt.resultDigest);
	} finally {
		fixture.cleanup();
	}
});

test("planted negative refuses unknown fields and corrupt pending rows", () => {
	const fixture = ownedTmp("intent-recovery-negative");
	try {
		const journalPath = join(fixture.path, "bead.intents.jsonl");
		const resultDigest = "d".repeat(64);
		expect(appendIntent(journalPath, null, { ...binding, state: "pending", spawn: true } as never)).toEqual({ kind: "conflict", reason: "CAS_MISMATCH" });
		expect(appendIntent(journalPath, null, { ...binding, state: "pending", next_safe_action: "respawn" } as never)).toEqual({ kind: "conflict", reason: "CAS_MISMATCH" });
		expect(appendIntent(journalPath, null, { ...binding, state: "pending", resultDigest } as never)).toEqual({ kind: "conflict", reason: "CAS_MISMATCH" });
		const first = appendIntent(journalPath, null, { ...binding, state: "pending" });
		expect(first.kind).toBe("written");
		if (first.kind !== "written") return;
		expect(appendIntent(journalPath, first.revision, { ...binding, state: "pending" })).toEqual({ kind: "conflict", reason: "CAS_MISMATCH" });
		const enriched = appendIntent(journalPath, first.revision, { ...binding, state: "pending", resultDigest, next_safe_action: action });
		expect(enriched.kind).toBe("written");
		if (enriched.kind !== "written") return;
		expect(appendIntent(journalPath, enriched.revision, { ...binding, state: "pending", resultDigest: "e".repeat(64), next_safe_action: action }))
			.toEqual({ kind: "conflict", reason: "CAS_MISMATCH" });

		const corruptPath = join(fixture.path, "corrupt.intents.jsonl");
		writeFileSync(corruptPath, `${JSON.stringify({ ...binding, schema: 1, state: "pending", unknown: true })}\n`);
		expect(readIntentJournal(corruptPath)).toEqual({ kind: "corrupt", reason: "ROW_OR_TRANSITION" });
		expect(appendIntent(corruptPath, null, { ...binding, state: "pending" })).toEqual({ kind: "corrupt", reason: "ROW_OR_TRANSITION" });
	} finally {
		fixture.cleanup();
	}
});

test("a fresh replacement after a checkpoint does not respawn on naive retry", () => {
	const fixture = ownedTmp("intent-recovery-respawn");
	try {
		const journalPath = join(fixture.path, "bead.intents.jsonl");
		const checkpointPath = join(fixture.path, "bead.builder.result.json");
		const resultDigest = checkpoint(checkpointPath);
		const original = appendIntent(journalPath, null, { ...binding, state: "pending" });
		expect(original.kind).toBe("written");
		if (original.kind !== "written") return;
		const recorded = appendIntent(journalPath, original.revision, { ...binding, state: "pending", resultDigest, next_safe_action: action });
		expect(recorded.kind).toBe("written");

		let spawns = 1; // the interrupted original builder
		const decision = reconcileIntent(readIntentJournal(journalPath), binding);
		if (decision.kind === "start") spawns += 1;
		expect(decision.kind).toBe("recover");
		expect(decision).toMatchObject({ kind: "recover", next_safe_action: action });
		if (decision.kind === "recover" && decision.receipt.state === "pending") {
			const artifact = readCheckpointArtifact(checkpointPath, 4 << 20);
			expect(artifact.kind).toBe("ready");
			if (artifact.kind === "ready") expect(artifact.artifact.sha256).toBe(decision.receipt.resultDigest);
		}
		expect(spawns).toBe(1);

		// Legacy four-key pending rows (written before this field existed) also never authorize a respawn.
		const legacyPath = join(fixture.path, "legacy.intents.jsonl");
		writeFileSync(legacyPath, `${JSON.stringify({ ...binding, schema: 1, state: "pending" })}\n`);
		const legacy = reconcileIntent(readIntentJournal(legacyPath), binding);
		expect(legacy).toMatchObject({ kind: "recover", next_safe_action: action });
		expect(legacy.kind).not.toBe("start");
	} finally {
		fixture.cleanup();
	}
});
