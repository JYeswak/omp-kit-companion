// Affected-test source dependencies: src/land.ts, src/fleet-guard/board-reservations.ts
// LANDHOLDS1 (ompkit-land-holds-owohw box [b]): the holds land takes are returned when the
// command returns, published or refused, and only those: a hold the author or a peer already had is the same claim
// afterwards. Real CLI, real fixture repository, and the shared out-of-process fake Board observed through its own
// task listing (tests/cli/lib/fake-board.ts), never through a value the land reports about itself.
import { expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BoardReservations, resolveBoardChannel } from "../../src/fleet-guard/board-reservations.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { exactParentSetup } from "./land-exact-parent.helpers.ts";
import { LAND_DEFAULT_TIMEOUT_MS, command, fixture, git, landArgs, landBoardUrl, registerPushCheck, remoteHead, responseCode, scratch } from "./private-index-land.helpers.ts";

setDefaultTimeout(Math.max(LAND_DEFAULT_TIMEOUT_MS, Math.round(fixtureDeadlineS(120) * 1000)));

const AUTHOR = "DarkFern"; // the seat the helpers run land as (AGENT_NAME)
const PEER = "OtherSeat";
const PATHS = ["owned.txt", "peer.txt", "untouched.txt"];
const CHANGED: Record<string, string> = {
	"owned.txt": "base owned\nowner change\n",
	"peer.txt": "peer baseline\nowner peer change\n",
	"untouched.txt": "untouched baseline\nowner untouched change\n",
};

// Holds a test places beforehand are real Board claims (not seed-file rows), so a land that completed, renewed or
// replaced one would show in the task listing.
const setupBoard = new BoardReservations({ url: landBoardUrl, stateDir: join(scratch, "land-holds-release-setup-state"), token: "t" });

function threeChangedPaths() {
	const f = fixture();
	for (const path of PATHS) writeFileSync(join(f.work, path), CHANGED[path]!);
	return f;
}

async function hold(work: string, holder: string, ...paths: string[]): Promise<void> {
	const grant = await setupBoard.reserve(realpathSync(work), holder, paths, 3600, "LANDHOLDS1 setup");
	expect(grant.conflicts).toEqual([]);
	expect(grant.granted.length).toBe(paths.length);
}

type Listing = Record<"claimed" | "ready" | "completed" | "canceled", string[]>;

/** Every task the fake Board holds for this checkout's channel, per state, as `id|holder|path|claim-until`. */
async function listing(work: string): Promise<Listing> {
	const channel = await resolveBoardChannel(realpathSync(work));
	const out: Listing = { claimed: [], ready: [], completed: [], canceled: [] };
	for (const state of Object.keys(out) as (keyof Listing)[]) {
		const response = await fetch(`${landBoardUrl}/tasks?channel=${encodeURIComponent(channel)}&state=${state}&limit=200`);
		expect(response.status).toBe(200);
		const body = await response.json() as { tasks: { message: { id: string; labels: { holder: string; path: string }; task: { claim: { until: string } | null } } }[] };
		out[state] = body.tasks.map(({ message }) => `${message.id}|${message.labels.holder}|${message.labels.path}|${message.task.claim?.until ?? ""}`).sort();
	}
	return out;
}

const holderPaths = (rows: string[], holder: string): string[] =>
	rows.map((row) => row.split("|")).filter((cells) => cells[1] === holder).map((cells) => cells[2]!).sort();

function runLand(f: { work: string; fakeBin: string }) {
	return command(f.work, landArgs(...PATHS), [], { amDir: f.fakeBin });
}

/** A push the remote's own hook rejects: the land builds and checks its candidate, holds its paths, then publication refuses. */
function rejectPush(work: string): void {
	registerPushCheck(work, "#!/bin/sh\nexit 0\n");
	const hook = join(work, ".git", "hooks", "pre-push");
	writeFileSync(hook, "#!/bin/sh\nexit 1\n");
	chmodSync(hook, 0o755);
}

test("LANDHOLDS1 the listing used here sees a hold that is not returned: a planted leak shows as claimed, its return as completed", async () => {
	const f = fixture();
	const project = realpathSync(f.work);
	const grant = await setupBoard.reserveForLand(project, AUTHOR, ["peer.txt", "untouched.txt"], "LANDHOLDS1 leak probe");
	expect(grant.granted.length).toBe(2);
	const leaked = await listing(f.work);
	expect(holderPaths(leaked.claimed, AUTHOR)).toEqual(["peer.txt", "untouched.txt"]);
	expect(leaked.completed).toEqual([]);
	await grant.release();
	const returned = await listing(f.work);
	expect(returned.claimed).toEqual([]);
	expect(holderPaths(returned.completed, AUTHOR)).toEqual(["peer.txt", "untouched.txt"]);
});

test("LANDHOLDS1 a land that publishes returns every hold it took", async () => {
	const f = threeChangedPaths();
	const run = runLand(f);

	expect(run.status, JSON.stringify(run.body)).toBe(0);
	const data = run.body.data as { overall: string; commit: string };
	expect(data.overall).toBe("PUSHED");
	// Verified on the hosted ref, not on the report: origin's main is this commit and carries exactly the three paths.
	expect(remoteHead(f.work)).toBe(data.commit);
	expect(git(f.work, ["diff-tree", "--no-commit-id", "--name-only", "-r", data.commit]).trim().split("\n").sort()).toEqual(PATHS);
	for (const path of PATHS) expect(git(f.work, ["show", `${data.commit}:${path}`])).toBe(CHANGED[path]!);
	const after = await listing(f.work);
	expect(after.claimed).toEqual([]);
	expect(after.ready).toEqual([]);
	expect(after.canceled).toEqual([]);
	expect(holderPaths(after.completed, AUTHOR)).toEqual(PATHS);
});

