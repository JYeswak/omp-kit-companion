/**
 * RUSTEXEC1: the Rust execution lane for the conveyor.
 *
 * One source of truth for the G1-G11 gate ladder, the owning-crate packet
 * slice, the rch remote-proof test, land receipts and the nightly evidence
 * pack. Commands are the exact §7.3 forms from the rust-port plan.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, type Dirent } from "node:fs";
import { createHash } from "node:crypto";
import { dirname, join, resolve } from "node:path";
import type { PacketRole } from "./bead-packet.ts";
import { run, runSync } from "./kitlib/run.ts";
import { ownedTmp } from "./kitlib/tmp.ts";

export type RustGateId = "G1" | "G2" | "G3" | "G4" | "G5" | "G6" | "G7" | "G8" | "G9" | "G10" | "G11";
export type RustStage = "preflight" | "land" | "verify" | "nightly";

export interface RustGateDefinition {
	id: RustGateId;
	name: string;
	argv: readonly string[];
	threshold: string;
	stages: readonly RustStage[];
}

export interface RustGate {
	id: RustGateId;
	name: string;
	argv: readonly string[];
	command: string;
	threshold: string;
	stages: readonly RustStage[];
}

export const RUST_GATE_PREFIX = "RCH_VISIBILITY=verbose rch exec --";

export const RUST_GATE_DEFINITIONS: readonly RustGateDefinition[] = [
	{ id: "G1", name: "fmt", argv: ["cargo", "fmt", "--all", "--", "--check"], threshold: "Zero diff", stages: ["preflight", "land", "verify", "nightly"] },
	{ id: "G2", name: "clippy", argv: ["cargo", "clippy", "-j", "2", "--all-targets", "--", "-D", "warnings", "-W", "clippy::pedantic", "-W", "clippy::nursery"], threshold: "Zero warnings (pedantic + nursery clean)", stages: ["preflight", "land", "verify", "nightly"] },
	{ id: "G3", name: "no-unsafe", argv: ["cargo", "check", "-j", "2", "--workspace"], threshold: "Zero `unsafe` blocks (#![forbid(unsafe_code)] workspace-wide)", stages: ["preflight", "land", "nightly"] },
	{ id: "G4", name: "deps", argv: ["cargo", "deny", "check", "bans", "licenses"], threshold: "Exactly the approved crate/feature set", stages: ["preflight", "land", "nightly"] },
	{ id: "G5", name: "standalone", argv: ["cargo", "check", "-j", "2", "-p", "<crate>", "--no-default-features"], threshold: "Clean standalone check", stages: ["preflight", "land", "nightly"] },
	{ id: "G6", name: "unit", argv: ["cargo", "test", "-j", "2", "-p", "<crate>"], threshold: "100% pass, zero ignored-without-waiver", stages: ["preflight", "land", "nightly"] },
	{ id: "G7", name: "lab", argv: ["cargo", "test", "-j", "2", "-p", "pipeline-harness", "--test", "lab"], threshold: "All §4.5 Lab rows green", stages: ["land", "nightly"] },
	{ id: "G8", name: "conformance", argv: ["cargo", "test", "-j", "2", "-p", "pipeline-harness", "--test", "conformance"], threshold: "Slice conformance rows 100% green", stages: ["land", "verify", "nightly"] },
	{ id: "G9", name: "miri", argv: ["cargo", "+nightly", "miri", "test", "-j", "2", "-p", "pipeline-core", "-p", "pipeline-fs"], threshold: "Zero miri errors (pure crates)", stages: ["nightly"] },
	{ id: "G10", name: "fuzz-smoke", argv: ["cargo", "test", "-j", "2", "-p", "pipeline-harness", "--test", "fuzz-smoke"], threshold: "Zero crashes/hangs; corpus regression seeds checked in", stages: ["nightly"] },
	{ id: "G11", name: "hyperfine", argv: ["cargo", "test", "-j", "2", "-p", "pipeline-harness", "--test", "hyperfine-band"], threshold: "No regression vs TS baseline on identical inputs", stages: ["nightly"] },
];

export const NIGHTLY_GATE_IDS: readonly RustGateId[] = RUST_GATE_DEFINITIONS.map((gate) => gate.id);

/** Resolve `<crate>` placeholders and render the exact copy-paste rch command. */
export function resolveRustGate(definition: RustGateDefinition, crate: string): RustGate {
	const argv = definition.argv.map((part) => part === "<crate>" ? crate : part);
	return { ...definition, argv, command: `${RUST_GATE_PREFIX} ${argv.join(" ")}` };
}

