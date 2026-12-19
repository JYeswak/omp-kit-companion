/** REPROXM1 slice 1 (J-2026-12-18-44/-45): `omp-kit repro check --artifact CMD
 * --hosts HOST1,HOST2 [--json]` builds one commit's artifact on the first host
 * locally and on every other host through `rch`, then compares every regular
 * file under the build root (`.git` excluded) by relative path and SHA-256
 * bytes. All files equal exits 0 with `result: IDENTICAL`; any missing or
 * differing file exits nonzero with `class: REPRO_MISMATCH`, the first
 * differing file (sorted), the first differing byte offset and both byte
 * values (hex, or `missing` for an absent side). Both builds get the same
 * deterministic env: `SOURCE_DATE_EPOCH` from the commit time, `TZ=UTC`,
 * `LC_ALL=C`. The host-runner seam lets tests build fixtures without a second
 * machine or a live rch worker.
 */
import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { run as kitlibRun, runSync as kitlibRunSync } from "./kitlib/run.ts";
import { ownedTmp, type OwnedTmp } from "./kitlib/tmp.ts";
import { compare } from "./output.ts";
import type { CliResult, ParsedCommand } from "./cli.ts";
import type { Command, DataSchema } from "./commands.ts";

export const REPRO_CHECK_USAGE = "repro check --artifact CMD --hosts HOST1,HOST2 [--repo PATH] [--commit SHA] [--timeout-s N]";
const CHUNK_BYTES = 64 * 1024;
const DEFAULT_DEADLINE_S = 1800;
const RCH_DEFAULT = "rch";
/** Dropped before a build runs: a build that reads these is not reproducible across machines. */
const HOST_IDENTITY: Record<string, true> = {
	HOSTNAME: true, USER: true, LOGNAME: true, HOME: true, PWD: true, OLDPWD: true, SHLVL: true, TMPDIR: true,
	LANG: true, LC_ALL: true, TZ: true, SOURCE_DATE_EPOCH: true, AGENT_NAME: true, OMP_AGENT_NAME: true,
};

/** A refusal with its own exit code: 1 mismatch, 2 usage, 77 unavailable. */
export class ReproError extends Error {
	constructor(readonly code: string, message: string, readonly remediation: string, readonly exit: 1 | 2 | 77 = 2) {
		super(message);
		this.name = "ReproError";
	}
}

export type ReproFile = { readonly path: string; readonly sha256: string; readonly bytes: number };
export type ReproSnapshot = { readonly host: string; readonly root: string; readonly cleanup?: () => void };
export type ReproBuildInput = {
	readonly host: string;
	readonly artifact: string;
	readonly commit: string;
	readonly repo: string;
	readonly sourceDateEpoch: number;
	readonly deadlineS: number;
};
/** The injectable seam: build the artifact for one host and return a root holding its output. */
export type ReproHostRunner = (input: ReproBuildInput) => Promise<ReproSnapshot>;

export type ReproMismatch = {
	readonly file: string;
	/** Byte offset of the first differing byte; null when one side has no such file. */
	readonly offset: number | null;
	readonly host: string;
	readonly left: string;
	readonly right: string;
};

export interface ReproIdentical {
	readonly ok: true;
	readonly result: "IDENTICAL";
	readonly hosts: readonly string[];
	readonly commit: string;
	readonly source_date_epoch: number;
	readonly files: readonly ReproFile[];
	readonly host_sha256: Readonly<Record<string, string>>;
}
export interface ReproMismatched extends ReproMismatch {
	readonly ok: false;
	readonly result: "REPRO_MISMATCH";
	readonly class: "REPRO_MISMATCH";
	readonly hosts: readonly string[];
	readonly commit: string;
	readonly source_date_epoch: number;
	readonly file_count: number;
}
export type ReproReport = ReproIdentical | ReproMismatched;

export interface ReproCheckOptions {
	readonly artifact: string;
	readonly hosts: readonly string[];
	readonly commit: string;
	readonly repo: string;
	readonly sourceDateEpoch: number;
	readonly deadlineS: number;
	readonly runner: ReproHostRunner;
}

/** The three variables both builds must share; never inherited from the caller. */
export function deterministicEnv(sourceDateEpoch: number): Record<string, string> {
	return { SOURCE_DATE_EPOCH: String(sourceDateEpoch), TZ: "UTC", LC_ALL: "C" };
}

