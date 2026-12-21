import { spawnSync } from "node:child_process";
import { basename } from "node:path";
import { probeIncarnation, type Probe } from "./kitlib/proc.ts";
import { run } from "./kitlib/run.ts";

export async function probeLandQueueOwner(
	{ pid, start, candidate }: { pid: number; start?: string; candidate: string }, deadline_s: number,
): Promise<Probe> {
	const legacy = start === undefined;
	let command: string[] = [];
	// Legacy holders have no start identity. Kitlib still corroborates an absent ps
	// row with ESRCH; only a live row needs the command checked below.
	const probe = await probeIncarnation({ pid, start: start ?? "pre-FIFO" }, { detectReuse: !legacy, ps: async () => {
		const result = await run(["ps", "-ww", "-o", "stat=", "-o", "lstart=", ...(legacy ? ["-o", "command="] : []), "-p", String(pid)], {
			deadline_s, max_output_bytes: 4096, env: { PATH: "/usr/bin:/bin", LC_ALL: "C" },
		});
		let stdout = new TextDecoder().decode(result.stdout);
		if (legacy && result.rc === 0 && !stdout.trim().includes("\n")) {
			const fields = stdout.trim().split(/\s+/);
			command = fields.splice(6); // STAT plus the five lstart fields are handled by kitlib.
			stdout = fields.join(" ");
		}
		return { rc: result.truncated ? null : result.rc, timed_out: result.timed_out, stdout };
	} });
	if (!legacy || probe.state !== "live") return probe;
	const [exe = "", verb, ...args] = command;
	const end = args.indexOf("--");
	if (end >= 0) args.length = end;
	const option = args.findLastIndex(arg => arg === "--exact-parent" || arg.startsWith("--exact-parent="));
	if (basename(exe) === "omp-kit" && verb === "land" && option >= 0 &&
		(args[option] === `--exact-parent=${candidate}` || (args[option] === "--exact-parent" && args[option + 1] === candidate))) return probe;
	return { state: "unknown", evidence: { ...probe.evidence, reason: "ps command is not omp-kit land for the recorded candidate" } };
}

export interface StaleDeletion {
	commit: string;
	file: string;
	missing_lines: string[];
}

export interface LandGit {
	run(args: string[], cwd: string): { code: number; out: string };
}

function defaultGit(): LandGit {
	return {
		run(args, cwd) {
			const run = spawnSync("git", args, { cwd, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
			return { code: run.status ?? 1, out: String(run.stdout ?? "") };
		},
	};
}

/** Lines added between base and tip per file, from a zero-context diff. */
export function addedLinesSince(git: LandGit, repo: string, base: string, tip: string, paths: string[]): Map<string, string[]> {
	const diff = git.run(["diff", "-U0", base, tip, "--", ...paths], repo);
	if (diff.code !== 0) throw new Error("land-guard: git diff failed: " + diff.out.slice(0, 200));
	const added = new Map<string, string[]>();
	let file = "";
	for (const line of diff.out.split("\n")) {
		if (line.startsWith("+++ b/")) {
			file = line.slice("+++ b/".length);
			if (!added.has(file)) added.set(file, []);
		} else if (line.startsWith("+") && !line.startsWith("+++") && file) {
			added.get(file)!.push(line.slice(1));
		}
	}
	return added;
}

function blobLines(git: LandGit, repo: string, tree: string, file: string): Set<string> | null {
	const shown = git.run(["show", tree + ":" + file], repo);
	if (shown.code !== 0) return null;
	return new Set(shown.out.split("\n"));
}

function attributeCommit(git: LandGit, repo: string, base: string, tip: string, file: string, line: string): string | null {
	const logged = git.run(["log", "--format=%H", "-S", line, base + ".." + tip, "--", file], repo);
	if (logged.code !== 0) return null;
	const first = logged.out.split("\n").map((row) => row.trim()).filter((row) => row.length > 0)[0];
	return first ?? null;
}

/**
 * Refuse a candidate tree built on a stale base: every line added after base
 * must still be present, or the finding names the commit that added it.
 */
export function findStaleDeletions(
	git: LandGit,
	repo: string,
	base: string,
	tip: string,
	candidateTree: string,
	paths: string[],
): StaleDeletion[] {
	const added = addedLinesSince(git, repo, base, tip, paths);
	const byCommit = new Map<string, StaleDeletion>();
	for (const [file, lines] of added) {
		const candidate = blobLines(git, repo, candidateTree, file);
		for (const line of lines) {
			if (line.length === 0) continue;
			if (candidate !== null && candidate.has(line)) continue;
			const commit = attributeCommit(git, repo, base, tip, file, line) ?? tip;
			const key = commit + "\0" + file;
			const row = byCommit.get(key) ?? { commit, file, missing_lines: [] };
			if (!row.missing_lines.includes(line)) row.missing_lines.push(line);
			byCommit.set(key, row);
		}
	}
	return [...byCommit.values()].sort((a, b) => (a.commit < b.commit ? -1 : a.commit > b.commit ? 1 : a.file < b.file ? -1 : 1));
}

export function checkCandidateTree(
	repo: string,
	base: string,
	tip: string,
	candidateTree: string,
	paths: string[],
	git: LandGit = defaultGit(),
): { ok: boolean; deletions: StaleDeletion[] } {
	const deletions = findStaleDeletions(git, repo, base, tip, candidateTree, paths);
	return { ok: deletions.length === 0, deletions };
}

if (import.meta.main) {
	const args = process.argv.slice(2);
	const flag = (name: string): string | null => {
		const index = args.indexOf(name);
		return index >= 0 && index + 1 < args.length ? args[index + 1]! : null;
	};
	const repo = flag("--repo");
	const base = flag("--base");
	const tip = flag("--tip");
	const tree = flag("--tree");
	const pathsIndex = args.indexOf("--paths");
	const paths = pathsIndex >= 0 ? args.slice(pathsIndex + 1) : null;
	if (!repo || !base || !tip || !tree || !paths || paths.length === 0) {
		process.stderr.write("land-guard: usage: land-guard.ts --repo DIR --base REV --tip REV --tree REV --paths FILE...\n");
		process.exit(2);
	}
	const verdict = checkCandidateTree(repo, base, tip, tree, paths);
	for (const row of verdict.deletions) {
		process.stderr.write(`land-guard: stale deletion from ${row.commit} in ${row.file}: ${row.missing_lines.join(" | ").slice(0, 300)}\n`);
	}
	process.exit(verdict.ok ? 0 : 1);
}
