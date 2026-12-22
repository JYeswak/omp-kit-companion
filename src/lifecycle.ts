// lifecycle.ts -- LIFECYCLEMANIFEST1 (ompkit-1ra0d.217): the idea-to-happy-product
// lifecycle as a checked manifest, not hand-written prose.
//
// The idea-to-happy-product map lived in hand-written prose that drifted like
// the docs it criticized, so this file makes the phase table machine-readable: one row per
// phase naming its exit criterion, verbs (in the src/commands.ts registry),
// doc path, test file and turnline metric. docs/lifecycle.json is the source;
// scripts/lifecycle-check.ts renders docs/lifecycle.md from it and fails on
// drift; the daily loop-close job (src/loop-close.ts) files or updates one
// bead per gap. A human is never the scheduled consumer.
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve, sep, isAbsolute } from "node:path";
import { COMMANDS } from "./commands.ts";

/** The eleven phases, in lifecycle order. */
export const LIFECYCLE_PHASES = [
	"discover",
	"validate",
	"plan",
	"build",
	"verify",
	"release",
	"launch",
	"operate",
	"measure-value",
	"revenue",
	"learn",
] as const;
export type LifecyclePhase = (typeof LIFECYCLE_PHASES)[number];

/** Version 2 handoff from one phase to the next; `via: []` is a declared chain gap. */
export interface LifecycleLink {
	to: string;
	/** Registry verb(s) (src/commands.ts) or existing repo-relative file path(s). */
	via: string[];
}

/** Version 2 live source descriptor (speeds table). */
export interface LifecycleSpeed {
	name: string;
	source: string;
	field: string;
	unit: string;
}

/** Version 2 conveyor end-state class to phase mapping (breaks table). */
export interface LifecycleBreak {
	class: string;
	phase: string;
}

export interface LifecycleRow {
	phase: string;
	exit_criterion: string;
	/** Null (or empty) means no verb automates this phase: a gap the daily job files. */
	verbs: string[] | null;
	/** Repo-relative path, or null when no doc covers this phase. */
	doc: string | null;
	/** Repo-relative path, or null when no test covers this phase. */
	test: string | null;
	/** A turnline field name, a value_<slug>/unsaved_<slug> field, or UNKNOWN (a gap). */
	metric: string;
	/** Honesty note about the row (e.g. automation with no registry verb); never a gap. */
	note?: string | null;
	/** Version 2 only: the handoff to the next phase; absent in version 1. */
	links?: LifecycleLink[] | null;
}

export interface LifecycleManifest {
	version: 1 | 2;
	rows: LifecycleRow[];
	/** Version 2 only: live source descriptors; absent in version 1. */
	speeds?: LifecycleSpeed[] | null;
	/** Version 2 only: conveyor end-state class to phase mapping; absent in version 1. */
	breaks?: LifecycleBreak[] | null;
}

/** Operations-map snapshot derived from the event ledger and conveyor results. */
export interface OperationMetrics {
	land_tip: {
		source: string;
		unknown: boolean;
		event_count: number;
		by_event: Record<string, number>;
		elapsed_ms: { n: number; median: number; p95: number };
	};
	conveyor: {
		source: string;
		unknown: boolean;
		sampled_attempts: number;
		end_states: Record<string, number>;
	};
}

export type LifecycleFacet = "verbs" | "doc" | "test" | "metric";
export interface LifecycleGap {
	phase: string;
	facet: LifecycleFacet;
}

/** Bounded manifest read; the manifest stays small but never unbounded. */
const MAX_MANIFEST_BYTES = 1024 * 1024;

/** turnline.py FIELDS plus its per-repo families (private there, named here). */
const TURNLINE_FIELDS: Record<string, true> = {
	refusals_7d: true,
	codes_7d: true,
	new_codes_7d: true,
	gate_min_7d: true,
	open: true,
	p01_share: true,
	creates_7d: true,
	closes_7d: true,
	cfs_refusals_7d: true,
	state_gb: true,
	unclassified_share: true,
};
const VALUE_METRIC = /^value_[a-z0-9_]+$/;
const UNSAVED_METRIC = /^unsaved_[a-z0-9_]+$/;

