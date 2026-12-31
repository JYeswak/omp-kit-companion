#!/usr/bin/env bun
/**
 * OUTSIDERRUN1 (ompkit-6wdr6.8): release gate for the clean-room lifecycle.
 *
 * `run` installs one exact release candidate into a clean HOME and a fresh Git
 * project, then runs status, doctor, project add, preflight, commit, land,
 * verify and update. Any required step failure fails the platform receipt.
 * `gate` requires passing receipts for darwin-arm64 and linux-x64 bound to the
 * exact release version and asset digests; a missing platform or mismatch refuses.
 *
 * The pass harness uses only loopback fixtures (a local bare origin and a
 * local Board reservation service) so no live network or host state is used.
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parseReleaseIndexJson, releasePlatformKey, type ReleaseIndex } from "../src/kit-release.ts";
import { run } from "../src/kitlib/run.ts";
import { ownedTmp } from "../src/kitlib/tmp.ts";

export const OUTSIDER_LIFECYCLE_PLATFORMS = ["darwin-arm64", "linux-x64"] as const;
export type OutsiderLifecyclePlatform = typeof OUTSIDER_LIFECYCLE_PLATFORMS[number];
export const OUTSIDER_LIFECYCLE_STEPS = ["status", "doctor", "project-add", "preflight", "commit", "land", "verify", "update"] as const;
export type OutsiderLifecycleStepId = typeof OUTSIDER_LIFECYCLE_STEPS[number];
export type OutsiderLifecycleStep = OutsiderLifecycleStepId | "install";

const RECEIPT_SCHEMA = "omp-kit.outsider-lifecycle.v1";
const GATE_SCHEMA = "omp-kit.outsider-lifecycle-gate.v1";
const PLATFORM_ASSET: Record<OutsiderLifecyclePlatform, string> = {
	"darwin-arm64": releasePlatformKey({ os: "darwin", arch: "arm64", libc: "none" }),
	"linux-x64": releasePlatformKey({ os: "linux", arch: "x64", libc: "gnu" }),
};
const VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;
const SHA256_RE = /^[0-9a-f]{64}$/;
const SYSTEM_PATH = "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin";
const TAIL_CHARS = 2000;

export interface LifecycleStepResult {
	id: OutsiderLifecycleStepId;
	argv: string[];
	rc: number | null;
	ok: boolean;
	stdout_tail: string;
	stderr_tail: string;
}
export interface LifecycleInstallResult {
	rc: number | null;
	ok: boolean;
	binary_version: string | null;
	detail: string;
}
export interface LifecycleFailure {
	platform: OutsiderLifecyclePlatform;
	command: OutsiderLifecycleStep;
	rc: number | null;
	detail: string;
}
export interface PlatformLifecycleReceipt {
	schema: typeof RECEIPT_SCHEMA;
	platform: OutsiderLifecyclePlatform;
	version: string;
	asset: string;
	digest: string;
	index_sha256: string;
	install: LifecycleInstallResult;
	steps: LifecycleStepResult[];
	ok: boolean;
	failure: LifecycleFailure | null;
}
export interface LifecycleGateResult {
	schema: typeof GATE_SCHEMA;
	status: "PASS" | "FAIL";
	version: string;
	index_sha256: string;
	digests: Partial<Record<OutsiderLifecyclePlatform, string>>;
	platforms: Partial<Record<OutsiderLifecyclePlatform, PlatformLifecycleReceipt | null>>;
	failures: LifecycleFailure[];
	line: string;
}
export interface LifecycleInstallContext {
	root: string;
	platform: OutsiderLifecyclePlatform;
	version: string;
	index: string;
	archive: string;
	home: string;
	work: string;
	project: string;
	prefix: string;
	env: Record<string, string>;
}
export type LifecycleInstallHook = (context: LifecycleInstallContext) => Promise<{ rc: number; detail?: string }>;
export interface OutsiderLifecycleDeps {
	install?: LifecycleInstallHook;
}

function sha256(bytes: string | Uint8Array): string {
	return createHash("sha256").update(bytes).digest("hex");
}
function fileSha256(path: string): string {
	return sha256(readFileSync(path));
}
function decode(bytes: Uint8Array): string {
	return new TextDecoder().decode(bytes);
}
function tail(text: string): string {
	const trimmed = text.trim();
	return trimmed.length <= TAIL_CHARS ? trimmed : trimmed.slice(-TAIL_CHARS);
}
function failureDetail(stdout: Uint8Array, stderr: Uint8Array, fallback: string): string {
	return tail(decode(stderr)) || tail(decode(stdout)) || fallback;
}

interface BoardTask {
	id: number;
	channel: string;
	labels: Record<string, string>;
	state: string;
	epoch: number;
	token: string;
	until: number;
}

/** Minimal loopback Board reservation service: only the task routes land uses. */
function startLifecycleBoard(): { url: string; token: string; stop: () => void } {
	const tasks: BoardTask[] = [];
	let nextId = 1;
	const expire = (task: BoardTask) => {
		if (task.state === "claimed" && task.until <= Date.now()) task.state = "ready";
	};
	const server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(request) {
			const url = new URL(request.url);
			const path = url.pathname.replace(/^\/api\/board/, "");
			const json = (body: unknown, status = 200) => Response.json(body, { status });
			if (request.method === "GET" && path === "/me") return json({ profile: request.headers.get("x-board-profile") });
			if (request.method === "GET" && path === "/tasks") {
				const channel = url.searchParams.get("channel") ?? "";
				const state = url.searchParams.get("state");
				const label = url.searchParams.get("label") ?? "";
				const equals = label.indexOf("=");
				const after = Number(url.searchParams.get("after") ?? 0);
				const limit = Number(url.searchParams.get("limit") ?? 500);
				for (const task of tasks) expire(task);
				const rows = tasks
					.filter(task => task.channel === channel && task.state === state && task.id > after
						&& (equals < 0 || task.labels[label.slice(0, equals)] === label.slice(equals + 1)))
					.slice(0, limit);
				return json({
					tasks: rows.map(task => ({
						message: {
							id: String(task.id), labels: task.labels,
							task: { state: task.state, epoch: task.epoch, claim: task.state === "claimed" ? { until: new Date(task.until).toISOString() } : null },
						},
					})),
					cursor: String(rows.at(-1)?.id ?? after),
				});
			}
			const body = request.method === "POST" ? await request.json() as Record<string, unknown> : {};
			if (request.method === "POST" && path === "/tasks") {
				const task: BoardTask = {
					id: nextId++, channel: String(body.channel), labels: body.labels as Record<string, string>,
					state: "claimed", epoch: 1, token: `tok${nextId}`, until: Date.now() + Number(body.lease) * 1000,
				};
				tasks.push(task);
				return json({ task: { id: String(task.id) }, claim: { epoch: task.epoch, token: task.token, until: new Date(task.until).toISOString() } }, 201);
			}
			const match = /^\/tasks\/(\d+)\/(claim|renew|complete|cancel)$/.exec(path);
			const task = match ? tasks.find(row => row.id === Number(match[1])) : undefined;
			if (!match || !task) return json({ error: { code: "message_not_found" } }, 404);
			expire(task);
			const action = match[2];
			if (action === "claim") {
				if (task.state !== "ready") return json({ error: { code: "task_finished" } }, 409);
				task.state = "claimed";
				task.epoch += 1;
				task.token = `tok${task.id}-${task.epoch}`;
				task.until = Date.now() + Number(body.lease) * 1000;
				return json({ task: { id: String(task.id) }, claim: { epoch: task.epoch, token: task.token, until: new Date(task.until).toISOString() } });
			}
			if (action === "cancel") {
				task.state = "canceled";
				return json({ task: { id: String(task.id), task: { state: task.state, claim: null, reason: body.reason } } });
			}
			if (task.state !== "claimed" || body.epoch !== task.epoch || body.token !== task.token)
				return json({ error: { code: "claim_lost" } }, 409);
			if (action === "complete") {
				task.state = "completed";
				return json({ task: { id: String(task.id), task: { state: task.state, epoch: task.epoch, claim: null } } });
			}
			task.until = Date.now() + Number(body.lease) * 1000;
			return json({ task: { id: String(task.id) }, until: new Date(task.until).toISOString() });
		},
	});
	return { url: `http://127.0.0.1:${Number(server.port)}/api/board`, token: "fixture-only", stop: () => { server.stop(true); } };
}

