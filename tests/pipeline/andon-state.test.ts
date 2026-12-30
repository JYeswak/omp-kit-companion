/**
 * FLOORANDON1a (ompkit-pyvf9): the andon stop-file state and its CLI route.
 *
 * Control: a stop is a file under `<result-dir>/andon`, the first record survives a second stop,
 * a repeat stop writes ALL, status fails closed on a hand-written ALL and trusts no invalid `at`,
 * and the real CLI routes `pipeline andon`.
 * Planted: the module under test is loaded by the harness through PIPELINE_MODULE, and the parent's
 * `pipelineCommand` has no andon verb, so every case here gets the parent's MISSING_ARGUMENT
 * refusal instead of a stop and fails on its assertions.
 */
import { expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS, runFixture } from "../cli/fixture-process.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { COMMANDS } from "../../src/commands.ts";
import { andonDir, lineStopped, readAndon } from "../../src/pipeline-andon.ts";
import { makeHarness } from "./harness.ts";
import type { Harness } from "./harness.ts";

const ROOT = join(import.meta.dir, "..", "..");

type Countermeasure = { bead: string; state: string | null };
type StopRow = { key: string; since: string; why: string; countermeasure: Countermeasure | null };
type StatusData = {
	overall: string;
	day: string;
	all_stopped: boolean;
	stopped: StopRow[];
	capacity_held: number;
	stops_today: number;
	releases_today: number;
	mean_time_to_restore_s: number | null;
	repeat_stops_today: number;
	unreadable: string | null;
	text: string;
};
type StopData = { overall: string; key: string; since: string; why: string; bead: string | null; state: string | null; repeat: boolean; text: string };

/** The harness hands `data` back as Record<string, unknown>; these helpers are the one place a case declares the shape it asserts field by field. */
const asStatus = (data: Record<string, unknown>): StatusData => data as unknown as StatusData;
const asStop = (data: Record<string, unknown>): StopData => data as unknown as StopData;

function logRows(dir: string): Record<string, unknown>[] {
	const path = join(dir, "log.jsonl");
	if (!existsSync(path)) return [];
	const rows: Record<string, unknown>[] = [];
	for (const line of readFileSync(path, "utf8").split("\n")) {
		if (line.trim() === "") continue;
		try {
			rows.push(JSON.parse(line) as Record<string, unknown>);
		} catch {
			rows.push({ unparsable: true });
		}
	}
	return rows;
}

function stopFile(dir: string, key: string): Record<string, unknown> {
	return JSON.parse(readFileSync(join(dir, key), "utf8")) as Record<string, unknown>;
}

function status(h: Harness, flags: Record<string, string | true> = {}): Promise<{ code: number; data: Record<string, unknown> }> {
	return h.run("andon status", { "--result-dir": h.resultDir, "--repo": h.repo, ...flags });
}

function stop(h: Harness, flags: Record<string, string | true>): Promise<{ code: number; data: Record<string, unknown> }> {
	return h.run("andon stop", { "--result-dir": h.resultDir, ...flags });
}