export function rustGatesForStage(stage: RustStage, crate: string): RustGate[] {
	return RUST_GATE_DEFINITIONS.filter((gate) => gate.stages.includes(stage)).map((gate) => resolveRustGate(gate, crate));
}

export function isRustPath(path: string): boolean {
	return path === "rust" || path.startsWith("rust/");
}

export interface RustCrateSelection {
	crate: string;
	crates: string[];
}

/** The owning crate of rust/** paths (rust/crates/<crate>/...), or `workspace` for root-only paths. */
export function rustCrateFromPaths(paths: readonly string[]): RustCrateSelection | null {
	const crates = new Set<string>();
	let hasRust = false;
	for (const path of paths) {
		if (!isRustPath(path)) continue;
		hasRust = true;
		const match = /^rust\/crates\/([A-Za-z0-9_-]+)(?:\/|$)/.exec(path);
		if (match !== null) crates.add(match[1]!);
	}
	if (!hasRust) return null;
	const sorted = [...crates].sort();
	return { crate: sorted[0] ?? "workspace", crates: sorted.length > 0 ? sorted : ["workspace"] };
}

export interface RustPacketGate {
	id: RustGateId;
	name: string;
	command: string;
	threshold: string;
}

export interface RustLanePacket {
	crate: string;
	crates: string[];
	gateSet: RustGateId[];
	gates: RustPacketGate[];
}

/** The packet slice: the owning crate's land gate set with exact rch commands. */
export function rustLanePacket(ownedPaths: readonly string[]): RustLanePacket | null {
	const selection = rustCrateFromPaths(ownedPaths);
	if (selection === null) return null;
	const gates = rustGatesForStage("land", selection.crate).map((gate) => ({
		id: gate.id, name: gate.name, command: gate.command, threshold: gate.threshold,
	}));
	return { crate: selection.crate, crates: selection.crates, gateSet: gates.map((gate) => gate.id), gates };
}

export const RUST_LANE_PROMPT: Record<PacketRole, string> = {
	builder: "Rust lane: when the packet carries rustLane, the bead owns rust/** paths: implement only there and run the owning crate's gate set (G1-G8) using every exact `RCH_VISIBILITY=verbose rch exec -- cargo ...` command in rustLane.gates, prefixing each with RCH_REQUIRE_REMOTE=1 so local cargo is never a verdict, and record `Selected worker: contabo-N` and `Remote command finished: exit=0` with rc and outputSha256 in commands[]. A rust/** bead never routes to TypeScript gates (bun test, scripts/*); a red Rust gate refuses before DONE.",
	reviewer: "Rust lane: when the packet carries rustLane, judge rust/** paths against the owning crate's gate set: re-run G1-G3 through the exact `RCH_VISIBILITY=verbose rch exec -- cargo ...` commands in rustLane.gates on the candidate and confirm the `Selected worker: contabo-N` and `Remote command finished: exit=0` proof lines. A rust/** bead never routes to TypeScript gates (bun test, scripts/*).",
	verifier: "Rust lane: when the packet carries rustLane, replay G8 conformance and the rch gates through the exact `RCH_VISIBILITY=verbose rch exec -- cargo ...` commands in rustLane.gates on the landed export and confirm the `Selected worker: contabo-N` and `Remote command finished: exit=0` proof lines. A rust/** bead never routes to TypeScript gates (bun test, scripts/*).",
};

export function hasRustLaneStanza(prompt: string): boolean {
	return prompt.includes("Rust lane:") && prompt.includes("rustLane") && prompt.includes("rch exec -- cargo") && prompt.includes("rust/**");
}

export interface RustCommandOutput {
	rc: number | null;
	timed_out?: boolean;
	killed?: boolean;
	stdout?: string | Uint8Array;
	stderr?: string | Uint8Array;
}

export type RustGateRunner = (gate: RustGate, cwd: string) => RustCommandOutput | Promise<RustCommandOutput>;

function outputText(value: string | Uint8Array | undefined): string {
	if (value === undefined) return "";
	return typeof value === "string" ? value : new TextDecoder().decode(value);
}

