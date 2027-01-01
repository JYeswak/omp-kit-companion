import { existsSync, lstatSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ownedTmp, type OwnedTmp } from "./kitlib/tmp.ts";
import { run as kitlibRun, runSync as kitlibRunSync, type RunResult } from "./kitlib/run.ts";
import { previewText } from "../extensions/secret-output-guard.ts";

/** `reviewed_diff_sha256` and `published_diff_sha256` are the full-index diffs either side of the rebase.
 * They differ whenever the tip shifted a hunk's line numbers or index blobs; the verbatim patch-id is the
 * identity the approval follows, while range-diff remains the evidence shown when a hunk changed. */
export type RetestRecord = {
	status: "PASS" | "FAIL" | "UNRUN";
	selected: string[]; ran: number; failed: number; rc: number | null; detail: string;
};
export type RebaseRecord = {
	from: string; to: string; base: string; range_diff: "IDENTICAL"; range_diff_evidence?: string; commits: number;
	reviewed_diff_sha256: string; published_diff_sha256: string;
	reviewed_patch_id: string; published_patch_id: string; patch_id: string;
	inherited_trunk_paths?: string[];
	retest?: RetestRecord;
};

type GitResult = { code: number; out: string; err: string; interrupted: boolean };

function gitEnvironment(): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (key.startsWith("GIT_") && key !== "GIT_TERMINAL_PROMPT") continue;
		if (typeof value === "string") env[key] = value;
	}
	env.GIT_TERMINAL_PROMPT = "0";
	env.GIT_NO_REPLACE_OBJECTS = "1";
	return env;
}

function gitSync(repo: string, args: string[]): GitResult {
	const run = kitlibRunSync(["git", ...args], {
		cwd: repo, env: gitEnvironment(), deadline_s: 30, max_output_bytes: 8 * 1024 * 1024,
	});
	return {
		code: run.rc ?? 1,
		out: new TextDecoder().decode(run.stdout),
		err: new TextDecoder().decode(run.stderr),
		interrupted: run.timed_out || run.killed,
	};
}

/** One path's before/after identity from `git diff-tree -r --raw -z`: the two blobs and the two modes,
 * which is what range-diff cannot see through a binary patch. */
export type RawDiffEntry = { path: string; oldMode: string; newMode: string; oldBlob: string; newBlob: string };

/** Parse `git diff-tree -r --raw -z --no-renames --no-abbrev` (`:oldmode newmode oldblob newblob status\0path\0`). */
export function parseRawDiff(out: string): RawDiffEntry[] {
	const fields = out.split("\0");
	const entries: RawDiffEntry[] = [];
	for (let index = 0; index + 1 < fields.length; index += 2) {
		const header = fields[index] ?? "";
		if (!header.startsWith(":")) continue;
		const [oldMode, newMode, oldBlob, newBlob] = header.slice(1).split(" ").slice(0, 4);
		const path = fields[index + 1] ?? "";
		if (oldMode === undefined || newMode === undefined || oldBlob === undefined || newBlob === undefined || path === "") continue;
		entries.push({ path, oldMode, newMode, oldBlob, newBlob });
	}
	return entries;
}

/** Paths whose diff carries no line counts (`-` added and deleted): git treats their content as binary, and
 * range-diff renders them as "Binary files differ", so the patch text cannot distinguish them. */
export function parseNumstatBinary(out: string): string[] {
	const paths: string[] = [];
	for (const row of out.split("\0")) {
		const [added, deleted, ...rest] = row.split("\t");
		if (added !== "-" || deleted !== "-") continue;
		const path = rest.join("\t");
		if (path !== "") paths.push(path);
	}
	return paths;
}

/**
 * The gap range-diff leaves: it compares patch text, so a binary blob or a mode change can slip through.
 * Returns the first path whose identity diverges, or null. Rules: both sides must touch the same paths and
 * publish the same mode; a path git calls binary (`binaryPaths`, counted on the reviewed side) must publish
 * the reviewed blob exactly, because its content is invisible to the patch text and a merge driver can build
 * a third blob nobody reviewed; a text path may publish a different blob when its base blob moved — that is
 * the legitimate re-parent whose hunk offsets shifted, which range-diff already judged.
 */
export function patchIdentityDrift(reviewed: RawDiffEntry[], published: RawDiffEntry[], binaryPaths: string[] = []): string | null {
	const byPath = (entries: RawDiffEntry[]) => new Map(entries.map((entry) => [entry.path, entry]));
	const was = byPath(reviewed);
	const now = byPath(published);
	for (const path of was.keys()) if (!now.has(path)) return `${path} was reviewed and is not published`;
	for (const path of now.keys()) if (!was.has(path)) return `${path} is published and was not reviewed`;
	for (const [path, before] of was) {
		const after = now.get(path) as RawDiffEntry;
		if (before.newMode !== after.newMode) return `${path} publishes mode ${after.newMode} instead of the reviewed ${before.newMode}`;
		if (before.newBlob === after.newBlob) continue;
		if (binaryPaths.includes(path))
			return `${path} is binary, so git range-diff cannot compare it: it publishes blob ${after.newBlob.slice(0, 12)} instead of the reviewed ${before.newBlob.slice(0, 12)}`;
		if (before.oldBlob === after.oldBlob)
			return `${path} keeps base blob ${before.oldBlob.slice(0, 12)} but publishes ${after.newBlob.slice(0, 12)} instead of the reviewed ${before.newBlob.slice(0, 12)}`;
	}
	return null;
}

/**
 * Exact identity of one patch (git patch-id --verbatim): index lines and hunk offsets do not change it,
 * while whitespace, hunk text and context changes do. Feed the same full-context diff bytes used for the
 * review binding so this helper never sees a narrower patch than the gate.
 */
export async function verbatimPatchIdFromDiff(repo: string, diff: Uint8Array, deadlineS = 30): Promise<string | null> {
	if (diff.byteLength === 0) return null;
	const result = await kitlibRun(["git", "patch-id", "--verbatim"], {
		cwd: repo, env: gitEnvironment(), stdin: diff, deadline_s: deadlineS, max_output_bytes: 8 * 1024,
	});
	if (result.rc !== 0 || result.timed_out || result.killed || result.truncated || result.total_truncated) return null;
	const first = new TextDecoder().decode(result.stdout).trim().split(/\s+/)[0] ?? "";
	return /^[0-9a-f]{40,64}$/.test(first) ? first : null;
}

function retestUnrun(selected: string[], detail: string, ran = 0, rc: number | null = null): RetestRecord {
	return { status: "UNRUN", selected, ran, failed: 0, rc, detail };
}