/** Every addressable verb: top-level names plus "parent sub" routes. */
export function registryVerbs(): string[] {
	const verbs: string[] = [];
	for (const command of COMMANDS) {
		verbs.push(command.name);
		if ("subcommands" in command && Array.isArray(command.subcommands)) {
			for (const sub of command.subcommands) {
				if (sub !== null && typeof sub === "object" && "name" in sub && typeof sub.name === "string" && sub.name !== "") {
					verbs.push(`${command.name} ${sub.name}`);
				}
			}
		}
	}
	return verbs;
}

/** The manifest file load: null manifest with "absent" means the loop is not installed in this tree. */
export function loadLifecycleManifest(path: string): { manifest: unknown; reason: "ok" | "absent" | "unreadable" | "oversize" | "invalid-json" } {
	try {
		if (!existsSync(path)) return { manifest: null, reason: "absent" };
		if (statSync(path).size > MAX_MANIFEST_BYTES) return { manifest: null, reason: "oversize" };
		return { manifest: JSON.parse(readFileSync(path, "utf8")) as unknown, reason: "ok" };
	} catch (error) {
		if (error instanceof SyntaxError) return { manifest: null, reason: "invalid-json" };
		return { manifest: null, reason: "unreadable" };
	}
}

function insideRoot(root: string, candidate: string): boolean {
	const base = resolve(root);
	return candidate === base || candidate.startsWith(`${base}${sep}`);
}

/** Parsed-JSON boundary shapes: every field stays unknown until the checks below. */
type RawManifest = { version?: unknown; rows?: unknown; speeds?: unknown; breaks?: unknown };
type RawRow = { phase?: unknown; exit_criterion?: unknown; verbs?: unknown; doc?: unknown; test?: unknown; metric?: unknown; note?: unknown; links?: unknown };

function existingRepoFile(root: string, value: string): boolean {
	const absolute = resolve(root, value);
	if (!insideRoot(root, absolute)) return false;
	try {
		return statSync(absolute).isFile();
	} catch {
		return false;
	}
}

