import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import type { OwnedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

// TASTEMEASURE1 (ompkit-49tx4). The vendored extract-taste is pinned by NOTICE:
// every row's sha256 is recomputed from the bytes beside it, and step 4 must
// name the measure command. TASTE_PLANT_PARENT is the planted form: the same
// assertions run against that ref's skill tree, which has no vendor directory,
// so the NOTICE existence assertion fails (never a bare ENOENT).
const REPO_ROOT = resolve(import.meta.dir, "../..");
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

let parent: OwnedTmp | undefined;
let skillRoot = resolve(import.meta.dir, "../../skills/frontend-foundations");
const parentRef = process.env.TASTE_PLANT_PARENT?.trim() || undefined;
if (parentRef !== undefined) {
	parent = ownedTmp("taste-parent");
	const tarPath = join(parent.path, "parent.tar");
	const archived = runFixture(
		["git", "-C", REPO_ROOT, "archive", "--format=tar", `--output=${tarPath}`, parentRef, "skills/frontend-foundations"],
		{ cwd: REPO_ROOT, floor_s: fixtureDeadlineS(60) },
	);
	expect(archived.rc, text(archived.stderr)).toBe(0);
	const extracted = runFixture(["tar", "-xf", tarPath, "-C", parent.path], { cwd: parent.path, floor_s: fixtureDeadlineS(60) });
	expect(extracted.rc, text(extracted.stderr)).toBe(0);
	skillRoot = join(parent.path, "skills", "frontend-foundations");
}

afterAll(() => {
	parent?.cleanup();
});

const VENDOR = join(skillRoot, "vendor", "extract-taste");
const NOTICE = join(VENDOR, "NOTICE");
const NOTICE_ROW = /^ {2}([0-9a-f]{64}) {2}(\S+)$/gm;
const MEASURE_SHA256 = "a637a3c2751fd522b94d049128838bd3e371573e731c875eb79b7aa43e0d8040";

test("TASTEMEASURE1: the vendored extract-taste matches NOTICE and step 4 names the measure command", () => {
	expect(existsSync(NOTICE)).toBe(true);
	const notice = readFileSync(NOTICE, "utf8");
	expect(notice).toContain("https://github.com/ibelick/skills");
	expect(notice).toContain("aa3806d9817883d1c9d7a0a31d14d22d2da06571");
	expect(notice).toContain("MIT");
	expect(notice).toContain("Julien Thibeaut");
	const rows = [...notice.matchAll(NOTICE_ROW)].map(match => ({ sha256: match[1], file: match[2] }));
	expect(rows.map(row => row.file).sort()).toEqual([
		"LICENSE",
		"PROCEDURE.md",
		"canvas/canvas.js",
		"canvas/index.html",
		"measure.mjs",
	]);
	for (const row of rows) {
		const path = join(VENDOR, row.file);
		expect(existsSync(path), `${row.file} is named in NOTICE`).toBe(true);
		expect(createHash("sha256").update(readFileSync(path)).digest("hex"), `${row.file} matches its NOTICE sha256`).toBe(row.sha256);
	}
	expect(rows.find(row => row.file === "measure.mjs")?.sha256).toBe(MEASURE_SHA256);
	const skill = readFileSync(join(skillRoot, "SKILL.md"), "utf8").replace(/\s+/g, " ");
	expect(skill).toContain("4. **Write the picked direction's system down before building");
	expect(skill).toContain("node <skill>/vendor/extract-taste/measure.mjs site <url> <tmp>");
	expect(skill).toContain("node <skill>/vendor/extract-taste/measure.mjs image <file> <tmp>");
	expect(skill).toContain("node <skill>/vendor/extract-taste/measure.mjs check taste/<slug>/index.html <tmp>");
	expect(skill).toContain("vendor/extract-taste/PROCEDURE.md");
});
