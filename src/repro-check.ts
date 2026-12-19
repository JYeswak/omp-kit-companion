/**
 * repro-check.ts — REPROXM1 (ompkit-hyrqf2, J-2026-12-18-44/-45): "repeatably deployable" means the
 * same bytes anywhere. This is the one check that proves it: the artifact is built from the exact
 * commit on the local host and again through `rch` on every other named host, every output file is
 * hashed, and the check passes only when all builds are byte-identical. A mismatch names the first
 * differing file and byte offset with both values, so the seat that fixes it starts from the bytes.
 *
 * The build never relies on the caller's working tree: the local build runs in a fresh `git archive`
 * export of the commit, and the remote build asks rch for a clean baseline at the same commit
 * (`--base <commit> --no-overlay`). Both get the same environment contract: REPRO_OUT is the
 * output directory the artifact writes, SOURCE_DATE_EPOCH is the commit time, and HOME/TMPDIR point
 * inside the build tree, so a host path or clock in a shipped file surfaces as a mismatch instead of
 * silently differing between machines.
 */
import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import type { CliResult, ParsedCommand } from "./cli.ts";
import type { Command, DataSchema } from "./commands.ts";
import { run, runSync } from "./kitlib/run.ts";
import { ownedTmp } from "./kitlib/tmp.ts";

/** A shipped file as hashed: relative path, content digest, size and the entry kind. */
export interface ReproFile {
	readonly path: string;
	readonly sha256: string;
	readonly bytes: number;
	/** 0o100755 / 0o100644 for regular files, 0o120000 for a symlink whose target is its content. */
	readonly mode: number;
}

/** One host's build output tree. `root` stays readable until compareBuilds has run; `cleanup` releases it. */
export interface ReproBuild {
	readonly host: string;
	readonly root: string;
	readonly files: readonly ReproFile[];
	readonly cleanup?: () => void;
}

/** The first disagreement between two builds, with both values at the offending byte. */
export interface ReproMismatch {
	readonly file: string;
	readonly offset: number | null;
	readonly left: string | null;
	readonly right: string | null;
	readonly left_sha256: string | null;
	readonly right_sha256: string | null;
	readonly left_host: string;
	readonly right_host: string;
	readonly detail: string;
}

export interface ReproComparison {
	readonly overall: "MATCH" | "REPRO_MISMATCH";
	readonly files: number;
	readonly mismatch: ReproMismatch | null;
}

export interface ReproBuildInput {
	readonly host: string;
	/** True for every host after the first: its build runs on that machine through `rch`. */
	readonly remote: boolean;
	readonly repo: string;
	readonly commit: string;
	readonly artifact: string;
	readonly outRel: string;
	readonly epoch: string;
	readonly deadlineSeconds: number;
}

/** The build seam. Tests inject a builder; the CLI uses `defaultReproBuilder`, which keeps the rch route. */
export type ReproBuilder = (input: ReproBuildInput) => Promise<ReproBuild>;

export interface ReproCheckOptions {
	readonly artifact: string;
	readonly hosts: readonly string[];
	readonly repo: string;
	readonly commit?: string;
	readonly outRel?: string;
	readonly deadlineSeconds?: number;
	readonly env?: NodeJS.ProcessEnv;
}

export interface ReproCheckResult {
	readonly overall: "MATCH" | "REPRO_MISMATCH";
	readonly class: "REPRO_MATCH" | "REPRO_MISMATCH";
	readonly hosts: readonly string[];
	readonly commit: string;
	readonly source_date_epoch: string;
	readonly out: string;
	readonly files: number;
	readonly builds: readonly { readonly host: string; readonly files: number }[];
	readonly mismatch: ReproMismatch | null;
	readonly receipt: string | null;
	readonly text: string;
}

export class ReproCheckError extends Error {
	constructor(readonly code: string, message: string) {
		super(message);
		this.name = "ReproCheckError";
	}
}