test("a stop writes the bead record; the second stop keeps the first record byte for byte and logs one duplicate", async () => {
	const h = await makeHarness();
	const andon = join(h.resultDir, "andon");
	const first = await stop(h, { "--bead": "kit-b1", "--state": "BLOCKED:rework", "--class": "rework" });
	expect(first.code).toBe(0);
	expect(asStop(first.data).overall).toBe("CHANGED");
	const firstBytes = readFileSync(join(andon, "kit-b1"), "utf8");
	const record = stopFile(andon, "kit-b1");
	expect(record["event"]).toBe("stop");
	expect(record["key"]).toBe("kit-b1");
	expect(record["bead"]).toBe("kit-b1");
	expect(record["state"]).toBe("BLOCKED:rework");
	expect(record["class"]).toBe("rework");
	expect(record["repeat"]).toBe(false);
	expect(String(record["at"])).toMatch(/^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$/);

	const second = await stop(h, { "--bead": "kit-b1", "--state": "BLOCKED:rework" });
	expect(second.code).toBe(0);
	expect(asStop(second.data).overall).toBe("UNCHANGED");
	expect(readFileSync(join(andon, "kit-b1"), "utf8")).toBe(firstBytes);
	const rows = logRows(andon);
	expect(rows.filter((row) => row["event"] === "stop").length).toBe(2);
	expect(rows.filter((row) => row["duplicate"] === true).length).toBe(1);

	const listed = await status(h);
	const data = asStatus(listed.data);
	expect(listed.code).toBe(0);
	expect(data.all_stopped).toBe(false);
	expect(data.capacity_held).toBe(1);
	expect(data.stops_today).toBe(1);
	expect(data.stopped.map((row) => row.key)).toEqual(["kit-b1"]);
	expect(data.stopped[0]?.since).toBe(String(record["at"]));
	// The atomic write links a dot-named temporary and unlinks it: no leftover may read as a stop.
	expect(readdirSync(andon).filter((name) => name.startsWith("."))).toEqual([]);
}, fixtureDeadlineS(60) * 1000);

test("a repeat stop writes ALL instead of the bead file and one release restores the line", async () => {
	const h = await makeHarness();
	const andon = join(h.resultDir, "andon");
	expect((await stop(h, { "--bead": "kit-b1", "--state": "BLOCKED:rework" })).code).toBe(0);
	const repeated = await stop(h, { "--bead": "kit-b1", "--state": "BLOCKED:rework", "--repeat": true });
	expect(repeated.code).toBe(0);
	const repeatedData = asStop(repeated.data);
	expect(repeatedData.overall).toBe("CHANGED");
	expect(repeatedData.key).toBe("ALL");
	const all = stopFile(andon, "ALL");
	expect(all["key"]).toBe("ALL");
	expect(all["bead"]).toBe("kit-b1");
	expect(all["repeat"]).toBe(true);
	// The bead's own stop is untouched: only ALL can be released to restore the line.
	expect(stopFile(andon, "kit-b1")["repeat"]).toBe(false);

	const data = asStatus((await status(h)).data);
	expect(data.all_stopped).toBe(true);
	expect(data.capacity_held).toBe(1);
	expect(data.repeat_stops_today).toBe(1);
	expect(data.stopped.map((row) => row.key)).toEqual(["ALL", "kit-b1"]);
}, fixtureDeadlineS(60) * 1000);

test("a refused flag set writes nothing: no andon dir appears for either/both of --bead and --all, a bead without --state, a reserved or escaping key", async () => {
	const h = await makeHarness();
	const andon = join(h.resultDir, "andon");
	const refusals: Record<string, string | true>[] = [
		{},
		{ "--bead": "kit-b1", "--all": true, "--state": "BLOCKED:x" },
		{ "--bead": "kit-b1" },
		{ "--bead": "ALL", "--state": "BLOCKED:x" },
		{ "--bead": "log.jsonl", "--state": "BLOCKED:x" },
		{ "--bead": "../x", "--state": "BLOCKED:x" },
	];
	for (const flags of refusals) {
		const refused = await stop(h, flags);
		expect(refused.code).toBe(2);
		expect(refused.data["overall"]).toBe("REFUSED");
		expect(existsSync(andon)).toBe(false);
	}
	// --all with a sentence is the seat's own hand-written stop, not a JSON record.
	const manual = await stop(h, { "--all": true, "--why": "the rework class is still landing" });
	expect(manual.code).toBe(0);
	expect(readFileSync(join(andon, "ALL"), "utf8")).toBe("the rework class is still landing");
	const data = asStatus((await status(h)).data);
	expect(data.all_stopped).toBe(true);
	expect(data.capacity_held).toBe(0);
	expect(data.stopped[0]?.key).toBe("ALL");
	expect(data.stopped[0]?.why).toBe("manual: the rework class is still landing");
}, fixtureDeadlineS(60) * 1000);

