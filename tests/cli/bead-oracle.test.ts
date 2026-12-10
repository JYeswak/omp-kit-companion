// BEADORACLE1 (ompkit-apirm): the census over every bead's acceptance, pinned by behaviour rather than by
// prose. The oracle decides, for each bead, whether `omp-kit verify` could ever judge it: NO_BOXES when the
// acceptance has no box, NO_EXPECT when a box's command carries no `-> expected`, LANDED_UNKNOWN when an
// in_review bead names no sha that is an ancestor of the target revision. PATH_ABSENT is reported and never
// fails on its own, because a build bead legitimately cites the file it will create.
//
// Spawns go through kitlib `runSync` and the scratch root through kitlib `ownedTmp`: the preflight refuses a
// raw `Bun.spawnSync` (raw-spawn) and a raw `mkdtempSync` (tempsafe) in a test, and it is right to.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { runSync } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";

afterAll(cleanupAllOwnedTmp);

const root = resolve(import.meta.dir, "../..");
const oracle = join(root, "scripts", "bead-oracle.py");

type Json = Record<string, unknown>;

function asObject(value: unknown, what: string): Json {
	if (value === null || typeof value !== "object" || Array.isArray(value)) throw new Error(`${what}: not an object`);
	return value as Json;
}

function numberAt(obj: Json, key: string): number {
	const value = obj[key];
	if (typeof value !== "number") throw new Error(`${key}: not a number`);
	return value;
}

function findingsOf(report: Json): string[][] {
	const list = report["findings"];
	if (!Array.isArray(list)) throw new Error("findings: not an array");
	return list.map((entry) => {
		const finding = asObject(entry, "finding");
		const causes = finding["causes"];
		if (!Array.isArray(causes) || causes.some((cause) => typeof cause !== "string")) throw new Error("causes: not strings");
		return causes as string[];
	});
}

const decoder = new TextDecoder();
const text = (value: unknown): string =>
	value instanceof Uint8Array ? decoder.decode(value) : typeof value === "string" ? value : "";

function sh(argv: string[], cwd: string) {
	const result = runSync(argv, { cwd, deadline_s: fixtureDeadlineS(120), max_output_bytes: 8 * 1024 * 1024 });
	return { rc: result.rc, out: `${text(result.stdout)}${text(result.stderr)}` };
}

function makeRepo(): { dir: string; db: string } {
	const dir = ownedTmp("bead-oracle-test").path;
	mkdirSync(join(dir, ".beads"), { recursive: true });
	const db = join(dir, ".beads", "beads.db");
	const git = (args: string[]) => {
		const out = sh(["git", "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", ...args], dir);
		expect(out.rc, out.out).toBe(0);
		return out.out;
	};
	git(["init", "-q", "-b", "main"]);
	writeFileSync(join(dir, "README.md"), "fixture\n");
	git(["add", "README.md"]);
	git(["commit", "-qm", "fixture [test]"]);
	return { dir, db };
}

function bead(db: string, dir: string, title: string, acceptance: string): string {
	const created = sh(["br", "--db", db, "create", title, "--description", "fixture bead", "--acceptance", acceptance, "--json"], dir);
	expect(created.rc, created.out).toBe(0);
	const id = asObject(JSON.parse(created.out), "br create")["id"];
	if (typeof id !== "string") throw new Error("br create returned no id");
	return id;
}

test("control: a bead whose every box carries a command and an expected result is not counted", () => {
	const { dir, db } = makeRepo();
	bead(db, dir, "clean bead",
		"- [ ] [a] [build] the fixture runs on a quiet host. `sh tests/fixture-control.sh` -> rc 0\n");
	const out = sh(["python3", oracle, "--repo", dir, "--rev", "HEAD", "--status", "open", "--json"], dir);
	const report = asObject(JSON.parse(out.out), "oracle report");
	const totals = asObject(report["totals"], "totals");
	expect(numberAt(totals, "beads")).toBe(1);
	expect(numberAt(totals, "failing")).toBe(0);
	expect(findingsOf(report)).toEqual([]);
});

test("planted: prose acceptance is NO_BOXES, and a box without `->` is NO_EXPECT", () => {
	const { dir, db } = makeRepo();
	bead(db, dir, "prose acceptance", "It should work when someone gets to it.\n");
	bead(db, dir, "no expected result",
		"- [ ] [a] [build] run the suite. `bun test tests/cli/whatever.test.ts`\n");
	const out = sh(["python3", oracle, "--repo", dir, "--rev", "HEAD", "--status", "open", "--json"], dir);
	const report = asObject(JSON.parse(out.out), "oracle report");
	expect(numberAt(asObject(report["totals"], "totals"), "failing")).toBe(2);
	expect(findingsOf(report).map((causes) => causes.join(",")).sort()).toEqual(["NO_BOXES", "NO_EXPECT"]);
});

test("planted: an in_review bead that names no landed sha is LANDED_UNKNOWN", () => {
	const { dir, db } = makeRepo();
	const id = bead(db, dir, "in review without a sha",
		"- [ ] [a] [build] control. `sh tests/fixture-control.sh` -> rc 0\n");
	const moved = sh(["br", "--db", db, "update", id, "--status", "in_review", "--json"], dir);
	expect(moved.rc, moved.out).toBe(0);
	const out = sh(["python3", oracle, "--repo", dir, "--rev", "HEAD", "--status", "in_review", "--json"], dir);
	const report = asObject(JSON.parse(out.out), "oracle report");
	const findings = findingsOf(report);
	expect(findings).toHaveLength(1);
	expect(findings[0]).toContain("LANDED_UNKNOWN");
});

test("control: the oracle's own selftest passes", () => {
	const out = sh(["python3", oracle, "--selftest"], root);
	expect(out.rc, out.out).toBe(0);
	expect(out.out).toContain("selftest: ok");
});
