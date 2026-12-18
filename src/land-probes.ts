// LANDPROBE1 (ompkit-byni7): cheap read-only release probes on every landed main SHA.
//
// The cut-time readiness check (inspectReleaseReady) runs a shared probe set from
// scripts/release-preflight.sh, but only at the cut — the .166 Bun pin and the .167
// version mismatch surfaced there, after the land. This module runs the local-only
// subset of those shared probes (version, signing, attestation: each a local
// `git show <sha>:<path>` read, no network, no gh, no suite) against each landed
// SHA beside the suite, stores the row before the corresponding cut, and reports
// failures to the landing author with the qualification verdict.
//
// A probe failure never unpublishes a land: the row is evidence, not a gate.
// Network probes (ci, releases, product-bead floor) stay at the cut, where their
// inputs (hosted runs, published releases, the next version) exist.
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { runSync, type RunResult } from "./kitlib/run.ts";

/** The `release_probes` value one published land carries: status, evidence and the stored-row ref. */
export interface LandReleaseProbeField {
	status: string;
	sha: string;
	land_at: string;
	overall: string;
	probes: LandReleaseProbeResult[];
	ref: string | null;
	line: string;
}

/** One land-result fragment: `{ release_probes }` on success, `null` when the row could not be stored. Spreading `null` is a no-op, so callers stay branch-free. */
export function probeReleaseOrNull(repo: string, sha: string, kitRoot: string): { release_probes: LandReleaseProbeField } | null {
	try {
		return attachLandReleaseProbes(repo, sha, kitRoot);
	} catch {
		return null;
	}
}

/** The shared preflight probes cheap enough to run at land time (local git reads only). */
export const LAND_RELEASE_PROBE_NAMES = ["version", "signing", "attestation"] as const;
export type LandReleaseProbeName = (typeof LAND_RELEASE_PROBE_NAMES)[number];

export interface LandReleaseProbeResult { name: string; ok: boolean; detail: string }
export interface LandReleaseProbeRow {
	kind: "land-release-probes";
	sha: string;
	land_at: string;
	overall: "PASS" | "FAIL" | "UNAVAILABLE";
	probes: LandReleaseProbeResult[];
	kit_version: string | null;
}

export const LAND_RELEASE_PROBES_FILE = "land-release-probes.jsonl";

function gitDirOf(repo: string): string | null {
	const run = runSync(["git", "-C", repo, "rev-parse", "--absolute-git-dir"],
		{ cwd: repo, deadline_s: 15, max_output_bytes: 1 << 16 });
	if (run.rc !== 0 || run.timed_out || run.killed) return null;
	const out = new TextDecoder().decode(run.stdout).trim();
	return out ? out : null;
}

function probeDetail(run: RunResult): { ok: boolean; detail: string } {
	const decoder = new TextDecoder();
	const out = decoder.decode(run.stdout).trim();
	const err = decoder.decode(run.stderr).trim();
	const ok = run.rc === 0 && !run.timed_out && !run.truncated && !run.total_truncated && !run.killed;
	return { ok, detail: ok ? (out || "PASS") : [out, err].filter(Boolean).join(" ") || `exit ${run.rc}` };
}