/** Structural validation against the registry and the tree; UNKNOWN metrics are gaps, never findings. */
export function validateLifecycleManifest(manifest: unknown, root: string): string[] {
	if (typeof manifest !== "object" || manifest === null || Array.isArray(manifest)) {
		return ["LIFECYCLE_MANIFEST_SHAPE: manifest is not a JSON object"];
	}
	const doc = manifest as RawManifest;
	const findings: string[] = [];
	const version = doc.version;
	if (version !== 1 && version !== 2) {
		findings.push("LIFECYCLE_MANIFEST_VERSION: manifest version must be 1 or 2");
	}
	if (!Array.isArray(doc.rows)) {
		return [...findings, "LIFECYCLE_MANIFEST_SHAPE: manifest rows is not an array"];
	}
	const verbs = registryVerbs();
	const seen: Record<string, true> = {};
	doc.rows.forEach((entry: unknown, index: number) => {
		const where = `row ${index}`;
		if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
			findings.push(`LIFECYCLE_MANIFEST_SHAPE: ${where} is not an object`);
			return;
		}
		const { phase, exit_criterion, verbs: rowVerbs, doc: rowDoc, test: rowTest, metric, note, links: rowLinks } = entry as RawRow;
		if (typeof phase !== "string" || !(LIFECYCLE_PHASES as readonly string[]).includes(phase)) {
			findings.push(`LIFECYCLE_MANIFEST_UNKNOWN_PHASE: ${where} names no lifecycle phase`);
			return;
		}
		if (seen[phase] === true) {
			findings.push(`LIFECYCLE_MANIFEST_DUPLICATE_PHASE: phase ${phase} appears twice`);
		}
		seen[phase] = true;
		if (typeof exit_criterion !== "string" || exit_criterion.trim() === "") {
			findings.push(`LIFECYCLE_MANIFEST_EXIT: phase ${phase} names no exit criterion`);
		}
		if (rowVerbs !== null && rowVerbs !== undefined) {
			if (!Array.isArray(rowVerbs) || rowVerbs.some(verb => typeof verb !== "string" || verb === "")) {
				findings.push(`LIFECYCLE_MANIFEST_VERBS: phase ${phase} verbs is not an array of names`);
			} else {
				for (const verb of rowVerbs) {
					if (typeof verb === "string" && !verbs.includes(verb)) {
						findings.push(`LIFECYCLE_MANIFEST_UNKNOWN_VERB: phase ${phase} names missing verb ${JSON.stringify(verb)}`);
					}
				}
			}
		}
		for (const [facet, value] of [["doc", rowDoc], ["test", rowTest]] as const) {
			if (value === null || value === undefined) continue;
			if (typeof value !== "string" || value === "") {
				findings.push(`LIFECYCLE_MANIFEST_PATH: phase ${phase} ${facet} is not a path`);
				continue;
			}
			const absolute = resolve(root, value);
			if (!insideRoot(root, absolute)) {
				findings.push(`LIFECYCLE_MANIFEST_PATH: phase ${phase} ${facet} escapes the repo: ${JSON.stringify(value)}`);
				continue;
			}
			let isFile = false;
			try {
				isFile = statSync(absolute).isFile();
			} catch {
				isFile = false;
			}
			if (!isFile) {
				findings.push(`LIFECYCLE_MANIFEST_MISSING_${facet === "doc" ? "DOC" : "TEST"}: phase ${phase} ${facet} does not exist: ${JSON.stringify(value)}`);
			}
		}
		if (typeof metric !== "string" || metric === "") {
			findings.push(`LIFECYCLE_MANIFEST_METRIC: phase ${phase} names no metric or UNKNOWN`);
		} else if (metric !== "UNKNOWN" && TURNLINE_FIELDS[metric] !== true && !VALUE_METRIC.test(metric) && !UNSAVED_METRIC.test(metric)) {
			findings.push(`LIFECYCLE_MANIFEST_UNKNOWN_METRIC: phase ${phase} names no turnline field: ${JSON.stringify(metric)}`);
		}
		if (note !== null && note !== undefined && (typeof note !== "string" || note.trim() === "")) {
			findings.push(`LIFECYCLE_MANIFEST_NOTE: phase ${phase} note is not nonempty text`);
		}
		if (version === 2) {
			if (!Array.isArray(rowLinks)) {
				findings.push(`LIFECYCLE_LINK_MISSING: phase ${phase} has no links array`);
			} else {
				rowLinks.forEach((rawLink: unknown, linkIndex: number) => {
					if (typeof rawLink !== "object" || rawLink === null || Array.isArray(rawLink)) {
						findings.push(`LIFECYCLE_LINK_MISSING: phase ${phase} link ${linkIndex} is not an object`);
						return;
					}
					const { to, via } = rawLink as { to?: unknown; via?: unknown };
					if (typeof to !== "string" || !(LIFECYCLE_PHASES as readonly string[]).includes(to)) {
						findings.push(`LIFECYCLE_LINK_UNKNOWN_PHASE: phase ${phase} link to ${JSON.stringify(to)} is not a lifecycle phase`);
						return;
					}
					if (!Array.isArray(via) || via.some(linkVia => typeof linkVia !== "string" || linkVia === "")) {
						findings.push(`LIFECYCLE_LINK_VIA_UNRESOLVED: phase ${phase} link to ${to} via is not an array of nonempty strings`);
						return;
					}
					for (const rawVia of via) {
						const viaEntry = rawVia as string;
						if (verbs.includes(viaEntry)) continue;
						if (!isAbsolute(viaEntry) && existingRepoFile(root, viaEntry)) continue;
						findings.push(`LIFECYCLE_LINK_VIA_UNRESOLVED: phase ${phase} link to ${to} via ${JSON.stringify(viaEntry)} is neither a registry verb nor an existing repo path`);
					}
				});
			}
		}
	});
	if (version === 2) {
		if (!Array.isArray(doc.speeds)) {
			findings.push("LIFECYCLE_SPEEDS_MISSING: manifest has no speeds array");
		} else {
			const names: Record<string, true> = {};
			doc.speeds.forEach((rawSpeed: unknown, index: number) => {
				if (typeof rawSpeed !== "object" || rawSpeed === null || Array.isArray(rawSpeed)) {
					findings.push(`LIFECYCLE_SPEEDS_INVALID: speed row ${index} is not an object`);
					return;
				}
				const { name, source, field, unit } = rawSpeed as { name?: unknown; source?: unknown; field?: unknown; unit?: unknown };
				if (
					typeof name !== "string" || name === "" ||
					typeof source !== "string" || source === "" ||
					typeof field !== "string" || field === "" ||
					typeof unit !== "string" || unit === ""
				) {
					findings.push(`LIFECYCLE_SPEEDS_INVALID: speed row ${index} names a missing or empty name, source, field or unit`);
					return;
				}
				if (names[name] === true) {
					findings.push(`LIFECYCLE_SPEEDS_INVALID: speed name ${JSON.stringify(name)} appears twice`);
					return;
				}
				names[name] = true;
			});
		}
		if (!Array.isArray(doc.breaks)) {
			findings.push("LIFECYCLE_BREAKS_MISSING: manifest has no breaks array");
		} else {
			doc.breaks.forEach((rawBreak: unknown, index: number) => {
				if (typeof rawBreak !== "object" || rawBreak === null || Array.isArray(rawBreak)) {
					findings.push(`LIFECYCLE_BREAKS_INVALID: break row ${index} is not an object`);
					return;
				}
				const { class: breakClass, phase: breakPhase } = rawBreak as { class?: unknown; phase?: unknown };
				if (typeof breakClass !== "string" || breakClass.trim() === "" || breakClass.includes("*")) {
					findings.push(`LIFECYCLE_BREAKS_INVALID: break row ${index} names no exact class string`);
					return;
				}
				if (typeof breakPhase !== "string" || !(LIFECYCLE_PHASES as readonly string[]).includes(breakPhase)) {
					findings.push(`LIFECYCLE_BREAKS_UNKNOWN_PHASE: break ${breakClass} names unknown phase ${JSON.stringify(breakPhase)}`);
					return;
				}
			});
		}
	}
	for (const phase of LIFECYCLE_PHASES) {
		if (seen[phase] !== true) {
			findings.push(`LIFECYCLE_MANIFEST_MISSING_PHASE: no row for phase ${phase}`);
		}
	}
	return findings;
}

