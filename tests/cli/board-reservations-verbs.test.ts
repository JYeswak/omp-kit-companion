import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join, relative, resolve } from "node:path";
import { fakeBoard } from "./lib/fake-board.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";

const CLI = resolve(import.meta.dir, "../../src/cli.ts");
const HOOK = resolve(import.meta.dir, "../../scripts/check-staged-board-reservations.sh");
const root = ownedTmp("board-verbs").path;
const inventoryLog = join(root, "board-requests.txt");
const board = fakeBoard(undefined, inventoryLog);
afterAll(() => board.stop());
const repo = join(root, "repo");
mkdirSync(join(root, "xdg/board/local"), { recursive: true });
writeFileSync(join(root, "xdg/board/local/t.json"), JSON.stringify({ token: "t" }));

function env(seat: string, extra: Record<string, string> = {}): Record<string, string> {
	return {
		PATH: process.env.PATH ?? "", HOME: root, AGENT_NAME: seat,
		BOARD_URL: board.url, XDG_CONFIG_HOME: join(root, "xdg"), FLEET_BOARD_RES_STATE: join(root, "state", seat),
		GIT_CEILING_DIRECTORIES: root, ...extra,
	};
}
const cli = (seat: string, args: string[]) => runFixtureAsync(["bun", CLI, ...args, "--project", repo, "--json"], { cwd: repo, env: env(seat), floor_s: 30 });
const text = (b: Uint8Array) => new TextDecoder().decode(b);
const hook = (seat: string, omp: string) => runFixtureAsync(["sh", HOOK], { cwd: repo, env: env(seat, { OMP_KIT_BIN: omp }), floor_s: 30 });

async function git(...args: string[]) {
	const r = await runFixtureAsync(["git", ...args], { cwd: repo, env: { PATH: process.env.PATH ?? "", HOME: root, GIT_CEILING_DIRECTORIES: root, GIT_CONFIG_GLOBAL: "/dev/null" } });
	expect(r.rc).toBe(0);
}

test("BOARDLIVE-S4 verbs round-trip: reserve -> listed -> release -> gone", async () => {
	mkdirSync(repo, { recursive: true });
	await git("init", "-q");
	const reserved = await cli("SeatA", ["reserve", "src/mod/**", "--reason", "ompkit-x"]);
	expect([reserved.rc, text(reserved.stdout).includes('"granted"')]).toEqual([0, true]);
	const listed = JSON.parse(text((await cli("SeatB", ["reservations"])).stdout)).data.holds;
	expect(listed.map((h: { path: string; holder: string }) => [h.path, h.holder])).toEqual([["src/mod/**", "SeatA"]]);
	const clash = await cli("SeatB", ["reserve", "src/mod/a.ts", "--reason", "ompkit-y"]);
	expect(clash.rc).toBe(1);
	expect((await cli("SeatA", ["release", "--all"])).rc).toBe(0);
	expect(JSON.parse(text((await cli("SeatB", ["reservations"])).stdout)).data.holds).toEqual([]);
}, fixtureDeadlineS(120) * 1_000);

test("BOARDLIVE-S4 hook refuses a staged path another holder reserved and passes your own", async () => {
	mkdirSync(join(repo, "src/mod"), { recursive: true });
	writeFileSync(join(repo, "src/mod/a.ts"), "x\n");
	writeFileSync(join(repo, "src/mod/b.ts"), "y\n");
	await git("add", "src/mod/a.ts", "src/mod/b.ts");
	expect((await cli("SeatA", ["reserve", "src/mod/**", "--reason", "ompkit-x"])).rc).toBe(0);
	const omp = `bun ${CLI}`;
	const claimedReads = () => readFileSync(inventoryLog, "utf8").split("robot reservations ").length - 1;
	const beforeOwn = claimedReads();
	expect((await hook("SeatA", omp)).rc).toBe(0);
	expect(claimedReads() - beforeOwn).toBe(1);
	const beforeOther = claimedReads();
	const other = await hook("SeatB", omp);
	expect(other.rc).toBe(1);
	expect(claimedReads() - beforeOther).toBe(1);
	expect(text(other.stderr)).toContain("src/mod/a.ts");
	expect(text(other.stderr)).toContain("src/mod/b.ts");
	// Board down, last-good snapshot present for this seat's channel: still judged, not passed blind.
	board.setDown(true);
	expect((await hook("SeatB", omp)).rc).toBe(1);
	expect((await hook("SeatA", omp)).rc).toBe(0);
	writeFileSync(join(repo, "uncovered.ts"), "z\n");
	await git("add", "uncovered.ts");
	const unknown = await hook("SeatA", omp);
	expect(unknown.rc).toBe(1);
	expect(text(unknown.stderr)).toContain("BOARD_UNAVAILABLE");
	board.setDown(false);
	await cli("SeatA", ["release", "--all"]);
}, fixtureDeadlineS(120) * 1_000);

