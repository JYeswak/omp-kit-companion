/**
 * GATEVERDICT1 (ompkit-landcache1): a content-addressed record of one exact-parent gate PASS.
 *
 * Why: `land --exact-parent` re-runs a 140-470 s gate every time, including for a candidate whose tree and
 * base the gate has already judged. The record is keyed by every input that can change the verdict:
 *
 *   candidate  the commit land was asked to publish (message-format members judge it, so tree alone is not enough)
 *   tree       candidate^{tree}
 *   base       the parent land verified (== fresh origin/main); a moved base is an honest MISS
 *   judge      digest of the parent's judging closure (gate scripts + selection code)
 *   selection  digest of (changed path set, affected-tests.ts, gate-ci-only.tsv at the candidate)
 *   runtime    digest of PATH and the pinned tool versions the suite env builds from
 *   hostClass  os/arch/ncpu, because the file budget's width derives from it
 *
 * Soundness rules, each enforced on read:
 *   - only PASS records exist; RED, UNJUDGED, timeout and truncation are never written;
 *   - a record whose key does not match byte-for-byte is a MISS;
 *   - the GREEN line must name this candidate;
 *   - a corrupt, oversized, symlinked or expired record is unlinked and re-run;
 *   - every failure path returns null/false and the caller runs the gate: the cache can never fail a land.
 */
import { createHash } from "node:crypto";
import { type Stats, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export const VERDICT_SCHEMA = "omp-kit-land-gate-verdict-v1";

export type GateVerdictKey = Readonly<{
	schema: typeof VERDICT_SCHEMA;
	candidate: string;
	tree: string;
	base: string;
	judge: string;
	selection: string;
	runtime: string;
	hostClass: string;
}>;

export type GateVerdictRecord = Readonly<{
	version: 1;
	key: GateVerdictKey;
	verdict: "PASS";
	green: string;
	createdMs: number;
	elapsedMs: number | null;
}>;

const MAX_BYTES = 64 * 1024;
const DEFAULT_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
const KEEP = 64;

function digest(parts: readonly string[]): string {
	const hash = createHash("sha256");
	hash.update("OMP-KIT-LAND-GATE-VERDICT-v1\0");
	// JSON with a fixed field order and no whitespace: the same bytes on every machine and locale.
	hash.update(JSON.stringify(parts));
	return hash.digest("hex");
}

/** 64-hex filename key; pure. */
export function gateVerdictKeyId(key: GateVerdictKey): string {
	return digest([key.schema, key.candidate, key.tree, key.base, key.judge, key.selection, key.runtime, key.hostClass]);
}

/** `<git-dir>/omp-kit/gate-verdicts`, or null when git cannot report its directory. */
export function gateVerdictDir(gitDir: string | null): string | null {
	return gitDir === null || gitDir === "" ? null : join(gitDir, "omp-kit", "gate-verdicts");
}

/** A digest of a judging closure: name -> blob sha, in sorted order. Pure over the given pairs. */
export function judgeDigest(files: readonly { path: string; sha: string }[]): string {
	return digest([...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)).map(f => `${f.path}:${f.sha}`));
}

/** A digest of the selection inputs: changed set (order-insensitive), selection code and manifest. Pure. */
export function selectionDigest(input: { changed: readonly string[]; affectedTests: string; gateCiOnly: string }): string {
	return digest([[...input.changed].sort().join("\n"), input.affectedTests, input.gateCiOnly]);
}

/** A digest of the runtime inputs that can change a test's verdict. Pure. */
export function runtimeDigest(input: { path: string; bun: string; python: string; omp: string }): string {
	return digest([input.path, input.bun, input.python, input.omp]);
}

function validHex(value: unknown, lengths: readonly number[]): boolean {
	return typeof value === "string" && lengths.includes(value.length) && /^[0-9a-f]+$/.test(value);
}