export interface RemoteProof {
	ok: boolean;
	worker: string | null;
	finished: boolean;
}

/** Proof requires the remote worker line plus the remote exit=0 line; client rc 0 alone is not proof. */
export function readRemoteProof(result: RustCommandOutput): RemoteProof {
	const combined = `${outputText(result.stdout)}\n${outputText(result.stderr)}`;
	const workerMatch = /^Selected worker:\s*([A-Za-z0-9._-]+)\s*$/m.exec(combined);
	const finished = /^Remote command finished:\s*exit=0\s*$/m.test(combined);
	const worker = workerMatch === null ? null : workerMatch[1]!;
	return { ok: result.rc === 0 && result.timed_out !== true && result.killed !== true && worker !== null && finished, worker, finished };
}

function defaultGateRunner(env?: Record<string, string | undefined>): RustGateRunner {
	return async (gate, cwd) => {
		const merged: Record<string, string> = {};
		for (const [key, value] of Object.entries(env ?? process.env)) if (value !== undefined) merged[key] = value;
		merged.RCH_VISIBILITY = "verbose";
		merged.RCH_REQUIRE_REMOTE = "1";
		const result = await run(["rch", "exec", "--", ...gate.argv], { cwd, env: merged, deadline_s: 1800, max_output_bytes: 4 * 1024 * 1024 });
		return { rc: result.rc, timed_out: result.timed_out, killed: result.killed, stdout: result.stdout, stderr: result.stderr };
	};
}

export interface RustGateReceipt {
	schema: 1;
	bead: string | null;
	candidate: string;
	base: string | null;
	crate: string;
	gate: RustGateId;
	name: string;
	command: string;
	status: "PASS" | "FAIL";
	rc: number | null;
	worker: string | null;
	remote_finished: boolean;
	output_sha256: string;
	recorded_at: string;
}

export interface RunRustGateSetOptions {
	repo: string;
	cwd: string;
	candidate: string;
	base?: string | null;
	crate: string;
	stage?: RustStage;
	gates?: readonly RustGate[];
	runner?: RustGateRunner;
	env?: Record<string, string | undefined>;
	bead?: string | null;
	record?: boolean;
}

export type RunRustGateSetResult =
	| { ok: true; receipts: RustGateReceipt[]; receipt_paths: string[] }
	| { ok: false; detail: string; receipt: RustGateReceipt; receipts: RustGateReceipt[]; receipt_paths: string[] };

function rustGitDir(repo: string): string {
	try {
		const top = runSync(["git", "-C", repo, "rev-parse", "--show-toplevel"], { deadline_s: 5, max_output_bytes: 1024 });
		const topText = outputText(top.stdout).trim();
		if (top.rc === 0 && topText !== "" && resolve(topText) === resolve(repo)) {
			const result = runSync(["git", "-C", repo, "rev-parse", "--git-dir"], { deadline_s: 5, max_output_bytes: 1024 });
			const text = outputText(result.stdout).trim();
			if (result.rc === 0 && text !== "") return resolve(repo, text);
		}
	} catch { /* fall through to the standard path */ }
	return join(repo, ".git");
}

export function rustGateReceiptPath(repo: string): string {
	return join(rustGitDir(repo), "omp-kit", "rust-gate-receipts.jsonl");
}

export function recordRustGateReceipt(repo: string, receipt: RustGateReceipt): string {
	const path = rustGateReceiptPath(repo);
	mkdirSync(dirname(path), { recursive: true });
	appendFileSync(path, `${JSON.stringify(receipt)}\n`);
	return path;
}

