import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

// Dynamic import only for the plant-parent seam: scripts/plant-parent.sh sets this env var to the
// parent copy of check.mjs so the planted-negative box exercises the before-change gate.
const modPath = process.env.HEADLINE_CHECK_MODULE ?? "../../skills/frontend-foundations/scripts/check.mjs";
const { checkFrontend } = await import(modPath);

const REF = resolve(import.meta.dir, "../../skills/frontend-foundations/references/foundations.md");

const beat = (n: number) => ({
	finding: `finding ${n}: the verified share rose from 3% to 75%`,
	evidence: `PLAN_btp.md field score, value ${n}`,
	turningPoint: "the owner said \"story before pixels\"",
	cost: "two weeks of building the wrong hero",
	visual: "a stepper across July to December that changes the verified share",
});
const decisions = () => {
	const foundations: Record<string, unknown> = {};
	for (let n = 0; n <= 29; n++) {
		foundations[`F${n}`] = { choice: "default", verifier: { argv: [process.execPath, "-e", "process.exit(0)"], timeoutMs: fixtureDeadlineS(10) * 1000 } };
	}
	return {
		version: 2,
		buildDir: "dist",
		questionsNotAsked: [{ question: "What would the owner ask that F0-F29 do not?", answer: "headline: a caption or a question is not a headline" }],
		story: {
			thesis: "Who checked the work went from a guess to 75% of changes.",
			beats: [beat(1), beat(2), beat(3)],
		},
		foundations,
	};
};

async function runCheck(html: string): Promise<{ status: number; err: string; out: string }> {
	const dir = ownedTmp("frontend-headline").path;
	mkdirSync(join(dir, "dist"), { recursive: true });
	writeFileSync(join(dir, "dist", "index.html"), html);
	writeFileSync(join(dir, "frontend.foundations.json"), JSON.stringify(decisions()));
	const out: string[] = [];
	const err: string[] = [];
	const run = async () => ({ rc: 0, stdout: new Uint8Array(), stderr: new Uint8Array(), timed_out: false, truncated: false, killed: false });
	const flags = new Map<string, string>([["--in", "frontend.foundations.json"], ["--foundations", REF]]);
	const status = await checkFrontend(flags, { cwd: dir, reference: REF, run, out: (t: string) => out.push(t), err: (t: string) => err.push(t) });
	return { status, err: err.join("\n"), out: out.join("\n") };
}

const page = (body: string) => `<!doctype html><html><body>${body}</body></html>\n`;

test("HEADLINECHECK1 the frontend gate fails captions and questions, passes replacements, and fails every headline boundary", async () => {
	// [a] The two headlines Joshua rejected fail for the site checker's own predicate names.
	const anecdote = await runCheck(page("<h1>The button looked ready. My iPad said otherwise.</h1>"));
	expect(anecdote.status).toBe(1);
	expect(anecdote.err).toContain("headline: FAIL index.html:");
	expect(anecdote.err).toContain("names a device or vendor (iPad); a prop is not a reader's stake");
	expect(anecdote.err).toContain("has no verb of consequence; a caption is not a headline");

	const question = await runCheck(page("<h1>What makes a build ready to ship?</h1>"));
	expect(question.status).toBe(1);
	expect(question.err).toContain("is a question; state the claim the page proves");
	expect(question.err).toContain("is a single phrase; a headline needs a turn (two clauses or a colon)");

	// Their replacements pass, and the gate reports the normal verified result.
	for (const replacing of [
		"The work got easy. The proof became the work.",
		"Ready means someone else can check it.",
	]) {
		const ok = await runCheck(page(`<h1>${replacing}</h1>`));
		expect(ok.status).toBe(0);
		expect(ok.out).toContain("all 30 foundations decided and verified");
		expect(ok.err).not.toContain("headline:");
	}

	// [b] Every boundary still fails: two h1s, a one-word label, an over-long headline,
	// a weak verb alone, and a device or vendor name.
	const two = await runCheck(page("<h1>The work got easy. The proof became the work.</h1><h1>Ready means someone else can check it.</h1>"));
	expect(two.status).toBe(1);
	expect(two.err).toContain("2 <h1> elements, need exactly 1");

	const label = await runCheck(page("<h1>Ready.</h1>"));
	expect(label.status).toBe(1);
	expect(label.err).toContain("headline: FAIL index.html:");
	expect(label.err).toContain("has no verb of consequence; a caption is not a headline");

	const overlong = await runCheck(page("<h1>" + "Making it was easy and proving it was ready took the year. ".repeat(2) + "</h1>"));
	expect(overlong.status).toBe(1);
	expect(overlong.err).toContain("outside 12..110");

	const weak = await runCheck(page("<h1>The build seemed fine</h1>"));
	expect(weak.status).toBe(1);
	expect(weak.err).toContain("has no verb of consequence; a caption is not a headline");

	const vendor = await runCheck(page("<h1>Our Vercel proved the build was ready and fast.</h1>"));
	expect(vendor.status).toBe(1);
	expect(vendor.err).toContain("names a device or vendor (Vercel); a prop is not a reader's stake");

	// The skill carries the negative-pattern sentence that names this class.
	const skill = readFileSync(resolve(import.meta.dir, "../../skills/frontend-foundations/SKILL.md"), "utf8").replace(/\s+/g, " ");
	expect(skill).toContain("Negative pattern — *anecdote as headline*");
	expect(skill).toContain("A headline carries the page's thesis as one claim the body pays off");
});