const MAX_COMPARE_BYTES = 64 * 1024 * 1024;
const DEFAULT_DEADLINE_S = 1800;
/** The one file the local export and the rch overlay carry beyond the exact commit. */
const BUILD_SCRIPT = ".repro-build.sh";
const SAFE_OUT = /^(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+$/;

/** An output directory inside the build tree: relative, no escape, no shell metacharacters. */
function safeOutRel(outRel: string): string {
	const clean = outRel.replace(/\/+$/, "");
	if (!SAFE_OUT.test(clean) || clean.split("/").includes("..") || clean.split("/").includes("."))
		throw new ReproCheckError("INVALID_OUT", `--out must be a relative path inside the build tree, got ${JSON.stringify(outRel)}`);
	return clean;
}

/** Every file under `root`, sorted by relative POSIX path. A symlink is hashed by its target. */
export function hashTree(root: string): ReproFile[] {
	const files: ReproFile[] = [];
	const walk = (dir: string, prefix: string): void => {
		for (const name of readdirSync(dir).sort()) {
			const full = join(dir, name), rel = prefix === "" ? name : `${prefix}/${name}`;
			const stat = lstatSync(full);
			if (stat.isDirectory()) { walk(full, rel); continue; }
			if (stat.isSymbolicLink()) {
				const target = readlinkSync(full);
				files.push({ path: rel, sha256: digest(Buffer.from(target)), bytes: Buffer.byteLength(target), mode: 0o120000 });
				continue;
			}
			if (!stat.isFile()) throw new ReproCheckError("UNSUPPORTED_ENTRY", `${rel} is neither a regular file nor a symlink`);
			const bytes = readFileSync(full);
			files.push({ path: rel, sha256: digest(bytes), bytes: bytes.byteLength, mode: stat.mode & 0o111 ? 0o100755 : 0o100644 });
		}
	};
	walk(root, "");
	return files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
}

function digest(bytes: Uint8Array): string {
	return createHash("sha256").update(bytes).digest("hex");
}

/** The first differing byte of two buffers, with both values; offset = the shorter length when one is a prefix. */
export function firstByteDifference(left: Uint8Array, right: Uint8Array): { offset: number; left: number | null; right: number | null } | null {
	const shared = Math.min(left.byteLength, right.byteLength);
	for (let offset = 0; offset < shared; offset++) {
		if (left[offset] !== right[offset]) return { offset, left: left[offset] as number, right: right[offset] as number };
	}
	if (left.byteLength === right.byteLength) return null;
	return { offset: shared, left: left[shared] ?? null, right: right[shared] ?? null };
}

function describeByte(value: number | null): string {
	if (value === null) return "end-of-file";
	const hex = value.toString(16).padStart(2, "0");
	const char = value >= 0x20 && value < 0x7f ? ` '${String.fromCharCode(value)}'` : "";
	return `0x${hex}${char}`;
}

function boundedBytes(path: string): Uint8Array {
	const bytes = readFileSync(path);
	if (bytes.byteLength > MAX_COMPARE_BYTES) throw new ReproCheckError("OUTPUT_TOO_LARGE", `${path} is larger than ${MAX_COMPARE_BYTES} bytes; compare it with the release bytes directly`);
	return bytes;
}

/**
 * Compare every build against the first. The first differing path in sorted order is reported, and
 * for a byte difference the first differing offset with both values.
 */
export function compareBuilds(builds: readonly ReproBuild[]): ReproComparison {
	if (builds.length < 2) throw new ReproCheckError("INVALID_HOSTS", "a reproducibility comparison needs at least two builds");
	const reference = builds[0] as ReproBuild;
	const byPath = builds.map(build => new Map(build.files.map(file => [file.path, file])));
	const paths = [...new Set(builds.flatMap(build => build.files.map(file => file.path)))].sort();
	for (const path of paths) {
		const base = byPath[0]?.get(path);
		for (let index = 1; index < builds.length; index++) {
			const other = byPath[index]?.get(path), host = builds[index]?.host ?? "unknown";
			if (!base || !other) {
				const present = base ? reference.host : host, absent = base ? host : reference.host;
				const detail = base
					? `${path} exists in ${present} (sha256 ${base.sha256}) but not in ${absent}`
					: `${path} exists in ${present} (sha256 ${other.sha256}) but not in ${absent}`;
				return { overall: "REPRO_MISMATCH", files: reference.files.length, mismatch: {
					file: path, offset: null, left: null, right: null,
					left_sha256: base?.sha256 ?? null, right_sha256: other?.sha256 ?? null,
					left_host: reference.host, right_host: host, detail,
				} };
			}
			if (base.sha256 === other.sha256 && base.mode === other.mode) continue;
			if (base.mode !== other.mode && base.sha256 === other.sha256) {
				return { overall: "REPRO_MISMATCH", files: reference.files.length, mismatch: {
					file: path, offset: null, left: `mode ${base.mode.toString(8)}`, right: `mode ${other.mode.toString(8)}`,
					left_sha256: base.sha256, right_sha256: other.sha256, left_host: reference.host, right_host: host,
					detail: `${path} has mode ${base.mode.toString(8)} in ${reference.host} and ${other.mode.toString(8)} in ${host}`,
				} };
			}
			const diff = firstByteDifference(boundedBytes(join(reference.root, path)), boundedBytes(join(builds[index]?.root ?? "", path)));
			return { overall: "REPRO_MISMATCH", files: reference.files.length, mismatch: {
				file: path, offset: diff?.offset ?? null, left: diff ? describeByte(diff.left) : null, right: diff ? describeByte(diff.right) : null,
				left_sha256: base.sha256, right_sha256: other.sha256, left_host: reference.host, right_host: host,
				detail: diff
					? `${path} differs between ${reference.host} and ${host} at byte offset ${diff.offset}: ${reference.host} has ${describeByte(diff.left)}, ${host} has ${describeByte(diff.right)}`
					: `${path} hashes differently between ${reference.host} (${base.sha256}) and ${host} (${other.sha256})`,
			} };
		}
	}
	return { overall: "MATCH", files: reference.files.length, mismatch: null };
}

function commitIdentity(repo: string, commit: string): { commit: string; epoch: string } {
	const resolved = runSync(["git", "-C", repo, "rev-parse", "--verify", `${commit}^{commit}`], { deadline_s: 30 });
	if (resolved.rc !== 0) throw new ReproCheckError("UNKNOWN_COMMIT", `cannot resolve ${JSON.stringify(commit)} in ${repo}: ${new TextDecoder().decode(resolved.stderr).trim()}`);
	const sha = new TextDecoder().decode(resolved.stdout).trim();
	const time = runSync(["git", "-C", repo, "show", "-s", "--format=%ct", sha], { deadline_s: 30 });
	if (time.rc !== 0) throw new ReproCheckError("UNKNOWN_COMMIT", `cannot read the commit time of ${sha}`);
	return { commit: sha, epoch: new TextDecoder().decode(time.stdout).trim() };
}

function childEnv(base: NodeJS.ProcessEnv, outRel: string, epoch: string): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(base)) if (value !== undefined) env[key] = value;
	env.REPRO_OUT = outRel;
	env.SOURCE_DATE_EPOCH = epoch;
	env.LC_ALL = "C";
	env.LANG = "C";
	env.TZ = "UTC";
	return env;
}