export async function runRustGateSet(options: RunRustGateSetOptions): Promise<RunRustGateSetResult> {
	const gates = options.gates ?? rustGatesForStage(options.stage ?? "land", options.crate);
	const execute = options.runner ?? defaultGateRunner(options.env);
	const receipts: RustGateReceipt[] = [];
	const receiptPaths: string[] = [];
	for (const gate of gates) {
		const result = await execute(gate, options.cwd);
		const proof = readRemoteProof(result);
		const combined = `${outputText(result.stdout)}${outputText(result.stderr)}`;
		const receipt: RustGateReceipt = {
			schema: 1, bead: options.bead ?? null, candidate: options.candidate, base: options.base ?? null, crate: options.crate,
			gate: gate.id, name: gate.name, command: gate.command,
			status: proof.ok ? "PASS" : "FAIL", rc: result.rc, worker: proof.worker, remote_finished: proof.finished,
			output_sha256: createHash("sha256").update(combined).digest("hex"), recorded_at: new Date().toISOString(),
		};
		receipts.push(receipt);
		if (options.record !== false) {
			try { receiptPaths.push(recordRustGateReceipt(options.repo, receipt)); }
			catch { receiptPaths.push(rustGateReceiptPath(options.repo)); }
		}
		if (!proof.ok) {
			const why = result.rc !== 0 || result.timed_out === true || result.killed === true
				? `rc ${String(result.rc)}${result.timed_out === true ? " (timed out)" : result.killed === true ? " (killed)" : ""}`
				: "exit 0 carried no remote worker proof line";
			return { ok: false, detail: why, receipt, receipts, receipt_paths: receiptPaths };
		}
	}
	return { ok: true, receipts, receipt_paths: receiptPaths };
}

export interface RustLandGateInput {
	candidate: string;
	base?: string | null;
	paths: readonly string[];
	cwd?: string;
	bead?: string | null;
	runner?: RustGateRunner;
	env?: Record<string, string | undefined>;
}

export type RustGateRefusal = { code: string; message: string; remediation: string };

/** Extract the exact candidate's rust/ tree so land never gates an unrelated worktree. */
async function rustCandidateTree(repo: string, candidate: string, fallbackCwd: string): Promise<{ cwd: string; cleanup: () => void }> {
	try {
		const archive = await run(["git", "-C", repo, "archive", candidate, "rust"], { deadline_s: 120, max_output_bytes: 64 * 1024 * 1024 });
		if (archive.rc === 0 && archive.stdout.byteLength > 0) {
			const tmp = ownedTmp("rust-lane-gate", { bead: "ompkit-0ckbe.5" });
			try {
				const extract = await run(["tar", "-xf", "-", "-C", tmp.path], { deadline_s: 120, stdin: archive.stdout, max_output_bytes: 1024 * 1024 });
				if (extract.rc === 0 && existsSync(join(tmp.path, "rust"))) return { cwd: join(tmp.path, "rust"), cleanup: () => tmp.cleanup() };
			} catch { /* fall through */ }
			tmp.cleanup();
		}
	} catch { /* fall through to the supplied checkout */ }
	return { cwd: fallbackCwd, cleanup: () => {} };
}

/** Land's Rust slice gate: null for non-Rust paths, refusal before publish for any red/unsupported gate. */
export async function rustLandGateRefusal(repo: string, input: RustLandGateInput): Promise<RustGateRefusal | null> {
	const selection = rustCrateFromPaths(input.paths);
	if (selection === null) return null;
	const supplied = input.cwd ?? repo;
	const fallback = existsSync(join(supplied, "rust")) ? join(supplied, "rust") : supplied;
	const tree = await rustCandidateTree(repo, input.candidate, fallback);
	try {
		const outcome = await runRustGateSet({
			repo, cwd: tree.cwd, candidate: input.candidate, base: input.base ?? null, crate: selection.crate,
			stage: "land", runner: input.runner, env: input.env, bead: input.bead ?? null,
		});
		if (outcome.ok) return null;
		const receipt = outcome.receipt;
		const recorded = outcome.receipt_paths[outcome.receipt_paths.length - 1] ?? rustGateReceiptPath(repo);
		return {
			code: "LAND_RUST_GATE_RED",
			message: `Rust gate ${receipt.gate} ${receipt.name} is red before publish for crate ${selection.crate}: ${outcome.detail}; receipt recorded at ${recorded}`,
			remediation: "Run the red rch gate command, repair the Rust crate, and retry land; nothing was published.",
		};
	} finally {
		tree.cleanup();
	}
}

function stripTomlComment(line: string): string {
	let quote: string | null = null;
	for (let index = 0; index < line.length; index++) {
		const char = line.charAt(index);
		if (quote !== null) {
			if (quote === "\"" && char === "\\") { index++; continue; }
			if (char === quote) quote = null;
		} else if (char === "\"" || char === "'") {
			quote = char;
		} else if (char === "#") {
			return line.slice(0, index);
		}
	}
	return line;
}