function cleanEnv(input: { home: string; work: string; prefix: string; boardUrl: string; project: string }): Record<string, string> {
	return {
		HOME: input.home,
		PATH: `${join(input.prefix, "bin")}:${SYSTEM_PATH}`,
		TMPDIR: join(input.work, "tmp"),
		XDG_STATE_HOME: join(input.home, ".local", "state"),
		XDG_DATA_HOME: join(input.home, ".local", "share"),
		XDG_CONFIG_HOME: join(input.home, ".config"),
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_CONFIG_GLOBAL: join(input.work, "gitconfig"),
		GIT_CEILING_DIRECTORIES: input.work,
		GIT_TERMINAL_PROMPT: "0",
		LC_ALL: "C",
		LANG: "C",
		NO_COLOR: "1",
		AGENT_NAME: "OutsiderLifecycle",
		TMUX_PANE: "cleanroom-lifecycle",
		BOARD_URL: input.boardUrl,
	};
}

async function defaultInstall(context: LifecycleInstallContext): Promise<{ rc: number; detail?: string }> {
	const result = await run([
		"sh", join(context.root, "installer", "install.sh"), "--version", context.version,
		"--index", context.index, "--offline", context.archive, "--prefix", context.prefix,
	], {
		cwd: context.work, env: context.env, deadline_s: 300, max_output_bytes: 2 * 1024 * 1024,
	});
	return { rc: result.rc ?? 1, detail: failureDetail(result.stdout, result.stderr, result.timed_out ? "installer timed out" : "installer failed") };
}