/**
 * The build script both hosts run: a fixed home/tmp inside the build tree, then the caller's artifact.
 * On a remote host (`commit` given) the script makes its own exact-commit export with `git archive`, so
 * the build never sees the caller's working tree: rch's `--job` mode (the only mode that returns a
 * `--result-dir`) refuses `--base`/`--clean-overlay`/`--overlay-path`, so the clean source is enforced
 * here rather than trusted from the transport. The artifact sees the same relative cwd and REPRO_OUT
 * on every host; the finished tree is moved to the repo root for `--result-dir` to return.
 */
function buildScript(input: { artifact: string; outRel: string; epoch: string; commit?: string }): string {
	const out = shellQuote(input.outRel);
	const lines = ["#!/bin/sh", "set -eu"];
	if (input.commit) lines.push(`COMMIT=${shellQuote(input.commit)}`, "rm -rf .repro-src", "mkdir .repro-src",
		"git archive \"$COMMIT\" | tar -x -C .repro-src", "cd .repro-src");
	lines.push(`mkdir -p .repro-home .repro-tmp ${out}`,
		`export REPRO_OUT=${out} SOURCE_DATE_EPOCH=${shellQuote(input.epoch)}`,
		"export LC_ALL=C LANG=C TZ=UTC",
		"HOME=\"$PWD/.repro-home\"; TMPDIR=\"$PWD/.repro-tmp\"; export HOME TMPDIR",
		input.artifact);
	if (input.commit) lines.push("cd ..", "rm -rf .repro-out", `mv .repro-src/${input.outRel} ${input.outRel}`);
	return `${lines.join("\n")}\n`;
}

function shellQuote(value: string): string {
	if (!/^[A-Za-z0-9._/-]+$/.test(value)) throw new ReproCheckError("INVALID_OUT", `refusing an unsafe relative value ${JSON.stringify(value)}`);
	return `'${value}'`;
}