/** Every null/empty verbs, null doc/test, or UNKNOWN metric is one bead the daily job files. */
export function lifecycleGaps(manifest: LifecycleManifest): LifecycleGap[] {
	const gaps: LifecycleGap[] = [];
	for (const row of manifest.rows) {
		if (row.verbs === null || row.verbs === undefined || row.verbs.length === 0) {
			gaps.push({ phase: row.phase, facet: "verbs" });
		}
		if (row.doc === null || row.doc === undefined || row.doc === "") {
			gaps.push({ phase: row.phase, facet: "doc" });
		}
		if (row.test === null || row.test === undefined || row.test === "") {
			gaps.push({ phase: row.phase, facet: "test" });
		}
		if (row.metric === "UNKNOWN") {
			gaps.push({ phase: row.phase, facet: "metric" });
		}
	}
	return gaps;
}

const cell = (value: string | null): string => (value === null || value === undefined || value === "" ? "—" : `\`${value}\``);

/** Deterministic render of docs/lifecycle.md; no timestamps, rows in manifest order. */
export function renderLifecycleDoc(manifest: LifecycleManifest): string {
	const lines = [
		"---",
		"status: current",
		"---",
		"",
		"# Lifecycle manifest (generated)",
		"",
		"<!-- generated by `bun scripts/lifecycle-check.ts` from `docs/lifecycle.json`; do not edit -->",
		"",
		"This table is the checked version of the idea-to-happy-product phase map.",
		"The daily loop-close job files or updates one bead per gap below (`lifecycle:<phase>:<facet>`)",
		"and comments when a gap closes. Quiet refusal codes are diagnostics, not retirement work.",
		"",
		"| Phase | Exit criterion | Verbs | Doc | Test | Metric |",
		"|---|---|---|---|---|---|",
	];
	for (const row of manifest.rows) {
		const verbs = row.verbs === null || row.verbs === undefined || row.verbs.length === 0
			? "—"
			: row.verbs.map(verb => `\`${verb}\``).join(", ");
		lines.push(`| ${row.phase} | ${row.exit_criterion} | ${verbs} | ${cell(row.doc)} | ${cell(row.test)} | \`${row.metric}\` |`);
	}
	if (manifest.version === 2) {
		lines.push("", "## Links");
		lines.push("");
		for (const row of manifest.rows) {
			for (const link of row.links ?? []) {
				const via = link.via.length === 0 ? "gap" : link.via.join(", ");
				lines.push(`- ${row.phase} -> ${link.to}: ${via}`);
			}
		}
	}
	lines.push("", "## Row notes");
	lines.push("");
	const noted = manifest.rows.filter(row => row.note !== null && row.note !== undefined && row.note !== "");
	if (noted.length === 0) {
		lines.push("None.");
	} else {
		for (const row of noted) {
			lines.push(`- \`${row.phase}\`: ${row.note}`);
		}
	}
	lines.push("", "## Open gaps");
	lines.push("");
	const gaps = lifecycleGaps(manifest);
	if (gaps.length === 0) {
		lines.push("None: every phase names a verb, doc, test and metric.");
	} else {
		const byPhase: Record<string, string[]> = {};
		for (const gap of gaps) {
			const facets = byPhase[gap.phase] ?? [];
			facets.push(gap.facet);
			byPhase[gap.phase] = facets;
		}
		for (const row of manifest.rows) {
			const facets = byPhase[row.phase];
			if (facets === undefined) continue;
			lines.push(`- \`${row.phase}\`: ${facets.join(", ")}`);
		}
	}
	lines.push("");
	return `${lines.join("\n")}`;
}