function sameKey(a: unknown, b: GateVerdictKey): boolean {
	if (typeof a !== "object" || a === null) return false;
	const k = a as Record<string, unknown>;
	return k.schema === b.schema && k.candidate === b.candidate && k.tree === b.tree && k.base === b.base
		&& k.judge === b.judge && k.selection === b.selection && k.runtime === b.runtime && k.hostClass === b.hostClass;
}

/** The filesystem calls one verdict read makes, injectable so a test can plant the lstat/unlink window. */
export type GateVerdictFs = Readonly<{
	lstatSync: (path: string) => Stats;
	readFileSync: (path: string) => string;
	unlinkSync: (path: string) => void;
}>;
const REAL_GATE_VERDICT_FS: GateVerdictFs = {
	lstatSync, unlinkSync, readFileSync: (path: string) => readFileSync(path, "utf8"),
};

function isMissing(error: unknown): boolean {
	return typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT";
}

/** Read and validate; a record that fails any rule is removed and the caller runs the gate. Never throws. */
export function readGateVerdict(dir: string | null, key: GateVerdictKey, candidate: string,
	opts: { maxAgeMs?: number; nowMs?: number; fs?: GateVerdictFs } = {}): GateVerdictRecord | null {
	if (dir === null) return null;
	const fs = opts.fs ?? REAL_GATE_VERDICT_FS;
	const path = join(dir, `${gateVerdictKeyId(key)}.json`);
	// MISSFIRST1 (PLAN D D3): a record that is not there is nothing to remove. The lstat is its own try, and
	// ENOENT returns before any unlink: unlinking on the way out of a failed lstat is how a reader deletes the
	// record a concurrent gate writer installed between the two calls. Only a record that exists and then
	// fails a rule is removed.
	let info: Stats;
	try {
		info = fs.lstatSync(path);
	} catch (error) {
		if (isMissing(error)) return null;
		try { fs.unlinkSync(path); } catch { /* nothing to remove */ }
		return null;
	}
	try {
		if (!info.isFile() || info.size > MAX_BYTES) { fs.unlinkSync(path); return null; }
		const record = JSON.parse(fs.readFileSync(path)) as GateVerdictRecord;
		const maxAge = opts.maxAgeMs ?? DEFAULT_MAX_AGE_MS;
		const now = opts.nowMs ?? Date.now();
		const ok = record !== null && typeof record === "object"
			&& record.version === 1
			&& record.verdict === "PASS"
			&& sameKey(record.key, key)
			&& validHex(record.key.judge, [64]) && validHex(record.key.selection, [64]) && validHex(record.key.runtime, [64])
			&& typeof record.green === "string" && record.green.startsWith(`FRESH-GATE: GREEN commit=${candidate}`)
			&& typeof record.createdMs === "number" && now - record.createdMs <= maxAge;
		if (!ok) { fs.unlinkSync(path); return null; }
		return record;
	} catch (error) {
		// The same rule after a successful lstat: a record that vanished before the read is a MISS, not a
		// corrupt record, so it is left for whoever holds it.
		if (isMissing(error)) return null;
		try { fs.unlinkSync(path); } catch { /* nothing to remove */ }
		return null;
	}
}

/**
 * VERDICTCOMPLETE1: an observed run is recordable only when the gate said every selected file was judged
 * here. The GREEN prefix alone also matches a run that deferred files to CI or to paused CI, which would be
 * reused later as a full PASS - the published-lie class. A missing token is refused too, so an older or
 * changed producer cannot silently reopen the hole. A fast-only run (test tiers skipped) emits `fast-only`,
 * never `complete`: it admits the publication it was run for, but is never recorded as full proof.
 */
export const VERDICT_COMPLETION_PREFIX = "FRESH-GATE: COMPLETION ";
// The producer (scripts/fresh-gate.sh judge_budget) emits exactly `complete ci=<state>` when it
// judged every selected file; a prefix match would also admit `complete-invalid ci=active`.
const VERDICT_COMPLETE_LINE = /^FRESH-GATE: COMPLETION complete ci=\S+$/;
// The producer emits `fast-only ci=<state>` when FAST_ONLY skipped test tiers; the
// `complete` matcher above rejects that token, so full replay and release reuse
// cannot record it as a full PASS.