async function buildLocal(input: ReproBuildInput, env: NodeJS.ProcessEnv): Promise<ReproBuild> {
	const work = ownedTmp("repro-check", { autoCleanup: true });
	try {
		const source = join(work.path, "src");
		const archive = join(work.path, "source.tar");
		mkdirSync(source);
		const packed = runSync(["git", "-C", input.repo, "archive", "--format=tar", `--output=${archive}`, input.commit], { deadline_s: 120 });
		if (packed.rc !== 0) throw new ReproCheckError("EXPORT_FAILED", `git archive ${input.commit} failed: ${new TextDecoder().decode(packed.stderr).trim()}`);
		const extracted = runSync(["tar", "-xf", archive, "-C", source], { deadline_s: 120 });
		if (extracted.rc !== 0) throw new ReproCheckError("EXPORT_FAILED", `tar -xf failed: ${new TextDecoder().decode(extracted.stderr).trim()}`);
		const script = join(source, BUILD_SCRIPT);
		writeFileSync(script, buildScript({ artifact: input.artifact, outRel: input.outRel, epoch: input.epoch }), { mode: 0o700 });
		const built = await run(["sh", script], {
			cwd: source, env: childEnv(env, input.outRel, input.epoch), deadline_s: input.deadlineSeconds, max_output_bytes: 256 * 1024,
		});
		if (built.rc !== 0) {
			const tail = new TextDecoder().decode(built.stderr).trim().split("\n").slice(-8).join("\n");
			throw new ReproCheckError("BUILD_FAILED", `${input.host}: the artifact command exited ${built.rc ?? "unreaped"}${tail ? `:\n${tail}` : ""}`);
		}
		const out = join(source, input.outRel);
		if (!existsSync(out)) throw new ReproCheckError("NO_OUTPUT", `${input.host}: the artifact command wrote no ${input.outRel} directory`);
		return { host: input.host, root: out, files: hashTree(out), cleanup: () => work.cleanup() };
	} catch (error) {
		work.cleanup();
		throw error;
	}
}

async function buildRemote(input: ReproBuildInput, env: NodeJS.ProcessEnv): Promise<ReproBuild> {
	const rch = Bun.which("rch");
	if (!rch) throw new ReproCheckError("RCH_UNAVAILABLE", "native rch was not found; the second-machine build needs it");
	const collected = join(input.repo, input.outRel);
	if (existsSync(collected)) throw new ReproCheckError("OUT_EXISTS", `${collected} already exists; remove it before the check deletes its own result`);
	// The build script is the only file this route adds to the checkout; it is removed on every exit.
	// Exact-commit provenance comes from the script's own `git archive $COMMIT`, not the transport.
	const script = join(input.repo, BUILD_SCRIPT);
	if (existsSync(script)) throw new ReproCheckError("OUT_EXISTS", `${script} already exists; remove it before the check writes its own build script`);
	let created = false;
	const release = (): void => {
		rmSync(script, { force: true });
		if (created) rmSync(collected, { recursive: true, force: true });
	};
	try {
		const plan = remoteBuildPlan(input);
		writeFileSync(script, plan.script, { mode: 0o700 });
		const built = await run([rch, ...plan.argv], {
			cwd: input.repo, env: childEnv(env, input.outRel, input.epoch), deadline_s: input.deadlineSeconds, max_output_bytes: 256 * 1024,
		});
		if (built.rc !== 0) {
			const tail = new TextDecoder().decode(built.stderr).trim().split("\n").slice(-8).join("\n");
			throw new ReproCheckError("REMOTE_BUILD_FAILED", `${input.host} through rch exited ${built.rc ?? "unreaped"}${tail ? `:\n${tail}` : ""}`);
		}
		if (!existsSync(collected)) throw new ReproCheckError("NO_OUTPUT", `${input.host} returned no ${input.outRel} directory`);
		created = true;
		const files = hashTree(collected);
		return { host: input.host, root: collected, files, cleanup: release };
	} catch (error) {
		release();
		throw error;
	}
}

/** The exact rch argv and build script the remote route runs, exported so the provenance contract is testable without a worker. */
export function remoteBuildPlan(input: { host: string; outRel: string; commit: string; epoch: string; artifact: string }): { argv: string[]; script: string } {
	return {
		// rch's --job mode is the only one that returns a --result-dir, and its own grammar refuses
		// --base/--clean-overlay/--overlay-path beside it. The clean source is the script's own export.
		argv: ["exec", "--job", "--worker", input.host, "--result-dir", input.outRel, "--", "sh", BUILD_SCRIPT],
		script: buildScript({ artifact: input.artifact, outRel: input.outRel, epoch: input.epoch, commit: input.commit }),
	};
}