/** The caller's env minus host identity and locale, plus the deterministic three; `extra` is last but never wins. */
export function buildEnvironment(sourceDateEpoch: number, extra: Record<string, string> = {}): Record<string, string> {
	const inherited: Record<string, string> = {};
	for (const [name, value] of Object.entries(process.env))
		if (value !== undefined && !Object.hasOwn(HOST_IDENTITY, name)) inherited[name] = value;
	return { ...inherited, ...extra, ...deterministicEnv(sourceDateEpoch) };
}

function byteHex(value: number | undefined): string {
	return value === undefined ? "missing" : `0x${value.toString(16).padStart(2, "0")}`;
}

/** Regular files only: symlinks, sockets and directories are not build output. */
function collectRegularFiles(root: string, dir: string, found: string[]): void {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		if (entry.name === ".git") continue;
		const full = join(dir, entry.name);
		if (entry.isDirectory()) { collectRegularFiles(root, full, found); continue; }
		if (entry.isFile()) found.push(full.slice(root.length + 1));
	}
}

function hashFile(path: string): { sha256: string; bytes: number } {
	const hash = createHash("sha256");
	const buffer = Buffer.allocUnsafe(CHUNK_BYTES);
	const fd = openSync(path, "r");
	let bytes = 0;
	try {
		for (;;) {
			const read = readSync(fd, buffer, 0, CHUNK_BYTES, null);
			if (read === 0) break;
			hash.update(buffer.subarray(0, read));
			bytes += read;
		}
	} finally {
		closeSync(fd);
	}
	return { sha256: hash.digest("hex"), bytes };
}

/** Sorted relative paths with their SHA-256 and size; `.git` is never included. */
export function enumerateBuild(root: string): ReproFile[] {
	const found: string[] = [];
	collectRegularFiles(root, root, found);
	found.sort(compare);
	return found.map((path) => ({ path, ...hashFile(join(root, path)) }));
}

/** First differing byte between two files, read in bounded chunks. */
export function firstByteDifference(leftPath: string, rightPath: string): { offset: number; left: string; right: string } | null {
	const left = Buffer.allocUnsafe(CHUNK_BYTES);
	const right = Buffer.allocUnsafe(CHUNK_BYTES);
	const leftFd = openSync(leftPath, "r");
	let rightFd: number | null = null;
	let offset = 0;
	try {
		rightFd = openSync(rightPath, "r");
		for (;;) {
			const leftRead = readSync(leftFd, left, 0, CHUNK_BYTES, null);
			const rightRead = readSync(rightFd, right, 0, CHUNK_BYTES, null);
			const shared = Math.min(leftRead, rightRead);
			for (let index = 0; index < shared; index++) {
				if (left[index] !== right[index]) return { offset: offset + index, left: byteHex(left[index]), right: byteHex(right[index]) };
			}
			if (leftRead !== rightRead) {
				return {
					offset: offset + shared,
					left: leftRead > shared ? byteHex(left[shared]) : "missing",
					right: rightRead > shared ? byteHex(right[shared]) : "missing",
				};
			}
			if (leftRead === 0) return null;
			offset += leftRead;
		}
	} finally {
		closeSync(leftFd);
		if (rightFd !== null) closeSync(rightFd);
	}
}

/** The first difference in sorted path order, or null when the two builds match byte for byte. */
export function compareBuilds(first: { host: string; root: string; files: readonly ReproFile[] }, other: { host: string; root: string; files: readonly ReproFile[] }): ReproMismatch | null {
	const leftByPath = new Map(first.files.map((file) => [file.path, file]));
	const rightByPath = new Map(other.files.map((file) => [file.path, file]));
	const paths = [...new Set([...leftByPath.keys(), ...rightByPath.keys()])].sort(compare);
	for (const path of paths) {
		const leftFile = leftByPath.get(path);
		const rightFile = rightByPath.get(path);
		if (!leftFile || !rightFile) {
			return { file: path, offset: null, host: other.host, left: leftFile ? leftFile.sha256 : "missing", right: rightFile ? rightFile.sha256 : "missing" };
		}
		if (leftFile.sha256 === rightFile.sha256) continue;
		const difference = firstByteDifference(join(first.root, path), join(other.root, path));
		if (difference) return { file: path, offset: difference.offset, host: other.host, left: difference.left, right: difference.right };
		return { file: path, offset: null, host: other.host, left: leftFile.sha256, right: rightFile.sha256 };
	}
	return null;
}