/** Manifest path for a run root (the companion checkout the job audits). */
export function lifecycleManifestPath(root: string): string {
	return join(root, "docs", "lifecycle.json");
}

const OPERATIONS_NODE: Record<string, string> = {
	discover: "D",
	validate: "V",
	plan: "P",
	build: "B",
	verify: "Ve",
	release: "R",
	launch: "L",
	operate: "O",
	"measure-value": "M",
	revenue: "Rev",
	learn: "Learn",
};

function operationsChain(manifest: LifecycleManifest): string[] {
	const lines: string[] = [];
	const edges: string[] = [];
	for (const row of manifest.rows) {
		for (const link of row.links ?? []) {
			const label = link.via.length === 0 ? "gap" : link.via.join(", ");
			edges.push(`${row.phase} -->|${label}| ${link.to}`);
		}
	}
	const defined: Record<string, true> = {};
	const node = (phase: string): string => {
		const id = OPERATIONS_NODE[phase] ?? phase.replace(/[^A-Za-z0-9_]/g, "_");
		if (defined[phase] !== true) {
			defined[phase] = true;
			return `${id}[${phase}]`;
		}
		return id;
	};
	for (let index = 0; index < edges.length; index += 2) {
		const parts: string[] = [];
		for (let offset = 0; offset < 2 && index + offset < edges.length; offset += 1) {
			const edge = edges[index + offset]!;
			const [from, rest] = edge.split(" -->|") as [string, string];
			const close = rest.indexOf("| ");
			const label = rest.slice(0, close);
			const to = rest.slice(close + 2);
			if (parts.length === 0) parts.push(node(from));
			parts.push(`-->|${label}| ${node(to)}`);
		}
		lines.push(`  ${parts.join(" ")}`);
	}
	return lines;
}