/** Build a record from an observed GREEN run; null when the run is not recordable. */
export function gateVerdictFromRun(input: {
	key: GateVerdictKey; greenLine: string | undefined; completionLine: string | undefined;
	candidate: string; elapsedMs: number | null; nowMs?: number;
}): GateVerdictRecord | null {
	const green = input.greenLine;
	if (green === undefined || !green.startsWith(`FRESH-GATE: GREEN commit=${input.candidate}`)) return null;
	const completion = input.completionLine?.trim();
	if (completion === undefined || !VERDICT_COMPLETE_LINE.test(completion)) return null;
	return {
		version: 1,
		key: input.key,
		verdict: "PASS",
		green,
		createdMs: input.nowMs ?? Date.now(),
		elapsedMs: input.elapsedMs,
	};
}

/**
 * A crashed writer leaves `.<name>.<pid>.tmp`. Remove those whose pid is gone; a live pid's temp belongs to a
 * writer still composing it, so it is left alone. Never throws.
 */
function pruneStaleTemps(dir: string, name: string): void {
	let names: string[];
	try { names = readdirSync(dir); } catch { return; }
	for (const entry of names) {
		if (!entry.startsWith(`.${name}.`) || !entry.endsWith(".tmp")) continue;
		const pid = Number(entry.slice(`.${name}.`.length, -".tmp".length));
		if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) continue;
		try { process.kill(pid, 0); } catch { try { unlinkSync(join(dir, entry)); } catch { /* nothing to remove */ } }
	}
}

/** Atomic write (tmp + rename in the same directory), then prune. Never throws. */
export function writeGateVerdict(dir: string | null, record: GateVerdictRecord): boolean {
	if (dir === null) return false;
	try {
		mkdirSync(dir, { recursive: true });
		const name = `${gateVerdictKeyId(record.key)}.json`;
		pruneStaleTemps(dir, name);
		const tmp = join(dir, `.${name}.${process.pid}.tmp`);
		writeFileSync(tmp, JSON.stringify(record), { mode: 0o600 });
		renameSync(tmp, join(dir, name));
		pruneGateVerdicts(dir, KEEP);
		return true;
	} catch {
		return false;
	}
}

/** Keep the newest `keep` records; returns how many were removed. Never throws. */
export function pruneGateVerdicts(dir: string, keep: number): number {
	try {
		const rows = readdirSync(dir)
			.filter(name => name.endsWith(".json") && !name.startsWith("."))
			.map(name => ({ name, at: lstatSync(join(dir, name)).mtimeMs }))
			.sort((a, b) => b.at - a.at);
		let removed = 0;
		for (const row of rows.slice(keep)) {
			try { unlinkSync(join(dir, row.name)); removed += 1; } catch { /* another process won */ }
		}
		return removed;
	} catch {
		return 0;
	}
}


/**
 * One line per reuse, so the reuse share is measurable without a special run. Bounded: the file is rewritten to
 * the newest `keep` lines once it grows past them. Never throws, and never carries a verdict of its own.
 */
export function appendGateVerdictReuse(
	dir: string | null, record: GateVerdictRecord, elapsedMs: number | null, keep = 200,
): void {
	if (dir === null) return;
	const path = join(dir, "reuse.jsonl");
	const line = JSON.stringify({
		ts: Date.now(),
		candidate: record.key.candidate,
		base: record.key.base,
		key: gateVerdictKeyId(record.key),
		judgedMs: record.elapsedMs,
		elapsedMs,
	});
	try {
		mkdirSync(dir, { recursive: true });
		let rows: string[] = [];
		try {
			rows = readFileSync(path, "utf8").split("\n").filter((row) => row.length > 0);
		} catch { /* first reuse */ }
		rows.push(line);
		writeFileSync(path, `${rows.slice(-keep).join("\n")}\n`, { mode: 0o600 });
	} catch { /* the audit is best-effort; the reuse itself already succeeded */ }
}