test("LANDHOLDS1 a publishing land returns only its own holds: the author's and a peer's existing holds are the same claims afterwards", async () => {
	const f = threeChangedPaths();
	await hold(f.work, AUTHOR, "owned.txt");
	await hold(f.work, PEER, "elsewhere.txt");
	const before = await listing(f.work);

	const run = runLand(f);

	expect(run.status, JSON.stringify(run.body)).toBe(0);
	const data = run.body.data as { overall: string; commit: string };
	expect(data.overall).toBe("PUSHED");
	expect(remoteHead(f.work)).toBe(data.commit);
	expect(git(f.work, ["diff-tree", "--no-commit-id", "--name-only", "-r", data.commit]).trim().split("\n").sort()).toEqual(PATHS);
	const after = await listing(f.work);
	// Same ids and same lease expiry: neither renewed, replaced nor completed.
	expect(after.claimed).toEqual(before.claimed);
	expect(holderPaths(after.claimed, AUTHOR)).toEqual(["owned.txt"]);
	expect(holderPaths(after.claimed, PEER)).toEqual(["elsewhere.txt"]);
	// Only the two paths the author lacked were taken, and both were returned.
	expect(holderPaths(after.completed, AUTHOR)).toEqual(["peer.txt", "untouched.txt"]);
	expect(after.completed.length).toBe(2);
	expect(after.ready).toEqual([]);
	expect(after.canceled).toEqual([]);
});

test("LANDHOLDS1 exact-parent publishes the reviewed SHA, returns only its acquired claim, and leaves the borrowed hold unchanged", async () => {
	const f = exactParentSetup();
	git(f.work, ["switch", "-q", "reviewed"]);
	writeFileSync(join(f.work, "owned.txt"), CHANGED["owned.txt"]!);
	git(f.work, ["add", "--", "owned.txt"]);
	const tree = git(f.work, ["write-tree"]).trim();
	const reviewed = git(f.work, ["commit-tree", tree, "-p", f.base, "-m", "feat(land): two exact-parent holds [test]"]).trim();
	git(f.work, ["switch", "-q", "main"]);
	await hold(f.work, AUTHOR, "owned.txt");
	await hold(f.work, PEER, "elsewhere.txt");
	const before = await listing(f.work);

	const run = command(f.work, ["--exact-parent", reviewed, "--apply", "--yes"], [], { amDir: f.fakeBin, gitEnv: f.env });

	expect(run.status, JSON.stringify(run.body)).toBe(0);
	expect(remoteHead(f.work)).toBe(reviewed);
	const after = await listing(f.work);
	expect(after.claimed).toEqual(before.claimed);
	expect(holderPaths(after.completed, AUTHOR)).toEqual(["reviewed.txt"]);
	expect(after.completed.length).toBe(1);
	expect(after.ready).toEqual([]);
	expect(after.canceled).toEqual([]);
});

test("LANDHOLDS1 a land refused after it acquired leaves no hold behind", async () => {
	const f = threeChangedPaths();
	rejectPush(f.work);
	const base = remoteHead(f.work);

	const run = runLand(f);

	expect(run.status).toBe(1);
	expect(responseCode(run.body), JSON.stringify(run.body)).toBe("LAND_PUBLICATION_REFUSED");
	expect(remoteHead(f.work)).toBe(base);
	const after = await listing(f.work);
	// The refusal came after acquisition (all three were taken) and every one was returned: nothing is claimed.
	expect(after.claimed).toEqual([]);
	expect(after.ready).toEqual([]);
	expect(after.canceled).toEqual([]);
	expect(holderPaths(after.completed, AUTHOR)).toEqual(PATHS);
	for (const path of PATHS) expect(readFileSync(join(f.work, path), "utf8")).toBe(CHANGED[path]!);
});

test("LANDHOLDS1 a land refused after it acquired keeps the author's and a peer's existing holds and returns only its new ones", async () => {
	const f = threeChangedPaths();
	rejectPush(f.work);
	await hold(f.work, AUTHOR, "owned.txt", "peer.txt");
	await hold(f.work, PEER, "elsewhere.txt");
	const before = await listing(f.work);
	const base = remoteHead(f.work);

	const run = runLand(f);

	expect(responseCode(run.body), JSON.stringify(run.body)).toBe("LAND_PUBLICATION_REFUSED");
	expect(remoteHead(f.work)).toBe(base);
	const after = await listing(f.work);
	expect(after.claimed).toEqual(before.claimed);
	expect(holderPaths(after.claimed, AUTHOR)).toEqual(["owned.txt", "peer.txt"]);
	expect(holderPaths(after.claimed, PEER)).toEqual(["elsewhere.txt"]);
	expect(holderPaths(after.completed, AUTHOR)).toEqual(["untouched.txt"]);
	expect(after.completed.length).toBe(1);
	expect(after.ready).toEqual([]);
	expect(after.canceled).toEqual([]);
});
