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
const decode = new TextDecoder();
type RetestRunner = "bun" | "sh" | "python3";

function runnerFor(file: string): RetestRunner {
	if (file.endsWith(".test.sh") || (file.endsWith(".sh") && file.includes(".test."))) return "sh";
	return file.endsWith(".py") ? "python3" : "bun";
}

function retestUnrun(selected: string[], detail: string, ran = 0, rc: number | null = null): RetestRecord {
	return { status: "UNRUN", selected, ran, failed: 0, rc, detail };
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

type RetestTool = (module: string, args: readonly string[], budget?: number) => Promise<RunResult>;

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
};

async function remoteLocalFiles(subject: SelectedRemoteSubject): Promise<string[]> {
	const output = checkedOutput(await subject.tool("full-suite-verdict-store", [
		"local-required", "--suite-root", subject.exported,
	]), "platform-local classification");
	const local = new Set(output.split("\n"));
	return subject.selected.filter((file) => local.has(file));
}

async function runRemoteSelection(subject: SelectedRemoteSubject, local: string[]): Promise<RetestRecord> {
	const { repo, candidate, tree, exported, selected, timingDir, tool, remaining } = subject;
	const localSet = new Set(local);
	const remote = selected.filter((file) => !localSet.has(file));
	if (timingDir === null) return retestUnrun(selected, "remote selected re-test has no suite store; full gate required");
	// The native plan protocol tokenizes paths on whitespace. Never ship a smaller set to fit that wire format.
	if (selected.some((file) => /\s/.test(file))) return retestUnrun(selected, "remote selection contains an unsupported path; full gate required");
	const checks = checkedOutput(await tool("suite-metrics", ["identity", "--root", exported, "--scope", "full"]), "candidate check identity");
	if (!/^[0-9a-f]{64}$/.test(checks)) throw new Error("candidate check fingerprint is missing");
	const dir = join(dirname(exported), "selected-remote");
	mkdirSync(dir);
	const filesPath = join(dir, "files");
	const localPath = join(dir, "local-required");
	writeFileSync(filesPath, `${selected.join("\n")}\n`);
	writeFileSync(localPath, local.length ? `${local.join("\n")}\n` : "");
	checkedOutput(await tool("full-suite-remote", ["plan", "--repo", repo, "--commit", candidate,
		"--tree", tree, "--role", "main", "--checks", checks, "--files", filesPath, "--local-required", localPath,
		"--cache-dir", dirname(timingDir), "--out", dir, "--selection"]), "remote selected plan");
	const plan = record(await retestJson(join(dir, "plan.json")));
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
	checkedOutput(await tool("full-suite-remote", ["run", "--out", dir, "--deadline", String(budget)], budget + 1), "remote selected run");
	const shards = await retestJson(join(dir, "shards.json"));
	const rows = await retestJson(join(dir, "rows.json"));
	if (!Array.isArray(shards) || !Array.isArray(rows) || rows.length !== remote.length)
		throw new Error("remote selected results are incomplete");
	const workers = new Map<string, string>();
	const runtimes = new Set<string>();
	let redShard = false;
	for (const shard of shards) {
		const value = record(shard);
		if (!value || typeof value.worker !== "string" || value.worker === "" || typeof value.runtime !== "string" ||
			value.runtime === "" || (value.verdict !== "PASS" && value.verdict !== "FAIL") ||
			!Array.isArray(value.files) || value.files.length === 0) throw new Error("remote shard identity or verdict is incomplete");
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
			row.worker !== workers.get(path) || row.origin !== "remote" || row.runner !== runnerFor(path) ||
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
		const argv = runner === "bun" ? ["bun", "test", `--timeout=${RETEST_BUN_TIMEOUT_MS}`, "--path-ignore-patterns", "var/agent-tmp/**", local]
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
export async function retestReparentedCandidate(repo: string, base: string, candidate: string, execute = kitlibRun): Promise<RetestRecord> {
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
	const selectorInBase = gitSync(repo, ["cat-file", "-e", `${base}:scripts/affected-tests.ts`]).code === 0;
	const selectorInCandidate = gitSync(repo, ["cat-file", "-e", `${candidate}:scripts/affected-tests.ts`]).code === 0;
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
		const baseSelector = join(baseTree.cwd, "scripts", "affected-tests.ts");
		const candidateSelector = join(candidateTree.cwd, "scripts", "affected-tests.ts");
		const selector = existsSync(baseSelector) ? baseSelector : existsSync(candidateSelector) ? candidateSelector : null;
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
		const tool: RetestTool = (name, args, budget = 120) => execute(["python3", "-B", "-m", name, ...args], {
			cwd: scripts, env: toolEnv, deadline_s: Math.min(budget, remaining()), max_output_bytes: 1024 * 1024,
		});
		const timingDir = await timingDirectory(candidateTree.cwd, repo, tool);
		// RETESTREMOTE1: the workers run the selection first, so a loaded Studio never times out a re-test. The
		// Studio runs only platform-local files, or the whole selection when the remote run is UNRUN and fits.
		const fitsLocal = await estimatedLocalMs(candidateTree.cwd, timingDir, selected) < remaining() * 1000;
		const localFallback = (unrun: RetestRecord) => fitsLocal && remaining() > 0 ? runLocalSelection(repo, candidateTree.cwd, selected, remaining, execute) : unrun;
		const subject = { repo, candidate, tree, exported: candidateTree.cwd, selected, timingDir, tool, remaining };
		let local: string[];
		try {
			local = await remoteLocalFiles(subject);
		} catch (error) {
			return await localFallback(retestUnrun(selected, `remote selected re-test unqualified: ${previewText(error instanceof Error ? error.message : String(error), 300)}`));
		}
		if (local.length === selected.length) return await localFallback(retestUnrun(selected, "over-budget selection is entirely platform-local; full gate required"));
		// Platform-local tests may write in their export. Never let them race the packaging
		// of the coordinator's judge closure; isolate them only for a mixed selection.
		if (local.length) {
			localTree = await exportRetestTree(repo, candidate, remaining);
			if (localTree === null) return retestUnrun(selected, "could not export the platform-local tests; full gate required");
		}
		const [remoteResult, localResult] = await Promise.all([
			runRemoteSelection(subject, local).catch((error: unknown) =>
				retestUnrun(selected, `remote selected re-test unqualified: ${previewText(String(error), 300)}`)),
			localTree === null ? null : runLocalSelection(repo, localTree.cwd, local, remaining, execute).catch((error: unknown) =>
				retestUnrun(local, `platform-local re-test unqualified: ${previewText(String(error), 300)}`)),
		]);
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
