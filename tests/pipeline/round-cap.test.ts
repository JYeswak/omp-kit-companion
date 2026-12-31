import { expect, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS, runFixtureAsync } from "../cli/fixture-process.ts";
import { makeHarness, type Harness } from "./harness.ts";

const terminal = JSON.parse(readFileSync(join(import.meta.dir, "fixtures", "fixture-blocked.json"), "utf8"));
const boxes = [
	"- [ ] [a] [build] control: preserve the test output: `true` -> rc 0",
	"- [ ] [b] [build] planted: reject the invalid fixture: `false` -> rc 1",
];
const bead = "kit-round";
const children = ["kit-round.1", "kit-round.2"];
const diskWait = { PIPELINE_DISK_NEED_BYTES: "1024", PIPELINE_FAKE_FREE_BYTES: "0" };

function ledger(h: Harness, id: string, suffix: string, attempt: number): string {
	const path = join(h.resultDir, `${id}${suffix}.json`);
	writeFileSync(path, JSON.stringify({ ...terminal, bead: id, repo: h.repo, parent: h.parent, attempt }));
	return path;
}

async function retry(archived: number[] = [1], active: number | null = 2) {
	const h = await makeHarness();
	h.mkBead(bead, { boxes });
	for (const n of archived) ledger(h, bead, `.attempt${n}`, n);
	const current = active === null ? null : ledger(h, bead, "", active);
	const flags = { "--bead": bead, "--repo": h.repo, "--parent": h.parent, "--new-attempt": true as const };
	return { h, current, flags };
}

function editParent(h: Harness, extra: Record<string, unknown>): void {
	const path = h.beadFile(bead);
	const [row] = JSON.parse(readFileSync(path, "utf8"));
	writeFileSync(path, JSON.stringify([{ ...row, ...extra }]));
}

function makeChildren(h: Harness, secondBox = boxes[1]!): Record<string, string> {
	h.mkBead(children[0]!, { boxes: [boxes[0]!] });
	h.mkBead(children[1]!, { boxes: [secondBox] });
	editParent(h, { dependents: children.map(id => ({ id, dependency_type: "parent-child" })) });
	return { "--split-into": children.join(","), "--planning-miss": "[b] The invalid fixture required the import subsystem, not just the test runner" };
}

function expectRefused(h: Harness, result: { code: number }, detail: string): void {
	expect(result.code, JSON.stringify(result)).not.toBe(0);
	expect(JSON.stringify(result)).toContain(detail);
	expect(h.calls("omp")).toEqual([]);
	expect(h.calls("br").some(line => line.startsWith("br update "))).toBe(false);
}

test("cap refuses a third or later dispatch without changing the live ledger", async () => {
	for (const archives of [[1], [1, 3]]) {
		const attempt = archives.length === 1 ? 3 : 7; // In-run builder rework can skip archive numbers.
		const { h, current, flags } = await retry(archives, attempt);
		const before = readFileSync(current!, "utf8");
		expectRefused(h, await h.run("run", flags, diskWait), "oversize-justified");
		expect(readFileSync(current!, "utf8")).toBe(before);
		expect(existsSync(join(h.resultDir, `${bead}.attempt${attempt}.json`))).toBe(false);
	}
}, fixtureDeadlineS(8) * 1000);

test("cap allows the second dispatch even if the first ran several builder rounds", async () => {
	const { h, current, flags } = await retry([], 5);
	const result = await h.run("run", flags, diskWait);
	expect(result.code, JSON.stringify(result)).toBe(0);
	expect(JSON.parse(readFileSync(current!, "utf8")).attempt).toBe(6);
}, fixtureDeadlineS(8) * 1000);

test("cap does not reset when an archive is present but the live ledger is missing", async () => {
	const { h, flags } = await retry([1, 4], null);
	const { "--new-attempt": _, ...plain } = flags;
	expectRefused(h, await h.run("run", plain, diskWait), "--new-attempt");
	expectRefused(h, await h.run("run", flags, diskWait), "oversize-justified");
	expect(existsSync(join(h.resultDir, `${bead}.json`))).toBe(false);
}, fixtureDeadlineS(8) * 1000);

test("cap requires a substantive oversize note and records the admitted reason", async () => {
	const { h, current, flags } = await retry();
	editParent(h, { description: "oversize-justified:" });
	expectRefused(h, await h.run("run", flags, diskWait), "oversize-justified");
	const why = "The parser change and migration must ship atomically under one rollback";
	editParent(h, { description: `plant-parent: work.txt one\npaths: work.txt\noversize-justified: ${why}` });
	const result = await h.run("run", flags, diskWait);
	expect(result.data["state"], JSON.stringify(result)).toBe("DEFERRED:admit:disk");
	expect(JSON.parse(readFileSync(current!, "utf8")).attempt).toBe(3);
	expect(readFileSync(join(h.resultDir, `${bead}.attempt2.json`), "utf8")).toContain(why);
}, fixtureDeadlineS(8) * 1000);

