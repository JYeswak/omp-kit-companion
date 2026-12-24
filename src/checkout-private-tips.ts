/**
 * checkout-private-tips: classify checkout ref tips relative to the source
 * repository in ONE reachability call (ompkit-4ssfue.8).
 *
 * An ovnfs checkout is a copy of the source's whole .git, so it carries every
 * source branch. Only tips the source cannot already reach are private work.
 * A tip is present when the source has it under the same name with the same
 * OID, or when it is reachable from any source ref; otherwise it is private.
 * Tips the source cannot read (own commits, malformed OIDs) are private and
 * listed in missingObjects. Every Git failure fails closed: unknown tips are
 * reported private, never present.
 */
import { isAbsolute } from "node:path";
import { loadFactor } from "./kitlib/load.ts";
import { runSync } from "./kitlib/run.ts";
import type { RunResult } from "./kitlib/run.ts";

const GIT_FLOOR_S = 10;
const MAX_OUTPUT_BYTES = 4 << 20;
const OID_PATTERN = /^[0-9a-f]{40}$/;

export type PrivateTip = { ref: string; oid: string };

export type PrivateTipsResult = {
	present: PrivateTip[];
	private: PrivateTip[];
	missingObjects: string[];
};

/**
 * Classify tips against the source repository.
 *
 * @param sourceRepo absolute path to the source repository (the ovnfs store's repo)
 * @param tips ref tips to classify: HEAD as `{ref: "HEAD", oid}` and branches as
 *   `{ref: "refs/heads/<name>", oid}` (annotated tags may use the peeled commit OID)
 * @param exclude optional extra committish OIDs to treat as not private (and
 *   their ancestors), used by the custody reader for a retained base commit
 */
export function privateTipsRelativeToSource(
	sourceRepo: string,
	tips: readonly { ref: string; oid: string }[],
	exclude: readonly string[] = [],
): PrivateTipsResult {
	if (tips.length === 0) return { present: [], private: [], missingObjects: [] };
	const uniqueOids: string[] = [];
	const seen = new Set<string>();
	for (const tip of tips) {
		if (seen.has(tip.oid)) continue;
		seen.add(tip.oid);
		uniqueOids.push(tip.oid);
	}
	const failClosed = (missing: string[]): PrivateTipsResult => ({
		present: [],
		private: tips.map((tip) => ({ ref: tip.ref, oid: tip.oid })),
		missingObjects: missing,
	});
	if (!isAbsolute(sourceRepo)) return failClosed(uniqueOids);

	const validOids = uniqueOids.filter((oid) => OID_PATTERN.test(oid));
	const malformed = uniqueOids.filter((oid) => !OID_PATTERN.test(oid));
	const excluded = exclude.filter((oid) => OID_PATTERN.test(oid));
	const privateOids = new Set<string>(malformed);
	const missing = new Set<string>(malformed);

	if (validOids.length > 0) {
		const revList = (args: string[]): RunResult | null => {
			try {
				const run = runSync(["git", "--no-replace-objects", "-C", sourceRepo, "rev-list", ...args], {
					cwd: sourceRepo,
					deadline_s: Math.ceil(GIT_FLOOR_S * loadFactor()),
					max_output_bytes: MAX_OUTPUT_BYTES,
				});
				return run.rc === 0 && !run.timed_out && !run.killed && !run.truncated ? run : null;
			} catch {
				return null;
			}
		};
		const decodeOids = (run: RunResult): string[] => new TextDecoder().decode(run.stdout)
			.split("\n").map((line) => line.trim()).filter((oid) => OID_PATTERN.test(oid));
		// Happy path: ONE rev-list call classifies every readable tip against all
		// source refs. It fails only when an own commit is unreadable by the source.
		const walk = revList(["--no-walk", ...validOids, "--not", "--all", ...excluded]);
		if (walk !== null) {
			for (const oid of decodeOids(walk)) privateOids.add(oid);
		} else {
			// Older Git lacks --missing=print: find existing objects with
			// --ignore-missing, then classify those in a second call. A failure
			// anywhere fails closed.
			const exists = revList(["--no-walk", "--ignore-missing", ...validOids]);
			if (exists === null) return failClosed(uniqueOids);
			const existing = new Set<string>();
			for (const oid of decodeOids(exists)) if (validOids.includes(oid)) existing.add(oid);
			for (const oid of validOids) {
				if (!existing.has(oid)) {
					missing.add(oid);
					privateOids.add(oid);
				}
			}
			if (existing.size > 0) {
				const privateRun = revList(["--no-walk", "--ignore-missing", ...[...existing], "--not", "--all", ...excluded]);
				if (privateRun === null) return failClosed(uniqueOids);
				for (const oid of decodeOids(privateRun)) privateOids.add(oid);
			}
		}
	}

	const present: PrivateTip[] = [];
	const priv: PrivateTip[] = [];
	for (const tip of tips) {
		const entry = { ref: tip.ref, oid: tip.oid };
		if (privateOids.has(tip.oid)) priv.push(entry);
		else present.push(entry);
	}
	return { present, private: priv, missingObjects: uniqueOids.filter((oid) => missing.has(oid)) };
}
