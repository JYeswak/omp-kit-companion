/**
 * hooks-where: `omp-kit hooks where` (GATE1S, ompkit-gate1s-subsecond-hooks-y48ejk). Read-only: for one
 * repository, which file git starts for each hook kind, which directory its members come from, and which
 * members run. It follows the same resolution as the managed dispatcher that
 * scripts/install-commit-msg-bead.sh writes, and it never runs a hook.
 */
import { accessSync, constants, existsSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import type { CliResult, ParsedCommand } from "./cli.ts";
import type { Command, DataSchema } from "./commands.ts";
import { runSync } from "./kitlib/run.ts";

export const HOOK_KINDS = ["pre-commit", "commit-msg", "pre-push", "post-commit", "reference-transaction"] as const;
const DISPATCHER = "99-omp-kit-managed";
const SOURCE_UNRESOLVED = "HOOKCHECKOUT_SOURCE_HOOKS_UNRESOLVED";

/**
 * RUNS: at least one member runs. NOT_WIRED: git finds no executable entry. SILENT: the entry runs but no
 * member does, and the hook passes. REFUSES: the hook refuses because the source's members are missing.
 * RECURSES: the dispatcher would run itself without end.
 */
type KindStatus = "RUNS" | "NOT_WIRED" | "SILENT" | "REFUSES" | "RECURSES";
type Member = { name: string; path: string; role: "entry" | "dispatcher" | "member" };
type KindReport = {
	kind: string; status: KindStatus; reason: string; entry: string;
	member_dir: string | null; resolved_from: "hooks-dir" | "mirror" | "source" | null; members: Member[];
};
type Source = { path: string; from: "ovnfs.source" | "objects/info/alternates"; git_dir: string | null };
export type HooksWhere = {
	overall: "OK" | "FAIL"; repo: string; git_dir: string; hooks_dir: string; hooks_dir_owner: "this-repo" | "another-repo";
	mirror: { path: string; exists: boolean }; source: Source | null; kinds: KindReport[]; text: string;
};

function git(repo: string, args: readonly string[]): string | null {
	// A hook or a caller may export GIT_DIR and friends; the question is about `repo`, not about them.
	const env = Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] =>
		entry[1] !== undefined && !entry[0].startsWith("GIT_")));
	const result = runSync(["git", "-C", repo, ...args], { deadline_s: 10, env });
	return result.rc === 0 ? new TextDecoder().decode(result.stdout).trim() : null;
}

function executable(path: string): boolean {
	try {
		accessSync(path, constants.X_OK);
		return statSync(path).isFile();
	} catch {
		return false;
	}
}

const isDir = (path: string): boolean => statSync(path, { throwIfNoEntry: false })?.isDirectory() ?? false;
const real = (path: string): string => { try { return realpathSync(path); } catch { return path; } };

/** The members a runner starts, in its order: executable files named NN-*. */
function membersOf(dir: string): Member[] {
	if (!isDir(dir)) return [];
	return readdirSync(dir).filter(name => /^[0-9][0-9]-/.test(name) && executable(join(dir, name))).sort()
		.map(name => ({ name, path: join(dir, name), role: name === DISPATCHER ? "dispatcher" as const : "member" as const }));
}

function sourceOf(repo: string, gitDir: string): Source | null {
	const configured = git(repo, ["config", "--local", "--get", "ovnfs.source"]);
	if (configured !== null && isAbsolute(configured)) {
		return { path: configured, from: "ovnfs.source", git_dir: sourceGitDir(configured) };
	}
	const alternates = join(gitDir, "objects", "info", "alternates");
	const first = existsSync(alternates) ? readFileSync(alternates, "utf8").split("\n", 1)[0] ?? "" : "";
	if (!isAbsolute(first) || !first.endsWith("/.git/objects")) return null;
	const path = first.slice(0, -"/.git/objects".length);
	return { path, from: "objects/info/alternates", git_dir: sourceGitDir(path) };
}

/** Like the dispatcher, trust a source only when it is its own work-tree root. */
function sourceGitDir(source: string): string | null {
	const top = git(source, ["rev-parse", "--show-toplevel"]);
	return top !== null && top === real(source) ? git(source, ["rev-parse", "--absolute-git-dir"]) : null;
}

type Dispatch = Pick<KindReport, "status" | "reason" | "member_dir" | "resolved_from" | "members">;