/** One digest over every path and hash, so a passing check has one comparable value per host. */
export function snapshotDigest(files: readonly ReproFile[]): string {
	const hash = createHash("sha256");
	for (const file of files) hash.update(`${file.path}\u0000${file.sha256}\n`);
	return hash.digest("hex");
}

/** Run the artifact inside the build root. The shell text is a constant; the command rides in argv. */
export async function runArtifact(host: string, root: string, artifact: string, sourceDateEpoch: number, deadlineS: number, extraEnv: Record<string, string> = {}): Promise<void> {
	const env = buildEnvironment(sourceDateEpoch, extraEnv);
	const result = await kitlibRun(["sh", "-c", 'eval "$1"', "sh-repro", artifact], { cwd: root, env, deadline_s: deadlineS, max_output_bytes: 1 << 20 });
	const stderr = new TextDecoder().decode(result.stderr).trim();
	if (result.timed_out) {
		throw new ReproError("REPRO_BUILD_TIMEOUT", `The artifact build did not finish on ${host} within ${deadlineS}s`, `Raise --timeout-s or shorten the build, then re-run; nothing was compared.`, 77);
	}
	if (result.rc !== 0) {
		const detail = stderr === "" ? "" : `: ${stderr.split("\n").slice(-3).join(" ")}`;
		throw new ReproError("REPRO_BUILD_FAILED", `The artifact build failed on ${host} (rc ${result.rc === null ? "signal" : result.rc})${detail}`, "Repair the build command until it exits 0 on every host, then re-run; nothing was compared.", 77);
	}
}

/** Export one commit into `root` without its `.git`, so both hosts start from identical inputs. */
function exportCommit(repo: string, commit: string, root: string): void {
	const archive = join(root, "..", `${commit.slice(0, 12)}.tar`);
	const exported = kitlibRunSync(["git", "-C", repo, "archive", "--format=tar", `--output=${archive}`, commit], { deadline_s: 300, max_output_bytes: 1 << 20 });
	if (exported.rc !== 0 || exported.timed_out) {
		throw new ReproError("REPRO_EXPORT_FAILED", `The commit ${commit} could not be exported from ${repo}`, "Pass a commit present in the repository and retry; nothing was compared.", 77);
	}
	const extracted = kitlibRunSync(["tar", "-xf", archive, "-C", root], { deadline_s: 300, max_output_bytes: 1 << 20 });
	if (extracted.rc !== 0 || extracted.timed_out) {
		throw new ReproError("REPRO_EXPORT_FAILED", `The commit ${commit} tree could not be extracted`, "Ensure tar can write the owned build root and retry; nothing was compared.", 77);
	}
}

/** Worker-side build: export the exact commit into the result directory, then run the artifact there.
 * `rch exec --job` admits a non-compilation command and syncs only `--result-dir` back. */
const REMOTE_SCRIPT = [
	"set -eu",
	'mkdir -p "$1"',
	'git archive "$4" | tar -x -C "$1"',
	'cd "$1"',
	"export SOURCE_DATE_EPOCH=$2 TZ=UTC LC_ALL=C",
	'sh -c "$3"',
].join("\n");

function labelFor(host: string): string {
	const cleaned = host.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+/, "");
	return `repro-${cleaned === "" ? "host" : cleaned}`.slice(0, 48);
}

/** rch syncs `--result-dir` back into the caller's repository, so the directory is named per host,
 * refused if it already exists, and removed once its bytes are hashed. */
function resultDirFor(host: string): string {
	const cleaned = host.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
	return `.repro-check-out-${cleaned === "" ? "host" : cleaned}`;
}

