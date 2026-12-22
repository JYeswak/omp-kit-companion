/** Standalone project onboarding: canonical path resolution, optional fleet
 * turn-on configuration, and the repo opt-in receipt with no fleet seats. */
import { randomUUID } from "node:crypto";
import { closeSync, fdatasyncSync, mkdirSync, openSync, readFileSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { writePrivate } from "./mutations.ts";

export interface StoredFile {
	path: string;
	before: string | null;
	after: string | null;
}

type Failed = { ok: false; code: string; detail: string; remediation: string };

function fail(code: string, detail: string, remediation: string): Failed {
	return { ok: false, code, detail, remediation };
}

export function readBytes(path: string): string | null {
	try {
		return readFileSync(path).toString("base64");
	} catch {
		return null;
	}
}

export function writeBytes(path: string, base64: string): void {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, Buffer.from(base64, "base64"));
	try {
		const fd = openSync(dirname(path), "r");
		try { fdatasyncSync(fd); } finally { closeSync(fd); }
	} catch { /* best effort directory durability */ }
}

/** Resolve `.` and relative paths from `cwd` to a canonical directory; absolute
 * paths must be canonical text and directories must exist. */
export function canonicalProjectRepo(raw: unknown, cwd: string): { ok: true; repo: string } | Failed {
	if (typeof raw !== "string" || raw.length === 0) {
		return fail("PROJECT_REPO_INVALID", "repo must be an absolute canonical path", "Pass an absolute --repo path with no symlinks or .. segments.");
	}
	const absolute = isAbsolute(raw);
	if (absolute && resolve(raw) !== raw) {
		return fail("PROJECT_REPO_INVALID", "repo must be an absolute canonical path", "Pass an absolute --repo path with no symlinks or .. segments.");
	}
	const candidate = absolute ? raw : resolve(cwd, raw);
	let stat: { isDirectory: boolean };
	try {
		const st = statSync(candidate);
		stat = { isDirectory: st.isDirectory() };
	} catch {
		return fail("PROJECT_REPO_MISSING", `repo ${raw} does not exist`, "Point --repo at the repository working copy to manage.");
	}
	if (!stat.isDirectory) return fail("PROJECT_REPO_INVALID", `repo ${raw} is not a directory`, "Point --repo at the repository working copy to manage.");
	try {
		return { ok: true, repo: realpathSync(candidate) };
	} catch {
		return fail("PROJECT_REPO_MISSING", `repo ${raw} does not exist`, "Point --repo at the repository working copy to manage.");
	}
}

/** Turn-on script path: explicit env override, else the fleet-watch `respawnSeat` key. */
export function resolveTurnOnPath(env: NodeJS.ProcessEnv, fleetWatchPath: string): { ok: true; bin: string } | Failed {
	const fromEnv = env.OMP_KIT_RESPAWN_SEAT?.trim() ?? "";
	if (fromEnv !== "") {
		if (!isAbsolute(fromEnv) || resolve(fromEnv) !== fromEnv) {
			return fail("PROJECT_TURN_ON_INVALID", "OMP_KIT_RESPAWN_SEAT must be an absolute canonical path", "Set OMP_KIT_RESPAWN_SEAT to the turn-on script path.");
		}
		return { ok: true, bin: fromEnv };
	}
	try {
		const config = JSON.parse(readFileSync(fleetWatchPath, "utf8")) as { respawnSeat?: unknown };
		if (typeof config?.respawnSeat === "string" && config.respawnSeat.trim() !== "" && isAbsolute(config.respawnSeat.trim()) && resolve(config.respawnSeat.trim()) === config.respawnSeat.trim()) {
			return { ok: true, bin: config.respawnSeat.trim() };
		}
	} catch { /* absent or unreadable config: fall through to the refusal below */ }
	return fail("PROJECT_TURN_ON_UNCONFIGURED", "no turn-on script configured", "Set OMP_KIT_RESPAWN_SEAT to the turn-on script path, or set a fleet-watch.json respawnSeat key.");
}

/** Standalone onboarding needs no fleet turn-on script; a configured but invalid
 * override still refuses instead of silently planning a fleet project. */
export function resolveOptionalTurnOnPath(env: NodeJS.ProcessEnv, fleetWatchPath: string): { ok: true; bin: string | null } | Failed {
	const resolved = resolveTurnOnPath(env, fleetWatchPath);
	if (resolved.ok) return resolved;
	if (resolved.code === "PROJECT_TURN_ON_UNCONFIGURED") return { ok: true, bin: null };
	return resolved;
}

/** Roster path: explicit OMP_KIT_FLEET_ROSTER override, else the turn-on script's own ROSTER file. */
export function resolveRosterPath(env: NodeJS.ProcessEnv, turnOnBin: string): string {
	const override = env.OMP_KIT_FLEET_ROSTER?.trim() ?? "";
	if (override !== "") return override;
	return join(dirname(dirname(turnOnBin)), "fleet-roster.json");
}

/** A standalone plan names the roster store it leaves untouched. */
export function standaloneRosterPath(env: NodeJS.ProcessEnv, fleetWatchPath: string): string {
	return env.OMP_KIT_FLEET_ROSTER?.trim() || join(dirname(fleetWatchPath), "fleet-roster.json");
}

export interface StandaloneApplyInput {
	stateRoot: string;
	repo: string;
	session: string;
	profile: string;
	model: string | null;
	mission: string | null;
}

export function applyStandaloneProjectAdd(input: StandaloneApplyInput): { ok: true; result: { status: "APPLIED"; session: string; agents: []; receiptId: string; census: { named: "0/0" } } } | Failed {
	const optInPath = join(input.repo, ".omp", "fleet.json");
	const before = readBytes(optInPath);
	if (before === null) {
		try {
			mkdirSync(join(input.repo, ".omp"), { recursive: true });
			writeBytes(optInPath, Buffer.from('{"enabled": true}\n', "utf8").toString("base64"));
		} catch (error) {
			return fail("PROJECT_OPTIN_UNWRITABLE", `repo opt-in ${optInPath} is unwritable: ${error instanceof Error ? error.message : String(error)}`, "Repair the repository permissions; nothing was changed.");
		}
	}
	const files: StoredFile[] = [{ path: optInPath, before, after: readBytes(optInPath) }];
	const receiptId = randomUUID();
	const receipt = {
		schema_version: 1, kind: "project-add", id: receiptId, state: "APPLIED",
		session: input.session, repo: input.repo, projectKey: input.repo,
		profile: input.profile.trim(), model: input.model, mission: input.mission,
		agents: [] as string[], coordinatorPane: null, workerPanes: [] as string[], tab: null, files,
		createdAt: new Date().toISOString(),
	};
	try {
		writePrivate(join(input.stateRoot, `project-add-${receiptId}.json`), JSON.stringify(receipt, null, 2) + "\n");
	} catch (error) {
		return fail("PROJECT_RECEIPT_UNWRITABLE", `project receipt is unwritable: ${error instanceof Error ? error.message : String(error)}`, "Repair the state root; .omp/fleet.json was written and needs project add --undo once receipts work.");
	}
	return { ok: true, result: { status: "APPLIED", session: input.session, agents: [], receiptId, census: { named: "0/0" } } };
}