function dispatch(kind: string, dispatcher: string, mirrorRoot: string, source: Source | null): Dispatch {
	const own = join(mirrorRoot, "hooks.d", kind);
	const fromSource = source?.git_dir
		? [join(source.git_dir, "omp-kit-hooks", "hooks.d", kind), join(source.git_dir, "hooks", "hooks.d", kind)] : [];
	const dir = isDir(own) ? own : fromSource.find(isDir) ?? null;
	if (dir === null) {
		if (source?.git_dir) {
			return { status: "REFUSES", reason: `${SOURCE_UNRESOLVED}: source ${source.path} has no hooks.d/${kind}`, member_dir: null, resolved_from: null, members: [] };
		}
		const why = source ? `source ${source.path} is not a git work-tree root` : "this repository has no omp-kit-hooks mirror and no source";
		return { status: "SILENT", reason: `${why}, so the dispatcher exits 0 and nothing is judged`, member_dir: null, resolved_from: null, members: [] };
	}
	const members = membersOf(dir);
	const found = { member_dir: dir, resolved_from: dir === own ? "mirror" as const : "source" as const, members };
	if (members.some(member => member.name === DISPATCHER)) {
		if (!readFileSync(dispatcher, "utf8").includes(`${DISPATCHER}) continue`)) {
			return { ...found, status: "RECURSES", reason: `${dispatcher} runs every member of ${dir}, including a dispatcher, without end` };
		}
		found.members = members.filter(member => member.name !== DISPATCHER);
		if (found.members.length === 0) return { ...found, status: "REFUSES", reason: `${SOURCE_UNRESOLVED}: ${dir} holds only a dispatcher` };
	}
	return found.members.length > 0
		? { ...found, status: "RUNS", reason: found.resolved_from === "source" ? `members come from the source ${source?.path}` : "members come from this repository's mirror" }
		: { ...found, status: "SILENT", reason: `${dir} has no executable member, so nothing is judged` };
}

function inspectKind(kind: string, hooksDir: string, mirrorRoot: string, source: Source | null): KindReport {
	const entry = join(hooksDir, kind);
	const chain = join(hooksDir, "hooks.d", kind);
	const base = { kind, entry };
	if (!executable(entry)) {
		return { ...base, status: "NOT_WIRED", reason: `git runs nothing: ${entry} is ${existsSync(entry) ? "not executable" : "missing"}`, member_dir: null, resolved_from: null, members: [] };
	}
	const body = readFileSync(entry, "utf8");
	const dispatcher = join(chain, DISPATCHER);
	const self: Member = { name: DISPATCHER, path: dispatcher, role: "dispatcher" };
	if (body.includes("# HOOKCHECKOUT1: ovnfs-checkout hook entry.")) {
		if (!executable(dispatcher)) {
			return { ...base, status: "REFUSES", reason: `${entry} starts ${dispatcher}, which is missing`, member_dir: null, resolved_from: null, members: [] };
		}
		const sent = dispatch(kind, dispatcher, mirrorRoot, source);
		return { ...base, ...sent, members: [self, ...sent.members] };
	}
	if (!body.includes("hooks.d")) {
		return { ...base, status: "RUNS", reason: "a single hook file, not a chain", member_dir: null, resolved_from: "hooks-dir", members: [{ name: kind, path: entry, role: "entry" }] };
	}
	const members = membersOf(chain);
	const own = { ...base, member_dir: chain, resolved_from: "hooks-dir" as const };
	if (!members.some(member => member.name === DISPATCHER)) {
		return members.length > 0 ? { ...own, status: "RUNS", reason: "members come from the hooks directory", members }
			: { ...own, status: "SILENT", reason: `${chain} has no executable member, so nothing is judged`, members };
	}
	const sent = dispatch(kind, dispatcher, mirrorRoot, source);
	const direct = members.some(member => member.role === "member");
	const status = sent.status === "SILENT" && direct ? "RUNS" : sent.status;
	return { ...own, status, reason: sent.reason, member_dir: sent.member_dir ?? chain, resolved_from: sent.resolved_from ?? "hooks-dir", members: [...members, ...sent.members] };
}