async function fetchRemoteSnapshot(rch: string, host: string, input: ReproBuildInput, resultDir: string): Promise<void> {
	const argv = [rch, "exec", "--job", "--worker", host, "--result-dir", resultDir, "--",
		"sh", "-c", REMOTE_SCRIPT, "sh-repro", resultDir, String(input.sourceDateEpoch), input.artifact, input.commit];
	const result = await kitlibRun(argv, { cwd: input.repo, deadline_s: input.deadlineS, max_output_bytes: 1 << 20 });
	if (result.timed_out) throw new ReproError("REPRO_BUILD_TIMEOUT", `The remote build on ${host} did not finish within ${input.deadlineS}s`, "Raise --timeout-s or shorten the build, then re-run; nothing was compared.", 77);
	if (result.rc !== 0) {
		const stderr = new TextDecoder().decode(result.stderr).trim().split("\n").slice(-3).join(" ");
		throw new ReproError("REPRO_BUILD_FAILED", `The remote build on ${host} failed (rc ${result.rc === null ? "signal" : result.rc})${stderr === "" ? "" : `: ${stderr}`}`, "Verify rch can reach the host and the build exits 0 there, then re-run; nothing was compared.", 77);
	}
}

export interface DefaultRunnerOptions {
	readonly localHost: string;
	readonly repo: string;
	/** The native rch executable; tests point it at a stub. */
	readonly rch?: string;
}

/** Production runner: the first host builds locally from an exported tree, the others through rch. */
export function defaultHostRunner(options: DefaultRunnerOptions): ReproHostRunner {
	return async (input) => {
		let scratch: OwnedTmp;
		try { scratch = ownedTmp(labelFor(input.host)); }
		catch { throw new ReproError("REPRO_UNAVAILABLE", "An owned build directory could not be created", "Restore temporary-directory access and re-run; nothing was compared.", 77); }
		const cleanup = () => { try { scratch.cleanup(); } catch { /* the owned-temp exit hook retries */ } };
		if (input.host === options.localHost) {
			try {
				const root = join(scratch.path, "tree");
				mkdirSync(root, { recursive: true });
				exportCommit(options.repo, input.commit, root);
				await runArtifact(input.host, root, input.artifact, input.sourceDateEpoch, input.deadlineS);
				return { host: input.host, root, cleanup };
			} catch (error) {
				cleanup();
				throw error;
			}
		}
		const resultDir = resultDirFor(input.host);
		const root = join(options.repo, resultDir);
		// The snapshot must survive until runReproCheck hashed it, so the synced directory and its
		// scratch are removed by the returned cleanup, never before the snapshot is handed back.
		const discarded = () => {
			try { rmSync(root, { recursive: true, force: true }); } catch { /* the next run refuses a leftover */ }
			cleanup();
		};
		if (existsSync(root)) {
			cleanup();
			throw new ReproError("REPRO_RESULT_DIR_PRESENT", `${resultDir} already exists in ${options.repo}`, "Remove that leftover directory and re-run; nothing was compared.", 77);
		}
		try {
			await fetchRemoteSnapshot(options.rch ?? RCH_DEFAULT, input.host, input, resultDir);
			if (!existsSync(root)) throw new ReproError("REPRO_UNAVAILABLE", `rch returned no ${resultDir} from ${input.host}`, "Check that the build writes inside the result directory and re-run; nothing was compared.", 77);
		} catch (error) {
			discarded();
			throw error;
		}
		return { host: input.host, root, cleanup: discarded };
	};
}

export async function runReproCheck(options: ReproCheckOptions): Promise<ReproReport> {
	if (options.hosts.length < 2) throw new ReproError("REPRO_HOSTS_REQUIRED", "repro check compares at least two hosts", "Pass --hosts HOST1,HOST2 with the local host first.", 2);
	const common = { artifact: options.artifact, commit: options.commit, repo: options.repo, sourceDateEpoch: options.sourceDateEpoch, deadlineS: options.deadlineS };
	const snapshots: ReproSnapshot[] = [];
	try {
		let first: { host: string; root: string; files: ReproFile[] } | null = null;
		const hostDigests: Record<string, string> = {};
		for (const host of options.hosts) {
			const snapshot = await options.runner({ ...common, host });
			snapshots.push(snapshot);
			const files = enumerateBuild(snapshot.root);
			hostDigests[host] = snapshotDigest(files);
			if (first === null) { first = { host, root: snapshot.root, files }; continue; }
			const mismatch = compareBuilds(first, { host, root: snapshot.root, files });
			if (mismatch) {
				return {
					ok: false, result: "REPRO_MISMATCH", class: "REPRO_MISMATCH",
					hosts: [...options.hosts], commit: options.commit, source_date_epoch: options.sourceDateEpoch,
					file_count: new Set([...first.files.map((file) => file.path), ...files.map((file) => file.path)]).size,
					...mismatch,
				};
			}
		}
		return {
			ok: true, result: "IDENTICAL", hosts: [...options.hosts], commit: options.commit,
			source_date_epoch: options.sourceDateEpoch, files: first?.files ?? [], host_sha256: hostDigests,
		};
	} finally {
		for (const snapshot of snapshots) { try { snapshot.cleanup?.(); } catch { /* owned-temp hook retries */ } }
	}
}