test("status fails closed on a hand-written ALL, counts only regular bead files, and takes an invalid at from the mtime", async () => {
	const h = await makeHarness();
	const andon = join(h.resultDir, "andon");
	mkdirSync(andon, { recursive: true });
	writeFileSync(join(andon, "ALL"), "stop everything: the conveyor is repeating itself\n");
	// Schema-invalid JSON that still contains `at`: never trust the timestamp inside it.
	writeFileSync(join(andon, "kit-b1"), `${JSON.stringify({ at: "1999-01-01T00:00:00Z", event: "stop" })}\n`);
	const mtime = Date.parse("2026-12-01T02:03:04Z") / 1000;
	utimesSync(join(andon, "kit-b1"), mtime, mtime);
	// An interrupted write is never a stop, and the log is not a stop either.
	writeFileSync(join(andon, ".kit-b2.tmp.1"), JSON.stringify({ at: "2026-12-10T00:00:00Z", event: "stop", key: "kit-b2" }));
	const day = new Date().toISOString().slice(0, 10);
	writeFileSync(join(andon, "log.jsonl"), `${JSON.stringify({ at: `${day}T00:00:01Z`, event: "release", key: "kit-b0", stopped_s: 60 })}\nnot json at all\n`);

	const listed = await status(h);
	expect(listed.code).toBe(0);
	const data = asStatus(listed.data);
	expect(data.all_stopped).toBe(true);
	expect(data.capacity_held).toBe(1);
	expect(data.stopped.map((row) => row.key)).toEqual(["ALL", "kit-b1"]);
	expect(data.stopped[0]?.why.startsWith("manual: ")).toBe(true);
	expect(data.stopped[1]?.since).toBe("2026-12-01T02:03:04Z");
	expect(data.stopped[1]?.why.startsWith("manual: ")).toBe(true);
	expect(data.releases_today).toBe(1);
	expect(data.mean_time_to_restore_s).toBe(60);
	// The one-line summary is andon.py's, and each stop gets one STOPPED line.
	expect(data.text.split("\n")[0]).toContain(`${day}: 2 stopped; stops today 0 (repeats 0); releases 1`);
	expect(data.text.split("\n").filter((line) => line.trimStart().startsWith("STOPPED ")).length).toBe(2);
}, fixtureDeadlineS(60) * 1000);

test("an unreadable stop file still stops the line as manual, and an andon dir that cannot be listed is unreadable", async () => {
	const h = await makeHarness();
	const andon = join(h.resultDir, "andon");
	mkdirSync(andon, { recursive: true });
	writeFileSync(join(andon, "kit-b1"), "hand written\n");
	chmodSync(join(andon, "kit-b1"), 0o000);
	try {
		const data = asStatus((await status(h)).data);
		expect(data.capacity_held).toBe(1);
		expect(data.stopped[0]?.why).toBe("manual: unreadable");
		expect(data.stopped[0]?.since).toMatch(/^[0-9]{4}-[0-9]{2}-[0-9]{2}T/);
	} finally {
		chmodSync(join(andon, "kit-b1"), 0o644);
	}
	chmodSync(andon, 0o000);
	try {
		const data = asStatus((await status(h)).data);
		expect(data.unreadable).not.toBeNull();
		// The fail-closed seam a caller reads: an unlistable andon dir means stopped, not free.
		expect(lineStopped(readAndon(andonDir(h.resultDir)))).toBe(true);
	} finally {
		chmodSync(andon, 0o755);
	}
}, fixtureDeadlineS(60) * 1000);

test("a listable but unsearchable Andon directory never clears ALL", async () => {
	const h = await makeHarness();
	const dir = andonDir(h.resultDir);
	expect((await stop(h, { "--all": true, "--why": "operator hold" })).code).toBe(0);
	expect(lineStopped(readAndon(dir))).toBe(true);
	chmodSync(dir, 0o400);
	try {
		expect(readdirSync(dir)).toContain("ALL");
		const result = await status(h);
		expect(asStatus(result.data).unreadable).toContain("EACCES");
		expect(lineStopped(readAndon(dir))).toBe(true);
	} finally {
		chmodSync(dir, 0o755);
	}
}, fixtureDeadlineS(60) * 1000);