async function runStep(
	id: OutsiderLifecycleStepId, argv: string[], cwd: string, env: Record<string, string>, seconds = 60,
): Promise<LifecycleStepResult> {
	const result = await run(argv, { cwd, env, deadline_s: seconds, max_output_bytes: 1024 * 1024 });
	return {
		id, argv, rc: result.rc,
		ok: result.rc === 0 && !result.timed_out && !result.killed && !result.truncated,
		stdout_tail: tail(decode(result.stdout)), stderr_tail: tail(decode(result.stderr)),
	};
}

function failedReceipt(input: {
	platform: OutsiderLifecyclePlatform; version: string; asset: string; digest: string; indexSha256: string;
	install: LifecycleInstallResult; failure: LifecycleFailure;
}): PlatformLifecycleReceipt {
	return { schema: RECEIPT_SCHEMA, ...input, steps: [], ok: false };
}

export interface RunPlatformOptions {
	root?: string;
	version: string;
	index: string;
	platform: OutsiderLifecyclePlatform;
	archive?: string;
	workDir?: string;
}

export async function runOutsiderLifecyclePlatform(
	options: RunPlatformOptions, deps: OutsiderLifecycleDeps = {},
): Promise<PlatformLifecycleReceipt> {
	const root = resolve(options.root ?? join(import.meta.dir, ".."));
	const platform = options.platform;
	const key = PLATFORM_ASSET[platform];
	const indexRaw = readFileSync(options.index, "utf8");
	const indexSha256 = sha256(indexRaw);
	let index: ReleaseIndex;
	try { index = parseReleaseIndexJson(indexRaw); } catch (error) {
		const detail = error instanceof Error ? error.message : String(error);
		return failedReceipt({
			platform, version: options.version, asset: "", digest: "", indexSha256,
			install: { rc: null, ok: false, binary_version: null, detail: `RELEASE_INDEX_INVALID: ${detail}` },
			failure: { platform, command: "install", rc: null, detail: `RELEASE_INDEX_INVALID: ${detail}` },
		});
	}
	const asset = index.assets[key];
	if (index.version !== options.version || !asset || !VERSION_RE.test(options.version) || !SHA256_RE.test(asset.sha256)) {
		const detail = index.version !== options.version ? `RELEASE_VERSION_MISMATCH: index ${index.version} != ${options.version}` : `ASSET_MISSING: ${key}`;
		return failedReceipt({
			platform, version: options.version, asset: asset?.filename ?? "", digest: asset?.sha256 ?? "", indexSha256,
			install: { rc: null, ok: false, binary_version: null, detail },
			failure: { platform, command: "install", rc: null, detail },
		});
	}
	const archive = options.archive ?? join(dirname(options.index), asset.filename);
	const owned = options.workDir === undefined ? ownedTmp("outsider-lifecycle") : null;
	const work = options.workDir ?? owned!.path;
	let board: ReturnType<typeof startLifecycleBoard> | null = null;
	try {
		if (options.workDir !== undefined) {
			if (existsSync(work)) throw new Error(`OUTSIDER_WORKDIR_NOT_FRESH: ${work}`);
			mkdirSync(work, { recursive: true });
		}
		const home = join(work, "home");
		const project = join(work, "project");
		const prefix = join(home, ".local", "opt", "omp-kit");
		for (const dir of [home, project, join(work, "tmp"), join(home, ".config", "board", "local")]) mkdirSync(dir, { recursive: true, mode: 0o700 });
		writeFileSync(join(work, "gitconfig"), "");
		writeFileSync(join(project, "index.ts"), "export const value = 1;\n");
		writeFileSync(join(project, "tsconfig.json"), "{}\n");
		board = startLifecycleBoard();
		writeFileSync(join(home, ".config", "board", "local", "board.json"), JSON.stringify({ url: board.url, token: board.token }) + "\n", { mode: 0o600 });
		const env = cleanEnv({ home, work, prefix, boardUrl: board.url, project });
		const git = async (args: string[]) => run(["git", ...args], { cwd: project, env, deadline_s: 30, max_output_bytes: 1024 * 1024 });
		const origin = join(work, "origin.git");
		const init = await git(["init", "-q", "-b", "main"]);
		const configName = init.rc === 0 ? await git(["config", "user.name", "Outsider Lifecycle"]) : init;
		const configEmail = configName.rc === 0 ? await git(["config", "user.email", "outsider@example.invalid"]) : configName;
		const add = configEmail.rc === 0 ? await git(["add", "--", "index.ts", "tsconfig.json"]) : configEmail;
		const first = add.rc === 0 ? await git(["commit", "-q", "-m", "initial lifecycle fixture [test]"]) : add;
		const bare = await run(["git", "init", "--bare", "-q", "-b", "main", origin], { cwd: work, env, deadline_s: 30 });
		const remote = bare.rc === 0 && first.rc === 0 ? await git(["remote", "add", "origin", origin]) : bare;
		const push = remote.rc === 0 ? await git(["push", "-q", "origin", "main"]) : remote;
		if (push.rc !== 0) {
			const detail = `PROJECT_SETUP_FAILED: ${failureDetail(push.stdout, push.stderr, "git setup failed")}`;
			const install = { rc: null, ok: false, binary_version: null, detail };
			return { schema: RECEIPT_SCHEMA, platform, version: options.version, asset: asset.filename, digest: asset.sha256, index_sha256: indexSha256, install, steps: [], ok: false, failure: { platform, command: "install", rc: null, detail } };
		}
		const actualDigest = existsSync(archive) ? fileSha256(archive) : null;
		let installRc: number | null = null;
		let installDetail = "";
		if (actualDigest !== asset.sha256) {
			installRc = 2;
			installDetail = actualDigest === null ? `RELEASE_ASSET_MISSING: ${asset.filename}` : `RELEASE_ASSET_MISMATCH: ${actualDigest} != ${asset.sha256}`;
		} else {
			const hook = deps.install ?? defaultInstall;
			try {
				const installed = await hook({ root, platform, version: options.version, index: options.index, archive, home, work, project, prefix, env });
				installRc = installed.rc;
				installDetail = installed.detail ?? "";
			} catch (error) {
				installRc = 1;
				installDetail = `INSTALL_EXCEPTION: ${error instanceof Error ? error.message : String(error)}`;
			}
		}
		const kit = join(prefix, "bin", "omp-kit");
		let binaryVersion: string | null = null;
		if (installRc === 0) {
			const versioned = await run([kit, "--version"], { cwd: project, env, deadline_s: 30, max_output_bytes: 65536 });
			binaryVersion = decode(versioned.stdout).trim();
			if (versioned.rc !== 0 || binaryVersion !== `omp-kit ${options.version}`) {
				installRc = 1;
				installDetail = `VERSION_MISMATCH: expected omp-kit ${options.version}, got ${binaryVersion || failureDetail(versioned.stdout, versioned.stderr, "no version output")}`;
			}
		}
		const install: LifecycleInstallResult = { rc: installRc, ok: installRc === 0, binary_version: binaryVersion, detail: installDetail };
		if (!install.ok) {
			return { schema: RECEIPT_SCHEMA, platform, version: options.version, asset: asset.filename, digest: asset.sha256, index_sha256: indexSha256, install, steps: [], ok: false, failure: { platform, command: "install", rc: installRc, detail: installDetail } };
		}
		// Controlled tracker fixture: real br when the candidate provisions it; fixture CLI otherwise.
		let bead = "cleanroom-lifecycle";
		const br = join(prefix, "bin", "br");
		if (existsSync(br)) {
			const initTracker = await run([br, "init", "--db", join(project, ".beads", "beads.db")], { cwd: project, env, deadline_s: 30, max_output_bytes: 65536 });
			if (initTracker.rc === 0) {
				const created = await run([br, "create", "outsider lifecycle", "--acceptance-criteria", "- [ ] [a] [build] `printf ok` -> ok", "--actor", "OutsiderBuilder", "--silent", "--no-auto-import", "--no-auto-flush"], { cwd: project, env, deadline_s: 30, max_output_bytes: 65536 });
				const id = decode(created.stdout).trim().split("\n")[0]?.trim();
				if (created.rc === 0 && id) bead = id;
			}
		}
		const steps: LifecycleStepResult[] = [];
		const record = (step: LifecycleStepResult): boolean => {
			steps.push(step);
			return step.ok;
		};
		const failFor = (step: LifecycleStepResult): PlatformLifecycleReceipt => {
			const detail = step.stderr_tail || step.stdout_tail || `exit ${String(step.rc)}`;
			const failure: LifecycleFailure = { platform, command: step.id, rc: step.rc, detail };
			return { schema: RECEIPT_SCHEMA, platform, version: options.version, asset: asset.filename, digest: asset.sha256, index_sha256: indexSha256, install, steps, ok: false, failure };
		};
		const status = await runStep("status", [kit, "status", "--json"], project, env);
		if (!record(status)) return failFor(status);
		const doctor = await runStep("doctor", [kit, "doctor", "--json"], project, env);
		if (!record(doctor)) return failFor(doctor);
		const projectAdd = await runStep("project-add", [kit, "project", "add", project, "--session", "outsider", "--plan", "--json"], project, env);
		if (!record(projectAdd)) return failFor(projectAdd);
		writeFileSync(join(project, "index.ts"), "export const value = 2;\n");
		const staged = await git(["add", "--", "index.ts"]);
		if (staged.rc !== 0) {
			const broken: LifecycleStepResult = { id: "preflight", argv: ["git", "add", "--", "index.ts"], rc: staged.rc, ok: false, stdout_tail: tail(decode(staged.stdout)), stderr_tail: tail(decode(staged.stderr)) };
			if (!record(broken)) return failFor(broken);
		}
		const preflight = await runStep("preflight", [kit, "preflight", "commit", "--json"], project, env);
		if (!record(preflight)) return failFor(preflight);
		const commit = await run(["git", "commit", "-q", "-m", `cleanroom: commit lifecycle fixture [test]\n\nBead: ${bead}`], { cwd: project, env, deadline_s: 30, max_output_bytes: 1024 * 1024 });
		const commitStep: LifecycleStepResult = { id: "commit", argv: ["git", "commit"], rc: commit.rc, ok: commit.rc === 0 && !commit.timed_out && !commit.killed && !commit.truncated, stdout_tail: tail(decode(commit.stdout)), stderr_tail: tail(decode(commit.stderr)) };
		if (!record(commitStep)) return failFor(commitStep);
		writeFileSync(join(project, "index.ts"), "export const value = 3;\n");
		const land = await runStep("land", [kit, "land", "--paths", "index.ts", "--message", `cleanroom: land lifecycle fixture [test]\n\nBead: ${bead}`, "--apply", "--yes", "--json"], project, env, 180);
		if (!record(land)) return failFor(land);
		const head = await git(["rev-parse", "HEAD"]);
		const exportSha = head.rc === 0 ? decode(head.stdout).trim() : "HEAD";
		const verify = await runStep("verify", [kit, "verify", bead, "--export", exportSha, "--project", project, "--actor", "OutsideVerifier", "--dry-run", "--json"], project, env, 120);
		if (!record(verify)) return failFor(verify);
		const update = await runStep("update", [kit, "update", "--plan", "--version", options.version, "--index", options.index, "--archive", archive, "--json"], project, env, 120);
		if (!record(update)) return failFor(update);
		return { schema: RECEIPT_SCHEMA, platform, version: options.version, asset: asset.filename, digest: asset.sha256, index_sha256: indexSha256, install, steps, ok: true, failure: null };
	} finally {
		board?.stop();
		if (owned) rmSync(owned.path, { recursive: true, force: true });
	}
}

