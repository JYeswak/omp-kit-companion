import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { join } from "node:path";

export type EffectQuery = {
	/** Paths to the registered code and tracker authorities, not their working copies. */
	run: { repo: string; tracker: string; admission: string; attempt: number };
	/** The exact resource and original subject for this effect, supplied by its owning adapter. */
	operation: { station: string; resource: string; subject: string };
	proofDigest: string;
	prior?: { operationKey: string; proofDigest: string };
};

export type EffectLocation = {
	path: string;
	runKey: string;
	operationKey: string;
	/** Describes only the supplied prior record; not a proof of settlement or a grant to act. */
	priorIntent: "absent" | "match" | "different-operation" | "different-proof";
};

function key(parts: readonly (string | number)[]): string {
	return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

export function originalProofMatches(current: string, original: string): boolean {
	return current === original && /^[0-9a-f]{64}$/.test(original);
}

/** Keep schema-1 ledger paths unchanged; independently identify an effect when its admission is known. */
export function makeLedgerLocator(invalidBead: (bead: string) => Error) {
	function locate(resultDir: string, bead: string): string;
	function locate(resultDir: string, bead: string, query: EffectQuery): EffectLocation;
	function locate(resultDir: string, bead: string, query?: EffectQuery): string | EffectLocation {
		if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(bead)) throw invalidBead(bead);
		const path = join(resultDir, `${bead}.json`);
		if (query === undefined) return path;
		const { run, operation, prior, proofDigest } = query;
		const runKey = key(["pipeline-run-v1", realpathSync(run.repo), realpathSync(run.tracker), bead, run.admission, run.attempt]);
		const operationKey = key(["pipeline-operation-v1", runKey, operation.station, operation.resource, operation.subject]);
		const priorIntent = prior === undefined ? "absent"
			: prior.operationKey !== operationKey ? "different-operation"
				: originalProofMatches(proofDigest, prior.proofDigest) ? "match" : "different-proof";
		return { path, runKey, operationKey, priorIntent };
	}
	return locate;
}