test("status reports countermeasures recorded by stop and preserves an unreadable tracker state", async () => {
	const h = await makeHarness();
	const andon = join(h.resultDir, "andon");
	mkdirSync(andon, { recursive: true });
	h.mkBead("kit-b9", { status: "closed" });
	const at = "2026-12-10T01:02:03Z";
	expect((await stop(h, { "--bead": "kit-b1", "--state": "BLOCKED:rework", "--countermeasure": "kit-b9" })).code).toBe(0);
	// A legacy log row cannot bind a countermeasure to the current stop, even at the same timestamp.
	writeFileSync(join(andon, "kit-b2"), JSON.stringify({ at, event: "stop", key: "kit-b2", bead: "kit-b2", state: "BLOCKED:load", class: "load", repeat: false, why: "kit-b2 ended BLOCKED:load" }));
	writeFileSync(join(andon, "log.jsonl"), `${JSON.stringify({ at, event: "stop", key: "kit-b2", bead: "kit-b2", countermeasure: "kit-b9" })}\n`);
	// kit-b3 names a countermeasure the tracker cannot show: reported with no state, never guessed.
	writeFileSync(join(andon, "kit-b3"), JSON.stringify({ at, event: "stop", key: "kit-b3", bead: "kit-b3", state: "BLOCKED:x", class: "x", repeat: false, why: "kit-b3 ended BLOCKED:x", countermeasure: "kit-missing" }));

	const data = asStatus((await status(h)).data);
	const byKey = new Map(data.stopped.map((row) => [row.key, row]));
	expect(byKey.get("kit-b1")?.countermeasure).toEqual({ bead: "kit-b9", state: "closed" });
	expect(byKey.get("kit-b2")?.countermeasure).toBeNull();
	expect(byKey.get("kit-b3")?.countermeasure).toEqual({ bead: "kit-missing", state: null });
	expect(data.text).toContain("[countermeasure kit-b9: closed]");
}, fixtureDeadlineS(60) * 1000);

test("status never borrows a countermeasure from a different stop or a duplicate", async () => {
	const h = await makeHarness();
	const andon = join(h.resultDir, "andon");
	mkdirSync(andon, { recursive: true });
	h.mkBead("kit-old", { status: "closed" });
	const at = "2026-12-10T01:02:03Z";
	const current = { at, event: "stop", key: "kit-b1", bead: "kit-b1", state: "BLOCKED:load", class: "load", repeat: false, why: "current stop" };
	writeFileSync(join(andon, current.key), JSON.stringify(current));
	writeFileSync(join(andon, "log.jsonl"), [
		{ ...current, at: "2026-12-09T01:02:03Z", countermeasure: "kit-old" },
		{ ...current, bead: "kit-other", countermeasure: "kit-old" },
		{ ...current, duplicate: true, countermeasure: "kit-old" },
	].map((row) => JSON.stringify(row)).join("\n") + "\n");
	const result = await status(h);
	expect(result.code).toBe(0);
	expect(asStatus(result.data).stopped[0]?.countermeasure).toBeNull();
}, fixtureDeadlineS(60) * 1000);

test("tracker status only accepts an exact unambiguous countermeasure in the requested repo", async () => {
	const h = await makeHarness();
	const countermeasure = "kit-fix";
	h.registerTracker(h.repo, [countermeasure]);
	expect((await stop(h, { "--bead": "kit-b1", "--state": "BLOCKED:x", "--countermeasure": countermeasure })).code).toBe(0);
	const report = async (repo: string) => asStatus((await status(h, { "--repo": repo })).data).stopped[0]?.countermeasure;
	const row = { id: countermeasure, status: "closed" };
	for (const response of [[{ ...row, id: "other-fix" }], [row, row], { status: "closed" }]) {
		writeFileSync(h.beadFile(countermeasure), JSON.stringify(response));
		expect(await report(h.repo)).toEqual({ bead: countermeasure, state: null });
	}
	writeFileSync(h.beadFile(countermeasure), JSON.stringify([row]));
	expect(await report(h.repo)).toEqual({ bead: countermeasure, state: "closed" });
	expect(await report(join(h.repo, "missing"))).toEqual({ bead: countermeasure, state: null });
}, fixtureDeadlineS(60) * 1000);

