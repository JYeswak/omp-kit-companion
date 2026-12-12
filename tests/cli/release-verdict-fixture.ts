import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { basename, join } from "node:path";
import { incarnation, isDead, probeIncarnation, safePid, type Incarnation } from "../../src/kitlib/proc.ts";
import { run } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

const starter = "scripts/release-verdict-start.py ";
// Xcode's python3 reports the framework executable basename "Python".
const python = /^(?:[^ ]*\/)?(?:python3(?:\.\d+)?|Python) -B /;
const hint = /^(?:--reconcile(?:$| )|[0-9a-f]{40}(?:$| )|[0-9a-f]{64}(?:$| ))/;
const decoder = new TextDecoder();

export async function verdictFixtureWorkers(repo: string): Promise<Incarnation[]> {
	const root = (() => {
		try { return realpathSync(repo); }
		catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
			return repo;
		}
	})();
	const roots = root === repo ? [root] : [root, repo];
	const prefixes = roots.flatMap(arg => [`${starter}${arg} `, ...roots.map(path => `${path}/${starter}${arg} `)]);
	const snapshot = await run(["/bin/ps", "-axww", "-o", "pid=", "-o", "stat=", "-o", "lstart=", "-o", "command="],
		{ deadline_s: fixtureDeadlineS(5), max_output_bytes: 8 << 20, env: { LC_ALL: "C", PATH: "/usr/bin:/bin" } });
	if (snapshot.rc !== 0 || snapshot.timed_out || snapshot.truncated || snapshot.total_truncated) {
		throw new Error(`cannot enumerate detached verdict fixture workers: rc ${snapshot.rc}`);
	}
	const matches: Incarnation[] = [];
	for (const line of decoder.decode(snapshot.stdout).split("\n")) {
		// Pass the adjacent STAT/lstart columns to the canonical incarnation parser.
		const row = /^\s*(\d+)\s+((?:\S+\s+){5}\S+)\s+(.*)$/.exec(line);
		if (!row?.[1] || !row[2] || !row[3] || !python.test(row[3])) continue;
		const args = row[3].replace(python, "");
		if (!prefixes.some(prefix => args.startsWith(prefix) && hint.test(args.slice(prefix.length)))) continue;
		const stdout = row[2];
		const owner = await incarnation(safePid(row[1]), { ps: async () => ({ rc: 0, timed_out: false, stdout }) });
		if (owner === null) throw new Error(`no birth witness for detached fixture PID ${row[1]}`);
		matches.push(owner);
	}
	return matches;
}

export async function waitForVerdictFixture<T>(read: () => Promise<T | undefined>, failure: string, seconds = 8): Promise<T> {
	const deadline = performance.now() + fixtureDeadlineS(seconds) * 1_000;
	for (;;) {
		const value = await read();
		if (value !== undefined) return value;
		if (performance.now() >= deadline) throw new Error(failure);
		// OS process state is asynchronous and does not advance under fake timers.
		await Bun.sleep(50);
	}
}

export async function reapVerdictFixtureWorkers(repos: Iterable<string>): Promise<void> {
	for (const repo of repos) {
		const owners = await verdictFixtureWorkers(repo);
		for (const signal of ["SIGTERM", "SIGKILL"] as const) {
			for (const owner of owners) {
				const check = await probeIncarnation(owner);
				if (isDead(check)) continue;
				if (check.state !== "live") throw new Error(`cannot prove detached fixture PID ${owner.pid} is still owned`);
				const current = await verdictFixtureWorkers(repo);
				if (!current.some(candidate => candidate.pid === owner.pid && candidate.start === owner.start)) continue;
				try { process.kill(safePid(owner.pid), signal); }
				catch (error) { if ((error as NodeJS.ErrnoException).code !== "ESRCH") throw error; }
			}
			try {
				await waitForVerdictFixture(async () => {
					for (const owner of owners) if (!isDead(await probeIncarnation(owner))) return undefined;
					return true;
				}, `owned verdict workers still running for ${repo}`, 2);
				break;
			} catch (error) { if (signal === "SIGKILL") throw error; }
		}
		if ((await verdictFixtureWorkers(repo)).length !== 0) throw new Error(`residual verdict process for ${repo}`);
	}
}

if (import.meta.main) {
	// The shell integration can point only at its marked, owned, exact relfast repo.
	const [, , arena, repo, extra] = process.argv;
	const child = repo && basename(repo);
	const name = arena && basename(arena);
	const prefix = `pre-push-gate-test.${process.ppid}.`;
	if (!arena || !repo || extra !== undefined || (child !== "relfast" && child !== "land1a")
		|| !name || !name.startsWith(prefix) || !/^[a-z0-9]{6}$/.test(name.slice(prefix.length))
		|| realpathSync(arena) !== arena || join(arena, child) !== repo || realpathSync(repo) !== repo
		|| !lstatSync(arena).isDirectory() || lstatSync(arena).uid !== process.getuid?.()
		|| !lstatSync(join(arena, ".owner")).isFile()
		|| !readFileSync(join(arena, ".owner"), "utf8").split("\n").includes(`pid=${process.ppid}`)) {
		throw new Error("refusing verdict cleanup outside the calling shell's fixture repository");
	}
	await reapVerdictFixtureWorkers([repo]);
}
