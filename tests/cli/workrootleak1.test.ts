import { expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { applyScratch, defaultLiveness, defaultRunner, parseOwnerFile } from "../../src/scratch.ts";
import { run } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { makeWorldRepo } from "./scratch-world.ts";

function startOwner(argv: readonly string[], cwd: string, env: Record<string, string>) {
	const controller = new AbortController();
	const ready = Promise.withResolvers<{ pid: number; path: string }>();
	const decoder = new TextDecoder();
	let output = "";
	const exited = run(argv, {
		cwd, env, signal: controller.signal, deadline_s: fixtureDeadlineS(15),
		on_output(stream, chunk) {
			if (stream !== "stdout") return;
			output += decoder.decode(chunk, { stream: true });
			const line = /^([1-9][0-9]*) (.+)\n/.exec(output);
			if (line) ready.resolve({ pid: Number(line[1]), path: line[2]! });
		},
	});
	return {
		stop: () => controller.abort(),
		exited,
		ready: Promise.race([ready.promise, exited.then(result => {
			throw new Error("Owner did not announce its root (rc=" + result.rc + "): " + decoder.decode(result.stderr));
		})]),
	};
}

const scripts = resolve(import.meta.dir, "../../scripts");

for (const killed of [true, false]) {
	test("WORKROOTLEAK1-" + (killed ? "killed" : "live") + ": native reaper judges actual producer incarnations", async () => {
		const world = makeWorldRepo("workroot-leak");
		const state = join(world.repo, "state");
		const home = join(world.repo, "home");
		const kit = join(world.repo, "kit");
		const kitScripts = join(kit, "scripts");
		const runtimeTemp = join(world.repo, "runtime");
		const fallback = join(state, "omp-kit", "gate-work");
		const oldState = process.env.XDG_STATE_HOME;
		const oldRoots = process.env.OMP_KIT_SCRATCH_ROOTS;
		try {
			for (const dir of [kitScripts, home, runtimeTemp, join(state, "omp-kit"), join(kit, ".beads")]) {
				mkdirSync(dir, { recursive: true, mode: 0o700 });
			}
			for (const file of ["fresh-gate.sh", "fresh-gate-phase-log.sh", "runtime-adapter.sh", "kitlib-shimpath.sh"]) {
				copyFileSync(join(scripts, file), join(kitScripts, file));
			}
			writeFileSync(join(kit, ".beads", "issues.jsonl"), "{}\n");
			writeFileSync(join(kitScripts, "fixed-env.sh"), `br() { case "$2" in */var/agent-tmp/*) echo 'os error 45' >&2; return 7 ;; esac; }\n`);
			process.env.XDG_STATE_HOME = state;
			process.env.OMP_KIT_SCRATCH_ROOTS = world.agentTmp;
			const common = { HOME: home, XDG_STATE_HOME: state, PATH: process.env.PATH ?? "/usr/bin:/bin" };
			const runtime = startOwner(["/bin/sh", "-c",
				`WORK=$(/bin/sh "$0" --workdir "$$") || exit; printf "%s %s\\n" "$$" "$WORK"; exec /bin/sleep 300`,
				join(kitScripts, "runtime-adapter.sh")], kit,
				{ ...common, TMPDIR: runtimeTemp, OMP_KIT_WORK_OWNER_PID: String(process.pid) });
			const gate = startOwner(["/bin/sh", "-c",
				`. "$0"; printf "%s %s\\n" "$$" "$WORK"; exec /bin/sleep 300`,
				join(kitScripts, "fresh-gate.sh")], kit, { ...common, FRESH_GATE_LIB: "1", ARCHIVE_DIR: kit });
			try {
				const owners = await Promise.all([runtime.ready, gate.ready]);
				const paths = owners.map(owner => owner.path);
				const [runtimePath, gatePath] = paths;
				expect(runtimePath).toStartWith(runtimeTemp + "/omp-kit-work.");
				expect(gatePath).toStartWith(fallback + "/fresh-gate.");
				for (const { pid, path } of owners) {
					const marker = parseOwnerFile(readFileSync(join(path, ".owner"), "utf8"));
					expect(marker?.pid).toBe(pid);
					expect(marker?.processStart).toBeTruthy();
				}
				if (killed) {
					// Abort kills the real process group through kitlib and awaits reaping.
					runtime.stop(); gate.stop();
					await Promise.allSettled([runtime.exited, gate.exited]);
				}
				// Keep real lsof name/inode probes scoped to the processes that use this fixture.
				const pids = [process.pid, ...owners.map(owner => owner.pid)].join(",");
				const result = applyScratch(home, {
					home, runtimeRepo: kit, systemTempBases: [runtimeTemp], checkoutProbe: () => null,
					liveness: defaultLiveness(), cursorStore: null,
					run: (argv, options) => defaultRunner(argv[0] === "lsof"
						? ["lsof", "-a", "-p", pids, ...argv.slice(1)] : argv, options),
				});
				for (const path of paths) {
					const rows = killed ? result.applied : result.sessions;
					expect(rows.find(row => row.dir === path)?.action).toBe(killed ? "REAP" : "LIVE");
					expect(existsSync(path)).toBe(!killed);
				}
			} finally {
				runtime.stop(); gate.stop();
				await Promise.allSettled([runtime.exited, gate.exited]);
			}
		} finally {
			if (oldState === undefined) delete process.env.XDG_STATE_HOME;
			else process.env.XDG_STATE_HOME = oldState;
			if (oldRoots === undefined) Reflect.deleteProperty(process.env, "OMP_KIT_SCRATCH_ROOTS");
			else process.env.OMP_KIT_SCRATCH_ROOTS = oldRoots;
			world.remove();
		}
	}, fixtureDeadlineS(45) * 1000);
}