function tomlSection(manifest: string, name: string): string | null {
	let active = false;
	const body: string[] = [];
	for (const raw of manifest.split(/\r?\n/)) {
		const line = stripTomlComment(raw);
		const header = /^\s*\[\[?([^\[\]]+)\]\]?\s*$/.exec(line);
		if (header !== null) {
			if (active) break;
			const section = header[1];
			if (section !== undefined && section.trim() === name) active = true;
			continue;
		}
		if (active) body.push(line);
	}
	return active ? body.join("\n") : null;
}

function hasNestedCargoManifest(dir: string, rootManifest: string): boolean {
	let entries: Dirent[];
	try { entries = readdirSync(dir, { withFileTypes: true }); }
	catch { return true; }
	for (const entry of entries) {
		const full = join(dir, entry.name);
		if (entry.isDirectory()) {
			if (entry.name === "target" || entry.name === ".git") continue;
			if (hasNestedCargoManifest(full, rootManifest)) return true;
		} else if (entry.isFile() && entry.name === "Cargo.toml" && resolve(full) !== resolve(rootManifest)) {
			return true;
		}
	}
	return false;
}

/** A Cargo workspace with zero members, no root package and no nested crate manifests has no Rust targets. */
export function rustWorkspaceIsEmpty(rustDir: string): boolean {
	const manifestPath = join(rustDir, "Cargo.toml");
	if (!existsSync(manifestPath)) return false;
	let manifest: string;
	try { manifest = readFileSync(manifestPath, "utf8"); }
	catch { return false; }
	if (tomlSection(manifest, "package") !== null) return false;
	const workspace = tomlSection(manifest, "workspace");
	if (workspace === null) return false;
	const members = /\bmembers\s*=\s*\[([\s\S]*?)\]/.exec(workspace);
	if (members === null) return false;
	const membersBody = members[1];
	if (membersBody === undefined) return false;
	const listed = membersBody.match(/"([^"]*)"|'([^']*)'/g) ?? [];
	if (listed.some((name) => name.slice(1, -1).trim() !== "")) return false;
	return !hasNestedCargoManifest(rustDir, manifestPath);
}

/** Verify's landed-export replay: G1, G2 and G8 through rch, never a local cargo verdict. */
export async function rustVerifyGateOnExport(
	exportDir: string, env: Record<string, string>, log: string[],
	runner?: RustGateRunner,
): Promise<string | null> {
	if (!existsSync(join(exportDir, "rust"))) return null;
	const cwd = join(exportDir, "rust");
	if (rustWorkspaceIsEmpty(cwd)) {
		log.push("rust verify gates SKIPPED on the export: empty Cargo workspace (zero members and no crate manifests)");
		return null;
	}
	const outcome = await runRustGateSet({
		repo: exportDir, cwd, candidate: "landed-export", base: null, crate: "workspace",
		stage: "verify", runner, env, record: true,
	});
	if (!outcome.ok) {
		log.push(`rust verify gate ${outcome.receipt.gate} ${outcome.receipt.name} FAILED on the export: ${outcome.detail}; receipt ${outcome.receipt_paths[outcome.receipt_paths.length - 1] ?? "unrecorded"}`);
		return `RUST_GATE_RED: landed export failed ${outcome.receipt.gate} ${outcome.receipt.name} (${outcome.detail}); no close`;
	}
	log.push(`rust verify gates PASS on the export: ${outcome.receipts.map((receipt) => `${receipt.gate} ${receipt.name} worker=${receipt.worker ?? "unknown"}`).join(", ")}`);
	return null;
}

export interface NightlyGateReceipt {
	gate: RustGateId;
	status: "PASS" | "FAIL";
	command: string;
	rc: number;
	worker: string | null;
	remote_finished: boolean;
	output_sha256?: string;
}

export interface NightlyHyperfineReceipt {
	status: "PASS" | "FAIL";
	command: string;
	baseline_ms: number;
	candidate_ms: number;
	band_pct: number;
}

export interface NightlyShardReceipt {
	shard: string;
	status: "PASS" | "FAIL";
	rc: number;
	command: string;
	output_sha256?: string;
}

export interface NightlyEvidencePack {
	schema: 1;
	run_id: string;
	revision: string;
	gates: NightlyGateReceipt[];
	hyperfine: NightlyHyperfineReceipt | null;
	shards: NightlyShardReceipt[];
}