test("BOARDLIVE-S4 planted negative: a hook that ignores the Board passes the other-holder case", async () => {
	expect((await cli("SeatA", ["reserve", "src/mod/**", "--reason", "ompkit-x"])).rc).toBe(0);
	// `true` stands in for a Board-blind check: the refusal asserted above (rc 1) would fail.
	expect((await hook("SeatB", "true")).rc).toBe(0);
}, fixtureDeadlineS(120) * 1_000);

test("BOARDLOOP reservations refuse a non-loopback credential file without making a request", async () => {
	const tmp = ownedTmp("board-verbs-local-only");
	const requests: string[] = [];
	const server = Bun.serve({
		hostname: "127.0.0.1", port: 0,
		fetch(req) { requests.push(req.url); return Response.json({ tasks: [] }); },
	});
	try {
		const xdg = join(tmp.path, "xdg");
		const credentials = join(xdg, "board", "local");
		mkdirSync(credentials, { recursive: true });
		writeFileSync(join(credentials, "fixture.json"), JSON.stringify({ url: "http://board.invalid/api/board", token: "fixture-only" }));
		const result = await runFixtureAsync(["bun", CLI, "reservations", "--project", tmp.path, "--json"], {
			cwd: tmp.path, env: env("SeatA", {
				HOME: tmp.path, GIT_CEILING_DIRECTORIES: tmp.path, XDG_CONFIG_HOME: xdg,
				BOARD_URL: `http://127.0.0.1:${server.port}/api/board`, FLEET_BOARD_RES_STATE: join(tmp.path, "state"),
			}),
		});
		expect(requests).toEqual([]);
		expect(result.rc).toBe(1);
		expect(JSON.parse(text(result.stdout))).toMatchObject({ ok: false, errors: [{ code: "BOARD_UNAVAILABLE" }] });
	} finally {
		server.stop(true);
		tmp.cleanup();
	}
}, fixtureDeadlineS(120) * 1_000);

test("BOARDLOOP reservations refuse a non-loopback BOARD_URL with a token-only credential without making a request", async () => {
	const tmp = ownedTmp("board-verbs-local-only");
	const requests: string[] = [];
	const server = Bun.serve({
		hostname: "127.0.0.1", port: 0,
		fetch(req) { requests.push(req.url); return Response.json({ tasks: [] }); },
	});
	try {
		const xdg = join(tmp.path, "xdg");
		const credentials = join(xdg, "board", "local");
		mkdirSync(credentials, { recursive: true });
		writeFileSync(join(credentials, "fixture.json"), JSON.stringify({ token: "fixture-only" }));
		const result = await runFixtureAsync(["bun", CLI, "reservations", "--project", tmp.path, "--json"], {
			cwd: tmp.path, env: env("SeatA", {
				HOME: tmp.path, GIT_CEILING_DIRECTORIES: tmp.path, XDG_CONFIG_HOME: xdg,
				BOARD_URL: "https://board.example.test/api/board", FLEET_BOARD_RES_STATE: join(tmp.path, "state"),
			}),
		});
		expect(requests).toEqual([]);
		expect(result.rc).toBe(1);
		expect(JSON.parse(text(result.stdout))).toMatchObject({ ok: false, errors: [{ code: "BOARD_UNAVAILABLE", message: expect.stringContaining("loopback") }] });
	} finally {
		server.stop(true);
		tmp.cleanup();
	}
}, fixtureDeadlineS(120) * 1_000);

async function gitAt(cwd: string, ...args: string[]) {
	const r = await runFixtureAsync(["git", ...args], {
		cwd, env: { PATH: process.env.PATH ?? "", HOME: root, GIT_CEILING_DIRECTORIES: root, GIT_CONFIG_GLOBAL: "/dev/null" },
	});
	expect(r.rc, text(r.stderr)).toBe(0);
}

