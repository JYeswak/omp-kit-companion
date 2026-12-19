import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { runSync } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

// Dynamic import only for the plant-parent seam: scripts/plant-parent.sh sets this env var to the
// parent copy of check.mjs so the planted-negative box exercises the before-change gate.
const modPath = process.env.STORYFIRST_CHECK_MODULE ?? "../../skills/frontend-foundations/scripts/check.mjs";
const { checkFrontend } = await import(modPath);

const REF = resolve(import.meta.dir, "../../skills/frontend-foundations/references/foundations.md");

const beat = (n: number) => ({
	finding: `finding ${n}: the verified share rose from 3% to 75%`,
	evidence: `PLAN_btp.md field score, value ${n}`,
	turningPoint: `the owner said "story before pixels"`,
	cost: "two weeks of building the wrong hero",
	visual: "a stepper across July to December that changes the verified share",
});
const story = (overrides: Record<string, unknown> = {}) => ({
	thesis: "Who checked the work went from a guess to 75% of changes.",
	beats: [beat(1), beat(2), beat(3)],
	...overrides,
});
const foundations = () => {
	const f: Record<string, unknown> = {};
	for (let n = 0; n <= 29; n++) {
		f[`F${n}`] = { choice: "default", verifier: { argv: [process.execPath, "-e", "process.exit(0)"], timeoutMs: Math.ceil(fixtureDeadlineS(10) * 1000) } };
	}
	return f;
};
const decisions = (storyValue?: unknown) => {
	const doc: Record<string, unknown> = {
		buildDir: "dist",
		questionsNotAsked: [{ question: "What would the owner ask that F0-F29 do not?", answer: "not relevant: story-first fixture" }],
		foundations: foundations(),
	};
	if (storyValue !== undefined) doc.story = storyValue;
	return doc;
};

async function runCheck(doc: unknown): Promise<{ status: number; err: string; out: string }> {
	const dir = ownedTmp("frontend-story").path;
	mkdirSync(join(dir, "dist"), { recursive: true });
	// HEADLINECHECK1: the fixture page carries a passing headline (the BTP
	// replacement) so the gate's headline check stays green on story cases.
	writeFileSync(join(dir, "dist", "index.html"), "<!doctype html><title>story</title><main><h1>The work got easy. The proof became the work.</h1></main>");
	writeFileSync(join(dir, "frontend.foundations.json"), JSON.stringify(doc));
	const out: string[] = [];
	const err: string[] = [];
	const run = async () => ({ rc: 0, stdout: new Uint8Array(), stderr: new Uint8Array(), timed_out: false, truncated: false, killed: false });
	const flags = new Map<string, string>([["--in", "frontend.foundations.json"], ["--foundations", REF]]);
	const status = await checkFrontend(flags, { cwd: dir, reference: REF, run, out: (t: string) => out.push(t), err: (t: string) => err.push(t) });
	return { status, err: err.join("\n"), out: out.join("\n") };
}

describe("STORYFIRST1 story before pixels", () => {
	test("STORYFIRST1 a decisions file with a complete story spine passes the gate", async () => {
		const r = await runCheck(decisions(story()));
		expect(r.status).toBe(0);
		expect(r.out).toContain("all 30 foundations decided and verified");
	});

	test("STORYFIRST1 a decisions file with no story block is refused, and so is a blank thesis", async () => {
		const missing = await runCheck(decisions());
		expect(missing.status).toBe(1);
		expect(missing.err).toContain("story: required");
		const blank = await runCheck(decisions(story({ thesis: "  " })));
		expect(blank.status).toBe(1);
		expect(blank.err).toContain("story.thesis: required");
	});

	test("STORYFIRST1 fewer than 3 beats and more than 7 beats are refused", async () => {
		const two = await runCheck(decisions(story({ beats: [beat(1), beat(2)] })));
		expect(two.status).toBe(1);
		expect(two.err).toContain("story.beats: needs 3-7");
		const eight = await runCheck(decisions(story({ beats: Array.from({ length: 8 }, (_, i) => beat(i + 1)) })));
		expect(eight.status).toBe(1);
		expect(eight.err).toContain("story.beats: needs 3-7");
	});

	test("STORYFIRST1 a beat without evidence or visual is refused with the field named", async () => {
		const beats = [beat(1), { ...beat(2), evidence: "" }, { ...beat(3), visual: " ", finding: "" }];
		const r = await runCheck(decisions(story({ beats })));
		expect(r.status).toBe(1);
		expect(r.err).toContain("story.beats[1].evidence: required");
		expect(r.err).toContain("story.beats[2].visual: required");
		expect(r.err).toContain("story.beats[2].finding: required");
	});

	test("STORYFIRST1 init.mjs merges into an existing file and keeps the story block", () => {
		const dir = ownedTmp("frontend-story-init").path;
		const out = join(dir, "frontend.foundations.json");
		writeFileSync(out, JSON.stringify({ story: story() }));
		const result = runSync([process.execPath, resolve(import.meta.dir, "../../skills/frontend-foundations/scripts/init.mjs"), "--out", out], { deadline_s: fixtureDeadlineS(30), cwd: dir });
		expect(result.rc, new TextDecoder().decode(result.stderr)).toBe(0);
		const merged = JSON.parse(readFileSync(out, "utf8")) as { story?: unknown; foundations?: Record<string, unknown> };
		expect(merged.story).toEqual(story());
		expect(Object.keys(merged.foundations ?? {})).toHaveLength(30);
	});

	test("STORYFIRST1 the skill carries step 0 and the owner bank carries Q13", () => {
		const skill = readFileSync(resolve(import.meta.dir, "../../skills/frontend-foundations/SKILL.md"), "utf8").replace(/\s+/g, " ");
		expect(skill).toContain("0. **Story before pixels");
		expect(skill).toContain("The hero is the first beat shown working.");
		const bank = readFileSync(REF, "utf8");
		expect(bank).toContain("| Q13 | What should the reader believe after ten seconds");
	});
});