function readReceipt(path: string): PlatformLifecycleReceipt {
	const value = JSON.parse(readFileSync(path, "utf8")) as PlatformLifecycleReceipt;
	if (value?.schema !== RECEIPT_SCHEMA || typeof value.platform !== "string" || !Array.isArray(value.steps)) throw new Error(`OUTSIDER_RECEIPT_INVALID: ${path}`);
	return value;
}

export function evaluateOutsiderLifecycleGate(input: {
	version: string;
	indexSha256: string;
	digests: Partial<Record<OutsiderLifecyclePlatform, string>>;
	receipts: PlatformLifecycleReceipt[];
}): LifecycleGateResult {
	const failures: LifecycleFailure[] = [];
	const platforms: Partial<Record<OutsiderLifecyclePlatform, PlatformLifecycleReceipt | null>> = {};
	if (!VERSION_RE.test(input.version)) {
		failures.push({ platform: OUTSIDER_LIFECYCLE_PLATFORMS[0], command: "install", rc: null, detail: `RELEASE_VERSION_INVALID: ${input.version}` });
	}
	for (const platform of OUTSIDER_LIFECYCLE_PLATFORMS) {
		const expectedDigest = input.digests[platform];
		const receipt = input.receipts.find(candidate => candidate.platform === platform) ?? null;
		platforms[platform] = receipt;
		if (receipt === null) {
			failures.push({ platform, command: "install", rc: null, detail: "MISSING_PLATFORM_RECEIPT" });
			continue;
		}
		if (receipt.version !== input.version || !expectedDigest || receipt.digest !== expectedDigest) {
			failures.push({
				platform, command: "receipt", rc: null,
				detail: `BINDING_MISMATCH: version ${receipt.version} != ${input.version} or digest ${receipt.digest} != ${expectedDigest ?? "missing"}`,
			});
			continue;
		}
		if (receipt.install?.ok !== true || receipt.install.rc !== 0) {
			failures.push({ platform, command: "install", rc: receipt.install?.rc ?? null, detail: receipt.install?.detail || "install did not pass" });
			continue;
		}
		let derived: LifecycleFailure | null = null;
		for (const id of OUTSIDER_LIFECYCLE_STEPS) {
			const step = receipt.steps.find(candidate => candidate.id === id);
			if (step === undefined) {
				derived = { platform, command: id, rc: null, detail: `REQUIRED_STEP_MISSING: ${id}` };
				break;
			}
			if (!step.ok || step.rc !== 0) {
				derived = { platform, command: id, rc: step.rc, detail: step.stderr_tail || step.stdout_tail || `exit ${String(step.rc)}` };
				break;
			}
		}
		if (derived === null && receipt.ok !== true) {
			derived = receipt.failure ?? { platform, command: "install", rc: null, detail: "PLATFORM_RECEIPT_FAILED" };
		}
		if (derived !== null) failures.push({ ...derived, platform });
	}
	const status = failures.length === 0 ? "PASS" : "FAIL";
	const version = input.version;
	const line = status === "PASS"
		? `outsider-lifecycle: PASS version=${version} platforms=${OUTSIDER_LIFECYCLE_PLATFORMS.join(",")} digests=${OUTSIDER_LIFECYCLE_PLATFORMS.map(p => `${p}:${input.digests[p] ?? "missing"}`).join(",")}`
		: (() => {
			const first = failures[0]!;
			const detail = first.detail ? ` detail=${JSON.stringify(first.detail.slice(0, 240))}` : "";
			return `outsider-lifecycle: FAIL version=${version} platform=${first.platform} command=${first.command} rc=${first.rc ?? "none"} digest=${input.digests[first.platform] ?? "missing"}${detail}`;
		})();
	return {
		schema: GATE_SCHEMA, status, version, index_sha256: input.indexSha256,
		digests: { ...input.digests }, platforms, failures, line,
	};
}