const kitIn = (cwd: string, seat: string, project: string, args: string[], extra?: Record<string, string>) =>
	runFixtureAsync(["bun", CLI, ...args, "--project", project, "--json"], { cwd, env: env(seat, extra), floor_s: 30 });

test("BOARDRESCHAN1 ovnfs paths share the source channel and commit hook verdict", async () => {
	const source = join(root, "Developer", "omp-kit-companion");
	const mount = join(root, "mount");
	const checkout = join(mount, "review");
	const state = join(root, "state-dir");
	const socket = join(state, "admin.sock");
	const gitDir = join(state, "git", "review");
	const bin = join(root, "ovnfs-bin");
	for (const dir of [source, checkout, join(state, "git"), bin]) mkdirSync(dir, { recursive: true });
	await gitAt(source, "init", "-q");
	await gitAt(checkout, "init", "-q", "--separate-git-dir", gitDir);
	await gitAt(checkout, "config", "--local", "ovnfs.checkout", "review");
	const nested = join(checkout, "src");
	mkdirSync(nested);
	writeFileSync(join(nested, "unit.ts"), "x\n");
	await gitAt(checkout, "add", "src/unit.ts");

	const listing = { checkouts: [{ name: "review", path: checkout, source, dirty: true }] };
	const status = { version: 5, mount, state, socket };
	writeFileSync(join(bin, "ovnfs"), '#!/bin/sh\n[ "$*" = "status --json" ] || exit 17\nprintf "%s\\n" "$OVNFS_FIXTURE_STATUS"\n');
	chmodSync(join(bin, "ovnfs"), 0o700);
	const extra = { PATH: `${bin}:${process.env.PATH ?? ""}`, OVNFS_FIXTURE_STATUS: JSON.stringify(status) };
	const server = createServer(peer => {
		let input = Buffer.alloc(0);
		peer.on("data", chunk => {
			input = Buffer.concat([input, typeof chunk === "string" ? Buffer.from(chunk) : chunk]);
			if (input.length < 4) return;
			const size = input.readUInt32LE();
			if (size > 1024) { peer.destroy(); return; }
			if (input.length < 4 + size) return;
			const request = JSON.parse(input.subarray(4, 4 + size).toString("utf8"));
			input = input.subarray(4 + size);
			const response = Buffer.from(JSON.stringify(request.hello
				? { welcome: { ...status, ops: ["ls"] } }
				: { id: request.id, ok: listing }));
			const frame = Buffer.allocUnsafe(4 + response.length);
			frame.writeUInt32LE(response.length);
			response.copy(frame, 4);
			peer.write(frame);
		});
	});
	const listening = Promise.withResolvers<void>();
	server.once("error", listening.reject);
	server.listen(relative(process.cwd(), socket), listening.resolve);
	await listening.promise;
	try {
		const reserved = await kitIn(checkout, "SeatA", nested, ["reserve", "src/unit.ts", "--reason", "ompkit-tnqyr.12"], extra);
		expect(reserved.rc, text(reserved.stderr)).toBe(0);
		expect(JSON.parse(text(reserved.stdout)).data.channel).toBe("res/omp-kit-companion");
		const listed = await kitIn(source, "SeatB", source, ["reservations"]);
		expect(JSON.parse(text(listed.stdout)).data.holds).toMatchObject([{ path: "src/unit.ts", holder: "SeatA" }]);
		// RESERVELITE1: an ovnfs checkout is isolated worker space, so a foreign hold is one notice line.
		const staged = await runFixtureAsync(["sh", HOOK], {
			cwd: checkout, env: env("SeatB", { ...extra, OMP_KIT_BIN: `bun ${CLI}` }), floor_s: 30,
		});
		expect(staged.rc, text(staged.stderr)).toBe(0);
		const noticeLines = text(staged.stderr).split("\n").filter((line) => line.includes("also working on it"));
		expect(noticeLines).toHaveLength(1);
		expect(noticeLines[0]).toContain("SeatA is also working on it, commit");
		expect(noticeLines[0]).toContain("src/unit.ts");
		const released = await kitIn(checkout, "SeatA", checkout, ["release", "src/unit.ts"], extra);
		expect(JSON.parse(text(released.stdout)).data).toMatchObject({ channel: "res/omp-kit-companion", released: 1 });
	} finally {
		const closed = Promise.withResolvers<void>();
		server.close(() => closed.resolve());
		await closed.promise;
	}
}, fixtureDeadlineS(120) * 1_000);