/** Deterministic render of docs/operations-map.md from the manifest and snapshot. */
export function renderOperationsMapDoc(manifest: LifecycleManifest, metrics: OperationMetrics): string {
	const lines = [
		"---",
		"status: current",
		"---",
		"",
		"# Operations map (generated)",
		"",
		"<!-- generated by `bun scripts/lifecycle-check.ts` from `docs/lifecycle.json` and `docs/operations-map.metrics.json`; do not edit -->",
		"",
		"## Chain",
		"",
		"```mermaid",
		"flowchart LR",
		...operationsChain(manifest),
		"```",
		"",
		"## Speeds",
		"",
		"| Name | Source | Field | Unit | Value |",
		"|---|---|---|---|---|",
	];
	const landTipValue = metrics.land_tip.unknown ? "UNKNOWN" : String(metrics.land_tip.elapsed_ms.median);
	const conveyorValue = metrics.conveyor.unknown ? "UNKNOWN" : String(metrics.conveyor.sampled_attempts);
	for (const speed of manifest.speeds ?? []) {
		let value: string;
		if (speed.name === "land_tip_elapsed") value = landTipValue;
		else if (speed.name === "conveyor_end_states") value = conveyorValue;
		else value = "UNKNOWN";
		lines.push(`| \`${speed.name}\` | \`${speed.source}\` | \`${speed.field}\` | \`${speed.unit}\` | ${value} |`);
	}
	if ((manifest.speeds ?? []).length === 0) lines.push("", "None.");
	lines.push("", "## Breaks", "");
	const breaks = manifest.breaks ?? [];
	if (breaks.length === 0) {
		lines.push("None.");
	} else {
		lines.push("| Class | Phase | Count |");
		lines.push("|---|---|---|");
		for (const entry of breaks) {
			const count = metrics.conveyor.unknown
				? "UNKNOWN"
				: String(metrics.conveyor.end_states[entry.class] ?? 0);
			lines.push(`| \`${entry.class}\` | \`${entry.phase}\` | ${count} |`);
		}
	}
	const known: Record<string, true> = {};
	for (const entry of breaks) known[entry.class] = true;
	const unmapped = Object.keys(metrics.conveyor.end_states)
		.filter(entryClass => entryClass !== "CLOSED" && known[entryClass] !== true)
		.sort();
	lines.push("", "## Unmapped", "");
	if (metrics.conveyor.unknown) {
		lines.push("UNKNOWN");
	} else if (unmapped.length === 0) {
		lines.push("None.");
	} else {
		lines.push("| Class | Count |");
		lines.push("|---|---|");
		for (const entryClass of unmapped) {
			lines.push(`| \`${entryClass}\` | ${metrics.conveyor.end_states[entryClass]} |`);
		}
	}
	const closed = metrics.conveyor.unknown
		? "UNKNOWN"
		: String(metrics.conveyor.end_states.CLOSED ?? 0);
	lines.push("", "## CLOSED", "");
	lines.push(`\`CLOSED\`: ${closed}`);
	lines.push("", "## Gaps", "");
	const gaps = lifecycleGaps(manifest);
	if (gaps.length === 0) {
		lines.push("None: every phase names a verb, doc, test and metric.");
	} else {
		const byPhase: Record<string, string[]> = {};
		for (const gap of gaps) {
			const facets = byPhase[gap.phase] ?? [];
			facets.push(gap.facet);
			byPhase[gap.phase] = facets;
		}
		for (const row of manifest.rows) {
			const facets = byPhase[row.phase];
			if (facets === undefined) continue;
			lines.push(`- \`${row.phase}\`: ${facets.join(", ")}`);
		}
	}
	lines.push("");
	return lines.join("\n");
}