function usageRefusal(error: ReproError): CliResult {
	return {
		code: error.exit,
		data: { overall: "UNRUN", result: "UNRUN", class: error.code, hosts: [], commit: null, source_date_epoch: null, file_count: 0, files: [], host_sha256: {}, mismatch: null, text: `repro check UNRUN: ${error.message}` },
		errors: [{ code: error.code, message: error.message, remediation: error.remediation }],
		verification: "UNVERIFIED",
	};
}

function hostList(value: string | true | undefined): string[] {
	if (typeof value !== "string") return [];
	const seen: string[] = [];
	for (const part of value.split(",")) {
		const host = part.trim();
		if (host !== "" && !seen.includes(host)) seen.push(host);
	}
	return seen;
}

function gitValue(repo: string, args: readonly string[], what: string): string {
	const result = kitlibRunSync(["git", "-C", repo, ...args], { deadline_s: 30, max_output_bytes: 1 << 20 });
	const value = new TextDecoder().decode(result.stdout).trim();
	if (result.rc !== 0 || result.timed_out || value === "") throw new ReproError("REPRO_REPOSITORY_UNAVAILABLE", `${what} could not be read from ${repo}`, "Run repro check inside a Git checkout or pass --repo PATH; nothing was compared.", 2);
	return value;
}

/** REPROXM1 slice 1 CLI: `omp-kit repro check --artifact CMD --hosts HOST1,HOST2 [--json]`. */
export async function reproCheckCommand(request: ParsedCommand): Promise<CliResult> {
	try {
		const artifact = request.flags.get("--artifact");
		if (typeof artifact !== "string" || artifact.trim() === "") throw new ReproError("REPRO_ARTIFACT_REQUIRED", "repro check needs --artifact CMD", "Pass the build command, e.g. --artifact 'bun run build'.", 2);
		const hosts = hostList(request.flags.get("--hosts"));
		if (hosts.length < 2) throw new ReproError("REPRO_HOSTS_REQUIRED", "repro check compares at least two hosts", "Pass --hosts HOST1,HOST2 with the local host first.", 2);
		const repoFlag = request.flags.get("--repo");
		const repo = gitValue(typeof repoFlag === "string" && repoFlag !== "" ? resolve(repoFlag) : process.cwd(), ["rev-parse", "--show-toplevel"], "The repository root");
		const commitFlag = request.flags.get("--commit");
		const commit = gitValue(repo, ["rev-parse", "--verify", `${typeof commitFlag === "string" && commitFlag !== "" ? commitFlag : "HEAD"}^{commit}`], "The commit");
		const epochText = gitValue(repo, ["show", "-s", "--format=%ct", commit], "The commit time");
		const sourceDateEpoch = Number(epochText);
		if (!Number.isFinite(sourceDateEpoch) || sourceDateEpoch <= 0) throw new ReproError("REPRO_COMMIT_TIME_UNKNOWN", `The commit ${commit} reports no usable time`, "Pass a commit with a parseable committer date; nothing was compared.", 2);
		const timeoutFlag = request.flags.get("--timeout-s");
		const requested = typeof timeoutFlag === "string" ? Number(timeoutFlag) : DEFAULT_DEADLINE_S;
		if (!Number.isSafeInteger(requested) || requested <= 0) throw new ReproError("REPRO_TIMEOUT_INVALID", `--timeout-s must be a positive whole number, got ${String(timeoutFlag)}`, "Pass a positive whole number of seconds.", 2);
		const report = await runReproCheck({ artifact, hosts, commit, repo, sourceDateEpoch, deadlineS: requested, runner: defaultHostRunner({ localHost: hosts[0], repo }) });
		if (report.ok) {
			return {
				code: 0,
				data: { overall: "IDENTICAL", result: report.result, class: "REPRO_IDENTICAL", hosts: report.hosts, commit: report.commit, source_date_epoch: report.source_date_epoch, file_count: report.files.length, files: report.files, host_sha256: report.host_sha256, mismatch: null, text: `repro IDENTICAL: ${report.files.length} file(s) match on ${report.hosts.join(", ")} at ${report.commit}` },
				verification: "PERFORMED",
			};
		}
		const where = report.offset === null ? "a file present on only one host" : `byte ${report.offset}`;
		return {
			code: 1,
			data: { overall: "REPRO_MISMATCH", result: report.result, class: report.class, hosts: report.hosts, commit: report.commit, source_date_epoch: report.source_date_epoch, file_count: report.file_count, files: [], host_sha256: {}, mismatch: { file: report.file, offset: report.offset, host: report.host, left: report.left, right: report.right }, text: `repro REPRO_MISMATCH: ${report.file} differs at ${where} (${report.left} vs ${report.right}) between ${report.hosts[0]} and ${report.host}` },
			errors: [{ code: "REPRO_MISMATCH", message: `The artifact is not byte-identical: ${report.file} differs at ${where} between ${report.hosts[0]} (${report.left}) and ${report.host} (${report.right})`, remediation: "Remove the host-dependent input from the build or pin it in the deterministic env, then re-run repro check before publishing." }],
			verification: "PERFORMED",
		};
	} catch (error) {
		if (error instanceof ReproError) return usageRefusal(error);
		throw error;
	}
}

