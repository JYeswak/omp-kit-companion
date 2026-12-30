import { expect, test } from "bun:test";
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import type { RunResult } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";
import { fakeBoard } from "./lib/fake-board.ts";

const ROOT = resolve(import.meta.dir, "../..");
const CLI = join(ROOT, "src/cli.ts");
const MEMBER = join(ROOT, "scripts/check-staged-board-reservations.sh");
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

type Seat = "bound" | "missing" | "ambiguous";

async function fixture(seat: Seat, check: (f: {
	reserve: (holder: string) => Promise<void>;
	commit: (explicit?: string) => Promise<RunResult>;
	git: (...args: string[]) => Promise<RunResult>;
	resolveSeat: () => Promise<RunResult>;
	requests: () => number;
}) => Promise<void>) {
	const scratch = ownedTmp("seat-resolve-member", { autoCleanup: false });
	const root = scratch.path;
	const repo = join(root, "repo");
	const hooks = join(root, "hooks");
	const bin = join(root, "bin");
	const xdg = join(root, "xdg");
	const boardLog = join(root, "board-log.txt");
	const board = fakeBoard(undefined, boardLog);
	try {
		for (const dir of [repo, hooks, bin, join(xdg, "board/local")]) mkdirSync(dir, { recursive: true });
		writeFileSync(join(xdg, "board/local/t.json"), JSON.stringify({ token: "t" }));
		writeFileSync(boardLog, "");
		copyFileSync(MEMBER, join(hooks, "pre-commit"));
		const sessionFile = join(root, "session.jsonl");
		const snapshot = join(root, "tern.json");
		writeFileSync(sessionFile, "");
		writeFileSync(snapshot, JSON.stringify({ panes: [
			{ pane: 7, omp_session_file: sessionFile },
			...(seat === "ambiguous" ? [{ pane: 8, omp_session_file: sessionFile }] : []),
		] }));
		if (seat !== "missing") {
			const identity = join(root, ".config/agent-mail/identity/fixture");
			mkdirSync(identity, { recursive: true });
			writeFileSync(join(identity, "tern-7"), JSON.stringify({ name: "SeatA" }));
			writeFileSync(join(identity, "tern-8"), JSON.stringify({ name: "SeatB" }));
		}
		writeFileSync(join(bin, "tern"), `#!/bin/sh
[ "$#" -eq 4 ] && [ "$1" = inspect ] && [ "$2" = --window ] && [ "$3" = fixture ] && [ "$4" = --json ] || exit 2
exec cat "$SEATRESOLVE_TERN_SNAPSHOT"
`, { mode: 0o755 });
		writeFileSync(join(bin, "seatresolve-kit"), `#!/bin/sh
if [ -n "\${SEATRESOLVE_PRELOAD:-}" ]; then
	exec bun --preload "$SEATRESOLVE_PRELOAD" "$SEATRESOLVE_CLI" "$@"
fi
exec bun "$SEATRESOLVE_CLI" "$@"
`, { mode: 0o755 });
		const parentModule = process.env.SEATRESOLVE_PARENT_MODULE;
		const preload = parentModule === undefined ? undefined : join(root, "parent-preload.ts");
		if (preload !== undefined) {
			// Resolve only the CLI’s owning module to plant-parent.sh’s original source file.
			writeFileSync(preload, `Bun.plugin({ name: "seatresolve-parent", setup(builder) {
				builder.onResolve({ filter: /^\\.\\/board-reservations-cli\\.ts$/ }, () => ({ path: ${JSON.stringify(parentModule)} }));
			} });\n`);
		}
		const env = {
			PATH: [bin, process.env.PATH ?? ""].join(delimiter), HOME: root, XDG_CONFIG_HOME: xdg,
			GIT_CEILING_DIRECTORIES: root, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
			GIT_AUTHOR_NAME: "Fixture", GIT_COMMITTER_NAME: "Fixture",
			GIT_AUTHOR_EMAIL: "fixture@example.invalid", GIT_COMMITTER_EMAIL: "fixture@example.invalid",
			BOARD_URL: board.url, FLEET_BOARD_RES_STATE: join(root, "state"),
			OMP_KIT_BIN: "seatresolve-kit", SEATRESOLVE_CLI: CLI, SEATRESOLVE_PRELOAD: preload,
			SEATRESOLVE_TERN_SNAPSHOT: snapshot, TERN_WINDOW_KEY: seat === "missing" ? undefined : "fixture",
			PI_SESSION_FILE: seat === "missing" ? undefined : sessionFile,
		};
		const git = (...args: string[]) => runFixtureAsync(["git", ...args], { cwd: repo, env });
		const ok = async (...args: string[]) => {
			const r = await git(...args);
			expect(r.rc, decode(r.stderr)).toBe(0);
		};
		await ok("init", "-q", "--template=");
		await ok("config", "core.hooksPath", hooks);
		writeFileSync(join(repo, "sample.txt"), "staged fixture\n");
		await ok("add", "--", "sample.txt");
		await check({ git, requests: () => readFileSync(boardLog, "utf8").split("robot reservations ").length - 1,
			commit: explicit => runFixtureAsync(["git", "commit", "-qm", "seat resolution fixture"], {
				cwd: repo, env: { ...env, AGENT_NAME: explicit },
			}),
			resolveSeat: () => runFixtureAsync(["bun", join(ROOT, "src/seat-from-session.ts")], { cwd: repo, env }),
			reserve: async holder => {
				const r = await runFixtureAsync(["bun", CLI, "reserve", "sample.txt", "--reason", "fixture", "--project", repo, "--json"],
					{ cwd: repo, env: { ...env, AGENT_NAME: holder } });
				expect(r.rc, `${decode(r.stdout)}\n${decode(r.stderr)}`).toBe(0);
			},
		});
	} finally {
		board.stop();
		scratch.cleanup();
	}
}

