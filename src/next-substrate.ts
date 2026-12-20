import { accessSync, constants, lstatSync, opendirSync, realpathSync, renameSync, writeFileSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { ArtifactError, readLocalArtifact, strictJson } from "./kitlib/artifact.ts";
import type { run } from "./kitlib/run.ts";
import { localScratchRoot, ownedTmp, ownedTmpRoot } from "./kitlib/tmp.ts";
import { checkKickoff } from "./planning-kickoff.ts";
import { isSlug, planningReviewStatus } from "./planning-convert.ts";
import { releaseRoot } from "./paths.ts";
import { active, nextPlanFiles, scopeRows, sha256, stringList, terminal, type Fact, type LandRoute, type PlanningFacts, type Row, type StageFact, type StageInputs } from "./next-stage.ts";
import { isRecord } from "./type-guards.ts";

export type NextRuntime = { run: typeof run; now: () => number; scratchRoot?: string; kitCommand?: readonly string[] };
type Adoption = { status: "absent" | "current" | "stale"; path: string; legacy_acceptance: boolean; legacy_rows: number | null; plan_sha256: string | null };
export type StageRead = { input: StageInputs; observations: Partial<Record<Fact, StageFact>>; files: { kickoff: string; nextKickoff: string }; adoption: Adoption | null; admittedIds: Set<string>; resultDir: string; diagnostics: string[] };
export class FactUnavailable extends Error {
	constructor(readonly fact: Fact, readonly source: string, reason: unknown) { super(String(reason)); }
}
const MAX_DOC = 8 * 1024 * 1024;
const MAX_CONFIG = 1 << 20;
const DRY_RUN_TTL_MS = 5 * 60_000;
const DECISION_ID = /^J-\d{4}-\d{2}-\d{2}-\d{2}$/;
const ROW_ID = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const HASH = /^[a-f0-9]{64}$/;
const REVIEW_FILE = /^round[_-]?\d{1,4}[a-z]?[-_.]/i;
const utf8 = new TextDecoder("utf-8", { fatal: true });
const ordered = (entries: readonly string[]) => [...new Set(entries)].sort();

export function repoPath(repo: string, path: string): string {
	const rel = relative(repo, resolve(repo, path));
	if (rel === "" || rel === ".." || rel.startsWith("../") || isAbsolute(rel)) throw Error(`path outside repository: ${path}`);
	return rel;
}

export function artifactAt(root: string, path: string, maxBytes = MAX_DOC) {
	const absolute = resolve(root, path);
	try { return readLocalArtifact(absolute, { allowedRoot: root, maxBytes }); }
	catch (error) {
		if (error instanceof ArtifactError && error.code === "MISSING" && !error.evidence.reason && !lstatSync(absolute, { throwIfNoEntry: false })) return null;
		throw error;
	}
}

function document(repo: string, path: string) {
	const artifact = artifactAt(repo, path);
	return artifact === null ? null : { text: utf8.decode(artifact.bytes), sha: artifact.sha256 };
}

export function note(read: StageRead, at: string, name: Fact, source: string, value: unknown, status: StageFact["status"] = "KNOWN") {
	read.observations[name] = { name, source, value, at, status };
}

function recordAt(root: string, path: string) {
	const file = artifactAt(root, path, MAX_CONFIG);
	if (!file) return null;
	const data = strictJson(file.bytes, { path: file.path });
	if (!isRecord(data)) throw Error(`invalid object: ${path}`);
	return data;
}

function listConfig(value: unknown, field: string): string[] {
	if (value === undefined) return [];
	if (!stringList(value)) throw Error(`invalid [plan] ${field}`);
	return ordered(value);
}

function readLand(repo: string, value: unknown): LandRoute | null {
	if (!isRecord(value)) return null;
	if (value.ci_mode === "github" && value.land_route === "pr-ci") return { ci_mode: "github", land_route: "pr-ci", decision_path: null, decision_id: null, conveyor_available: true };
	if (value.ci_mode !== "none" || value.land_route !== "exact-parent-no-ci") return null;
	const decision_path = typeof value.decision_path === "string" ? repoPath(repo, value.decision_path) : null;
	const file = decision_path ? document(repo, decision_path) : null;
	const ids = (file?.text.split("\n") ?? []).flatMap(line => {
		const match = /^decision_id[ \t]*[:=][ \t]*(.+)$/.exec(line.trim().replace(/^-[ \t]+/, ""));
		if (!match) return [];
		return [match[1]!.replace(/^["']|["']$/g, "")];
	});
	return { ci_mode: "none", land_route: "exact-parent-no-ci", decision_path, decision_id: ids.length === 1 && DECISION_ID.test(ids[0]!) ? ids[0]! : null, conveyor_available: false };
}

function readConfig(repo: string) {
	const file = artifactAt(repo, ".omp/plan.toml", MAX_CONFIG);
	if (!file) return null;
	const config = Bun.TOML.parse(utf8.decode(file.bytes));
	if (!isRecord(config) || !isRecord(config.plan)) throw Error("expected a plan table");
	const plan = config.plan;
	if (typeof plan.name !== "string" || !isSlug(plan.name) || typeof plan.path !== "string") throw Error("expected [plan] name and path");
	const missions = listConfig(plan.missions, "missions"), labels = listConfig(plan.scope_labels, "scope_labels");
	if (missions.some(m => !isSlug(m))) throw Error("[plan] missions must be lowercase slugs");
	if (plan.reviews !== undefined && typeof plan.reviews !== "string") throw Error("invalid [plan] reviews");
	return { mission: plan.name, path: repoPath(repo, plan.path), missions: missions.length ? missions : [plan.name], labels,
		reviews: typeof plan.reviews === "string" ? repoPath(repo, plan.reviews) : null,
		explicitScope: missions.length > 0 && Array.isArray(plan.scope_labels), land: config.land,
		ledgerDir: isRecord(config.pipeline) ? config.pipeline.result_dir : undefined };
}

function directoryEntries(repo: string, path: string, visit: (name: string) => void) {
	const dir = join(repo, path);
	const stat = lstatSync(dir, { throwIfNoEntry: false });
	if (!stat) return;
	if (!stat.isDirectory() || repoPath(repo, realpathSync(dir)) !== path) throw Error(`unsafe directory ${path}`);
	const entries = opendirSync(dir);
	try { for (let entry; (entry = entries.readSync()) !== null;) visit(entry.name); }
	finally { entries.closeSync(); }
}

function reviewFacts(repo: string, path: string | null) {
	const entries: [string, string][] = [];
	const labels = new Set<string>();
	if (path) directoryEntries(repo, path, name => {
		if (!(name.endsWith(".md") && REVIEW_FILE.test(name)) && name !== "findings.jsonl") return;
		const file = document(repo, join(path, name));
		if (!file) throw Error(`review file vanished: ${name}`);
		entries.push([name, file.sha]);
		if (name !== "findings.jsonl") labels.add(name);
		else for (const line of file.text.split("\n")) if (line.trim()) {
			const row: unknown = JSON.parse(line);
			if (!isRecord(row)) throw Error("malformed findings.jsonl row");
			if (typeof row.round === "number" && Number.isSafeInteger(row.round) && row.round > 0 || typeof row.round === "string" && /^\d{1,4}[a-z]?$/i.test(row.round)) labels.add(`round:${row.round}`);
		}
	});
	return { count: labels.size, digest: sha256(JSON.stringify(entries.sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))) };
}

function effectiveAdoption(repo: string, receipt: Record<string, unknown> | null, plan: PlanningFacts) {
	if (!receipt) return false;
	const land = receipt.land;
	return receipt.schema === 1 && receipt.plan_name === plan.mission && receipt.plan_sha256 === plan.sha
		&& typeof receipt.plan_path === "string" && repoPath(repo, receipt.plan_path) === plan.path
		&& stringList(receipt.missions) && JSON.stringify(ordered(receipt.missions)) === JSON.stringify(plan.missions)
		&& stringList(receipt.scope_labels) && JSON.stringify(ordered(receipt.scope_labels)) === JSON.stringify(plan.labels)
		&& isRecord(land) && plan.land !== null && land.ci_mode === plan.land.ci_mode && land.land_route === plan.land.land_route
		&& (land.decision_path ?? null) === plan.land.decision_path && (land.decision_id ?? null) === plan.land.decision_id
		&& (plan.land.ci_mode !== "none" || plan.land.decision_id !== null);
}

export async function readCommand(runtime: NextRuntime, repo: string, argv: readonly string[], acceptedRc = [0], deadline_s = 10) {
	const result = await runtime.run(argv, { cwd: repo, deadline_s, grace_s: 0.2, max_output_bytes: 16 << 20,
		env: { ...process.env, GIT_OPTIONAL_LOCKS: "0" } });
	if (result.timed_out || result.truncated || result.total_truncated || result.rc === null || !acceptedRc.includes(result.rc)) {
		throw Error(`${argv[0]}: ${result.timed_out ? "timed out" : result.truncated || result.total_truncated ? "truncated" : `exit ${result.rc}: ${utf8.decode(result.stderr).trim().slice(0, 512)}`}`);
	}
	return utf8.decode(result.stdout);
}

async function planningReport(runtime: NextRuntime, repo: string, plan: PlanningFacts, tail: string[], deadline = 10) {
	const output = await readCommand(runtime, repo, [...(runtime.kitCommand ?? ["omp-kit"]), "planning", "convert", "--plan", join(repo, plan.path), "--mission", plan.mission, ...tail, "--json"], [0, 1, 3], deadline);
	const envelope: unknown = JSON.parse(output);
	if (!isRecord(envelope) || !isRecord(envelope.data)) throw Error("missing native planning convert envelope");
	return envelope.data;
}

function dryFindings(data: Record<string, unknown>) {
	const arrays = [data.unparseable_blocks, data.item_findings, data.uncovered_what_letters, data.dependency_cycles];
	if (!arrays.every(Array.isArray) || data.overall === "UNAVAILABLE" || data.db_refusal || (Array.isArray(data.create_failures) && data.create_failures.length > 0)) throw Error("native dry-run did not produce a complete result");
	const projected = data.created_items;
	if (!Array.isArray(projected) || !projected.every(row => isRecord(row) && typeof row.external_ref === "string")) throw Error("missing native dry-run projection");
	return { clean: data.overall === "CLEAN" && arrays.every(part => (part as unknown[]).length === 0), projected_refs: projected.map(row => String(row.external_ref)).sort() };
}

function kitVersion() {
	if (Bun.main.endsWith(".ts")) {
		const artifact = artifactAt(import.meta.dir, "planning-convert.ts");
		if (!artifact) throw Error("cannot bind the source version of planning convert");
		return `source:${artifact.sha256}`;
	}
	const manifest = recordAt(releaseRoot(process.execPath), "release-manifest.json");
	if (typeof manifest?.version !== "string" || !manifest.version) throw Error("cannot bind the installed kit version");
	return manifest.version;
}

async function cachedDryRun(runtime: NextRuntime, repo: string, plan: PlanningFacts, reviewDigest: string, version: string, trackerRoot: string, hasExisting: boolean) {
	const root = realpathSync(runtime.scratchRoot ?? localScratchRoot(ownedTmpRoot()).root);
	const project = async (dbPath: string) => {
		const findings = dryFindings(await planningReport(runtime, repo, plan, ["--dry-run", "--db", dbPath, "--tracker-root", trackerRoot], 25));
		if (document(repo, plan.path)?.sha !== plan.sha || reviewFacts(repo, plan.reviews).digest !== reviewDigest)
			throw Error("plan or review files changed during conversion");
		return findings;
	};
	// Status of a native amendment target can change without changing the plan or review bytes.
	if (hasExisting) {
		const db = ownedTmp("next-convert-db", { root });
		try { return await project(db.path); } finally { db.cleanup(); }
	}
	const key = sha256(JSON.stringify([3, repo, trackerRoot, plan.path, plan.mission, version, plan.sha, reviewDigest]));
	const label = `next-convert-${key.slice(0, 32)}`;
	const now = runtime.now();
	const dir = opendirSync(root);
	try {
		for (let entry; (entry = dir.readSync()) !== null;) {
			if (!entry.name.startsWith(`${label}.`)) continue;
			if (!entry.isDirectory()) throw Error("invalid owned cache directory");
			const target = join(root, entry.name);
			const owner = artifactAt(root, join(target, ".owner"), 4096);
			if (!owner) continue; // Another process may be between mkdir and owner publication.
			if (!utf8.decode(owner.bytes).split("\n").includes(`label=${label}`)) throw Error("invalid cache owner");
			const data = recordAt(root, join(target, "result.json"));
			if (data === null) continue; // Atomic publication distinguishes an in-flight run from a corrupt entry.
			if (data.key !== key || typeof data.at !== "number" || !Number.isFinite(data.at) || typeof data.clean !== "boolean" || !stringList(data.projected_refs)) throw Error("invalid dry-run cache record");
			if (data.at <= now && now - data.at <= DRY_RUN_TTL_MS) return { clean: data.clean, projected_refs: data.projected_refs };
		}
	} finally { dir.closeSync(); }
	const cache = ownedTmp(label, { root, autoCleanup: false });
	try {
		// The cache outlives this invocation; only the small normalized result does, never the projected tracker.
		const db = ownedTmp("next-convert-db", { root: cache.path });
		try {
			const findings = await project(db.path);
			const pending = join(cache.path, "result.pending");
			writeFileSync(pending, JSON.stringify({ key, at: runtime.now(), ...findings }), { flag: "wx", mode: 0o600 });
			renameSync(pending, join(cache.path, "result.json"));
			return findings;
		} finally { db.cleanup(); }
	} catch (error) { cache.cleanup(); throw error; }
}

function conveyor(repo: string, dir: string, rows: readonly Row[]) {
	const ledgers: [string, string][] = [];
	const stat = lstatSync(dir, { throwIfNoEntry: false });
	if (!stat) return ledgers;
	if (!stat.isDirectory()) throw Error(`not a conveyor directory: ${dir}`);
	for (const row of rows) {
		if (!ROW_ID.test(row.id)) throw Error(`invalid scoped tracker id: ${row.id}`);
		const ledger = recordAt(dir, `${row.id}.json`);
		if (!ledger) continue;
		if (ledger.bead !== row.id || typeof ledger.state !== "string" || typeof ledger.repo !== "string") throw Error(`invalid conveyor ledger: ${row.id}`);
		if (resolve(ledger.repo) !== repo) continue;
		const state = ledger.state;
		if (state === "CLOSED" || ["BLOCKED:", "PARKED:", "CANCELLED:"].some(prefix => state.startsWith(prefix))) continue;
		if (!["ADMITTED", "BUILDING", "REVIEWING", "LANDING", "VERIFYING"].includes(state) && !state.startsWith("DEFERRED:")) throw Error(`unknown conveyor state: ${state}`);
		ledgers.push([row.id, state]);
	}
	return ledgers.sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
}

export async function readStage(repo: string, runtime: NextRuntime, version: string | undefined, resultDir: string | undefined, seat: string | null, issues: () => Promise<Row[]>) {
	const input: StageInputs = { repo, trackerRoot: repo, plan: null, rows: [], converted: [], adopted: false, adoptionCurrent: false, kickoffValid: false, reviewCount: 0, reviewDeclared: false, reviewValid: false, dryRunClean: false, admitted: false, activeLedger: false, nextKickoffValid: false, missing: null };
	const read: StageRead = { input, observations: {}, files: nextPlanFiles(null), adoption: null, admittedIds: new Set(), resultDir: join(repo, "var/pipeline"), diagnostics: [] };
	const at = new Date(runtime.now()).toISOString();
	let required: Fact = "repo", source = repo;
	try {
		accessSync(repo, constants.R_OK | constants.X_OK);
		const root = (await readCommand(runtime, repo, ["git", "rev-parse", "--show-toplevel"])).trim();
		if (!root || realpathSync(root) !== realpathSync(repo)) throw Error("not a readable repository root");
		note(read, at, "repo", source, true);
		required = "plan"; source = ".omp/plan.toml";
		const config = readConfig(repo);
		read.files = nextPlanFiles(null, config?.path);
		const planDoc = config ? document(repo, config.path) : null;
		note(read, at, "plan", config?.path ?? source, planDoc?.sha ?? null);
		if (!config || !planDoc) return read;
		required = "land_route"; source = ".omp/plan.toml [land]";
		const plan = input.plan = { ...config, sha: planDoc.sha, land: readLand(repo, config.land) };
		note(read, at, "land_route", source, plan.land);
		read.files = nextPlanFiles(plan);
		required = "tracker"; source = "br list --all --json";
		const tracker = join(repo, ".beads");
		if (lstatSync(tracker, { throwIfNoEntry: false })?.isSymbolicLink()) {
			const target = realpathSync(tracker);
			if (basename(target) !== ".beads") throw Error("linked tracker does not resolve to a native .beads root");
			input.trackerRoot = target;
		}
		input.rows = scopeRows(await issues(), plan);
		input.converted = input.rows.filter(row => {
			const ref = row.external_ref;
			return typeof ref === "string" && plan.missions.some(m => ref.startsWith(`${m}:`) && isSlug(ref.slice(m.length + 1)));
		});
		note(read, at, "tracker", source, input.rows.map(row => [row.id, row.status, row.assignee ?? null]).sort((a, b) => String(a[0]) < String(b[0]) ? -1 : 1));
		required = "adoption"; source = ".omp/adoption.json";
		const receipt = recordAt(repo, source);
		const review = planningReviewStatus(planDoc.text);
		const repointed = plan.path === read.files.nextKickoff;
		input.adopted = input.converted.length > 0 && (receipt?.plan_name === plan.mission || !review.valid);
		input.adoptionCurrent = input.adopted && effectiveAdoption(repo, receipt, plan);
		const old = receipt?.plan_name === plan.mission ? receipt : null;
		read.adoption = { status: input.adoptionCurrent ? "current" : old ? "stale" : "absent", path: source, legacy_acceptance: old?.legacy_acceptance === true,
			legacy_rows: typeof old?.legacy_rows === "number" ? old.legacy_rows : null, plan_sha256: typeof old?.plan_sha256 === "string" ? old.plan_sha256 : null };
		note(read, at, "adoption", source, read.adoption);
		if (!input.adopted) {
			required = "reviews"; source = plan.reviews ?? plan.path;
			const reviews = reviewFacts(repo, plan.reviews);
			input.reviewCount = reviews.count; input.reviewDeclared = review.declared; input.reviewValid = review.valid;
			note(read, at, "reviews", source, { ...reviews, valid: review.valid, declared: review.declared });
			if (!input.converted.length && (review.valid || input.rows.length > 0 && review.existing.length > 0 && !repointed)) {
				required = "dry_run"; source = "planning convert --dry-run (owned scratch)";
				const dry = await cachedDryRun(runtime, repo, plan, reviews.digest, version ?? kitVersion(), input.trackerRoot, review.existing.length > 0);
				input.dryRunClean = dry.clean;
				note(read, at, "dry_run", source, dry);
				if (review.existing.length && !review.valid) {
					// Require the native projection plus the old converter’s source marker.
					// A planned 'existing:' target alone is not conversion history.
					const projected = new Set(dry.projected_refs);
					const refs = new Map(review.existing.map(([id, slug]) => [id, `${plan.mission}:${slug}`]));
					input.converted = input.rows.filter(row => {
						const ref = refs.get(row.id);
						return ref !== undefined && projected.has(ref) && typeof row.description === "string" && row.description.startsWith(`Source item: ${ref} (`);
					});
					input.adopted = input.converted.length > 0;
					input.adoptionCurrent = input.adopted && effectiveAdoption(repo, receipt, plan);
					if (input.adoptionCurrent) read.adoption.status = "current";
					note(read, at, "adoption", ".omp/adoption.json", read.adoption);
				}
			}
		}
		if (input.adopted && !input.adoptionCurrent) return read;
		if (!input.adopted && !input.converted.length) {
			required = "kickoff"; source = read.files.kickoff;
			const kickoff = document(repo, source);
			input.kickoffValid = kickoff !== null && checkKickoff(kickoff.text).overall === "PASS";
			if (!input.kickoffValid) throw Error("required kickoff is missing or has not passed");
			note(read, at, "kickoff", source, { valid: true, sha256: kickoff?.sha });
		}
		if (!input.converted.length) return read;
		required = "ledgers"; source = ".omp/plan.toml [pipeline]";
		const configuredDir = resultDir ?? config.ledgerDir ?? "var/pipeline";
		if (typeof configuredDir !== "string" || !configuredDir.trim()) throw Error("invalid conveyor result_dir");
		source = configuredDir;
		read.resultDir = resolve(repo, configuredDir);
		const ledgers = conveyor(repo, read.resultDir, input.rows);
		input.activeLedger = ledgers.length > 0;
		note(read, at, "ledgers", source, { states: ledgers, active: input.rows.filter(active).map(row => row.id).sort() });
		if (!input.activeLedger && input.rows.every(terminal)) {
			required = "next_kickoff"; source = read.files.nextKickoff;
			const seed = document(repo, source);
			input.nextKickoffValid = Boolean(seed && checkKickoff(seed.text).overall === "PASS");
			note(read, at, "next_kickoff", source, { valid: input.nextKickoffValid, sha256: seed?.sha ?? null });
			return read;
		}
		required = "admission"; source = "planning convert --admit";
		const report = await planningReport(runtime, repo, plan, ["--admit", "--tracker-root", input.trackerRoot, ...(seat ? ["--actor", seat] : [])]);
		const verdict = report.admission;
		if (!isRecord(verdict) || !["PASS", "FAIL", "UNKNOWN"].includes(String(verdict.verdict)) || !Array.isArray(verdict.diagnostics)) throw Error("malformed native admission");
		read.diagnostics = verdict.diagnostics.flatMap(item => isRecord(item) && typeof item.code === "string" ? [item.code] : []).sort();
		if (verdict.verdict === "UNKNOWN") throw Error(`native admission unavailable: ${read.diagnostics.join(", ")}`);
		const binding = verdict.binding;
		if (verdict.verdict === "PASS") {
			if (!isRecord(binding) || binding.plan_sha256 !== plan.sha || typeof binding.receipt_sha256 !== "string" || !HASH.test(binding.receipt_sha256) || !Array.isArray(binding.projection) || !binding.projection.every(row => isRecord(row) && typeof row.id === "string")) throw Error("stale or malformed native admission binding");
			read.admittedIds = new Set(binding.projection.map(row => row.id as string));
			input.admitted = true;
		}
		if (document(repo, plan.path)?.sha !== plan.sha) throw Error("plan changed during native admission");
		note(read, at, "admission", source, { verdict: verdict.verdict, receipt: isRecord(binding) ? binding.receipt_sha256 : null, diagnostics: read.diagnostics });
	} catch (error) {
		input.missing = required;
		note(read, at, required, source, String(error), "UNKNOWN");
	}
	return read;
}