/** One host's build in a fresh exact-commit export; the exported seam two local builds are tested through. */
export const localReproBuilder: ReproBuilder = input => buildLocal(input, process.env);

/** The production build route: the first host builds here, every later host through rch on that worker. */
export const defaultReproBuilder: ReproBuilder = input => input.remote ? buildRemote(input, process.env) : localReproBuilder(input);

/**
 * Run the check: resolve the commit, build on every host, compare, and optionally seal a receipt.
 * A mismatch is a result, not a thrown error, so every caller can name the same class.
 */
export async function runReproCheck(options: ReproCheckOptions, builder: ReproBuilder = defaultReproBuilder): Promise<ReproCheckResult> {
	const hosts = options.hosts.map(host => host.trim()).filter(host => host.length > 0);
	if (hosts.length < 2) throw new ReproCheckError("INVALID_HOSTS", "--hosts needs at least two machine names; cross-machine means two builds");
	if (new Set(hosts).size !== hosts.length) throw new ReproCheckError("INVALID_HOSTS", `--hosts repeats a machine name: ${hosts.join(",")}`);
	if (!options.artifact.trim()) throw new ReproCheckError("INVALID_ARTIFACT", "--artifact requires the command that builds the artifact");
	const outRel = safeOutRel(options.outRel ?? ".repro-out");
	const deadlineSeconds = options.deadlineSeconds ?? DEFAULT_DEADLINE_S;
	if (!Number.isSafeInteger(deadlineSeconds) || deadlineSeconds < 1) throw new ReproCheckError("INVALID_DEADLINE", "--deadline needs a positive integer second count");
	const repo = resolve(options.repo);
	const { commit, epoch } = commitIdentity(repo, options.commit ?? "HEAD");
	const builds: ReproBuild[] = [];
	try {
		for (const [index, host] of hosts.entries()) {
			builds.push(await builder({ host, remote: index > 0, repo, commit, artifact: options.artifact, outRel, epoch, deadlineSeconds }));
		}
		return finishReproCheck(builds, hosts, commit, epoch, outRel);
	} finally {
		for (const build of builds) build.cleanup?.();
	}
}

function finishReproCheck(builds: readonly ReproBuild[], hosts: readonly string[], commit: string, epoch: string, outRel: string): ReproCheckResult {
	const comparison = compareBuilds(builds);
	const result: ReproCheckResult = {
		overall: comparison.overall, class: comparison.overall === "MATCH" ? "REPRO_MATCH" : "REPRO_MISMATCH",
		hosts, commit, source_date_epoch: epoch, out: outRel, files: comparison.files,
		builds: builds.map(build => ({ host: build.host, files: build.files.length })),
		mismatch: comparison.mismatch, receipt: null,
		text: comparison.overall === "MATCH"
			? `REPRO_MATCH: ${comparison.files} output file(s) identical across ${hosts.join(", ")} at ${commit}`
			: `REPRO_MISMATCH: ${comparison.mismatch?.detail ?? "the builds differ"}`,
	};
	return result;
}

/** Seal the result where the release cut and the live proof can find it. */
export function writeReproReceipt(path: string, result: ReproCheckResult, artifact: string): string {
	const receipt = resolve(path);
	mkdirSync(dirname(receipt), { recursive: true });
	const body = {
		schema_version: 1, class: result.class, hosts: result.hosts, commit: result.commit,
		source_date_epoch: result.source_date_epoch, out: result.out, files: result.files,
		builds: result.builds, mismatch: result.mismatch, artifact, checked_at: new Date().toISOString(),
	};
	writeFileSync(receipt, `${JSON.stringify(body, null, 1)}\n`, { mode: 0o644 });
	return receipt;
}

const dataSchema: DataSchema = { type: "object", required: ["overall", "class", "hosts", "commit", "files", "text"], properties: {
	overall: { enum: ["MATCH", "REPRO_MISMATCH"] }, class: { enum: ["REPRO_MATCH", "REPRO_MISMATCH"] },
	hosts: { type: "array", items: { type: "string" } }, commit: { type: "string" }, source_date_epoch: { type: "string" },
	out: { type: "string" }, files: { type: "number" }, builds: { type: "array" }, mismatch: { type: ["object", "null"] },
	receipt: { type: ["string", "null"] }, text: { type: "string" },
} };