export interface RunGateOptions {
	root?: string;
	version: string;
	index: string;
	workDir?: string;
	out?: string;
	deps?: OutsiderLifecycleDeps;
}

export async function runOutsiderLifecycleGate(options: RunGateOptions): Promise<LifecycleGateResult> {
	const root = resolve(options.root ?? join(import.meta.dir, ".."));
	const indexRaw = readFileSync(options.index, "utf8");
	const indexSha256 = sha256(indexRaw);
	const index = parseReleaseIndexJson(indexRaw);
	const owned = options.workDir === undefined ? ownedTmp("outsider-lifecycle-gate") : null;
	const base = options.workDir ?? owned!.path;
	if (options.workDir !== undefined) {
		if (existsSync(base)) throw new Error(`OUTSIDER_WORKDIR_NOT_FRESH: ${base}`);
		mkdirSync(base, { recursive: true });
	}
	const digests: Partial<Record<OutsiderLifecyclePlatform, string>> = {};
	for (const platform of OUTSIDER_LIFECYCLE_PLATFORMS) {
		const asset = index.assets[PLATFORM_ASSET[platform]];
		if (asset) digests[platform] = asset.sha256;
	}
	try {
		const receipts: PlatformLifecycleReceipt[] = [];
		for (const platform of OUTSIDER_LIFECYCLE_PLATFORMS) {
			receipts.push(await runOutsiderLifecyclePlatform({
				root, version: options.version, index: options.index, platform, workDir: join(base, platform),
			}, options.deps ?? {}));
		}
		const result = evaluateOutsiderLifecycleGate({ version: options.version, indexSha256, digests, receipts });
		if (options.out) writeFileSync(options.out, JSON.stringify(result, null, 2) + "\n");
		return result;
	} finally {
		if (owned) rmSync(owned.path, { recursive: true, force: true });
	}
}

