/** isolation.ts — ISOCFG1 (bead ompkit-rquj6): one resolved isolation mode and bundle per project.
 *
 * Resolution, first hit wins, always printed with its source:
 * (1) env OMP_KIT_ISOLATION=ovnfs|shared (source env; anything else is BAD_MODE, never a guess);
 * (2) <repo>/.omp/isolation.toml [isolation] mode (source file);
 * (3) UNSET (source none): every station keeps today's behaviour.
 *
 * Pure functions of { env, repo, kitRoot }; the apply route runner, git
 * inspection and Board readback are injected, so tests use a recorder plus one
 * fixture git repository and production spawns through kitlib run.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

export type IsolationMode = "ovnfs" | "shared";
export type IsolationModeOrUnset = IsolationMode | "UNSET";
export type IsolationSource = "env" | "file" | "none";

export interface IsolationContext {
	env: NodeJS.ProcessEnv;
	repo: string;
	kitRoot: string;
}

export interface ResolvedIsolation {
	mode: IsolationModeOrUnset;
	source: IsolationSource;
	/** Free-text decision id from the file; null unless source is file. */
	setBy: string | null;
	/** Per-key overrides from [override]; printed by isolation show. */
	overrides: Record<string, string>;
	/** Effective bundle: shipped bundle with overrides applied. */
	bundle: Record<string, string>;
	/** BAD_MODE when OMP_KIT_ISOLATION names no mode; never a guess. */
	error: "BAD_MODE" | null;
}

export const ISOLATION_MODES: readonly IsolationMode[] = ["ovnfs", "shared"];
const MAX_TOML_BYTES = 64 * 1024;

function boundedRead(path: string): string | null {
	let text: string;
	try {
		text = readFileSync(path, "utf8");
	} catch (error) {
		if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return null;
		throw error;
	}
	if (text.length > MAX_TOML_BYTES) throw new Error("ISOLATION_FILE_TOO_LARGE");
	return text;
}

function parseTomlObject(text: string, what: string): Record<string, unknown> {
	let parsed: unknown;
	try {
		parsed = Bun.TOML.parse(text);
	} catch {
		throw new Error(what);
	}
	if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(what);
	return parsed as Record<string, unknown>;
}

/** Shipped bundle for a mode; throws ISOLATION_BUNDLE_* on a missing or malformed bundle. */
export function readIsolationBundle(kitRoot: string, mode: IsolationMode): Record<string, string> {
	const text = boundedRead(join(kitRoot, "config", "isolation", `${mode}.toml`));
	if (text === null) throw new Error("ISOLATION_BUNDLE_MISSING");
	const root = parseTomlObject(text, "ISOLATION_BUNDLE_INVALID");
	const out: Record<string, string> = {};
	for (const [key, value] of Object.entries(root)) {
		if (typeof value !== "string") throw new Error("ISOLATION_BUNDLE_INVALID");
		out[key] = value;
	}
	return out;
}

/**
 * Bundle parity: the same key set in both bundles unless the key's own line
 * carries a `# mode-specific` marker. Returns finding strings (empty when even).
 */
export function checkIsolationBundles(kitRoot: string): string[] {
	const findings: string[] = [];
	let ovnfs: Record<string, string>, shared: Record<string, string>;
	try {
		ovnfs = readIsolationBundle(kitRoot, "ovnfs");
	} catch {
		return ["ISOLATION_BUNDLE_MISSING: config/isolation/ovnfs.toml is unreadable"];
	}
	try {
		shared = readIsolationBundle(kitRoot, "shared");
	} catch {
		return ["ISOLATION_BUNDLE_MISSING: config/isolation/shared.toml is unreadable"];
	}
	const marked = (mode: IsolationMode, key: string): boolean => {
		const text = boundedRead(join(kitRoot, "config", "isolation", `${mode}.toml`));
		if (text === null) return false;
		return text.split("\n").some(line => line.includes(key) && line.includes("# mode-specific"));
	};
	for (const key of Object.keys(ovnfs)) {
		if (!(key in shared) && !marked("ovnfs", key) && !marked("shared", key)) {
			findings.push(`ISOLATION_BUNDLE_SKEW: ${key} is in ovnfs but not shared (add it or mark # mode-specific)`);
		}
	}
	for (const key of Object.keys(shared)) {
		if (!(key in ovnfs) && !marked("shared", key) && !marked("ovnfs", key)) {
			findings.push(`ISOLATION_BUNDLE_SKEW: ${key} is in shared but not ovnfs (add it or mark # mode-specific)`);
		}
	}
	return findings;
}