test("the grammar still routes pipeline serve, and pipeline andon is one argument after it", () => {
	const pipeline = COMMANDS.find((command) => command.name === "pipeline");
	expect(pipeline).toBeDefined();
	const names = (pipeline?.subcommands ?? []).map((command) => command.name);
	expect(names).toContain("serve");
	expect(names).toContain("andon");
	expect(names.indexOf("andon")).toBeGreaterThan(names.indexOf("stats"));
	const andon = (pipeline?.subcommands ?? []).find((command) => command.name === "andon");
	expect(andon?.argument).toBe("stop|release|status");
	expect(andon?.maxArguments).toBe(1);
	expect(andon?.runnable).toBe(false);
});

/** The kit envelope carries `data`; the shape is checked as an object here and declared by asStatus/asStop above. */
function envelopeData(stdout: Uint8Array): Record<string, unknown> {
	const parsed = JSON.parse(new TextDecoder().decode(stdout)) as Record<string, unknown>;
	const data = parsed["data"];
	if (data === null || typeof data !== "object") throw new Error(`kit envelope has no data object: ${JSON.stringify(parsed).slice(0, 200)}`);
	return data as Record<string, unknown>;
}

/** Error codes of the kit envelope (a --json refusal writes them to stdout, not stderr). */
function envelopeErrorCodes(stdout: Uint8Array): string[] {
	const parsed = JSON.parse(new TextDecoder().decode(stdout)) as Record<string, unknown>;
	const errors = parsed["errors"];
	if (!Array.isArray(errors)) return [];
	return errors.map((error) => (error !== null && typeof error === "object" && "code" in error ? String(error.code) : ""));
}

test("the real CLI routes pipeline andon: status is empty, stop creates the file, status lists it, and an unknown verb is non-zero", () => {
	const scratch = ownedTmp("andon-cli");
	const resultDir = join(scratch.path, "results");
	mkdirSync(resultDir, { recursive: true });
	const env = { ...process.env };
	const cli = (args: string[]) => runFixture(["bun", "run", "--no-env-file", "--config=/dev/null", join(ROOT, "src", "cli.ts"), "pipeline", "andon", ...args, "--result-dir", resultDir, "--json"], { cwd: ROOT, env, floor_s: 30 });

	const empty = cli(["status"]);
	expect(empty.rc).toBe(0);
	const emptyData = asStatus(envelopeData(empty.stdout));
	expect(emptyData.overall).toBe("OK");
	expect(emptyData.stopped).toEqual([]);
	expect(emptyData.capacity_held).toBe(0);

	const stopped = cli(["stop", "--bead", "kit-b1", "--state", "BLOCKED:rework"]);
	expect(stopped.rc).toBe(0);
	const stopData = asStop(envelopeData(stopped.stdout));
	expect(stopData.overall).toBe("CHANGED");
	expect(existsSync(join(resultDir, "andon", "kit-b1"))).toBe(true);

	const listed = cli(["status"]);
	expect(listed.rc).toBe(0);
	const listedData = asStatus(envelopeData(listed.stdout));
	expect(listedData.stopped.map((row) => row.key)).toEqual(["kit-b1"]);

	const unknown = cli(["frobnicate"]);
	expect(unknown.rc).not.toBe(0);
	expect(envelopeErrorCodes(unknown.stdout)).toContain("ANDON_REFUSED");
}, fixtureDeadlineS(120) * 1000);