test("BOARDRESCHAN1 linked git worktrees share their primary repository channel", async () => {
	const source = join(root, "Developer", "linked-source");
	const linked = join(root, "linked-worktree");
	mkdirSync(source, { recursive: true });
	await gitAt(source, "init", "-q");
	await gitAt(source, "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "commit", "--allow-empty", "-qm", "fixture");
	await gitAt(source, "worktree", "add", "--detach", "-q", linked);
	const reserved = await kitIn(source, "SeatA", source, ["reserve", "src/unit.ts", "--reason", "ompkit-tnqyr.12"]);
	expect(reserved.rc, text(reserved.stderr)).toBe(0);
	const listed = await kitIn(linked, "SeatB", linked, ["reservations"]);
	expect(JSON.parse(text(listed.stdout)).data).toMatchObject({
		channel: "res/linked-source", holds: [{ path: "src/unit.ts", holder: "SeatA" }],
	});

	const bin = join(root, "linked-probe-bin");
	mkdirSync(bin);
	writeFileSync(join(bin, "git"), '#!/bin/sh\n[ "$1 $2" != "worktree list" ] || exit 65\nexec "$GIT_FIXTURE_BIN" "$@"\n');
	chmodSync(join(bin, "git"), 0o700);
	const unavailable = await kitIn(linked, "SeatB", linked, ["reserve", "src/unit.ts", "--reason", "ompkit-tnqyr.12"], {
		PATH: `${bin}:${process.env.PATH ?? ""}`, GIT_FIXTURE_BIN: Bun.which("git")!,
	});
	expect(unavailable.rc, text(unavailable.stdout)).toBe(1);
	expect(JSON.parse(text(unavailable.stdout))).toMatchObject({
		data: { overall: "UNVERIFIED", channel: null },
		errors: [{ code: "BOARD_UNAVAILABLE" }],
	});
}, fixtureDeadlineS(120) * 1_000);

test("GATERESOLVE1 a checkout's recorded ovnfs.source resolves the channel with no ovnfs admin socket", async () => {
	// The defect: the resolver read the ovnfs inventory over its admin socket, and on a loaded machine
	// that read timed out, so a legal commit was refused with BOARD_UNAVAILABLE. The checkout records
	// its source project in local config; with no socket and no ovnfs binary the inventory cannot be
	// read at all, and the channel must still resolve from that record.
	const source = join(root, "Developer", "source-project");
	const checkout = join(root, "checkouts", "recorded");
	const gitDir = join(root, "state-recorded", "git", "recorded");
	mkdirSync(source, { recursive: true });
	mkdirSync(checkout, { recursive: true });
	mkdirSync(join(root, "state-recorded", "git"), { recursive: true });
	await gitAt(source, "init", "-q");
	// An ovnfs checkout carries a .git FILE pointing into the store, so the resolver reaches its
	// config branch; a directory .git is an ordinary repository and never consults the record.
	await gitAt(checkout, "init", "-q", "--separate-git-dir", gitDir);
	await gitAt(checkout, "config", "--local", "ovnfs.checkout", "recorded");
	await gitAt(checkout, "config", "--local", "ovnfs.source", source);
	const reserved = await kitIn(checkout, "SeatA", checkout, ["reserve", "src/x.ts", "--reason", "ompkit-ax4l8"]);
	expect(reserved.rc, text(reserved.stdout) + text(reserved.stderr)).toBe(0);
	expect(JSON.parse(text(reserved.stdout)).data.channel).toBe("res/source-project");
}, fixtureDeadlineS(120) * 1_000);

test("BOARDRESCHAN1 refuses a broken checkout marker instead of granting in a separate channel", async () => {
	const checkout = join(root, "unresolved-checkout");
	mkdirSync(checkout);
	writeFileSync(join(checkout, ".git"), "gitdir: missing-worktree-state\n");
	const reserved = await kitIn(checkout, "SeatA", checkout, ["reserve", "src/unit.ts", "--reason", "ompkit-tnqyr.12"]);
	expect(reserved.rc, text(reserved.stdout)).toBe(1);
	expect(JSON.parse(text(reserved.stdout))).toMatchObject({
		data: { overall: "UNVERIFIED", channel: null },
		errors: [{ code: "BOARD_UNAVAILABLE" }],
	});
}, fixtureDeadlineS(120) * 1_000);