function takeFlag(argv: string[], name: string): string | undefined {
	const index = argv.indexOf(name);
	if (index === -1) return undefined;
	const value = argv[index + 1];
	if (value === undefined || value.startsWith("--")) throw new Error(`missing value for ${name}`);
	argv.splice(index, 2);
	return value;
}
function takeAll(argv: string[], name: string): string[] {
	const values: string[] = [];
	for (;;) {
		const value = takeFlag(argv, name);
		if (value === undefined) return values;
		values.push(value);
	}
}
function usage(): never {
	console.error("usage: bun scripts/outsider-lifecycle.ts run --platform darwin-arm64|linux-x64 --version X.Y.Z --index FILE --work-dir DIR --receipt-out FILE [--root DIR] [--archive FILE]\n       bun scripts/outsider-lifecycle.ts gate --version X.Y.Z --index FILE --receipt FILE --receipt FILE [--out FILE]");
	process.exit(2);
}

async function main(): Promise<number> {
	const argv = process.argv.slice(2);
	const action = argv.shift();
	try {
		if (action === "run") {
			const platform = takeFlag(argv, "--platform");
			const version = takeFlag(argv, "--version");
			const index = takeFlag(argv, "--index");
			const workDir = takeFlag(argv, "--work-dir");
			const receiptOut = takeFlag(argv, "--receipt-out");
			const root = takeFlag(argv, "--root");
			const archive = takeFlag(argv, "--archive");
			if (!platform || !version || !index || !workDir || !receiptOut || argv.length > 0) usage();
			if (!(OUTSIDER_LIFECYCLE_PLATFORMS as readonly string[]).includes(platform)) usage();
			const receipt = await runOutsiderLifecyclePlatform({ root, version, index, platform: platform as OutsiderLifecyclePlatform, workDir, archive });
			const result = evaluateOutsiderLifecycleGate({
				version, indexSha256: receipt.index_sha256,
				digests: { [receipt.platform]: receipt.digest }, receipts: [receipt],
			});
			writeFileSync(receiptOut, JSON.stringify(receipt, null, 2) + "\n");
			console.log(receipt.ok ? `outsider-lifecycle: PASS platform=${receipt.platform} version=${receipt.version} digest=${receipt.digest}` : result.line);
			return receipt.ok ? 0 : 1;
		}
		if (action === "gate") {
			const version = takeFlag(argv, "--version");
			const index = takeFlag(argv, "--index");
			const receiptPaths = takeAll(argv, "--receipt");
			const out = takeFlag(argv, "--out");
			if (!version || !index || receiptPaths.length === 0 || argv.length > 0) usage();
			const indexRaw = readFileSync(index, "utf8");
			const parsed = parseReleaseIndexJson(indexRaw);
			const digests: Partial<Record<OutsiderLifecyclePlatform, string>> = {};
			for (const platform of OUTSIDER_LIFECYCLE_PLATFORMS) {
				const asset = parsed.assets[PLATFORM_ASSET[platform]];
				if (asset) digests[platform] = asset.sha256;
			}
			const result = evaluateOutsiderLifecycleGate({
				version, indexSha256: sha256(indexRaw), digests, receipts: receiptPaths.map(readReceipt),
			});
			if (out) writeFileSync(out, JSON.stringify(result, null, 2) + "\n");
			console.log(result.line);
			return result.status === "PASS" ? 0 : 1;
		}
		usage();
	} catch (error) {
		console.error(`outsider-lifecycle: ${error instanceof Error ? error.message : String(error)}`);
		return 2;
	}
}

if (import.meta.main) {
	main().then(code => { process.exitCode = code; }).catch(error => {
		console.error(`outsider-lifecycle: ${error instanceof Error ? error.message : String(error)}`);
		process.exitCode = 2;
	});
}
