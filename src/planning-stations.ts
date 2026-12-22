import { lstatSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { readLocalArtifact, strictJson } from "./kitlib/artifact.ts";
import { splitPlanLines } from "./planning-source.ts";

const CONVEYOR = ["build", "review", "land", "verify", "close"] as const;
const HOSTED = ["build", "review", "push/PR", "CI", "land", "verify", "close"] as const;
const RELEASE = [...HOSTED, "release", "install", "live use", "rollback"] as const;
const ROUTES = { local: CONVEYOR, hosted: HOSTED, release: RELEASE } as const;
type Station = (typeof RELEASE)[number];
const stationNames = new Map(RELEASE.map((name) => [name.toLowerCase(), name]));
const SAMPLE_LIMIT = 100;
const MATERIAL_RATE = 0.05;
const ROUTE_TABLE = "work item|station|proof";
const FAILURE_TABLE = "station|failure class|evidence|mitigation|residual|indicator|owner|revisit";

type WorkItem = { slug: string; type: string; line: number; dependsOn: readonly string[] };
type Finding = { code: string; message: string; line?: number; slug?: string; station?: Station; failure_class?: string };
type FailureRow = { station: Station; mitigation: string; residual: string; indicator: string; owner: string; revisit: string; line: number };
type Histogram = { end_states: Record<string, number>; sampled_attempts: number };
export type PlanningStationReport = Histogram & {
	status: "PASS" | "FAIL" | "NOT_MEASURED";
	result_dir: string;
	material_rate: number;
	observed_close_rate: number | null;
	expected_close_rate: number | null;
	work_items: { slug: string; proofs: { station: Station; proof: string | null }[] }[];
	uncovered_failure_classes: string[];
	findings: Finding[];
};

function visibleLines(source: string): string[] {
	const lines = splitPlanLines(source);
	let comment = false;
	let fence = "";
	for (let index = 0; index < lines.length; index++) {
		const text = lines[index]!.trim();
		const marker = /^(`{3,}|~{3,})/.exec(text)?.[1];
		if (fence) {
			if (marker?.startsWith(fence) && !text.slice(marker.length).trim()) fence = "";
			lines[index] = "";
			continue;
		}
		if (marker && !comment) {
			fence = marker;
			lines[index] = "";
			continue;
		}
		let visible = "";
		let offset = 0;
		while (offset < text.length) {
			const boundary = text.indexOf(comment ? "-->" : "<!--", offset);
			if (!comment) visible += text.slice(offset, boundary < 0 ? undefined : boundary);
			if (boundary < 0) break;
			offset = boundary + (comment ? 3 : 4);
			comment = !comment;
		}
		lines[index] = visible.trim();
	}
	return lines;
}

function cells(line: string): string[] {
	const row = line.slice(1, line.endsWith("|") ? -1 : undefined).split(/(?<!\\)\|/);
	return row.map((cell) => cell.trim().replace(/^`([^`]+)`$/, "$1"));
}

function supplied(value: string): boolean {
	return !["", "-", "—", "(none)", "none", "n/a"].includes(value.toLowerCase());
}

export function ledgerEndStates(resultDir: string, cwd: string): Histogram | null {
	const dir = lstatSync(resultDir, { throwIfNoEntry: false });
	if (dir === undefined) return null;
	if (!dir.isDirectory()) throw new Error("expected a real conveyor result directory");
	const files = readdirSync(resultDir).filter((name) => name.endsWith(".json") && !name.endsWith(".result.json"));
	if (files.length > 4096) throw new Error("more than 4096 ledger files; select a bounded conveyor result directory");
	// Native ledgers have no terminal timestamp. Order by last write and count each
	// (bead, attempt) once even while a retry leaves both live and archived copies.
	const paths = files.map((file) => {
		const path = join(resultDir, file);
		const stat = lstatSync(path);
		return { file, path, mtime: stat.mtimeMs };
	}).sort((a, b) => b.mtime - a.mtime || (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
	const histogram = new Map<string, number>();
	const attempts = new Set<string>();
	for (const entry of paths) {
		const artifact = readLocalArtifact(entry.path, { allowedRoot: resultDir, maxBytes: 8 * 1024 * 1024 });
		const ledger = strictJson(artifact.bytes, { path: entry.path, maxDepth: 64 });
		if (!ledger || typeof ledger !== "object" || !("v" in ledger) || ledger.v !== 1 || !("bead" in ledger) || typeof ledger.bead !== "string"
			|| !("repo" in ledger) || typeof ledger.repo !== "string" || !("attempt" in ledger) || typeof ledger.attempt !== "number"
			|| !Number.isSafeInteger(ledger.attempt) || ledger.attempt < 1 || !("state" in ledger) || typeof ledger.state !== "string"
			|| (entry.file !== `${ledger.bead}.json` && entry.file !== `${ledger.bead}.attempt${ledger.attempt}.json`))
			throw new Error(`not a version-1 bead ledger: ${entry.file}`);
		if (resolve(ledger.repo) !== cwd) continue;
		const state = ledger.state;
		if (state === "CLOSED" || state.startsWith("BLOCKED:") || state.startsWith("PARKED:") || state.startsWith("CANCELLED:")) {
			const key = `${ledger.bead}/${ledger.attempt}`;
			if (attempts.has(key)) continue;
			attempts.add(key);
			histogram.set(state, (histogram.get(state) ?? 0) + 1);
			if (attempts.size === SAMPLE_LIMIT) break;
		} else if (!["ADMITTED", "BUILDING", "REVIEWING", "LANDING", "VERIFYING"].includes(state) && !state.startsWith("DEFERRED:")) {
			throw new Error(`unknown conveyor state ${JSON.stringify(state)} in ${entry.file}`);
		}
	}
	return { end_states: Object.fromEntries(histogram), sampled_attempts: attempts.size };
}

function containsAncestor(item: WorkItem, slug: string, items: Map<string, WorkItem>): boolean {
	const stack = [...item.dependsOn];
	const visited = new Set([item.slug]);
	for (let dependency = stack.pop(); dependency !== undefined; dependency = stack.pop()) {
		if (visited.has(dependency)) continue;
		if (dependency === slug) return true;
		visited.add(dependency);
		const upstream = items.get(dependency);
		if (upstream) for (const parent of upstream.dependsOn) stack.push(parent);
	}
	return false;
}

function validRevisit(value: string): boolean {
	if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
	const time = Date.parse(value);
	return Number.isFinite(time) && new Date(time).toISOString().startsWith(value);
}

export function checkPlanningStations(source: string, items: readonly WorkItem[], cwd: string, reviewed = false): PlanningStationReport {
	const lines = visibleLines(source);
	const heading = lines.findIndex((line) => line.toLowerCase() === "## station pre-mortem");
	const configured = process.env.PIPELINE_RESULT_DIR?.trim();
	const resultDir = resolve(cwd, configured || "var/pipeline");
	const findings: Finding[] = [];
	const report: PlanningStationReport = {
		status: "NOT_MEASURED", result_dir: resultDir, material_rate: MATERIAL_RATE, sampled_attempts: 0,
		end_states: {}, observed_close_rate: null, expected_close_rate: null, work_items: [], uncovered_failure_classes: [], findings,
	};
	let histogram: Histogram | null = null;
	try {
		histogram = ledgerEndStates(resultDir, cwd);
	} catch (error) {
		findings.push({ code: "PLAN_STATION_LEDGER_UNREADABLE", message: `cannot read ${resultDir}: ${error instanceof Error ? error.message : String(error)}` });
	}
	if (heading < 0 && (histogram?.sampled_attempts ?? 0) === 0 && !reviewed && !configured && !findings.length) return report;
	if (histogram !== null) Object.assign(report, histogram);
	if (report.sampled_attempts > 0) report.observed_close_rate = (report.end_states.CLOSED ?? 0) / report.sampled_attempts;
	else if (!findings.length) findings.push({ code: "PLAN_STATION_LEDGER_EMPTY", message: `no terminal conveyor attempts for this repository in ${resultDir}; supply the native result directory via PIPELINE_RESULT_DIR` });

	const proofs = new Map<string, Map<Station, string>>();
	const failures = new Map<string, FailureRow>();
	const executable = new Map(items.filter(({ type }) => type !== "epic").map((item) => [item.slug, item]));
	let required: readonly Station[] = CONVEYOR;
	let routeLine = 0;
	let rateLine = 0;
	if (heading < 0) findings.push({ code: "PLAN_STATION_SECTION_MISSING", message: "add ## Station pre-mortem with Delivery route, Expected close rate, and station proof and failure class tables" });
	else {
		let table = "";
		for (let index = heading + 1; index < lines.length; index++) {
			const text = lines[index]!;
			const line = index + 1;
			if (text.startsWith("## ") || text.startsWith("# ")) break;
			if (text.startsWith("Delivery route:")) {
				const route = text.slice("Delivery route:".length).trim();
				if (routeLine || (route !== "local" && route !== "hosted" && route !== "release"))
					findings.push({ code: "PLAN_STATION_ROUTE_INVALID", line, message: "declare exactly one Delivery route: local, hosted or release" });
				else required = ROUTES[route];
				routeLine = line;
			}
			if (text.startsWith("Expected close rate:")) {
				const rate = /^Expected close rate: ([0-9]{1,3}(?:\.[0-9]{1,2})?)% -> ([0-9]{1,3}(?:\.[0-9]{1,2})?)%$/.exec(text);
				const baseline = Number(rate?.[1]);
				const expected = Number(rate?.[2]);
				if (rateLine || !rate || baseline > 100 || expected > 100)
					findings.push({ code: "PLAN_STATION_CLOSE_RATE_INVALID", line, message: "declare exactly one Expected close rate: <observed>% -> <target>%, to at most two decimal places" });
				else {
					report.expected_close_rate = expected / 100;
					if (report.observed_close_rate !== null && baseline !== Number((100 * report.observed_close_rate).toFixed(2)))
						findings.push({ code: "PLAN_STATION_CLOSE_BASELINE_MISMATCH", line, message: `baseline ${baseline}% differs from the observed ${(100 * report.observed_close_rate).toFixed(2)}% (${report.sampled_attempts} terminal attempts)` });
				}
				rateLine = line;
			}
			if (!text.startsWith("|")) { table = ""; continue; }
			const row = cells(text);
			if (!table) {
				const header = row.join("|").toLowerCase();
				const separator = lines[index + 1];
				if ((header === ROUTE_TABLE || header === FAILURE_TABLE) && separator?.startsWith("|")) {
					const rules = cells(separator);
					if (rules.length === row.length && rules.every((cell) => /^:?-+:?$/.test(cell))) { table = header; index++; }
				}
				continue;
			}
			if (table === ROUTE_TABLE) {
				const [slug = "", stationCell = "", proof = ""] = row;
				const station = stationNames.get(stationCell.toLowerCase());
				const covered = proofs.get(slug) ?? new Map<Station, string>();
				if (row.length !== 3 || !executable.has(slug) || !station || !supplied(proof) || covered.has(station))
					findings.push({ code: "PLAN_STATION_PROOF_INVALID", line, slug, station, message: "provide one proof per executable work item and station: | Work item | Station | Proof |" });
				else { covered.set(station, proof); proofs.set(slug, covered); }
			} else {
				const [stationCell = "", failure = "", evidence = "", mitigation = "", residual = "", indicator = "", owner = "", revisit = ""] = row;
				const station = stationNames.get(stationCell.toLowerCase());
				if (row.length !== 8 || !station || !supplied(failure) || !supplied(evidence) || failures.has(failure))
					findings.push({ code: "PLAN_STATION_FAILURE_ROW_INVALID", line, station, failure_class: failure, message: "provide one row per failure class: | Station | Failure class | Evidence | Mitigation | Residual | Indicator | Owner | Revisit |" });
				else failures.set(failure, { station, mitigation, residual, indicator, owner, revisit, line });
			}
		}
		if (!routeLine) findings.push({ code: "PLAN_STATION_ROUTE_INVALID", line: heading + 1, message: "declare Delivery route: local, hosted or release" });
		if (!rateLine) findings.push({ code: "PLAN_STATION_CLOSE_RATE_INVALID", line: heading + 1, message: "declare Expected close rate: <observed>% -> <target>%" });
	}
	for (const item of executable.values()) {
		const covered = proofs.get(item.slug);
		const obligations: PlanningStationReport["work_items"][number] = { slug: item.slug, proofs: [] };
		for (const station of required) {
			const proof = covered?.get(station) ?? null;
			obligations.proofs.push({ station, proof });
			if (proof === null) findings.push({ code: "PLAN_STATION_PROOF_MISSING", line: item.line, slug: item.slug, station, message: `add a ${station} proof for ${item.slug}: | Work item | Station | Proof |` });
		}
		report.work_items.push(obligations);
	}

	const material = Object.entries(report.end_states).filter(([state, count]) => state !== "CLOSED" && count / report.sampled_attempts > MATERIAL_RATE);
	const mitigations = new Set(material.map(([state]) => failures.get(state)?.mitigation));
	const work = [...executable.values()];
	const features = work.filter((item) => item.type === "feature");
	const firstFeatures = features.length ? features : work.filter((item) => !mitigations.has(item.slug));
	for (const [failure, count] of material) {
		const row = failures.get(failure);
		let reason = "add a failure-class row with evidence and a mitigation or residual";
		if (row) {
			const residualFields = [row.residual, row.indicator, row.owner, row.revisit];
			if (supplied(row.mitigation)) {
				const mitigation = executable.get(row.mitigation);
				if (!residualFields.some(supplied) && mitigation && !mitigation.dependsOn.length && firstFeatures.length
					&& firstFeatures.every((item) => containsAncestor(item, mitigation.slug, executable))) continue;
				reason = `mitigation ${row.mitigation} must be a ready work item (no blockers), a prerequisite of every feature entry, with no residual fields`;
			} else {
				if (residualFields.every(supplied) && validRevisit(row.revisit)) continue;
				reason = "name the residual, indicator, owner and revisit date (YYYY-MM-DD)";
			}
		}
		report.uncovered_failure_classes.push(failure);
		findings.push({ code: "PLAN_STATION_FAILURE_CLASS_UNCOVERED", line: row?.line, station: row?.station, failure_class: failure, message: `${failure} (${count}/${report.sampled_attempts}): ${reason}` });
	}
	report.uncovered_failure_classes.sort();
	report.status = findings.length ? "FAIL" : "PASS";
	return report;
}

export function planningStationLines(report: PlanningStationReport): string[] {
	const lines = ["", `Station pre-mortem: ${report.status} (${report.sampled_attempts} terminal attempts in ${report.result_dir})`];
	if (report.observed_close_rate !== null) lines.push(`- Observed close rate: ${(report.observed_close_rate * 100).toFixed(2)}%`);
	if (report.expected_close_rate !== null) lines.push(`- Expected close rate: ${(report.expected_close_rate * 100).toFixed(2)}%`);
	for (const finding of report.findings) lines.push(`- ${finding.line ? `line ${finding.line} ` : ""}${finding.code}: ${finding.message}`);
	return lines;
}