test("split admits a retry with the parent boxes preserved across linked children", async () => {
	const { h, current, flags } = await retry([1, 3], 7);
	const split = makeChildren(h);
	// A child's proof may be ticked; the obligation itself must not change.
	h.mkBead(children[0]!, { boxes: [boxes[0]!.replace("[ ]", "[x]")] });
	const result = await runFixtureAsync([process.execPath, join(import.meta.dir, "../../src/cli.ts"), "pipeline", "run",
		"--json", ...Object.entries({ ...flags, ...split }).flatMap(([flag, value]) => value === true ? [flag] : [flag, value])],
	{ cwd: h.repo, env: { ...h.env, ...diskWait }, floor_s: 8 });
	const output = new TextDecoder().decode(result.stdout);
	expect(result.rc, `${output}\n${new TextDecoder().decode(result.stderr)}`).toBe(0);
	expect(JSON.parse(output).data.state, output).toBe("DEFERRED:admit:disk");
	expect(JSON.parse(readFileSync(current!, "utf8")).attempt).toBe(8);
	const record = `why planning missed the size: ${split["--planning-miss"]}`;
	expect(readFileSync(join(h.resultDir, `${bead}.attempt7.json`), "utf8")).toContain(record);
	expect(h.calls("br").some(line => line.startsWith(`br comments add ${bead} `) && line.includes(record))).toBe(true);
}, fixtureDeadlineS(8) * 1000);

test("split requires evidence from a real parent box and actual child links", async () => {
	const { h, flags } = await retry();
	const split = makeChildren(h);
	expectRefused(h, await h.run("run", { ...flags, "--split-into": split["--split-into"]! }, diskWait), "--planning-miss");
	expectRefused(h, await h.run("run", { ...flags, ...split, "--planning-miss": "[q] Evidence from an unrelated box" }, diskWait), "[q]");
	editParent(h, { dependents: [] });
	expectRefused(h, await h.run("run", { ...flags, ...split }, diskWait), "parent-child");
}, fixtureDeadlineS(8) * 1000);

test("shrunk or missing acceptance names the unchanged obligation that was lost", async () => {
	const { h, current, flags } = await retry();
	const split = makeChildren(h, boxes[1]!.replace("rc 1", "rc 0"));
	const before = readFileSync(current!, "utf8");
	expectRefused(h, await h.run("run", { ...flags, ...split }, diskWait), "[b]");
	h.mkBead(children[1]!, { boxes: [] });
	expectRefused(h, await h.run("run", { ...flags, ...split }, diskWait), "[b]");
	expect(readFileSync(current!, "utf8")).toBe(before);
	expect(h.calls("br").some(line => line.startsWith(`br comments add ${bead} `))).toBe(false);
}, fixtureDeadlineS(8) * 1000);

test("shrunk parent criteria between dispatches do not erase the first dispatch's obligations", async () => {
	const { h, flags } = await retry([], null);
	const { "--new-attempt": _, ...fresh } = flags;
	const first = await h.run("run", fresh, diskWait);
	expect(first.data["state"], JSON.stringify(first)).toBe("DEFERRED:admit:disk");
	const path = join(h.resultDir, `${bead}.json`);
	const recorded = JSON.parse(readFileSync(path, "utf8"));
	writeFileSync(path, JSON.stringify({ ...recorded, state: "BLOCKED:fixture" }));
	editParent(h, { acceptance_criteria: boxes[0] });
	const split = makeChildren(h, boxes[1]!.replace("rc 1", "rc 0"));
	expectRefused(h, await h.run("run", { ...flags, ...split }, diskWait), "change original acceptance [b]");
}, fixtureDeadlineS(8) * 1000);

test("stats lists affected beads by dispatch count, ignoring gaps in builder rounds", async () => {
	const { h } = await retry([1, 3], 7);
	for (const attempt of [1, 2, 5, 9]) ledger(h, "kit-all-archived", `.attempt${attempt}`, attempt);
	ledger(h, "kit-single", "", 12);
	const result = await h.run("stats", { "--result-root": h.resultDir });
	expect(result.data["beadsAtRoundCap"]).toEqual([{ bead: "kit-all-archived", attempts: 4 }, { bead, attempts: 3 }]);
	expect(result.data["text"]).toContain("beads >=3 attempts: 2 (kit-all-archived=4, kit-round=3)");
}, fixtureDeadlineS(8) * 1000);