/** Run the shared read-only probes against one landed SHA. Fail-open: never throws. */
export function runLandReleaseProbes(repo: string, sha: string, kitRoot: string): LandReleaseProbeRow {
	const land_at = new Date().toISOString();
	const fail = (detail: string): LandReleaseProbeRow =>
		({ kind: "land-release-probes", sha, land_at, overall: "UNAVAILABLE", probes: [], kit_version: null, ...(detail ? { detail } : {}) } as LandReleaseProbeRow);
	if (!/^[0-9a-f]{40}$/.test(sha)) return fail(`invalid sha ${sha}`);
	const library = join(kitRoot, "scripts", "release-preflight.sh");
	if (!existsSync(library)) return fail("release-preflight.sh is missing");
	try {
		const show = runSync(["git", "-C", repo, "show", `${sha}:package.json`],
			{ cwd: repo, deadline_s: 15, max_output_bytes: 1 << 20 });
		if (show.rc !== 0) return { kind: "land-release-probes", sha, land_at, overall: "FAIL", kit_version: null,
			probes: [{ name: "version", ok: false, detail: "package.json is missing" }] };
		let version: string | null = null;
		try {
			const pkg = JSON.parse(new TextDecoder().decode(show.stdout));
			if (pkg !== null && typeof pkg === "object" && typeof (pkg as Record<string, unknown>).version === "string")
				version = (pkg as Record<string, unknown>).version as string;
		} catch { /* version stays null: the version probe reports the mismatch */ }
		const probes: LandReleaseProbeResult[] = LAND_RELEASE_PROBE_NAMES.map((name) => {
			// The shared probes take (repo, sha, version, scripts-parent): version
			// resolves release-train.sh under $4, mirroring the cut-time caller.
			const run = runSync(["sh", library, name, repo, sha, version ?? "", kitRoot],
				{ cwd: repo, deadline_s: 30, max_output_bytes: 1 << 20 });
			const { ok, detail } = probeDetail(run);
			return { name, ok, detail: detail.slice(0, 2000) };
		});
		const bad = probes.filter((probe) => !probe.ok);
		return { kind: "land-release-probes", sha, land_at,
			overall: bad.length ? "FAIL" : "PASS", probes, kit_version: version };
	} catch (error) {
		return fail(error instanceof Error ? error.message : String(error));
	}
}

/** Append one probe row to the repo-local ledger the cut reads. Returns the evidence ref. */
export function recordLandReleaseProbes(repo: string, row: LandReleaseProbeRow): { path: string; ref: string } | null {
	try {
		const gitDir = gitDirOf(repo);
		if (gitDir === null) return null;
		const dir = join(gitDir, "omp-kit");
		mkdirSync(dir, { recursive: true });
		const path = join(dir, LAND_RELEASE_PROBES_FILE);
		appendFileSync(path, `${JSON.stringify(row)}\n`);
		return { path, ref: `${path}#sha=${row.sha}` };
	} catch {
		return null;
	}
}

/** Read the stored row for one SHA, if a land recorded it. */
export function readLandReleaseProbes(repo: string, sha: string): LandReleaseProbeRow | null {
	try {
		const gitDir = gitDirOf(repo);
		if (gitDir === null) return null;
		const text = readFileSync(join(gitDir, "omp-kit", LAND_RELEASE_PROBES_FILE), "utf8");
		for (const line of text.split("\n")) {
			if (!line.trim()) continue;
			try {
				const row = JSON.parse(line) as LandReleaseProbeRow;
				if (row?.kind === "land-release-probes" && row.sha === sha) return row;
			} catch { /* a partial final line never hides an earlier complete row */ }
		}
		return null;
	} catch {
		return null;
	}
}

/**
 * Run the land-time probes for one published SHA and store the row. Fail-open:
 * always returns a fragment for the land result, never throws, never refuses.
 */
export function attachLandReleaseProbes(repo: string, sha: string, kitRoot: string): { release_probes: LandReleaseProbeField } {
	try {
		const row = runLandReleaseProbes(repo, sha, kitRoot);
		const stored = recordLandReleaseProbes(repo, row);
		const bad = row.probes.filter((probe) => !probe.ok);
		const failures = bad.map((probe) => `${probe.name}: ${probe.detail}`).join("; ");
		const line = row.overall === "PASS"
			? `RELEASE_PROBES PASS sha=${sha} probes=${row.probes.map((probe) => probe.name).join(",")}`
			: `RELEASE_PROBES ${row.overall} sha=${sha}${failures ? `; ${failures}` : ""}`;
		return { release_probes: { status: row.overall === "PASS" ? "OK" : "FAIL", sha, land_at: row.land_at,
			overall: row.overall, probes: row.probes, ref: stored?.ref ?? null, line } };
	} catch (error) {
		return { release_probes: { status: "FAIL", sha, land_at: new Date().toISOString(), overall: "UNAVAILABLE",
			probes: [], ref: null, line: `RELEASE_PROBES UNAVAILABLE sha=${sha}: ${error instanceof Error ? error.message : String(error)}` } };
	}
}