function readIsolationFile(repo: string): { mode: IsolationModeOrUnset; setBy: string | null; overrides: Record<string, string>; invalid: boolean } {
	const text = boundedRead(join(repo, ".omp", "isolation.toml"));
	if (text === null) return { mode: "UNSET", setBy: null, overrides: {}, invalid: false };
	let root: Record<string, unknown>;
	try {
		root = parseTomlObject(text, "ISOLATION_FILE_INVALID");
	} catch {
		return { mode: "UNSET", setBy: null, overrides: {}, invalid: true };
	}
	const section = root["isolation"];
	if (section === null || typeof section !== "object" || Array.isArray(section)) {
		return { mode: "UNSET", setBy: null, overrides: {}, invalid: true };
	}
	const mode = (section as Record<string, unknown>)["mode"];
	const setByRaw = (section as Record<string, unknown>)["set_by"];
	const setBy = typeof setByRaw === "string" ? setByRaw : null;
	const overrides: Record<string, string> = {};
	const overrideRaw = root["override"];
	if (overrideRaw !== undefined) {
		if (overrideRaw === null || typeof overrideRaw !== "object" || Array.isArray(overrideRaw)) {
			return { mode: "UNSET", setBy, overrides: {}, invalid: true };
		}
		for (const [key, value] of Object.entries(overrideRaw as Record<string, unknown>)) {
			if (typeof value !== "string") return { mode: "UNSET", setBy, overrides: {}, invalid: true };
			overrides[key] = value;
		}
	}
	if (mode !== "ovnfs" && mode !== "shared") return { mode: "UNSET", setBy, overrides, invalid: true };
	return { mode, setBy, overrides, invalid: false };
}

/** Resolve mode + source only: no bundle IO, safe for admission gates. Never guesses. */
export function resolveIsolationMode(env: NodeJS.ProcessEnv, repo: string): {
	mode: IsolationModeOrUnset;
	source: IsolationSource;
	setBy: string | null;
	overrides: Record<string, string>;
	error: "BAD_MODE" | null;
} {
	const raw = env["OMP_KIT_ISOLATION"];
	if (raw !== undefined && raw !== "") {
		if (raw !== "ovnfs" && raw !== "shared") {
			return { mode: "UNSET", source: "env", setBy: null, overrides: {}, error: "BAD_MODE" };
		}
		return { mode: raw, source: "env", setBy: null, overrides: {}, error: null };
	}
	const file = readIsolationFile(repo);
	if (file.invalid) {
		return { mode: "UNSET", source: "file", setBy: file.setBy, overrides: {}, error: null };
	}
	if (file.mode === "UNSET") return { mode: "UNSET", source: "none", setBy: null, overrides: {}, error: null };
	return { mode: file.mode, source: "file", setBy: file.setBy, overrides: file.overrides, error: null };
}

/** Resolve the mode: env first, then the repo file, then UNSET. Never guesses. */
export function resolveIsolation(ctx: IsolationContext): ResolvedIsolation {
	const light = resolveIsolationMode(ctx.env, ctx.repo);
	if (light.error === "BAD_MODE") {
		return { mode: "UNSET", source: "env", setBy: null, overrides: {}, bundle: {}, error: "BAD_MODE" };
	}
	if (light.mode === "UNSET") {
		return { mode: "UNSET", source: light.source, setBy: light.setBy, overrides: {}, bundle: {}, error: null };
	}
	const bundle = { ...readIsolationBundle(ctx.kitRoot, light.mode), ...light.overrides };
	return { mode: light.mode, source: light.source, setBy: light.setBy, overrides: light.overrides, bundle, error: null };
}

export interface IsolationFileWrite {
	path: string;
	bytes: string;
}