export const REPRO_COMMAND: Command = {
	name: "repro", description: "Prove a build is byte-identical across machines before it publishes; a mismatch names the first differing file and byte offset",
	usage: "repro check --artifact CMD --hosts HOST,HOST [FLAGS]", flags: [],
	example: "omp-kit repro check --artifact 'sh scripts/package-release.sh --version 0.2.0 --platform linux-arm64-gnu --out \"$REPRO_OUT\"' --hosts studio,contabo-3 --json",
	runnable: false, subcommands: [{
		name: "check", description: "Build the exact commit on the local host and through rch on every other named host, hash every output file and pass only when all builds are byte-identical",
		usage: "repro check --artifact CMD --hosts HOST,HOST [--repo PATH] [--commit REV] [--out PATH] [--receipt PATH] [--deadline SECONDS]",
		flags: [
			{ name: "--artifact", value: "CMD", description: "The command that builds the artifact; it runs inside the exact-commit export and must write its output tree to $REPRO_OUT" },
			{ name: "--hosts", value: "HOST,HOST", description: "The machines that build it; the first builds here, every later one through rch on that worker" },
			{ name: "--repo", value: "PATH", description: "Repository the commit is exported from (default: current directory)" },
			{ name: "--commit", value: "REV", description: "Exact commit to build (default: HEAD)" },
			{ name: "--out", value: "PATH", description: "Output directory the artifact writes, relative to the build tree (default: .repro-out)" },
			{ name: "--receipt", value: "PATH", description: "Write the comparison receipt here (for example var/repro/live-receipt.json)" },
			{ name: "--deadline", value: "SECONDS", description: "Bound for each host's build (default: 1800)" },
		],
		example: "omp-kit repro check --artifact 'sh scripts/package-release.sh --version 0.2.0 --platform linux-arm64-gnu --out \"$REPRO_OUT\"' --hosts studio,contabo-3 --json",
		runnable: false, dataSchema,
	}],
};

export async function reproCheckCommand(request: ParsedCommand): Promise<CliResult> {
	const flag = (name: string): string | undefined => {
		const value = request.flags.get(name);
		return typeof value === "string" && value.trim() !== "" ? value : undefined;
	};
	const artifact = flag("--artifact");
	if (!artifact) return { code: 2, data: { overall: "NOT_RUN" }, errors: [{ code: "MISSING_ARTIFACT", message: "repro check needs --artifact CMD", remediation: "Pass the command that builds the artifact; it must write its output tree to $REPRO_OUT." }], verification: "NOT_RUN" };
	const hosts = flag("--hosts");
	if (!hosts) return { code: 2, data: { overall: "NOT_RUN" }, errors: [{ code: "MISSING_HOSTS", message: "repro check needs --hosts HOST,HOST", remediation: "Name the machines that must produce identical bytes, the first being this one." }], verification: "NOT_RUN" };
	const deadlineRaw = flag("--deadline");
	const deadlineSeconds = deadlineRaw === undefined ? undefined : Number(deadlineRaw);
	try {
		const result = await runReproCheck({
			artifact, hosts: hosts.split(","), repo: flag("--repo") ?? process.cwd(), commit: flag("--commit"),
			outRel: flag("--out"), deadlineSeconds,
		});
		const receipt = flag("--receipt");
		if (receipt) result.receipt = writeReproReceipt(resolve(receipt), result, artifact);
		return { code: result.overall === "MATCH" ? 0 : 1, data: { ...result }, verification: "PERFORMED" };
	} catch (error) {
		if (error instanceof ReproCheckError) return { code: 2, data: { overall: "NOT_RUN" }, errors: [{ code: error.code, message: error.message, remediation: remediationFor(error.code) }], verification: "NOT_RUN" };
		throw error;
	}
}

function remediationFor(code: string): string {
	if (code === "RCH_UNAVAILABLE") return "Install the qualified native rch; a single-machine check cannot prove cross-machine bytes.";
	if (code === "BUILD_FAILED" || code === "REMOTE_BUILD_FAILED") return "Fix the artifact command until it builds on every named host from the exact commit, then re-run.";
	if (code === "UNKNOWN_COMMIT") return "Pass an exact commit reachable from the repository, then re-run.";
	if (code === "INVALID_HOSTS") return "Name at least two distinct machines; the first builds locally, the rest through rch.";
	return "Correct the named input, then re-run; nothing was published.";
}
