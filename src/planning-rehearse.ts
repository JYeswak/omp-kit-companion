// Preflight for conversion only. A box gets the pinned export, never a live checkout or tracker.
import { lstatSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { shellTokens } from "./fleet-guard/scratch.ts";
import { run, runSync, type RunResult } from "./kitlib/run.ts";
import { ownedTmp, ownedTmpRoot, type OwnedTmp } from "./kitlib/tmp.ts";
import { boxRole, commandOf, judgeReplay, replayExpectation, selectorMiss, witnessRunsAgainstParent, type Box } from "./verify.ts";

export type RehearsalItem = {
	slug: string; line: number; repo: string; tracker: string; land: string; parentCommit: string;
	paths: string[]; boxes: Box[];
};
export type RehearsalFinding = {
	line: number; slug: string; parent: string | null; box: number | null; code: string; message: string;
};
export type RehearsalBox = {
	slug: string; parent: string; box: number; rc: number; parent_pass: boolean; assertion: boolean;
};

// product-deadline: match the fleet's 120,000 ms test window rather than refusing a
// runnable test under machine contention. CPU exhaustion and a wall-clock hang are separate.
const BOX_WALL_SECONDS = 120;
const BOX_CPU_SECONDS = 60;
const MAX_TREE_BYTES = 64 * 1024 * 1024;
const MAX_OUTPUT = 128 * 1024;
const ROUTE = "reviewed exact-source native land";
const IMAGE = "oven/bun@sha256:87416c977a612a204eb54ab9f3927023c2a3c971f4f345a01da08ea6262ae30e";
const SANDBOX_SETUP = process.platform === "linux"
	? "Install bubblewrap (Debian/Ubuntu: sudo apt-get install bubblewrap), ensure it can create an unprivileged user namespace, and put Bun on PATH."
	: `On macOS, start Docker and run docker pull ${IMAGE} once. No unsandboxed runner is used.`;
const DECODER = new TextDecoder();
const GIT_ENV = { PATH: process.env.PATH ?? "/usr/bin:/bin", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_NO_REPLACE_OBJECTS: "1", GIT_TERMINAL_PROMPT: "0" };
const TOOLS_PATH = "/runtime:/usr/local/bin:/usr/bin:/bin";
const SETUP_FAILURE = /(?:\b(?:command not found|not found:|no such file or directory|cannot open|can't open|cannot find (?:module|package)|module not found|ModuleNotFoundError|Permission denied|Operation not permitted|syntax error|PLANT_HISTORY_UNREADABLE)\b|error: regex [^\n]+ matched 0 tests)/i;
const SHA = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const FILE_TOKEN = /^(?:\.\/)?(?:[\w@.-]+\/)*[\w@.-]+\.[\w-]+$/;

const output = (result: RunResult) => DECODER.decode(result.stdout) + "\n" + DECODER.decode(result.stderr);
function git(cwd: string, ...args: string[]): string | null {
	const result = runSync(["git", "-C", cwd, ...args], { deadline_s: 3, max_output_bytes: 2 << 20, env: GIT_ENV });
	return result.rc === 0 && !result.truncated ? DECODER.decode(result.stdout).trim() : null;
}

function repoIdentity(repo: string): string[] {
	const remote = git(repo, "config", "--local", "--get", "remote.origin.url");
	return [basename(repo), ...(remote ? [basename(remote.replace(/\/$/, "")).replace(/\.git$/, "")] : [])];
}
function resolveRepo(cwd: string, name: string): string | null {
	if (!NAME.test(name)) return null;
	const current = git(cwd, "rev-parse", "--show-toplevel");
	if (current && repoIdentity(current).includes(name)) return current;
	const candidate = join(dirname(current ?? cwd), name);
	const top = git(candidate, "rev-parse", "--show-toplevel");
	return top === candidate && repoIdentity(top).includes(name) ? top : null;
}
function parentTip(repo: string): string | null {
	const remote = git(repo, "symbolic-ref", "--quiet", "refs/remotes/origin/HEAD") ?? "refs/remotes/origin/main";
	return git(repo, "rev-parse", "--verify", remote + "^{commit}")
		?? (git(repo, "config", "--local", "--get", "remote.origin.url") ? null : git(repo, "rev-parse", "--verify", "HEAD^{commit}"));
}

function archivePaths(repo: string, parent: string): Set<string> | null {
	const listing = git(repo, "ls-tree", "-rlz", "--full-tree", parent);
	if (listing === null) return null;
	const paths = new Set<string>();
	let total = 0;
	for (const line of listing.split("\0")) {
		const tab = line.indexOf("\t");
		if (tab < 0) continue;
		const [mode, kind, , size] = line.slice(0, tab).trim().split(/ +/);
		if (kind !== "blob" || !size) continue;
		total += Number(size);
		if (total > MAX_TREE_BYTES) return null;
		if (mode !== "120000") paths.add(line.slice(tab + 1));
	}
	return paths;
}
function withinExport(path: string, dir: string, tracked: Set<string>): boolean {
	if (isAbsolute(path) || path.split("/").includes("..")) return false;
	const local = relative(dir, resolve(dir, path));
	if (!tracked.has(local)) {
		let hasDescendant = false;
		for (const path of tracked) {
			if (path.startsWith(local + sep)) { hasDescendant = true; break; }
		}
		if (!hasDescendant) return false;
	}
	try {
		const target = realpathSync(resolve(dir, local));
		return target.startsWith(dir + sep) && !lstatSync(resolve(dir, local)).isSymbolicLink();
	} catch { return false; }
}

function sandbox(dir: string, runDir: string): ((file: string) => string[]) | null {
	if (process.platform === "linux") {
		const bwrap = Bun.which("bwrap"), bun = Bun.which("bun");
		if (!bwrap || !bun) return null;
		const mounts = ["/usr", "/bin", "/lib", "/lib64"].filter(path => {
			try { return lstatSync(path).isDirectory() || lstatSync(path).isSymbolicLink(); } catch { return false; }
		}).flatMap(path => ["--ro-bind", path, path]);
		return file => [bwrap, "--unshare-all", "--die-with-parent", "--new-session", "--clearenv", ...mounts,
			"--proc", "/proc", "--dev", "/dev", "--tmpfs", "/scratch", "--ro-bind", dir, "/work",
			"--ro-bind", runDir, "/commands", "--ro-bind", realpathSync(bun), "/runtime/bun", "--chdir", "/work",
			"--setenv", "HOME", "/scratch", "--setenv", "TMPDIR", "/scratch", "--setenv", "PATH", TOOLS_PATH,
			"--setenv", "NO_COLOR", "1", "--", "/bin/sh", "-e", `/commands/${file}`];
	}
	// macOS runs the box inside Docker's Linux VM, never through a host shell. No image pulls,
	// credentials, writable host mounts, host network, device access, or Docker socket are delegated.
	const docker = process.platform === "darwin" ? Bun.which("docker") : null;
	if (!docker || [dir, runDir].some(path => path.includes(","))) return null;
	return file => [docker, "run", "--pull=never", "--rm", "--name", `${basename(dirname(runDir))}-${file}`, "--network=none", "--read-only", "--cap-drop=ALL",
		"--security-opt=no-new-privileges", "--pids-limit=64", "--memory=512m", "--cpus=1", `--ulimit=cpu=${BOX_CPU_SECONDS}:${BOX_CPU_SECONDS + 1}`, "--user=65534:65534",
		"--tmpfs=/scratch:rw,nosuid,nodev,size=32m,mode=1777", "--mount", `type=bind,src=${dir},target=/work,readonly`,
		"--mount", `type=bind,src=${runDir},target=/commands,readonly`, "--workdir=/work", "--env=HOME=/scratch", "--env=TMPDIR=/scratch",
		"--env=NO_COLOR=1", "--entrypoint=/bin/sh", IMAGE, "-e", `/commands/${file}`];
}

/** Accept assertion evidence, not a nonzero exit or a runner's generic failure summary. */
function assertionAtTest(command: string, out: string): boolean {
	const tokens = shellTokens(command);
	if (tokens.some(token => !token.quoted && /^[;&|()<>]/.test(token.text))) return false;
	const start = tokens.findIndex(token => !/^[A-Za-z_][A-Za-z_0-9]*=/.test(token.text));
	if (start < 0) return false;
	const runner = basename(tokens[start]!.text);
	if (runner === "bun" && tokens[start + 1]?.text === "test") {
		return /(?:^|\n)error:\s*expect\(/.test(out) && /(?:^|\n)\(fail\) [^\n]+/.test(out)
			&& /(?:^|\n)Ran 1 test across [1-9][0-9]* files?\./.test(out);
	}
	return (runner === "python" || runner === "python3") && /(?:^|\n)AssertionError(?::|\r?\n)/.test(out) && /(?:^|\n)Ran 1 test\b/.test(out);
}

function commandPaths(command: string): string[] {
	return shellTokens(command).map(word => word.text).filter(path =>
		(path.startsWith("./") && !path.includes(" ")) || FILE_TOKEN.test(path) && path.includes("/"));
}

export async function rehearsePlan(items: RehearsalItem[], cwd: string, trackerName: string | undefined): Promise<{
	finding?: RehearsalFinding; results: RehearsalBox[];
}> {
	const results: RehearsalBox[] = [];
	const pins = new Map<string, { repo: string; parent: string; tracked: Set<string> }>();
	const archives = new Map<string, { exportDir: string; launcher: (file: string) => string[] }>();
	const cache = new Map<string, Omit<RehearsalBox, "slug" | "box">>();
	let scratch: OwnedTmp | undefined;
	let runDir = "";
	let serial = 0;
	try {
		for (const item of items) {
			let parent: string | null = null;
			let box: number | null = null;
			const refuse = (code: string, message: string) => ({ results, finding: { slug: item.slug, line: item.line, parent, box, code, message } });
			try {
				const resolved = pins.get(item.repo);
				const repo = resolved?.repo ?? resolveRepo(cwd, item.repo);
				if (!repo) return refuse("REHEARSAL_REPO_UNBOUND", `Name a product repo in repo: and invoke conversion from that checkout or a sibling.`);
				parent = resolved?.parent ?? parentTip(repo);
				if (!parent || !SHA.test(item.parentCommit) || parent !== item.parentCommit)
					return refuse("REHEARSAL_PARENT_MISMATCH", `Requested ${item.parentCommit || "no parent"}; current local parent is ${parent ?? "unavailable"}. Refresh the parent pin.`);
				if (!NAME.test(item.tracker) || (trackerName !== undefined && item.tracker !== trackerName))
					return refuse("REHEARSAL_TRACKER_MISMATCH", `Tracker ${item.tracker || "not named"} does not bind ${trackerName ?? "a named native tracker"}.`);
				if (item.land !== ROUTE) return refuse("REHEARSAL_ROUTE_INVALID", `Declare land: ${ROUTE}.`);
				if (!item.boxes.length) return refuse("REHEARSAL_BOX_UNRUNNABLE", "Name executable acceptance boxes and their expected outcomes.");
				const tracked = resolved?.tracked ?? archivePaths(repo, parent);
				if (!tracked) return refuse("REHEARSAL_EXPORT_FAILED", "Parent tree could not be listed within the export budget.");
				if (!resolved) pins.set(item.repo, { repo, parent, tracked });
				const key = repo + "\0" + parent;
				let archive = archives.get(key);
				if (!archive) {
					scratch ??= ownedTmp("planning-rehearse", { root: realpathSync(ownedTmpRoot()) });
					runDir ||= join(scratch.path, "commands");
					mkdirSync(runDir, { recursive: true, mode: 0o755 });
					const exportDir = join(scratch.path, `parent-${archives.size}`);
					mkdirSync(exportDir, { mode: 0o755 });
					const launch = sandbox(exportDir, runDir);
					if (!launch) { box = item.boxes[0]!.index; return refuse("REHEARSAL_SANDBOX_UNAVAILABLE", SANDBOX_SETUP); }
					const tar = join(scratch.path, "parent.tar");
					const exported = runSync(["git", "-C", repo, "archive", "--format=tar", "--output", tar, parent], { env: GIT_ENV, deadline_s: 4 });
					const unpacked = exported.rc === 0 && runSync(["tar", "-xf", tar, "-C", exportDir], { env: GIT_ENV, deadline_s: 4 });
					if (!unpacked || unpacked.rc !== 0) return refuse("REHEARSAL_EXPORT_FAILED", "Could not materialize the pinned Git archive.");
					archives.set(key, archive = { exportDir, launcher: launch });
				}
				for (const path of item.paths) if (!withinExport(path, archive.exportDir, tracked))
					return refuse("REHEARSAL_PATH_MISSING", `Declared path ${path} is absent from the pinned export.`);
				// Each finite, source-bounded box is run at most once under its own deadline.
				// The item budget grows with its boxes; one slow box cannot steal another's window.
				for (const entry of item.boxes) {
					box = entry.index;
					const command = commandOf(entry.body), expectation = replayExpectation(entry);
					if (!command || expectation.reason || expectation.expected === null)
						return refuse("REHEARSAL_BOX_UNRUNNABLE", `Acceptance box has no supported command and expectation: ${expectation.reason ?? "no-command"}.`);
					const witness = boxRole(entry.body) === "witness" || entry.body.toLowerCase().includes("planted negative");
					let replay = command;
					if (witnessRunsAgainstParent(command)) {
						const words = shellTokens(command);
						const separator = words.findIndex(word => word.text === "--");
						const marker = command.indexOf(" -- ");
						const file = words[separator - 2]?.text, env = words[separator - 1]?.text;
						if (marker < 0 || !file || !env || !FILE_TOKEN.test(file) || !withinExport(file, archive.exportDir, tracked)
							|| !withinExport("scripts/kitlib-proc.sh", archive.exportDir, tracked))
							return refuse("REHEARSAL_PATH_MISSING", "The parent plant file or tracked plant helper is unavailable.");
						// The whole tree is already the exact parent. Supply the path the helper would export, without exposing Git history.
						replay = `${env}=${JSON.stringify(`/work/${file}`)} ${command.slice(marker + 4)}`;
					}
					for (const path of commandPaths(command)) if (!withinExport(path, archive.exportDir, tracked))
						return refuse("REHEARSAL_PATH_MISSING", `Box path ${path} is absent from the pinned export.`);
					const cacheKey = JSON.stringify([key, replay, expectation.expected, witness]);
					const previous = cache.get(cacheKey);
					if (previous) { results.push({ ...previous, slug: item.slug, box }); continue; }
					const file = `box-${++serial}`;
					writeFileSync(join(runDir, file), replay + "\n", { flag: "wx", mode: 0o644 });
					const commandArgv = archive.launcher(file);
					const execution = await run(commandArgv, { deadline_s: BOX_WALL_SECONDS, rlimit_cpu_s: BOX_CPU_SECONDS,
						max_output_bytes: MAX_OUTPUT, max_total_bytes: 2 * MAX_OUTPUT,
						env: { PATH: GIT_ENV.PATH, ...(process.platform === "darwin" && process.env.HOME ? { HOME: process.env.HOME } : {}) } });
					if (process.platform === "darwin" && (execution.timed_out || execution.killed))
						runSync([commandArgv[0]!, "rm", "-f", `${basename(dirname(runDir))}-${file}`], { deadline_s: 2 });
						runSync([commandArgv[0]!, "rm", "-f", `${basename(dirname(runDir))}-${file}`], { deadline_s: 2 });
					const out = output(execution);
					if (execution.timed_out || execution.killed || execution.truncated || execution.total_truncated || execution.rc === null)
						return refuse("REHEARSAL_EXECUTION_INCOMPLETE", "The sandbox execution timed out, was killed, or exceeded its output limit.");
					if (execution.rc === 125 || out.startsWith("\nbwrap:") || out.startsWith("\ndocker:"))
						return refuse("REHEARSAL_SANDBOX_UNAVAILABLE", `Cannot start the isolated runner. ${SANDBOX_SETUP}`);
					if (selectorMiss(command, out) || /(?:\bRan 0 tests\b|\b0 tests? found\b)/i.test(out))
						return refuse("REHEARSAL_TEST_NOT_SELECTED", "The named test selected no case in the pinned export.");
					if (execution.rc === 126 || execution.rc === 127 || SETUP_FAILURE.test(out))
						return refuse("REHEARSAL_SETUP_FAILED", "The command, a sourced/imported dependency, or a sandbox prerequisite is unavailable.");
					const assertion = execution.rc !== 0 && assertionAtTest(replay, out);
					if (witness && !assertion)
						return refuse("REHEARSAL_PLANT_NOT_ASSERTION", `A planted box needs one recognized failing test assertion at the parent; observed rc ${execution.rc}.`);
					const outcome = judgeReplay(expectation.expected, execution, out, command);
					if (!witness && execution.rc !== 0 && !assertion && !outcome.pass)
						return refuse("REHEARSAL_COMMAND_UNJUDGED", `The command returned rc ${execution.rc} without assertion evidence.`);
					const proof = { parent, rc: execution.rc, parent_pass: outcome.pass, assertion };
					cache.set(cacheKey, proof);
					results.push({ ...proof, slug: item.slug, box });
				}
			} catch (error) {
				return refuse("REHEARSAL_EXECUTION_INCOMPLETE", error instanceof Error ? error.message : String(error));
			}
		}
		return { results };
	} finally { scratch?.cleanup(); }
}