export interface IsolationRouteRunner {
	/**
	 * Shared route: write the files in the canonical tree (after the dirty
	 * check passed), reserve the paths, then save with the exact message.
	 */
	save(repo: string, message: string, files: IsolationFileWrite[]): Promise<{ ok: boolean; code?: string; detail?: string }>;
	/**
	 * Ovnfs route: make a checkout at HEAD, write and commit the files there,
	 * then land the checkout. The canonical tree is never written directly.
	 */
	landCheckout(repo: string, message: string, files: IsolationFileWrite[]): Promise<{ ok: boolean; code?: string; detail?: string }>;
	/** Reverse a receipt's files through the same route they landed on. */
	reverse(repo: string, receipt: IsolationReceipt, files: IsolationFileWrite[]): Promise<{ ok: boolean; code?: string; detail?: string }>;
}

export interface IsolationReceipt {
	version: 1;
	kind: "isolation-set";
	id: string;
	mode: IsolationMode;
	before: IsolationModeOrUnset;
	route: IsolationMode;
	at: string;
}

export interface IsolationDeps {
	/** Porcelain lines of `git status` in the repo; null when git is unreadable. */
	gitStatus(repo: string): string[] | null;
	/** True when the repo has no .omp/isolation.toml-tracked commit pending: exact porcelain empty. */
	route: IsolationRouteRunner;
	/** Board reservation backend readability; false names BOARD_UNREACHABLE. */
	boardReadable(): boolean;
	/** Fleet guard enablement for the repo; false with shared mode names FLEET_GUARD_OFF. */
	fleetEnabled(repo: string): boolean;
	/** Station adapter presence for the resolved mode; false names the missing adapter. */
	adapterPresent(mode: IsolationModeOrUnset): boolean;
	fileExists(repo: string, rel: string): boolean;
	now(): string;
	newId(): string;
}

export interface IsolationSetPlan {
	mode: IsolationMode;
	before: IsolationModeOrUnset;
	route: IsolationMode;
	writes: string[];
	message: string;
	dirty: boolean;
}

/** Plan a set: the route is the TARGET mode's own route; a dirty tree blocks --apply, never --plan. */
export function planIsolationSet(ctx: IsolationContext, mode: IsolationMode, deps: Pick<IsolationDeps, "gitStatus">): IsolationSetPlan {
	const resolved = resolveIsolation(ctx);
	const porcelain = deps.gitStatus(ctx.repo);
	const dirty = porcelain === null || porcelain.length > 0;
	return {
		mode,
		before: resolved.error === null ? resolved.mode : "UNSET",
		route: mode,
		writes: [".omp/isolation.toml"],
		message: `chore(isolation): set ${mode} [test]`,
		dirty,
	};
}

export interface IsolationApplyResult {
	ok: boolean;
	code?: string;
	receipt?: IsolationReceipt;
	detail?: string;
	remediation?: string;
}

/**
 * Apply a set through the target mode's own route (3.12.1, R1-S21): shared
 * reserves the path and runs save; ovnfs makes a checkout and lands. A dirty
 * canonical tree refuses; undo is the reverse commit through the same route.
 */
export async function applyIsolationSet(
	ctx: IsolationContext,
	mode: IsolationMode,
	setBy: string | null,
	deps: IsolationDeps,
): Promise<IsolationApplyResult> {
	const plan = planIsolationSet(ctx, mode, deps);
	if (plan.dirty) {
		return { ok: false, code: "ISOLATION_DIRTY_TREE", detail: "the canonical tree has uncommitted changes", remediation: "Commit or stash, then rerun isolation set --mode " + mode + " --apply --yes." };
	}
	const files = plan.writes.map(path => ({ path, bytes: renderIsolationFile(mode, setBy ?? "isolation-set") }));
	const runner = deps.route;
	const routed = mode === "shared"
		? await runner.save(ctx.repo, plan.message, files)
		: await runner.landCheckout(ctx.repo, plan.message, files);
	if (!routed.ok) {
		return { ok: false, code: routed.code ?? "ISOLATION_ROUTE_FAILED", detail: routed.detail ?? "the mode route refused", remediation: "Inspect the route output; nothing was written." };
	}
	const receipt: IsolationReceipt = {
		version: 1, kind: "isolation-set", id: deps.newId(), mode,
		before: plan.before, route: mode, at: deps.now(),
	};
	return { ok: true, receipt };
}

