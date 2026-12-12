// Affected-test source dependencies: src/land.ts, src/fleet-guard/board-reservations.ts
// LANDHOLDS1 (ompkit-land-holds-owohw box [a]): an ordinary `land --paths` takes the Board holds it lacks in one step
// and, when any needed path is held by another seat, refuses the whole request naming the paths and the holder and
// leaves no new hold behind. Real CLI against a real fixture repository; the Board is the shared out-of-process fake
// (tests/cli/lib/fake-board.ts), observed through its own task listing, never through a return value of the land.
import { expect, setDefaultTimeout, test } from "bun:test";
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BoardReservations, resolveBoardChannel } from "../../src/fleet-guard/board-reservations.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { LAND_DEFAULT_TIMEOUT_MS, command, fixture, git, landArgs, landBoardUrl, remoteHead, responseCode, scratch } from "./private-index-land.helpers.ts";

setDefaultTimeout(Math.max(LAND_DEFAULT_TIMEOUT_MS, Math.round(fixtureDeadlineS(150) * 1000)));

const AUTHOR = "DarkFern"; // the seat the helpers run land as (AGENT_NAME)
const FOREIGN = "OtherSeat";
const PATHS = ["owned.txt", "peer.txt", "untouched.txt"];
const CHANGED: Record<string, string> = {
	"owned.txt": "base owned\nowner change\n",
	"peer.txt": "peer baseline\nowner peer change\n",
	"untouched.txt": "untouched baseline\nowner untouched change\n",
};

// Holds a test places beforehand are real Board claims (not seed-file rows), so a land that completed, renewed or
// replaced one would show in the task listing.
const setupBoard = new BoardReservations({ url: landBoardUrl, stateDir: join(scratch, "land-holds-setup-state"), token: "t" });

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

function refusalText(body: Record<string, unknown>): string {
	return JSON.stringify(body.errors);
}

function runLand(f: { work: string; fakeBin: string }) {
	return command(f.work, landArgs(...PATHS), [], { amDir: f.fakeBin });
}

/** The refused land changed nothing: origin, HEAD and the caller's edits are as they were. */
function expectNothingPublished(work: string, base: string, head: string): void {
	expect(remoteHead(work)).toBe(base);
	expect(git(work, ["rev-parse", "HEAD"]).trim()).toBe(head);
	for (const path of PATHS) expect(readFileSync(join(work, path), "utf8")).toBe(CHANGED[path]!);
}

test("LANDHOLDS1 three needed paths with a foreign hold on the last: the whole land refuses naming all three and the holder, and takes none", async () => {
	const f = threeChangedPaths();
	await hold(f.work, FOREIGN, "untouched.txt");
	const before = await listing(f.work);
	const base = remoteHead(f.work);
	const head = git(f.work, ["rev-parse", "HEAD"]).trim();

	const run = runLand(f);

	expect(run.status).toBe(1);
	expect(responseCode(run.body), JSON.stringify(run.body)).toBe("RESERVATION_HELD_BY_OTHER");
	const text = refusalText(run.body);
	for (const path of PATHS) expect(text, `refusal names ${path}`).toContain(path);
	expect(text).toContain(FOREIGN);
	// Not one reserve, complete or cancel reached the Board: the only task is the foreign hold, byte for byte.
	expect(await listing(f.work)).toEqual(before);
	expect(before.claimed.length).toBe(1);
	expectNothingPublished(f.work, base, head);
});

test("LANDHOLDS1 a healthy author hold is kept and only the deficit is named when another path is foreign-held", async () => {
	const f = threeChangedPaths();
	await hold(f.work, AUTHOR, "owned.txt");
	await hold(f.work, FOREIGN, "untouched.txt");
	const before = await listing(f.work);
	const base = remoteHead(f.work);
	const head = git(f.work, ["rev-parse", "HEAD"]).trim();

	const run = runLand(f);

	expect(responseCode(run.body), JSON.stringify(run.body)).toBe("RESERVATION_HELD_BY_OTHER");
	const text = refusalText(run.body);
	for (const path of ["peer.txt", "untouched.txt"]) expect(text, `refusal names ${path}`).toContain(path);
	expect(text).toContain(FOREIGN);
	// The author's own hold is the same claim (same id, same lease), and no new claim exists for peer.txt.
	const after = await listing(f.work);
	expect(after).toEqual(before);
	expect(holderPaths(after.claimed, AUTHOR)).toEqual(["owned.txt"]);
	expect(holderPaths(after.claimed, FOREIGN)).toEqual(["untouched.txt"]);
	expectNothingPublished(f.work, base, head);
});

