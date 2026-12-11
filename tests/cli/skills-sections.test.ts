/**
 * skills index + skills find --sections: the section-level delivery measured in
 * docs/evidence/skillpick1-20261210 (five whole SKILL.md files 23,857 tokens vs five sections
 * 1,471). The handler shells to the shipped python helpers, so one implementation serves the CLI
 * and the experiment. Fixtures pass --root/--out/--corpus, so nothing reads the live skill homes.
 */
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { runFixtureAsync } from "./fixture-process.ts";

const entry = realpathSync(resolve(import.meta.dir, "../../src/cli.ts"));
let base = "";
let home = "";
let out = "";
let cleanup: () => void = () => {};

function skill(name: string, body: string): void {
	mkdirSync(join(home, name), { recursive: true });
	writeFileSync(join(home, name, "SKILL.md"), body);
}

beforeEach(() => {
	const tmp = ownedTmp("skillpick-sections");
	cleanup = tmp.cleanup;
	base = realpathSync(tmp.path);
	home = join(base, "skills");
	out = join(base, "state");
	skill("alpha", "---\nname: alpha-skill\ndescription: alpha fixes widgets\n---\n\n# Alpha\n\nUse alpha to fix widgets.\n\n## Steps\n\nRun alpha --fix.\n");
	skill("beta", "---\nname: beta-skill\ndescription: beta builds gadgets\n---\n\n# Beta\n\nUse beta to build gadgets.\n");
});
afterEach(() => cleanup());

function cli(args: string[]) {
	return runFixtureAsync([process.execPath, entry, ...args, "--json"], {
		cwd: base, label: "skills", floor_s: 120,
	});
}

test("index builds a corpus and --sections answers with provenance and a small token cost", async () => {
	const built = await cli(["skills", "index", "--root", home, "--out", out]);
	expect(built.rc).toBe(0);
	const body = JSON.parse(new TextDecoder().decode(built.stdout)).data;
	expect(body.sections).toBeGreaterThan(0);
	expect(body.corpus.endsWith("corpus.jsonl")).toBe(true);

	const found = await cli(["skills", "find", "fix widgets with alpha", "--root", home, "--bm25",
		"--limit", "3", "--corpus", body.corpus, "--sections"]);
	expect(found.rc).toBe(0);
	const sections = JSON.parse(new TextDecoder().decode(found.stdout)).data;
	expect(Array.isArray(sections.sections)).toBe(true);
	expect(sections.sections.length).toBeGreaterThan(0);
	expect(sections.sections[0].skill).toBe("alpha-skill");
	expect(typeof sections.sections[0].sha256).toBe("string");
	expect(sections.tokens_est).toBeLessThan(2000);
});

test("--sections without a corpus refuses instead of silently returning whole skills", async () => {
	const r = await cli(["skills", "find", "fix widgets", "--root", home, "--bm25",
		"--corpus", join(base, "absent.jsonl"), "--sections"]);
	expect(r.rc).not.toBe(0);
	expect(new TextDecoder().decode(r.stdout)).toContain("SKILLS_SECTIONS_NO_CORPUS");
});