const budget = fixtureDeadlineS() * 1_000;

test("SEATRESOLVE1 bound seat admits own hold", async () => {
	await fixture("bound", async ({ reserve, commit, git, requests, resolveSeat }) => {
		const identity = await resolveSeat();
		expect([identity.rc, decode(identity.stdout).trim()]).toEqual([0, "SeatA"]);
		await reserve("SeatA");
		const before = requests();
		const r = await commit();
		expect(r.rc, decode(r.stderr)).toBe(0);
		expect(requests() - before).toBe(1);
		const committed = await git("show", "HEAD:sample.txt");
		expect([committed.rc, decode(committed.stdout)]).toEqual([0, "staged fixture\n"]);
	});
}, budget);

test("SEATRESOLVE1 explicit identity stays authoritative", async () => {
	await fixture("bound", async ({ reserve, commit, git, requests }) => {
		await reserve("SeatB");
		const before = requests();
		const r = await commit("SeatB");
		expect(r.rc, decode(r.stderr)).toBe(0);
		expect(requests() - before).toBe(1);
		expect((await git("rev-parse", "--verify", "HEAD")).rc).toBe(0);
	});
}, budget);

test("SEATRESOLVE1 missing or ambiguous identity refuses", async () => {
	for (const seat of ["missing", "ambiguous"] as const) {
		await fixture(seat, async ({ commit, git, requests }) => {
			const r = await commit();
			expect(r.rc, decode(r.stderr)).toBe(1);
			expect(decode(r.stderr)).toContain('"code":"AGENT_NAME_REQUIRED"');
			expect(requests()).toBe(0);
			expect((await git("rev-parse", "--verify", "HEAD")).rc).toBe(128);
		});
	}
}, budget);

test("SEATRESOLVE1 bound seat cannot commit another seat's hold", async () => {
	await fixture("bound", async ({ reserve, commit, git, requests }) => {
		await reserve("SeatB");
		const before = requests();
		const r = await commit();
		expect(r.rc, decode(r.stderr)).toBe(1);
		const stderr = decode(r.stderr);
		expect(stderr).toContain('"code":"RESERVED_BY_OTHER"');
		expect(stderr).toContain("sample.txt held by SeatB");
		expect(requests() - before).toBe(1);
		expect((await git("rev-parse", "--verify", "HEAD")).rc).toBe(128);
	});
}, budget);