test("LANDHOLDS1 a refused land strands nothing: once the foreign hold is released the same request lands, taking and returning all three", async () => {
	const f = threeChangedPaths();
	await hold(f.work, FOREIGN, "untouched.txt");
	const base = remoteHead(f.work);

	const refused = runLand(f);
	expect(responseCode(refused.body), JSON.stringify(refused.body)).toBe("RESERVATION_HELD_BY_OTHER");
	expect(remoteHead(f.work)).toBe(base);

	expect(await setupBoard.release(realpathSync(f.work), FOREIGN, ["untouched.txt"])).toBe(1);
	const landed = runLand(f);

	expect(landed.status, JSON.stringify(landed.body)).toBe(0);
	const data = landed.body.data as { overall: string; commit: string };
	expect(data.overall).toBe("PUSHED");
	expect(remoteHead(f.work)).toBe(data.commit);
	expect(git(f.work, ["diff-tree", "--no-commit-id", "--name-only", "-r", data.commit]).trim().split("\n").sort()).toEqual(PATHS);
	for (const path of PATHS) expect(git(f.work, ["show", `${data.commit}:${path}`])).toBe(CHANGED[path]!);
	// Nothing claimed remains: the refused attempt left no hold that could have blocked, or been mistaken for, this one.
	const after = await listing(f.work);
	expect(after.claimed).toEqual([]);
	expect(holderPaths(after.completed, AUTHOR)).toEqual(PATHS);
});

for (const [kind, exclusive, remaining_seconds] of [["nonexclusive", false, 3600], ["expired", true, 0]] as const) {
	test(`LANDHOLDS1 a ${kind} hold does not supply custody; land acquires and returns its own exclusive hold`, async () => {
		const f = fixture();
		const path = "owned.txt";
		writeFileSync(join(f.work, path), CHANGED[path]!);
		const before = remoteHead(f.work);
		const run = command(f.work, landArgs(path), [{ agent: AUTHOR, path, exclusive, remaining_seconds }], { amDir: f.fakeBin });

		expect(run.status, JSON.stringify(run.body)).toBe(0);
		const landed = remoteHead(f.work);
		expect(landed).not.toBe(before);
		expect(git(f.work, ["show", `${landed}:${path}`])).toBe(CHANGED[path]!);
		const after = await listing(f.work);
		// Seeded advisory/expired rows cannot be completed by the service. Seeing the
		// landed path in completed proves a real exclusive acquisition and settlement.
		expect(holderPaths(after.completed, AUTHOR)).toEqual([path]);
	});
}

test("LANDHOLDS1 a seat that takes a path while the land is acquiring refuses the land, and every claim the land made is returned", async () => {
	const f = threeChangedPaths();
	const base = remoteHead(f.work);
	const head = git(f.work, ["rev-parse", "HEAD"]).trim();
	// The Board hands the next created path to another seat just before the land's create (a lost race).
	const arm = (holder?: string) => fetch(`${landBoardUrl}/__race`, { method: "POST", body: JSON.stringify({ holder }) });
	expect((await arm(FOREIGN)).status).toBe(200);
	let run: { status: number; body: Record<string, unknown> };
	try {
		run = runLand(f);
	} finally {
		await arm(); // never leave the race armed for a later test's create
	}

	expect(run.status).toBe(1);
	expect(responseCode(run.body), JSON.stringify(run.body)).toBe("RESERVATION_HELD_BY_OTHER");
	expect(refusalText(run.body)).toContain(FOREIGN);
	const after = await listing(f.work);
	// The racing seat keeps its claim; the land keeps none: whatever it created is completed, nothing is left claimed, ready or canceled.
	expect(holderPaths(after.claimed, FOREIGN).length).toBe(1);
	expect(holderPaths(after.claimed, AUTHOR)).toEqual([]);
	expect(after.ready).toEqual([]);
	expect(after.canceled).toEqual([]);
	expectNothingPublished(f.work, base, head);
});