export interface NightlyPackValidation {
	ok: boolean;
	complete: boolean;
	missing: string[];
	failed: string[];
	reasons: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Fail closed: a pack missing any G1-G11 receipt, hyperfine, or a shard receipt is INCOMPLETE. */
export function validateNightlyEvidencePack(pack: unknown): NightlyPackValidation {
	const reasons: string[] = [];
	const missing: string[] = [];
	const failed: string[] = [];
	if (!isRecord(pack)) return { ok: false, complete: false, missing: [...NIGHTLY_GATE_IDS], failed: [], reasons: ["pack is not an object"] };
	const gates = Array.isArray(pack.gates) ? pack.gates.filter(isRecord) : [];
	const byGate = new Map<string, Record<string, unknown>>();
	for (const entry of gates) if (typeof entry.gate === "string") byGate.set(entry.gate, entry);
	for (const id of NIGHTLY_GATE_IDS) {
		const entry = byGate.get(id);
		if (entry === undefined) { missing.push(id); reasons.push(`missing gate receipt ${id}`); continue; }
		if (entry.status !== "PASS") { failed.push(id); reasons.push(`gate ${id} is not PASS (${String(entry.status)})`); }
		else if (typeof entry.worker !== "string" || entry.worker === "" || entry.remote_finished !== true) {
			failed.push(id); reasons.push(`gate ${id} PASS lacks remote proof`);
		}
	}
	const hyperfine = isRecord(pack.hyperfine) ? pack.hyperfine : null;
	if (hyperfine === null) { missing.push("hyperfine"); reasons.push("missing hyperfine receipt"); }
	else if (hyperfine.status !== "PASS") { failed.push("hyperfine"); reasons.push(`hyperfine is not PASS (${String(hyperfine.status)})`); }
	const shards = Array.isArray(pack.shards) ? pack.shards.filter(isRecord) : [];
	if (shards.length === 0) { missing.push("shards"); reasons.push("missing per-shard receipts"); }
	for (const shard of shards) {
		const name = typeof shard.shard === "string" && shard.shard !== "" ? shard.shard : "unnamed";
		if (shard.status !== "PASS" || shard.rc !== 0) { failed.push(`shard:${name}`); reasons.push(`shard ${name} is not PASS`); }
	}
	const complete = missing.length === 0 && failed.length === 0;
	return { ok: complete, complete, missing, failed, reasons };
}

export interface RustLaneFixture {
	prompt?: unknown;
	ownedPaths?: unknown;
	routedTo?: unknown;
	gates?: unknown;
}

/** Validate a prompt/routing fixture; any violation exits 1 in the fixture CLI. */
export function validateRustLaneFixture(raw: unknown): string[] {
	const problems: string[] = [];
	if (!isRecord(raw)) return ["fixture must be a JSON object"];
	const prompt = typeof raw.prompt === "string" ? raw.prompt : "";
	if (!hasRustLaneStanza(prompt)) problems.push("prompt fixture has no Rust stanza (Rust lane: / rustLane / rch exec -- cargo / rust/**)");
	if (!Array.isArray(raw.ownedPaths) || raw.ownedPaths.some((path) => typeof path !== "string")) {
		problems.push("fixture ownedPaths must be an array of repository-relative strings");
		return problems;
	}
	const rustPaths = raw.ownedPaths.filter((path): path is string => typeof path === "string" && isRustPath(path));
	if (rustPaths.length === 0) return problems;
	if (raw.routedTo !== "rust") problems.push(`a rust/** bead (${rustPaths.join(", ")}) is routed to TS gates (routedTo=${String(raw.routedTo)})`);
	if (!Array.isArray(raw.gates) || raw.gates.length === 0) {
		problems.push("a rust/** bead fixture carries no Rust gate commands");
		return problems;
	}
	for (const entry of raw.gates) {
		const command = typeof entry === "string" ? entry : isRecord(entry) && typeof entry.command === "string" ? entry.command : "";
		if (command === "") { problems.push("rust/** gate fixture entry has no command"); continue; }
		if (!command.startsWith(`${RUST_GATE_PREFIX} `) || /\b(?:bun test|scripts\/)/.test(command)) {
			problems.push(`a rust/** bead is routed to a TS gate command: ${command}`);
		}
	}
	return problems;
}