/** Render the .omp/isolation.toml bytes for a mode; the writer and tests share this. */
export function renderIsolationFile(mode: IsolationMode, setBy: string): string {
	return `version = 1\n\n[isolation]\nmode = "${mode}"\nset_by = "${setBy.replace(/"/g, "")}"\n`;
}

export async function undoIsolationSet(
	ctx: IsolationContext,
	receipt: IsolationReceipt,
	deps: IsolationDeps,
): Promise<IsolationApplyResult> {
	if (receipt.version !== 1 || receipt.kind !== "isolation-set") {
		return { ok: false, code: "ISOLATION_RECEIPT_INVALID", detail: "not an isolation-set receipt", remediation: "Pass the receipt printed by isolation set --apply." };
	}
	if (receipt.before === "UNSET") {
		return { ok: false, code: "ISOLATION_UNDO_NO_BASE", detail: "the set created the file; there is no mode to restore", remediation: "Delete .omp/isolation.toml to return to UNSET." };
	}
	const files = [{ path: ".omp/isolation.toml", bytes: renderIsolationFile(receipt.before, `undo:${receipt.id}`) }];
	const reversed = await deps.route.reverse(ctx.repo, receipt, files);
	if (!reversed.ok) {
		return { ok: false, code: reversed.code ?? "ISOLATION_UNDO_FAILED", detail: reversed.detail ?? "the reverse commit refused", remediation: "Inspect the route output; the file was not changed." };
	}
	return { ok: true };
}

/**
 * Check findings, never refusals: FLEET_GUARD_OFF (shared without fleet
 * guard), BOARD_UNREACHABLE (shared with an unreadable reservation backend),
 * a missing station adapter, a dirty canonical tree in shared mode, and
 * foreign-mode residue. BAD_MODE from the resolver is reported, never guessed.
 */
export function checkIsolation(ctx: IsolationContext, deps: IsolationDeps): string[] {
	const findings: string[] = [];
	const resolved = resolveIsolation(ctx);
	if (resolved.error === "BAD_MODE") {
		findings.push("BAD_MODE: OMP_KIT_ISOLATION names no known mode (want ovnfs|shared)");
		return findings;
	}
	findings.push(...checkIsolationBundles(ctx.kitRoot).map(f => f));
	if (resolved.mode === "UNSET") return findings;
	if (!deps.adapterPresent(resolved.mode)) {
		findings.push(`ISOLATION_ADAPTER_MISSING: no station adapter for mode ${resolved.mode}`);
	}
	if (resolved.mode === "shared") {
		if (!deps.fleetEnabled(ctx.repo)) {
			findings.push("FLEET_GUARD_OFF: shared mode without fleet guard has no write ownership (src/fleet-guard/write-own.ts judges only fleet-enabled repositories)");
		}
		if (!deps.boardReadable()) {
			findings.push("BOARD_UNREACHABLE: shared mode needs the Board reservation backend, which is unreadable (reserve needs the Board)");
		}
		const porcelain = deps.gitStatus(ctx.repo);
		if (porcelain === null) {
			findings.push("ISOLATION_GIT_UNREADABLE: shared mode needs git status and git is unreadable, so clean cannot be proven");
		} else if (porcelain.length > 0) {
			findings.push("ISOLATION_DIRTY_TREE: shared mode with uncommitted changes in the canonical tree");
		}
	}
	// Foreign-mode residue: a checkout-named workspace marker while shared, or
	// a reserved-paths marker while ovnfs.
	if (resolved.mode === "ovnfs" && deps.fileExists(ctx.repo, ".omp/reserved-paths.json")) {
		findings.push("ISOLATION_FOREIGN_RESIDUE: shared reservation marker present under ovnfs mode");
	}
	if (resolved.mode === "shared" && deps.fileExists(ctx.repo, ".omp/checkout-marker")) {
		findings.push("ISOLATION_FOREIGN_RESIDUE: ovnfs checkout marker present under shared mode");
	}
	return findings;
}