const NO_LOCAL_FALLBACK = Symbol("rch-capacity-refusal");
type RetestInternal = RetestRecord & { [NO_LOCAL_FALLBACK]?: true };

function capacityRefusal(selected: string[], detail: string): RetestInternal {
	return Object.assign(retestUnrun(selected, detail), { [NO_LOCAL_FALLBACK]: true as const });
}

function isCapacityRefusal(record: RetestRecord): boolean {
	return (record as RetestInternal)[NO_LOCAL_FALLBACK] === true;
}

type RetestTree = { cwd: string; cleanup: () => void };

async function exportRetestTree(repo: string, revision: string, remaining: () => number): Promise<RetestTree | null> {
	let scratch: OwnedTmp;
	try {
		const root = join(repo, "var", "agent-tmp");
		mkdirSync(root, { recursive: true });
		scratch = ownedTmp("land-retest", { root });
	} catch { return null; }
	const cleanup = (): void => { try { scratch.cleanup(); } catch { /* owned-temp exit hook retries */ } };
	try {
		const tree = join(scratch.path, "tree");
		mkdirSync(tree);
		const tar = join(scratch.path, "tree.tar");
		const packed = await kitlibRun(["git", "-C", repo, "archive", "--format=tar", "-o", tar, revision], {
			cwd: repo, env: gitEnvironment(), deadline_s: Math.min(120, remaining()), max_output_bytes: 64 * 1024,
		});
		if (packed.rc !== 0 || packed.timed_out || packed.killed) { cleanup(); return null; }
		const unpacked = await kitlibRun(["tar", "-xf", tar, "-C", tree], {
			cwd: repo, env: gitEnvironment(), deadline_s: Math.min(120, remaining()), max_output_bytes: 64 * 1024,
		});
		if (unpacked.rc !== 0 || unpacked.timed_out || unpacked.killed) { cleanup(); return null; }
		return { cwd: tree, cleanup };
	} catch { cleanup(); return null; }
}

const RETEST_DEADLINE_S = 600;
const RETEST_BUN_TIMEOUT_MS = 120_000;
const RETEST_EVIDENCE_BYTES = 8 * 1024 * 1024;
const MAX_CAPACITY_WORKERS = 64;
const MAX_CAPACITY_REQUEST_BYTES = 128 * 1024;
const decode = new TextDecoder();
const RETEST_BUN_COMMAND = "bun";
const RETEST_TEST_COMMAND = "test";
type RetestRunner = "bun" | "sh" | "python3";

function runnerFor(file: string): RetestRunner {
	if (file.endsWith(".test.sh") || (file.endsWith(".sh") && file.includes(".test."))) return "sh";
	return file.endsWith(".py") ? "python3" : "bun";
}

function interrupted(run: RunResult): boolean {
	return run.timed_out || run.killed || run.rc === null || run.rc < 0;
}

function checkedOutput(run: RunResult, action: string): string {
	if (run.rc !== 0 || interrupted(run) || run.truncated || run.total_truncated)
		throw new Error(`${action} did not complete (rc ${String(run.rc)}): ${previewText(decode.decode(run.stderr).trim() || decode.decode(run.stdout).trim(), 300)}`);
	return decode.decode(run.stdout).trim();
}