const reproData: DataSchema = { type: "object", required: ["overall", "result", "class", "hosts", "commit", "source_date_epoch", "file_count", "files", "host_sha256", "mismatch", "text"], properties: {
	overall: { enum: ["IDENTICAL", "REPRO_MISMATCH", "UNRUN"] }, result: { enum: ["IDENTICAL", "REPRO_MISMATCH", "UNRUN"] },
	class: { type: "string" }, hosts: { type: "array", items: { type: "string" } },
	commit: { type: ["string", "null"] }, source_date_epoch: { type: ["number", "null"] }, file_count: { type: "number" },
	files: { type: "array", items: { type: "object", required: ["path", "sha256", "bytes"], properties: {
		path: { type: "string" }, sha256: { type: "string" }, bytes: { type: "number" },
	} } },
	host_sha256: { type: "object" },
	mismatch: { type: ["object", "null"], required: ["file", "offset", "host", "left", "right"], properties: {
		file: { type: "string" }, offset: { type: ["number", "null"] }, host: { type: "string" },
		left: { type: "string" }, right: { type: "string" },
	} },
	text: { type: "string" },
} };

/** REPROXM1's grammar entry; commands.ts splices this in so no over-cap file grows. */
export const REPRO_COMMANDS: readonly Command[] = [
	{ name: "repro", description: "Build one commit's artifact on two or more machines and refuse any byte difference before publish", usage: REPRO_CHECK_USAGE, flags: [], subcommands: [
		{ name: "check", description: "Build CMD on the first host locally and on every other host through rch from the same commit, then compare every regular file's relative path and SHA-256 bytes; a difference is REPRO_MISMATCH with the first differing file, byte offset and both byte values", usage: REPRO_CHECK_USAGE, flags: [
			{ name: "--artifact", value: "CMD", description: "Shell command that builds the artifact inside the exported tree" },
			{ name: "--hosts", value: "HOST1,HOST2", description: "Comma-separated hosts: the first builds locally, each other host through rch" },
			{ name: "--repo", value: "PATH", description: "Repository whose commit is built (default: the current repository)" },
			{ name: "--commit", value: "SHA", description: "Commit to build (default HEAD)" },
			{ name: "--timeout-s", value: "N", description: "Per-build deadline in seconds (default 1800)" },
		], example: "omp-kit repro check --artifact 'bun run build' --hosts studio,contabo-3 --json", runnable: false, dataSchema: reproData },
	], example: "omp-kit repro check --artifact 'bun run build' --hosts studio,contabo-3 --json", runnable: false, dataSchema: reproData },
];
