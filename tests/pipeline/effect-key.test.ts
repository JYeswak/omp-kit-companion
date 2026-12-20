import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { lineCount, moduleSizeFinding } from "../../scripts/module-size-check.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import type * as Pipeline from "../../src/bead-pipeline.ts";
import type { EffectLocation } from "../../src/pipeline-effect-key.ts";

const pipelinePath = "src/bead-pipeline.ts";
const checkout = resolve(import.meta.dir, "../..");
const modulePath = process.env["PIPELINE_MODULE"] ?? join(checkout, pipelinePath);
// The plant selects the parent's existing ledger locator at runtime.
const { ledgerPathFor } = (await import(modulePath)) as typeof Pipeline;
const bead = "ompkit-parent.child";

// Old readers and callers still locate the schema-1 ledger the same way.
test("conveyor effect_key CONTROL", () => {
	const resultDir = join("var", "pipeline");
	expect(ledgerPathFor(resultDir, bead)).toBe(join(resultDir, `${bead}.json`));
	expect(() => ledgerPathFor(resultDir, "../other-tracker")).toThrow("refusing bead id");
});

test("conveyor effect_key P_EFFECT_KEY", () => {
	const tmp = ownedTmp("effect-key");
	try {
		const repo = join(tmp.path, "repo");
		const tracker = join(tmp.path, "tracker");
		const otherTracker = join(tmp.path, "other-tracker");
		for (const path of [repo, tracker, otherTracker]) mkdirSync(path);
		const repoAlias = join(tmp.path, "repo-alias");
		const trackerAlias = join(tmp.path, "tracker-alias");
		symlinkSync(repo, repoAlias);
		symlinkSync(tracker, trackerAlias);
		const resultA = join(tmp.path, "results-a");
		const resultB = join(tmp.path, "results-b");
		const run = { repo, tracker, admission: "approval-17", attempt: 1 };
		const operation = { station: "publish", resource: "refs/heads/main", subject: "original-candidate" };
		const proofDigest = "a".repeat(64);
		const firstQuery = { run, operation, proofDigest, generation: 1, capability: "original", expiresAt: 1 };
		const nextQuery = { run: { ...run, repo: repoAlias, tracker: trackerAlias }, operation, proofDigest, generation: 2, capability: "renewed", expiresAt: 2 };
		const first = ledgerPathFor(resultA, bead, firstQuery) as EffectLocation | string;
		const again = ledgerPathFor(resultB, bead, nextQuery) as EffectLocation | string;
		if (typeof first === "string" || typeof again === "string") {
			// The parent can locate both ledgers, but it splits the one business operation by output directory.
			if (first === join(resultA, `${bead}.json`) && again === join(resultB, `${bead}.json`)) process.stderr.write("not ok P_EFFECT_KEY\n");
			throw new Error("ledgerPathFor did not expose the stable effect key across result directories");
		}
		expect(first.path).toBe(join(resultA, `${bead}.json`));
		expect(again.path).toBe(join(resultB, `${bead}.json`));
		expect(again.runKey).toBe(first.runKey);
		expect(again.operationKey).toBe(first.operationKey);
		expect(first.priorIntent).toBe("absent");
		const prior = { operationKey: first.operationKey, proofDigest };
		expect(ledgerPathFor(resultB, bead, { ...nextQuery, prior }).priorIntent).toBe("match");
		const changedProof = ledgerPathFor(resultB, bead, { ...nextQuery, prior, proofDigest: "b".repeat(64) });
		expect(changedProof.operationKey).toBe(first.operationKey);
		expect(changedProof.priorIntent).toBe("different-proof");
		for (const scope of [{ ...run, repo: otherTracker }, { ...run, tracker: otherTracker }, { ...run, admission: "approval-18" }, { ...run, attempt: 2 }]) {
			const different = ledgerPathFor(resultA, bead, { ...firstQuery, run: scope, prior });
			expect(different.runKey).not.toBe(first.runKey);
			expect(different.priorIntent).toBe("different-operation");
		}
		for (const effect of [{ ...operation, station: "verify" }, { ...operation, resource: "refs/heads/test" }, { ...operation, subject: "replacement" }]) {
			const different = ledgerPathFor(resultA, bead, { ...firstQuery, operation: effect, prior });
			expect(different.runKey).toBe(first.runKey);
			expect(different.priorIntent).toBe("different-operation");
		}
		expect(ledgerPathFor(resultA, "ompkit-other.child", firstQuery).runKey).not.toBe(first.runKey);
	} finally {
		tmp.cleanup();
	}
});

test("module ceiling effect_key", () => {
	// The immediate parent was already over cap: no growth, not a blanket exemption.
	const parentLines = 7878;
	expect(moduleSizeFinding(pipelinePath, lineCount(readFileSync(modulePath, "utf8")), parentLines)).toBeNull();
	expect(moduleSizeFinding(pipelinePath, parentLines + 1, parentLines)).toContain("grew");
});
