import { describe, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { runSync } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { renderSite } from "../../scripts/site/render.mjs";
import { runChecks } from "../../scripts/site/check.mjs";
import { checkFrontend } from "../../skills/frontend-foundations/scripts/check.mjs";

// FRONTENDKIT1 slice 1: `site new` writes the three files a cold agent needs before any pixels - the
// content scaffold (one section named by its beat), the story spine (blank on purpose) and the
// decisions file with all 30 foundations at `default` plus questionsNotAsked. The frontend check
// refuses the blank spine, so a scaffold can never pass by existing.

const REF = resolve(import.meta.dir, "../../skills/frontend-foundations/references/foundations.md");
const NEW = resolve(import.meta.dir, "../../scripts/site/new.mjs");
const INIT = resolve(import.meta.dir, "../../skills/frontend-foundations/scripts/init.mjs");
const METRICS = resolve(import.meta.dir, "../../scripts/site/metrics.mjs");
const ARCHETYPES = ["hero", "opener", "claim", "instrument_section", "compare", "ledger", "gallery", "close"];
const BEAT_FIELDS = ["finding", "evidence", "turningPoint", "cost", "visual"];

/** A parsed JSON boundary: everything downstream reads through the object guard, never a cast. */
function readJson(path: string): Record<string, unknown> {
	const parsed: unknown = JSON.parse(readFileSync(path, "utf8"));
	if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(`${path} is not a JSON object`);
	return parsed as Record<string, unknown>;
}
const asObject = (v: unknown): Record<string, unknown> | null =>
	v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const asText = (v: unknown): string => (typeof v === "string" ? v : "");

const runNew = (args: string[], cwd: string) =>
	runSync([process.execPath, NEW, ...args], { cwd, deadline_s: fixtureDeadlineS(120) });

const writtenStory = (n: number) => ({
	thesis: "Who checked the work went from a guess to 75% of changes.",
	beats: Array.from({ length: n }, (_, i) => ({
		finding: `finding ${i + 1}: the verified share rose`,
		evidence: `ledger row ${i + 1}`,
		turningPoint: "the owner asked who checked it",
		cost: "two weeks on the wrong hero",
		visual: "change over time: a stepper across the year",
	})),
});

/** Fill every __slot__ value the way an author does, leaving the beat keys alone. */
function fill(x: unknown): unknown {
	if (Array.isArray(x)) return x.map(fill);
	const record = asObject(x);
	if (record !== null) {
		return Object.fromEntries(Object.entries(record)
			.filter(([k]) => k !== "note" && k !== "write")
			.map(([k, v]) => [k, fill(v)]));
	}
	if (typeof x === "string") return x.replace(/__[^_]+(?:_[^_]+)*__/g, (m) => m.slice(2, -2).replace(/_/g, " "));
	return x;
}

describe("FRONTENDKIT1 site new writes the story spine and the decisions file", () => {
	test("FRONTENDKIT1 the scaffold carries 30 decided foundations, the seeded question pass, a blank 3-beat spine and a section named by its beat", () => {
		const dir = ownedTmp("fk1-new").path;
		const content = join(dir, "hero.content.json");
		const foundations = join(dir, "frontend.foundations.json");
		const r = runNew(["hero", "--out", content, "--foundations", foundations], dir);
		expect(r.rc, new TextDecoder().decode(r.stderr)).toBe(0);

		const doc = readJson(foundations);
		const map = asObject(doc.foundations) ?? {};
		expect(Object.keys(map)).toHaveLength(30);
		expect(Object.values(map).every((f) => asText(asObject(f)?.choice) === "default")).toBe(true);
		const questions = asArray(doc.questionsNotAsked);
		expect(questions).toHaveLength(1);
		expect(asText(asObject(questions[0])?.answer)).toBe("");
		const story = asObject(doc.story) ?? {};
		expect(asText(story.thesis)).toBe("");
		const beats = asArray(story.beats);
		expect(beats).toHaveLength(3);
		for (const beat of beats) for (const field of BEAT_FIELDS) expect(asText(asObject(beat)?.[field])).toBe("");

		const page = readJson(content);
		const section = asObject(asArray(page.sections)[0]) ?? {};
		expect(asText(section.beat)).toBe("beat-1");
		expect(asText(section.id)).toBe("top");
		const scaffold = asObject(page.scaffold) ?? {};
		expect(asText(scaffold.beat)).toBe("beat-1");
		expect(asText(scaffold.story)).toBe(foundations);
	});

	test("FRONTENDKIT1 the foundations map is init.mjs's, so the two drivers cannot drift", () => {
		const dir = ownedTmp("fk1-parity").path;
		const fromInit = join(dir, "init.json");
		const fromNew = join(dir, "new.json");
		const init = runSync([process.execPath, INIT, "--out", fromInit], { cwd: dir, deadline_s: fixtureDeadlineS(60) });
		expect(init.rc, new TextDecoder().decode(init.stderr)).toBe(0);
		const made = runNew(["hero", "--out", join(dir, "hero.content.json"), "--foundations", fromNew], dir);
		expect(made.rc, new TextDecoder().decode(made.stderr)).toBe(0);
		const a = readJson(fromInit);
		const b = readJson(fromNew);
		expect(b.foundations).toEqual(a.foundations);
		expect(b.questionsNotAsked).toEqual(a.questionsNotAsked);
	});

	test("FRONTENDKIT1 --beats sizes the spine and a size outside 3-7 is refused", () => {
		const dir = ownedTmp("fk1-beats").path;
		const five = join(dir, "five.json");
		expect(runNew(["claim", "--out", join(dir, "claim.json"), "--foundations", five, "--beats", "5"], dir).rc).toBe(0);
		expect(asArray(asObject(readJson(five).story)?.beats)).toHaveLength(5);

		const two = runNew(["claim", "--out", join(dir, "c2.json"), "--foundations", join(dir, "two.json"), "--beats", "2"], dir);
		expect(two.rc).toBe(3);
		expect(new TextDecoder().decode(two.stderr)).toContain("--beats must be 3-7");
		const eight = runNew(["claim", "--out", join(dir, "c8.json"), "--foundations", join(dir, "eight.json"), "--beats", "8"], dir);
		expect(eight.rc).toBe(3);
	});

	test("FRONTENDKIT1 --story writes a written spine, refuses a different one, and --replace-story replaces it", () => {
		const dir = ownedTmp("fk1-story").path;
		const storyPath = join(dir, "story.json");
		writeFileSync(storyPath, JSON.stringify(writtenStory(4)));
		const foundations = join(dir, "frontend.foundations.json");
		expect(runNew(["claim", "--out", join(dir, "claim.json"), "--foundations", foundations, "--story", storyPath], dir).rc).toBe(0);
		expect(readJson(foundations).story).toEqual(writtenStory(4));

		const other = join(dir, "other.json");
		writeFileSync(other, JSON.stringify(writtenStory(3)));
		const conflict = runNew(["claim", "--out", join(dir, "claim2.json"), "--foundations", foundations, "--story", other], dir);
		expect(conflict.rc).toBe(3);
		expect(new TextDecoder().decode(conflict.stderr)).toContain("SITE_STORY_CONFLICT");
		expect(runNew(["claim", "--out", join(dir, "claim3.json"), "--foundations", foundations, "--story", other, "--replace-story"], dir).rc).toBe(0);
		expect(readJson(foundations).story).toEqual(writtenStory(3));

		const thin = join(dir, "thin.json");
		writeFileSync(thin, JSON.stringify(writtenStory(2)));
		const refused = runNew(["claim", "--out", join(dir, "claim4.json"), "--foundations", join(dir, "fresh.json"), "--story", thin], dir);
		expect(refused.rc).toBe(3);
		expect(new TextDecoder().decode(refused.stderr)).toContain("SITE_STORY_INVALID");
	});
});

describe("FRONTENDKIT1 site metrics reads a cohort of scaffolded pages", () => {
	test("FRONTENDKIT1 a clean page counts as a first pass, a hand-edited one does not, and an unmeasured browser tier is coverage rather than a failure", () => {
		const dir = ownedTmp("fk1-metrics").path;
		const foundations = join(dir, "frontend.foundations.json");
		const scaffold = join(dir, "hero.content.json");
		expect(runNew(["hero", "--out", scaffold, "--foundations", foundations], dir).rc).toBe(0);
		const page = readJson(scaffold);
		delete page.scaffold;
		page.site = fill(page.site);
		page.sections = fill(page.sections);
		const html = renderSite(page) as string;
		for (const [brief, shipped] of [["clean", html], ["edited", `${html}<!-- a hand edit -->\n`]] as const) {
			const site = join(dir, brief, "page");
			mkdirSync(site, { recursive: true });
			writeFileSync(join(site, "content.json"), JSON.stringify(page, null, 2));
			writeFileSync(join(site, "out.html"), shipped);
		}
		const run = runSync([process.execPath, METRICS, dir], { cwd: process.cwd(), deadline_s: fixtureDeadlineS(120) });
		const report: unknown = JSON.parse(new TextDecoder().decode(run.stdout));
		const metrics = asObject(asObject(report)?.metrics) ?? {};
		const rows = asArray(asObject(report)?.rows);
		expect(metrics.sites).toBe(2);
		expect(metrics.hand_fixes_per_site).toBe(0.5);
		expect(metrics.first_pass_yield).toBe(0.5);
		expect(metrics.browser_unverified_sites).toBe(rows.filter((r) => Number(asObject(r)?.unverified ?? 0) > 0).length);
		// The clean page is green even where the browser tier could not measure it.
		const clean = asObject(rows.find((r) => asText(asObject(r)?.group) === "clean"));
		expect(clean?.green).toBe(true);
		expect(clean?.hand_edited).toBe(false);
	}, fixtureDeadlineS(120) * 1000);
});

describe("FRONTENDKIT1 cold path: story and scaffolds to a checked page", () => {
	test("FRONTENDKIT1 eight scaffolds on their beats render byte-identically twice, pass all 29 rules, and the blank spine is refused until written", async () => {
		const dir = ownedTmp("fk1-cold").path;
		const foundations = join(dir, "frontend.foundations.json");
		const beatOf: Record<string, string> = { hero: "1", opener: "2", claim: "3", instrument_section: "4", compare: "5", ledger: "6", gallery: "7", close: "7" };
		const sections: Record<string, unknown>[] = [];
		let base: Record<string, unknown> | null = null;
		for (const archetype of ARCHETYPES) {
			const out = join(dir, `${archetype}.content.json`);
			const r = runNew([archetype, "--out", out, "--foundations", foundations, "--beat", beatOf[archetype] ?? "1"], dir);
			expect(r.rc, new TextDecoder().decode(r.stderr)).toBe(0);
			const page = readJson(out);
			base ??= page;
			sections.push(asObject(asArray(page.sections)[0]) ?? {});
		}
		const ids = sections.map((s) => asText(s.id));
		expect(new Set(ids).size).toBe(ids.length);
		expect(sections.map((s) => asText(s.beat))).toEqual(["beat-1", "beat-2", "beat-3", "beat-4", "beat-5", "beat-6", "beat-7", "beat-7"]);

		// The story gate refuses the scaffold as written: blank thesis and blank beats.
		const evidencePath = join(dir, "evidence.json");
		const gate = async (approval: string | null, seal: boolean): Promise<{ status: number; err: string; out: string }> => {
			mkdirSync(join(dir, "dist"), { recursive: true });
			writeFileSync(join(dir, "dist", "index.html"), "<!doctype html><h1>The work got easy. The proof became the work.</h1><title>cold</title><main>ok</main>");
			const out: string[] = [];
			const err: string[] = [];
			const run = async () => ({ rc: 0, stdout: new Uint8Array(), stderr: new Uint8Array(), timed_out: false, truncated: false, killed: false });
			const flags = new Map<string, string>([["--in", foundations], ["--foundations", REF]]);
			if (approval !== null) { flags.set("--approval", approval); flags.set("--require-approval", "1"); }
			if (seal) flags.set("--write-evidence", evidencePath);
			const status = await checkFrontend(flags, { cwd: dir, reference: REF, run, out: (t: string) => out.push(t), err: (t: string) => err.push(t) });
			return { status, err: err.join("\n"), out: out.join("\n") };
		};
		const blank = await gate(null, false);
		expect(blank.status).toBe(1);
		expect(blank.err).toContain("story.thesis: required");

		// The author writes the spine and answers the seeded question pass. The nine foundations the
		// reference table marks as human judgment stay NEEDS_JUDGE - the scaffold says so - so the owner
		// approves the digests the check printed, which is the gate's own shipping path.
		const doc = readJson(foundations);
		doc.story = writtenStory(7);
		doc.questionsNotAsked = [{ question: "What would the owner ask that F0-F29 do not?", answer: "not relevant: the scaffold's only open question is the story spine" }];
		writeFileSync(foundations, JSON.stringify(doc, null, 2));
		// The sealed evidence carries the full digests the owner approves; the stderr line prints only
		// their first 19 characters, so it is never the source.
		const judged = await gate(null, true);
		expect(judged.status).toBe(1);
		expect(judged.err).toContain("NEEDS_JUDGE");
		const sealed = readJson(evidencePath);
		const approval = join(dir, "frontend.approval.json");
		writeFileSync(approval, JSON.stringify({ decision: "approve", approver: "owner", buildDigest: sealed.buildDigest, criteriaDigest: sealed.criteriaDigest }));
		const written = await gate(approval, false);
		expect(written.status, written.err).toBe(0);
		expect(written.out).toContain("NEEDS_JUDGE covered by explicit owner approval");

		// The page: fill every placeholder, render twice, compare bytes, run the rule set.
		const content: Record<string, unknown> = { ...(base ?? {}) };
		delete content.scaffold;
		content.site = fill(content.site);
		content.sections = fill(sections);
		const first = renderSite(content) as string;
		const second = renderSite(content) as string;
		expect(second).toBe(first);
		const res = runChecks(first) as { failed: { code: string }[]; passed: number; total: number };
		expect(res.failed.map((f) => f.code)).toEqual([]);
		expect(res.passed).toBe(29);

		// The shipped page is the fresh render, so a cohort reading it sees no hand edit.
		writeFileSync(join(dir, "content.json"), JSON.stringify(content, null, 2));
		writeFileSync(join(dir, "out.html"), first);
	}, fixtureDeadlineS(180) * 1000);
});