function render(report: Omit<HooksWhere, "text">): string {
	const lines = [
		`repo       ${report.repo}`,
		`hooks dir  ${report.hooks_dir}${report.hooks_dir_owner === "another-repo" ? "  (belongs to another repository)" : ""}`,
		`mirror     ${report.mirror.path}  ${report.mirror.exists ? "present" : "absent"}`,
		`source     ${report.source ? `${report.source.path}  (from ${report.source.from}${report.source.git_dir ? "" : ", not usable"})` : "none"}`,
	];
	for (const row of report.kinds) {
		lines.push("", `${row.kind}  ${row.status}  ${row.reason}`);
		if (row.member_dir) lines.push(`  from ${row.member_dir}`);
		for (const member of row.members) lines.push(`  ${member.name}${member.role === "member" ? "" : `  (${member.role})`}`);
	}
	return lines.join("\n");
}

/** Null when `path` is not inside a git repository. */
export function inspectHooks(path: string): HooksWhere | null {
	const repo = git(path, ["rev-parse", "--show-toplevel"]) ?? git(path, ["rev-parse", "--absolute-git-dir"]);
	const gitDir = git(path, ["rev-parse", "--absolute-git-dir"]);
	const hooksPath = git(path, ["rev-parse", "--git-path", "hooks"]);
	if (repo === null || gitDir === null || hooksPath === null) return null;
	const hooksDir = real(resolve(path, hooksPath));
	const source = sourceOf(repo, gitDir);
	const mirrorRoot = join(gitDir, "omp-kit-hooks");
	const owned = [real(repo), real(gitDir)].some(root => hooksDir === root || hooksDir.startsWith(`${root}/`));
	const kinds = HOOK_KINDS.map(kind => inspectKind(kind, hooksDir, mirrorRoot, source));
	const report = {
		overall: kinds.every(row => row.status === "RUNS") ? "OK" as const : "FAIL" as const,
		repo, git_dir: gitDir, hooks_dir: hooksDir, hooks_dir_owner: owned ? "this-repo" as const : "another-repo" as const,
		mirror: { path: mirrorRoot, exists: isDir(mirrorRoot) }, source, kinds,
	};
	return { ...report, text: render(report) };
}

export function hooksWhereCommand(request: ParsedCommand): CliResult {
	const asked = request.flags.get("--repo");
	const path = resolve(typeof asked === "string" ? asked : process.cwd());
	const report = inspectHooks(path);
	if (report === null) {
		return { code: 2, data: { overall: "NOT_RUN" }, errors: [{ code: "HOOKS_NOT_A_REPO", message: `Not a git repository: ${path}`, remediation: "Pass --repo with a path inside a git repository." }], verification: "NOT_RUN" };
	}
	return { code: 0, data: report, verification: "PERFORMED" };
}

const hooksWhereData: DataSchema = { type: "object", required: ["overall"], properties: {
	overall: { enum: ["OK", "FAIL", "NOT_RUN"] }, repo: { type: "string" }, git_dir: { type: "string" }, hooks_dir: { type: "string" },
	hooks_dir_owner: { enum: ["this-repo", "another-repo"] },
	mirror: { type: "object", required: ["path", "exists"], properties: { path: { type: "string" }, exists: { type: "boolean" } } },
	source: { type: ["object", "null"] },
	kinds: { type: "array", items: { type: "object", required: ["kind", "status", "reason", "entry", "member_dir", "resolved_from", "members"], properties: {
		kind: { enum: HOOK_KINDS }, status: { enum: ["RUNS", "NOT_WIRED", "SILENT", "REFUSES", "RECURSES"] }, reason: { type: "string" },
		entry: { type: "string" }, member_dir: { type: ["string", "null"] }, resolved_from: { enum: ["hooks-dir", "mirror", "source", null] },
		members: { type: "array", items: { type: "object", required: ["name", "path", "role"], properties: {
			name: { type: "string" }, path: { type: "string" }, role: { enum: ["entry", "dispatcher", "member"] } } } },
	} } },
	text: { type: "string" },
} };

export const HOOKS_COMMAND: Command = {
	name: "hooks", description: "Show which git hooks run in a repository", usage: "hooks where [--repo PATH]", flags: [], subcommands: [
		{ name: "where", description: "For each hook kind, print the file git starts, the directory its members come from and the members that run. Names a kind that runs nothing, refuses or would run itself. Read-only; starts no hook.", usage: "hooks where [--repo PATH]", flags: [
			{ name: "--repo", value: "PATH", description: "Repository to inspect (default: the current directory)" },
		], example: "omp-kit hooks where --json", runnable: false, dataSchema: hooksWhereData },
	], example: "omp-kit hooks where", runnable: false, dataSchema: hooksWhereData,
};