function record(value: unknown): Record<string, unknown> | null {
	return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

async function retestJson(path: string): Promise<unknown> {
	const bytes = await Bun.file(path).slice(0, RETEST_EVIDENCE_BYTES + 1).arrayBuffer();
	if (bytes.byteLength > RETEST_EVIDENCE_BYTES) throw new Error("selected re-test evidence exceeded its size limit");
	return JSON.parse(decode.decode(bytes)) as unknown;
}

type RetestTool = (module: string, args: readonly string[], budget?: number, env?: Record<string, string>) => Promise<RunResult>;

async function timingDirectory(tree: string, repo: string, tool: RetestTool): Promise<string | null> {
	if (!existsSync(join(tree, "scripts", "full-suite-verdict-store.py"))) return null;
	try {
		return checkedOutput(await tool("full-suite-verdict-store", ["timings", "--repo", repo]), "timing lookup") || null;
	} catch {
		// Timing hints affect placement, not qualification. Unknown durations use the conservative allowance.
		return null;
	}
}

async function estimatedLocalMs(tree: string, cache: string | null, selected: string[]): Promise<number> {
	const tables = await Promise.all(["core-test-timings.json", "script-test-timings.json"].flatMap((file) => [
		join(tree, ".github", file), ...(cache === null ? [] : [join(cache, file)]),
	]).map(async (path) => {
		try {
			const doc = record(await retestJson(path));
			return doc?.version === 1 ? record(doc.files) : null;
		} catch { return null; }
	}));
	// The advance-land incident saw package-release alone take ~310s under load. Use twice the
	// higher measured file duration (tracked or local gate history), and one Bun test timeout
	// for each unmeasured file, instead of assuming zero cost or using the file count.
	return selected.reduce((total, path) => {
		let worst = -1;
		for (const table of tables) {
			const ms = table?.[path];
			if (typeof ms === "number" && Number.isFinite(ms) && ms >= 0) worst = Math.max(worst, ms);
		}
		return total + (worst < 0 ? RETEST_BUN_TIMEOUT_MS : 2 * worst);
	}, 0);
}

function testedSameFiles(expected: string[], observed: unknown[]): boolean {
	if (expected.length !== observed.length || observed.some((name) => typeof name !== "string")) return false;
	const sorted = observed.slice().sort();
	return expected.every((name, i) => name === sorted[i]);
}

type SelectedRemoteSubject = {
	repo: string; candidate: string; tree: string; exported: string;
	selected: string[]; timingDir: string | null; tool: RetestTool; remaining: () => number;
	execute: typeof kitlibRun; env: Record<string, string>; scripts: string;
};

type SelectedCapacityAdmission = {
	approved: Set<string>; workerId: string; env: Record<string, string>;
};

async function configuredSuiteWorkerTargets(subject: SelectedRemoteSubject): Promise<Record<string, string>> {
	const output = checkedOutput(await subject.tool("full-suite-remote", ["workers", "--format", "json"]), "configured worker scope");
	let rows: unknown;
	try { rows = JSON.parse(output); } catch { throw new Error("configured worker scope returned invalid JSON"); }
	if (!Array.isArray(rows) || rows.length === 0 || rows.length > MAX_CAPACITY_WORKERS)
		throw new Error("configured worker scope is empty or unbounded");
	const named = (process.env.FULL_SUITE_REMOTE_WORKERS ?? "").split(/\s+/).filter((target) => target !== "");
	if (named.length > MAX_CAPACITY_WORKERS) throw new Error("configured worker scope is unbounded");
	const mapping: Record<string, string> = {};
	for (const row of rows) {
		const value = record(row);
		if (value === null || typeof value.id !== "string" || typeof value.host !== "string") continue;
		if (!/^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/.test(value.id)) throw new Error("configured worker id is malformed");
		if (value.host === "" || /[\0\s]/.test(value.host)) throw new Error("configured worker host is malformed");
		const defaultTarget = `omp-suite@${value.host}`;
		const target = named.length === 0 ? defaultTarget
			: named.find((candidate) => candidate === value.id || candidate.endsWith(`@${value.host}`));
		if (target !== undefined && mapping[value.id] === undefined) mapping[value.id] = target;
	}
	if (Object.keys(mapping).length === 0) throw new Error("configured worker scope has no enabled Linux worker");
	return mapping;
}

function boundedWorkload(subject: SelectedRemoteSubject): { command: string[]; transferBytes: number } {
	let transferBytes = 0;
	for (const file of subject.selected) {
		const info = lstatSync(join(subject.exported, file), { throwIfNoEntry: false });
		if (info === undefined || info === null || !info.isFile()) throw new Error(`selected file ${previewText(file, 120)} is not a readable regular file`);
		if (!Number.isSafeInteger(info.size) || info.size < 0) throw new Error("selected file size is unreadable");
		transferBytes += info.size;
		if (!Number.isSafeInteger(transferBytes)) throw new Error("selected workload bytes exceed the bounded range");
	}
	const runners = new Set(subject.selected.map(runnerFor));
	const bunTest = [RETEST_BUN_COMMAND, RETEST_TEST_COMMAND];
	const command = runners.size === 1 && runners.has("bun")
		? [...bunTest, `--timeout=${RETEST_BUN_TIMEOUT_MS}`, "--path-ignore-patterns", "var/agent-tmp/**", ...subject.selected]
		: runners.size === 1 && runners.has("sh") ? ["sh", ...subject.selected]
			: runners.size === 1 && runners.has("python3") ? ["python3", ...subject.selected]
				: [...bunTest, ...subject.selected];
	return { command, transferBytes };
}

async function selectedCapacityAdmission(subject: SelectedRemoteSubject): Promise<{ admitted: SelectedCapacityAdmission } | { refused: RetestInternal }> {
	const selected = subject.selected;
	try {
		const mapping = await configuredSuiteWorkerTargets(subject);
		const helper = join(subject.scripts, "chief", "rch-capacity.py");
		if (!existsSync(helper)) return { refused: capacityRefusal(selected, "remote selected capacity helper is missing; no payload or local fallback") };
		const workload = boundedWorkload(subject);
		const request = JSON.stringify({
			targets: mapping, required_slots: 1, command: workload.command, transfer_bytes: workload.transferBytes,
		});
		if (Buffer.byteLength(request) > MAX_CAPACITY_REQUEST_BYTES)
			return { refused: capacityRefusal(selected, "remote selected workload exceeds the bounded capacity request; no payload or local fallback") };
		const response = await subject.execute(["python3", "-B", helper, "--request-json", request], {
			cwd: subject.scripts, env: subject.env, deadline_s: Math.min(120, subject.remaining()), max_output_bytes: 1024 * 1024,
		});
		if (interrupted(response) || response.truncated || response.total_truncated)
			return { refused: capacityRefusal(selected, "remote selected capacity helper did not complete; no payload or local fallback") };
		const output = decode.decode(response.stdout).trim();
		let parsed: Record<string, unknown> | null = null;
		try { parsed = record(JSON.parse(output)); } catch { parsed = null; }
		const worker = parsed?.worker;
		const reason = typeof parsed?.reason === "string" ? parsed.reason : `exit ${String(response.rc)}`;
		if (parsed === null || parsed.outcome !== "ADMIT" || parsed.targets_validated !== true ||
			typeof worker !== "string" || mapping[worker] === undefined)
			return { refused: capacityRefusal(selected, `remote selected capacity refused (${reason}); no payload or local fallback`) };
		const target = mapping[worker];
		if (target === undefined) return { refused: capacityRefusal(selected, "remote selected capacity named an unapproved worker; no payload or local fallback") };
		return { admitted: { approved: new Set([target]), workerId: worker, env: { ...subject.env, FULL_SUITE_REMOTE_WORKERS: target } } };
	} catch (error) {
		return { refused: capacityRefusal(selected, `remote selected capacity unqualified: ${previewText(error instanceof Error ? error.message : String(error), 300)}; no payload or local fallback`) };
	}
}

async function remoteLocalFiles(subject: SelectedRemoteSubject): Promise<string[]> {
	const output = checkedOutput(await subject.tool("full-suite-verdict-store", [
		"local-required", "--suite-root", subject.exported,
	]), "platform-local classification");
	const local = new Set(output.split("\n"));
	return subject.selected.filter((file) => local.has(file));
}

async function runRemoteSelection(subject: SelectedRemoteSubject, local: string[], preAdmitted?: SelectedCapacityAdmission): Promise<RetestInternal> {
	const { repo, candidate, tree, exported, selected, timingDir, tool, remaining } = subject;
	const localSet = new Set(local);
	const remote = selected.filter((file) => !localSet.has(file));
	if (timingDir === null) return retestUnrun(selected, "remote selected re-test has no suite store; full gate required");
	// The native plan protocol tokenizes paths on whitespace. Never ship a smaller set to fit that wire format.
	if (selected.some((file) => /\s/.test(file))) return retestUnrun(selected, "remote selection contains an unsupported path; full gate required");
	let admission: { admitted: SelectedCapacityAdmission } | { refused: RetestInternal };
	if (preAdmitted !== undefined) admission = { admitted: preAdmitted };
	else admission = await selectedCapacityAdmission(subject);
	if ("refused" in admission) return admission.refused;
	const { approved, env } = admission.admitted;
	const checks = checkedOutput(await tool("suite-metrics", ["identity", "--root", exported, "--scope", "full"], 120, env), "candidate check identity");
	if (!/^[0-9a-f]{64}$/.test(checks)) throw new Error("candidate check fingerprint is missing");
	const dir = join(dirname(exported), "selected-remote");
	mkdirSync(dir);
	const filesPath = join(dir, "files");
	const localPath = join(dir, "local-required");
	writeFileSync(filesPath, `${selected.join("\n")}\n`);
	writeFileSync(localPath, local.length ? `${local.join("\n")}\n` : "");
	checkedOutput(await tool("full-suite-remote", ["plan", "--repo", repo, "--commit", candidate,
		"--tree", tree, "--role", "main", "--checks", checks, "--files", filesPath, "--local-required", localPath,
		"--cache-dir", dirname(timingDir), "--out", dir, "--selection"], 120, env), "remote selected plan");
	const plan = record(await retestJson(join(dir, "plan.json")));
	const admittedWorkers = record(plan?.admitted_workers);
	const planShards = Array.isArray(plan?.shards) ? plan.shards : null;
	if (admittedWorkers === null || Object.keys(admittedWorkers).length === 0 || planShards === null || planShards.length === 0)
		return capacityRefusal(selected, "remote plan has no admitted worker scope; no payload or local fallback");
	const destinations = [
		...Object.keys(admittedWorkers),
		...planShards.flatMap((shard: unknown) => {
			const worker = record(shard)?.worker;
			return typeof worker === "string" ? [worker] : [];
		}),
	];
	if (destinations.some((destination) => !approved.has(destination)))
		return capacityRefusal(selected, `remote plan names a destination outside the approved capacity scope (${previewText(destinations.join(", "), 200)}); no payload or local fallback`);
	if (plan?.tree !== tree || plan.commit !== candidate || plan.role !== "main" || plan.checks !== checks || plan.repo !== repo ||
		!Array.isArray(plan.local_required) || !testedSameFiles(local, plan.local_required) ||
		!Array.isArray(plan.shards) || !testedSameFiles(remote, plan.shards.flatMap((shard: unknown) => {
			const files = record(shard)?.files;
			return Array.isArray(files) ? files : [null];
		}))) throw new Error("remote plan does not bind the exact selected subject and platform partition");
	// The native coordinator packages only the immutable commit (no worktree overlay) and validates each
	// shard's commit, tree, check closure, runtime/environment, evidence and files before emitting these rows.
	// Leave a second for the wrapper to reap the coordinator after its own deadline.
	const budget = Math.floor(remaining()) - 1;
	if (budget <= 0) throw new Error("remote selected deadline exhausted before execution");
	checkedOutput(await tool("full-suite-remote", ["run", "--out", dir, "--deadline", String(budget)], budget + 1, env), "remote selected run");
	const shards = await retestJson(join(dir, "shards.json"));
	const rows = await retestJson(join(dir, "rows.json"));
	if (!Array.isArray(shards) || !Array.isArray(rows) || rows.length !== remote.length)
		throw new Error("remote selected results are incomplete");
	const workers = new Map<string, string>();
	const runtimes = new Set<string>();
	let redShard = false;
	for (const shard of shards) {
		const value = record(shard);
		if (!value || typeof value.worker !== "string" || value.worker === "" || !approved.has(value.worker) ||
			typeof value.runtime !== "string" || value.runtime === "" ||
			(value.verdict !== "PASS" && value.verdict !== "FAIL") ||
			!Array.isArray(value.files) || value.files.length === 0)
			return capacityRefusal(selected, "remote shard result escaped the approved capacity scope or is incomplete; no local fallback");
		redShard ||= value.verdict === "FAIL";
		runtimes.add(value.runtime);
		for (const file of value.files) {
			if (typeof file !== "string" || workers.has(file)) throw new Error("remote shard files overlap or are malformed");
			workers.set(file, value.worker);
		}
	}
	const expected = new Set(remote);
	if (workers.size !== expected.size) throw new Error("remote shards do not account for the selected files");
	const red: string[] = [];
	let rc = 0;
	let empty = false;
	for (const entry of rows) {
		const row = record(entry);
		const path = row?.path;
		if (!row || typeof path !== "string" || !expected.delete(path) || !workers.has(path) ||
			row.worker !== workers.get(path) || !approved.has(row.worker as string) ||
			row.origin !== "remote" || row.runner !== runnerFor(path) ||
			row.complete !== true || row.timed_out !== false || row.killed !== false || record(row.closure)?.tree !== tree ||
			typeof row.rc !== "number" || !Number.isInteger(row.rc) || row.rc < 0)
			throw new Error("remote result is incomplete or does not bind the successor tree, selected file and runner");
		if (row.rc > 0) {
			rc ||= row.rc;
			red.push(`${path} (rc ${String(row.rc)})`);
		} else if (row.runner === "bun") {
			if (row.test_failures !== 0) throw new Error("remote Bun result contradicts its green exit code");
			if (typeof row.test_count !== "number" || !Number.isInteger(row.test_count) || row.test_count <= 0) empty = true;
		}
	}
	if (expected.size !== 0) throw new Error("remote selected results omitted files");
	if (red.length > 0) return { status: "FAIL", selected, ran: rows.length, failed: red.length, rc, detail: `red remote re-test: ${previewText(red.join("; "), 400)}` };
	if (redShard) throw new Error("remote shard verdict contradicts its file results");
	if (empty) return retestUnrun(selected, "remote selected result contains an empty or skipped test file; full gate required");
	return { status: "PASS", selected, ran: rows.length, failed: 0, rc: 0,
		detail: `remote tree ${tree}; checks ${checks}; runtime ${previewText([...runtimes].sort().join(", "), 300)}` };
}

async function runLocalSelection(repo: string, tree: string, selected: string[], remaining: () => number, execute: typeof kitlibRun): Promise<RetestRecord> {
	const manifest = join(tree, "MANIFEST.tsv");
	const producer = "scripts/build-manifest.sh";
	if (!existsSync(manifest) && lstatSync(join(tree, "scripts"), { throwIfNoEntry: false })?.isDirectory()
		&& lstatSync(join(tree, producer), { throwIfNoEntry: false })?.isFile()) {
		const budget = remaining();
		const unrun = (why: string, rc: number | null = null): RetestRecord =>
			retestUnrun(selected, `local re-test preparation: ${producer} --stdout: ${why}`, 0, rc);
		if (budget <= 0) return unrun("re-test budget exhausted");
		try {
			// Match the fresh gate's source-export mode without letting Git discover the enclosing checkout.
			const root = dirname(tree);
			const result = await execute(["sh", producer, "--stdout"], {
				cwd: tree, env: { ...gitEnvironment(), GIT_CEILING_DIRECTORIES: root, TMPDIR: root },
				deadline_s: budget, max_output_bytes: 1024 * 1024,
			});
			if (interrupted(result)) return unrun("producer did not complete", result.rc);
			if (result.truncated || result.total_truncated) return unrun("producer output truncated", result.rc);
			if (result.rc !== 0) {
				const detail = previewText(decode.decode(result.stderr).trim(), 300);
				return unrun(`producer exited ${String(result.rc)}${detail ? `: ${detail}` : ""}`, result.rc);
			}
			if (!decode.decode(result.stdout).trim()) return unrun("producer output empty", result.rc);
			writeFileSync(manifest, result.stdout, { flag: "wx" });
		} catch (error) {
			return unrun(previewText(error instanceof Error ? error.message : String(error), 300));
		}
	}
	const scratchDir = join(tree, "var", "agent-tmp");
	mkdirSync(scratchDir, { recursive: true });
	if (!existsSync(join(tree, ".git"))) gitSync(tree, ["init", "-q"]);
	const env = { ...gitEnvironment(), FRESH_GATE_REPO: repo, TMPDIR: scratchDir };
	let ran = 0;
	for (const file of selected) {
		const budget = remaining();
		if (budget <= 0) return retestUnrun(selected, `re-test budget ${String(RETEST_DEADLINE_S)}s exhausted`, ran);
		const local = `./${file}`;
		const runner = runnerFor(file);
		const argv = runner === "bun" ? [RETEST_BUN_COMMAND, RETEST_TEST_COMMAND, `--timeout=${RETEST_BUN_TIMEOUT_MS}`, "--path-ignore-patterns", "var/agent-tmp/**", local]
			: [runner, local];
		const result = await execute(argv, { cwd: tree, env, deadline_s: budget, max_output_bytes: 4 * 1024 * 1024 });
		if (interrupted(result)) return retestUnrun(selected, `local re-test did not complete: ${file}`, ran, result.rc);
		const output = `${decode.decode(result.stdout)}\n${decode.decode(result.stderr)}`;
		if (result.rc !== 0) {
			const names = [...output.matchAll(/\((?:fail|FAIL)\)\s+([^\n]+)/g)].map((match) => match[1]?.trim() ?? "").filter((name) => name !== "");
			const errors = [...output.matchAll(/^error:\s*(.+)$/gm)].map((match) => match[1]?.trim() ?? "").filter((line) => line !== "");
			const why = names.length > 0 ? names.slice(0, 3).join(", ") : errors.length > 0 ? errors.slice(0, 2).join("; ") : `rc ${String(result.rc)}`;
			return { status: "FAIL", selected, ran: ran + 1, failed: 1, rc: result.rc, detail: `red re-test: ${previewText(`${file}: ${why}`, 400)}` };
		}
		if (runner === "bun" && !/^Ran [1-9][0-9]* tests? across /m.test(output))
			return retestUnrun(selected, `local re-test ran no tests: ${file}`, ran);
		ran += 1;
	}
	return { status: "PASS", selected, ran, failed: 0, rc: 0, detail: `${String(ran)} selected file(s) green` };
}

/** A selected re-test only carries the prior gate when every selected file ran on the exact successor. */
async function retestSelectedCandidate(repo: string, base: string, candidate: string, execute: typeof kitlibRun): Promise<RetestRecord> {
	const deadlineAt = performance.now() + RETEST_DEADLINE_S * 1000;
	const remaining = (): number => (deadlineAt - performance.now()) / 1000;
	const resolved = gitSync(repo, ["rev-parse", `${base}^{commit}`, `${candidate}^{commit}`, `${candidate}^{tree}`]);
	const [baseCommit, candidateCommit, tree] = resolved.out.trim().split("\n");
	if (resolved.code !== 0 || resolved.interrupted || !baseCommit || !candidateCommit || !tree)
		return retestUnrun([], "base or candidate tree is unreadable; full gate required");
	base = baseCommit;
	candidate = candidateCommit;
	const changedRun = gitSync(repo, ["diff", "--no-renames", "--name-only", base, candidate]);
	if (changedRun.code !== 0 || changedRun.interrupted)
		return { status: "UNRUN", selected: [], ran: 0, failed: 0, rc: null, detail: `changed paths unreadable: ${previewText(changedRun.err.trim() || `git exited ${String(changedRun.code)}`, 300)}` };
	const changed = changedRun.out.split("\n").map((line) => line.trim()).filter((line) => line !== "");
	if (changed.length === 0) return { status: "UNRUN", selected: [], ran: 0, failed: 0, rc: null, detail: "no changed paths; full gate required" };
	const selectorPaths = ["scripts/affected-tests.ts", "src/affected-tests.ts"];
	const selectorInBase = selectorPaths.some((path) => gitSync(repo, ["cat-file", "-e", `${base}:${path}`]).code === 0);
	const selectorInCandidate = selectorPaths.some((path) => gitSync(repo, ["cat-file", "-e", `${candidate}:${path}`]).code === 0);
	if (!selectorInBase && !selectorInCandidate) return { status: "UNRUN", selected: [], ran: 0, failed: 0, rc: null, detail: "no affected-tests selector in either tree; full gate required" };
	const baseTree = await exportRetestTree(repo, base, remaining);
	if (baseTree === null) return retestUnrun([], `base ${base.slice(0, 12)} could not be exported for the re-test`);
	const candidateTree = await exportRetestTree(repo, candidate, remaining);
	if (candidateTree === null) {
		baseTree.cleanup();
		return retestUnrun([], `candidate ${candidate.slice(0, 12)} could not be exported for the re-test`);
	}
	let localTree: RetestTree | null = null;
	let selected: string[] = [];
	try {
		const baseSelector = [join(baseTree.cwd, "scripts", "affected-tests.ts"), join(baseTree.cwd, "src", "affected-tests.ts")].find((path) => existsSync(path)) ?? null;
		const candidateSelector = [join(candidateTree.cwd, "scripts", "affected-tests.ts"), join(candidateTree.cwd, "src", "affected-tests.ts")].find((path) => existsSync(path)) ?? null;
		const selector = baseSelector ?? candidateSelector;
		if (selector === null) return { status: "UNRUN", selected: [], ran: 0, failed: 0, rc: null, detail: "no affected-tests selector in the tree; full gate required" };
		const selectorRun = await kitlibRun(["bun", "run", "--no-env-file", "--config=/dev/null", selector,
			"--root", candidateTree.cwd, ...changed.flatMap((path) => ["--changed-file", path])], {
			cwd: baseTree.cwd, env: { ...gitEnvironment(), FRESH_GATE_REPO: repo }, deadline_s: Math.min(120, remaining()), max_output_bytes: 1024 * 1024,
		});
		if (selectorRun.rc !== 0 || selectorRun.timed_out || selectorRun.killed || selectorRun.truncated || selectorRun.total_truncated)
			return { status: "UNRUN", selected: [], ran: 0, failed: 0, rc: selectorRun.rc, detail: `affected-tests selector failed (rc ${String(selectorRun.rc)}): ${previewText(new TextDecoder().decode(selectorRun.stderr).trim(), 300)}` };
		const affected = new TextDecoder().decode(selectorRun.stdout).split("\n").map((line) => line.trim()).filter((file) => file !== "" && existsSync(join(candidateTree.cwd, file)));
		// A reviewed patch that changes its own tests proves those exact files on the successor first; the full
		// affected selection can reach every CLI test through a shared module and is what the gate's focused tier
		// already budgets, not what a bounded re-test should run. Code-only patches keep the affected selection.
		const changedTests = changed.filter((file) => /\.test\.(?:ts|tsx|js|sh|py)$/.test(file) && existsSync(join(candidateTree.cwd, file)));
		selected = [...new Set(changedTests.length > 0 ? changedTests : affected)].sort();
		if (selected.length === 0) return retestUnrun([], "no affected tests selected; full gate required");
		const scripts = join(candidateTree.cwd, "scripts");
		const toolEnv = { ...gitEnvironment(), PYTHONPATH: scripts, TMPDIR: dirname(candidateTree.cwd), FULL_SUITE_REMOTE: "1" };
		const tool: RetestTool = (name, args, budget = 120, overrideEnv) => execute(["python3", "-B", "-m", name, ...args], {
			cwd: scripts, env: overrideEnv ?? toolEnv, deadline_s: Math.min(budget, remaining()), max_output_bytes: 1024 * 1024,
		});
		const timingDir = await timingDirectory(candidateTree.cwd, repo, tool);
		// RETESTREMOTE1: the workers run the selection first, so a loaded Studio never times out a re-test. The
		// Studio runs only platform-local files, or the whole selection when the remote run is UNRUN and fits.
		const fitsLocal = await estimatedLocalMs(candidateTree.cwd, timingDir, selected) < remaining() * 1000;
		const localFallback = (unrun: RetestRecord) => fitsLocal && remaining() > 0 ? runLocalSelection(repo, candidateTree.cwd, selected, remaining, execute) : unrun;
		const subject: SelectedRemoteSubject = { repo, candidate, tree, exported: candidateTree.cwd, selected, timingDir, tool, remaining, execute, env: toolEnv, scripts };
		let local: string[];
		try {
			local = await remoteLocalFiles(subject);
		} catch (error) {
			return await localFallback(retestUnrun(selected, `remote selected re-test unqualified: ${previewText(error instanceof Error ? error.message : String(error), 300)}`));
		}
		if (local.length === selected.length) return await localFallback(retestUnrun(selected, "over-budget selection is entirely platform-local; full gate required"));
		const admissionResult = await selectedCapacityAdmission(subject);
		if ("refused" in admissionResult) return admissionResult.refused;
		const admission = admissionResult.admitted;
		// Platform-local tests may write in their export. Never let them race the packaging
		// of the coordinator's judge closure; isolate them only for a mixed selection.
		if (local.length) {
			localTree = await exportRetestTree(repo, candidate, remaining);
			if (localTree === null) return retestUnrun(selected, "could not export the platform-local tests; full gate required");
		}
		const [remoteResult, localResult] = await Promise.all([
			runRemoteSelection(subject, local, admission).catch((error: unknown) =>
				retestUnrun(selected, `remote selected re-test unqualified: ${previewText(String(error), 300)}`)),
			localTree === null ? null : runLocalSelection(repo, localTree.cwd, local, remaining, execute).catch((error: unknown) =>
				retestUnrun(local, `platform-local re-test unqualified: ${previewText(String(error), 300)}`)),
		]);
		if (isCapacityRefusal(remoteResult)) return remoteResult;
		const ran = remoteResult.ran + (localResult?.ran ?? 0);
		const failure = remoteResult.status === "FAIL" ? remoteResult : localResult?.status === "FAIL" ? localResult : null;
		if (failure !== null) return { ...failure, selected, ran, failed: remoteResult.failed + (localResult?.failed ?? 0) };
		if (remoteResult.status === "UNRUN") return await localFallback({ ...remoteResult, ran });
		if (localResult?.status === "UNRUN") return { ...localResult, selected, ran };
		const selectorCommit = selector === baseSelector ? base : candidate;
		return { ...remoteResult, ran: selected.length,
			detail: `${selected.length} selected file(s) green (${String(remoteResult.ran)} remote, ${String(local.length)} platform-local); base ${base}; selector ${selectorCommit}; ${remoteResult.detail}` };
	} catch (error) {
		return retestUnrun(selected, `re-test failed to run: ${previewText(error instanceof Error ? error.message : String(error), 300)}`);
	} finally {
		baseTree.cleanup();
		candidateTree.cleanup();
		localTree?.cleanup();
	}
}

/** The reviewed patch a re-parent must carry unchanged: the reviewed commit and its parent. */
export type ReviewedPatch = { parent: string; commit: string };

/** Raw `git diff-tree` entries for one side of a re-parent comparison, or null when unreadable. */
function reparentRawEntries(repo: string, from: string, to: string): RawDiffEntry[] | null {
	const raw = gitSync(repo, ["diff-tree", "-r", "--raw", "-z", "--no-renames", "--no-abbrev", "--no-commit-id", from, to]);
	if (raw.code !== 0 || raw.interrupted) return null;
	return parseRawDiff(raw.out);
}

/** Binary paths of the reviewed pair (the numstat leg of the drift comparison), or null when unreadable. */
function reviewedBinaryPaths(repo: string, from: string, to: string): string[] | null {
	const numstat = gitSync(repo, ["diff-tree", "-r", "--numstat", "-z", "--no-renames", "--no-commit-id", from, to]);
	if (numstat.code !== 0 || numstat.interrupted) return null;
	return parseNumstatBinary(numstat.out);
}

/**
 * RELEASEONGREEN1 (ompkit-x9msas.115): after an unchanged re-parent, land runs only the fast
 * checks and leaves the test result to the push CI run. The successor carries no local test
 * tier here: no `bun test` child and no remote selection ever start. Content identity is proven
 * upstream — git range-diff IDENTICAL plus a null `patchIdentityDrift` in `rebaseReviewedCandidate`
 * (src/land.ts), byte-equal transplant in `prepareReviewedChain` — so this step binds that proof
 * to the exact SHAs the caller presents: both pairs must be well-formed single commits, and the
 * same drift comparison run over the presented pairs must agree. Anything else FAILs so land
 * refuses publication. Nothing here carries a gate (ran stays 0), so the successor still faces
 * the full fast-only gate before publication.
 */
async function retestFastOnlyCandidate(repo: string, base: string, candidate: string, reviewed: ReviewedPatch): Promise<RetestRecord> {
	if (reviewed === undefined || reviewed === null)
		return { status: "FAIL", selected: [], ran: 0, failed: 1, rc: 1, detail: "re-parent verification is missing the reviewed patch binding; nothing was proven" };
	const resolved = gitSync(repo, ["rev-parse", `${base}^{commit}`, `${candidate}^{commit}`, `${reviewed.parent}^{commit}`, `${reviewed.commit}^{commit}`]);
	const [baseCommit, candidateCommit, reviewedParent, reviewedCommit] = resolved.out.trim().split("\n");
	if (resolved.code !== 0 || resolved.interrupted || !baseCommit || !candidateCommit || !reviewedParent || !reviewedCommit)
		return retestUnrun([], "base, candidate, or reviewed SHAs are unreadable; full gate required");
	const soleParent = (child: string, parent: string, label: string): string | null => {
		const parents = gitSync(repo, ["show", "-s", "--format=%P", child]);
		if (parents.code !== 0 || parents.interrupted) return `${label} ${child.slice(0, 12)} has no readable parent`;
		if (parents.out.trim() !== parent) return `${label} ${child.slice(0, 12)} is not a single commit on ${parent.slice(0, 12)}`;
		return null;
	};
	for (const [child, parent, label] of [[candidateCommit, baseCommit, "successor"], [reviewedCommit, reviewedParent, "reviewed"]] as const) {
		const bad = soleParent(child, parent, label);
		if (bad !== null)
			return { status: "FAIL", selected: [], ran: 0, failed: 1, rc: 1, detail: `re-parent binding is not a clean single-commit re-parent: ${bad}` };
		const count = gitSync(repo, ["rev-list", "--count", `${parent}..${child}`]);
		if (count.code !== 0 || count.interrupted || count.out.trim() !== "1")
			return { status: "FAIL", selected: [], ran: 0, failed: 1, rc: 1, detail: `re-parent binding is not a clean single-commit re-parent: ${label} ${child.slice(0, 12)} is not one commit ahead of ${parent.slice(0, 12)}` };
	}
	const range = gitSync(repo, ["range-diff", "--no-color", "--no-notes", `${reviewedParent}..${reviewedCommit}`, `${baseCommit}..${candidateCommit}`]);
	const pairs = range.code === 0 && !range.interrupted ? range.out.split("\n").filter((line) => /^\d+:\s/.test(line)) : [];
	if (pairs.length !== 1 || !/^\d+:\s+[0-9a-f]{4,64}\s=\s\d+:\s+[0-9a-f]{4,64}\s/.test(pairs[0] ?? ""))
		return { status: "FAIL", selected: [], ran: 0, failed: 1, rc: 1, detail: `the re-parented commit does not carry the reviewed patch: git range-diff reports ${previewText(range.out.trim() || "no range-diff output", 300)}` };
	const changedRun = gitSync(repo, ["diff", "--no-renames", "--name-only", baseCommit, candidateCommit]);
	const changed = changedRun.code !== 0 || changedRun.interrupted ? [] :
		changedRun.out.split("\n").map((line) => line.trim()).filter((line) => line !== "");
	const reviewedEntries = reparentRawEntries(repo, reviewedParent, reviewedCommit);
	const publishedEntries = reparentRawEntries(repo, baseCommit, candidateCommit);
	const binaryPaths = reviewedBinaryPaths(repo, reviewedParent, reviewedCommit);
	if (reviewedEntries === null || publishedEntries === null || binaryPaths === null)
		return { status: "FAIL", selected: changed, ran: 0, failed: 1, rc: 1, detail: "re-parent verification could not read the reviewed or successor patch; nothing was proven" };
	const drift = patchIdentityDrift(reviewedEntries, publishedEntries, binaryPaths);
	if (drift !== null)
		return { status: "FAIL", selected: changed, ran: 0, failed: 1, rc: 1, detail: `the re-parented commit does not carry the reviewed patch: ${drift}` };
	return { status: "PASS", selected: changed, ran: 0, failed: 0, rc: 0,
		detail: `fast-only: reviewed ${reviewedCommit.slice(0, 12)} carried unchanged as ${candidateCommit.slice(0, 12)} onto ${baseCommit.slice(0, 12)}; no local test tier ran` };
}

/** A selected re-test runs on the successor; a reviewed patch binding runs the fast-only proof. */
export function retestReparentedCandidate(repo: string, base: string, candidate: string, reviewed: ReviewedPatch): Promise<RetestRecord>;
export function retestReparentedCandidate(repo: string, base: string, candidate: string, execute?: typeof kitlibRun): Promise<RetestRecord>;
export function retestReparentedCandidate(repo: string, base: string, candidate: string, mode?: ReviewedPatch | typeof kitlibRun): Promise<RetestRecord> {
	if (typeof mode === "function") return retestSelectedCandidate(repo, base, candidate, mode);
	return retestFastOnlyCandidate(repo, base, candidate, mode as ReviewedPatch);
}

/** Verify a re-parented successor against the reviewed commit and its sole parent.
 * The reviewed sha is required outright: deriving it from the successor would compare the successor with itself. */
export async function retestSingleReparent(repo: string, base: string, successor: string, reviewed: string): Promise<RetestRecord> {
	const parent = gitSync(repo, ["show", "-s", "--format=%P", reviewed]);
	return retestReparentedCandidate(repo, base, successor, { parent: parent.code === 0 && !parent.interrupted ? parent.out.trim() : "", commit: reviewed });
}


/** Evidence that a land result is a clean re-parent of the approved candidate on a moved tip. */
export type CleanReparentProof = { base: string };

/**
 * LANDREPARENT1: accept a merge queue's re-parented publication only when land's own result proves
 * the successor carries the approved candidate's patch unchanged: overall PUSHED, a single-commit
 * range-diff IDENTICAL, the approved candidate as root_candidate, the published SHA as candidate,
 * the reviewed diff digest bound to the approval, and a verbatim patch-id/receipt that agree when present.
 * Every other differing or unproven SHA stays BLOCKED:pr-land-unverified.
 */
export function cleanMergeQueueReparent(envelope: unknown, approved: string, landed: string, approvedDiff: string): CleanReparentProof | null {
	if (typeof envelope !== "object" || envelope === null) return null;
	if (!("ok" in envelope) || envelope.ok !== true || !("meta" in envelope) || !("data" in envelope)) return null;
	const meta = envelope.meta;
	if (typeof meta !== "object" || meta === null || !("verification" in meta) || meta.verification !== "PERFORMED") return null;
	const data = envelope.data;
	if (typeof data !== "object" || data === null || Array.isArray(data)) return null;
	if (!("overall" in data) || data.overall !== "PUSHED") return null;
	if (!("exact_parent_rebase" in data)) return null;
	const rebase = data.exact_parent_rebase;
	if (typeof rebase !== "object" || rebase === null || Array.isArray(rebase)) return null;
	const fullOid = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{40,64}$/i.test(value);
	if (!("range_diff" in rebase) || rebase.range_diff !== "IDENTICAL") return null;
	if (!("root_candidate" in rebase) || !fullOid(rebase.root_candidate) || rebase.root_candidate.toLowerCase() !== approved.toLowerCase()) return null;
	if (!("candidate" in rebase) || !fullOid(rebase.candidate) || rebase.candidate.toLowerCase() !== landed.toLowerCase()) return null;
	if (!("base" in rebase) || !fullOid(rebase.base)) return null;
	if (!("commits" in rebase) || rebase.commits !== 1) return null;
	const sha256 = (value: unknown): value is string => typeof value === "string" && /^[0-9a-f]{64}$/i.test(value);
	if (approvedDiff === "") return null;
	const approvedDigest = approvedDiff.toLowerCase();
	let reviewedDigestBound = false;
	if ("reviewed_diff_sha256" in rebase) {
		if (!sha256(rebase.reviewed_diff_sha256)) return null;
		if (rebase.reviewed_diff_sha256.toLowerCase() !== approvedDigest) return null;
		reviewedDigestBound = true;
	}
	const patchIds: string[] = [];
	for (const key of ["patch_id", "reviewed_patch_id", "published_patch_id"] as const) {
		if (!(key in rebase)) continue;
		const value = rebase[key];
		if (!fullOid(value)) return null;
		patchIds.push(value.toLowerCase());
	}
	if (patchIds.length > 0 && patchIds.some((value) => value !== patchIds[0])) return null;
	if ("published_diff_sha256" in rebase) {
		if (!sha256(rebase.published_diff_sha256)) return null;
		if (patchIds.length === 0 && rebase.published_diff_sha256.toLowerCase() !== approvedDigest) return null;
	} else if (patchIds.length === 0) return null;
	if ("exact_parent_receipt" in data) {
		const receipt = data.exact_parent_receipt;
		if (typeof receipt !== "object" || receipt === null || Array.isArray(receipt)) return null;
		if (!("old_sha" in receipt) || !fullOid(receipt.old_sha) || receipt.old_sha.toLowerCase() !== approved.toLowerCase()) return null;
		if (!("new_sha" in receipt) || !fullOid(receipt.new_sha) || receipt.new_sha.toLowerCase() !== landed.toLowerCase()) return null;
		if (!("patch_id" in receipt) || !fullOid(receipt.patch_id)) return null;
		if (patchIds.length > 0 && receipt.patch_id.toLowerCase() !== patchIds[0]) return null;
		for (const key of ["reviewed_patch_id", "published_patch_id"] as const) {
			if (!(key in receipt)) continue;
			if (!fullOid(receipt[key]) || receipt[key].toLowerCase() !== receipt.patch_id.toLowerCase()) return null;
		}
		if ("reviewed_diff_sha256" in receipt) {
			if (!sha256(receipt.reviewed_diff_sha256) || receipt.reviewed_diff_sha256.toLowerCase() !== approvedDigest) return null;
			reviewedDigestBound = true;
		}
		if ("published_diff_sha256" in receipt && !sha256(receipt.published_diff_sha256)) return null;
		let gateReused: boolean | null = null;
		let gateRanOnSuccessor = false;
		if ("gate" in receipt) {
			const gate = receipt.gate;
			if (typeof gate === "object" && gate !== null && !Array.isArray(gate)) {
				if ("reused" in gate && typeof gate.reused === "boolean") gateReused = gate.reused;
				if ("ran_on_successor" in gate && gate.ran_on_successor === true) gateRanOnSuccessor = true;
			}
			const gateVerdict = typeof gate === "string"
				? gate
				: typeof gate === "object" && gate !== null && !Array.isArray(gate) && "verdict" in gate && typeof gate.verdict === "string"
					? gate.verdict
					: null;
			if (gateVerdict !== null && gateVerdict !== "PASS") return null;
		}
		if ("gate_verdict" in receipt && receipt.gate_verdict !== "PASS") return null;
		const fullGateRan = gateReused === false && gateRanOnSuccessor;
		if ("retest" in receipt && receipt.retest !== null) {
			if (typeof receipt.retest !== "object" || Array.isArray(receipt.retest) || !("status" in receipt.retest) || typeof receipt.retest.status !== "string") return null;
			// A full gate proves the successor, but it never retroactively makes a red selected-test re-test acceptable.
			if (receipt.retest.status !== "PASS" && !(fullGateRan && receipt.retest.status === "UNRUN")) return null;
		}
		if ("retest_status" in receipt && receipt.retest_status !== "PASS" && !(fullGateRan && receipt.retest_status === "UNRUN")) return null;
	}
	if (!reviewedDigestBound) return null;
	return { base: rebase.base };
}

/** The audit summary of a re-parent receipt, narrowed before it reaches the break-glass bead comment. */
export function reparentReceiptSummary(data: Record<string, unknown>): { old_sha: string; new_sha: string; patch_id: string; retest_status: string } | null {
	const value = data.exact_parent_receipt;
	if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
	if (!("old_sha" in value) || typeof value.old_sha !== "string" || !("new_sha" in value) || typeof value.new_sha !== "string") return null;
	const patchId = "patch_id" in value && typeof value.patch_id === "string" ? value.patch_id : "unreadable";
	let retestStatus = "UNRUN";
	if ("retest" in value && typeof value.retest === "object" && value.retest !== null && !Array.isArray(value.retest) && "status" in value.retest && typeof value.retest.status === "string") retestStatus = value.retest.status;
	return { old_sha: value.old_sha, new_sha: value.new_sha, patch_id: patchId, retest_status: retestStatus };
}
