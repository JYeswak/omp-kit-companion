import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { runSync } from "../../src/kitlib/run.ts";
import { publishSite, type WranglerCall } from "../../src/site-publish.ts";
import { siteCommand, sitePublishCommand, siteScoreCommand } from "../../src/site.ts";
import type { ParsedCommand } from "../../src/cli.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

const REPO_ROOT = join(import.meta.dir, "..", "..");
const FIXTURE_PAGE = join(REPO_ROOT, "scripts/site/fixtures/cohort/Cold10/agent10/out.html");

const sha256 = (s: string): string => createHash("sha256").update(s).digest("hex");

function canonical(value: unknown): string {
	if (value === null || typeof value !== "object") return JSON.stringify(value ?? null) ?? "null";
	if (Array.isArray(value)) return `[${value.map((v) => canonical(v)).join(",")}]`;
	const obj = value as Record<string, unknown>;
	return `{${Object.keys(obj).filter((k) => obj[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${canonical(obj[k])}`).join(",")}}`;
}

const independentStoryDigest = (story: unknown): string => "sha256:" + sha256(canonical(story));

function independentDistDigest(dir: string): string {
	const files: string[] = [];
	const walk = (abs: string, rel: string) => {
		for (const entry of readdirSync(abs, { withFileTypes: true })) {
			const full = join(abs, entry.name);
			const path = rel ? `${rel}/${entry.name}` : entry.name;
			if (entry.isDirectory()) walk(full, path);
			else if (entry.isFile()) files.push(path);
		}
	};
	walk(dir, "");
	files.sort();
	const hash = createHash("sha256");
	for (const path of files) {
		const bytes = readFileSync(join(dir, path));
		hash.update(path + "\0" + bytes.length + "\0");
		hash.update(bytes);
		hash.update("\0");
	}
	return "sha256:" + hash.digest("hex");
}

const STORY = { audience: "families", promise: "summer reading programme", headline: "Read all summer" };

function receipt(pageDigest: string, reviewer: string, verdict: string, cues: string[]) {
	return {
		page_sha256: pageDigest,
		reviewer_id: reviewer,
		reviewer_session: `${reviewer}:1`,
		author_id: "seat-a",
		verdict,
		cues,
		viewports: ["1440x900"],
		date: "2026-12-18T00:00:00Z",
	};
}

function makeFixture() {
	const root = ownedTmp("site-publish").path;
	const projectDir = join(root, "project");
	const distDir = join(projectDir, "dist");
	const receiptsDir = join(projectDir, ".omp-kit", "site-reviews");
	mkdirSync(distDir, { recursive: true });
	mkdirSync(receiptsDir, { recursive: true });
	const html = readFileSync(FIXTURE_PAGE, "utf8").replace("<head>", '<head>\n<meta name="rendered-by" content="seat-a">');
	writeFileSync(join(distDir, "index.html"), html);
	writeFileSync(join(distDir, "app.js"), "console.log('site');\n");
	const pageDigest = sha256(html);
	const distDigest = independentDistDigest(distDir);
	const foundations = {
		version: 2,
		buildDir: "dist",
		foundations: {},
		questionsNotAsked: [],
		story: STORY,
		directions: {
			rendered: [
				{ id: "editorial", preview: "directions/editorial.png" },
				{ id: "instrument", preview: "directions/instrument.png" },
			],
			picked: { id: "instrument", by: "Joshua", reason: "instrument reads as evidence" },
		},
	};
	const approval = {
		decision: "approve",
		approver: "Joshua",
		storyDigest: independentStoryDigest(STORY),
		buildDigest: "sha256:" + "0".repeat(64),
		criteriaDigest: "sha256:" + "0".repeat(64),
	};
	const receipts = [
		receipt(pageDigest, "seat-b", "pass", ["truth: every claim matches its source"]),
		receipt(pageDigest, "seat-c", "pass", ["composition: full page read top to bottom"]),
		receipt(pageDigest, "seat-d", "pass", ["accessibility: keyboard, contrast and reduced motion"]),
	];
	const foundationsPath = join(projectDir, "frontend.foundations.json");
	const approvalPath = join(projectDir, "frontend.approval.json");
	const receiptsPath = join(receiptsDir, "receipts.json");
	writeFileSync(foundationsPath, JSON.stringify(foundations, null, 1));
	writeFileSync(approvalPath, JSON.stringify(approval, null, 1));
	writeFileSync(receiptsPath, JSON.stringify(receipts, null, 1));
	const writeJson = (path: string, value: unknown) => writeFileSync(path, JSON.stringify(value, null, 1));
	return { root, projectDir, distDir, pageDigest, distDigest, foundations, approval, receipts, foundationsPath, approvalPath, receiptsPath, writeJson };
}

const greenChecks = () => ({
	frontendCheck: async () => ({ ok: true, text: "verified" }),
});

describe("site publish gate", () => {
	test("refuses hold: a HOLD review receipt is named and no wrangler call is made", async () => {
		const f = makeFixture();
		const receipts = [...f.receipts, receipt(f.pageDigest, "seat-e", "HOLD", ["truth: seven factual defects"])];
		f.writeJson(f.receiptsPath, receipts);
		const calls: WranglerCall[] = [];
		const out = await publishSite({
			distDir: f.distDir, projectDir: f.projectDir, project: "site-pages", checks: greenChecks(),
			wrangler: async (call) => { calls.push(call); return { code: 0, stdout: "", stderr: "" }; },
		});
		expect(out.ok).toBe(false);
		expect(out.refused).toBe(true);
		expect(out.overall).toBe("REFUSED");
		expect(calls).toHaveLength(0);
		expect(out.findings.some((x) => x.code === "SITE_PUBLISH_REVIEW_HOLD")).toBe(true);
		expect(out.text).toContain("HOLD");
		expect(out.text).toContain("seat-e");
		expect(out.text).toContain("seven factual defects");
	});

	test("refuses unpicked: no recorded owner direction pick and no owner-approved story digest", async () => {
		const unpicked = makeFixture();
		const foundations = { ...unpicked.foundations, directions: { ...unpicked.foundations.directions, picked: undefined } };
		unpicked.writeJson(unpicked.foundationsPath, foundations);
		const calls: WranglerCall[] = [];
		const noPick = await publishSite({
			distDir: unpicked.distDir, projectDir: unpicked.projectDir, project: "site-pages", checks: greenChecks(),
			wrangler: async (call) => { calls.push(call); return { code: 0, stdout: "", stderr: "" }; },
		});
		expect(noPick.ok).toBe(false);
		expect(noPick.refused).toBe(true);
		expect(calls).toHaveLength(0);
		expect(noPick.findings.some((x) => x.code === "SITE_PUBLISH_DIRECTION_PICK_MISSING")).toBe(true);
		expect(noPick.text).toContain("no owner pick");
		expect(noPick.text).toContain("directions.picked");

		const unapproved = makeFixture();
		unapproved.writeJson(unapproved.approvalPath, { ...unapproved.approval, storyDigest: "sha256:" + "1".repeat(64) });
		const unapprovedCalls: WranglerCall[] = [];
		const noStory = await publishSite({
			distDir: unapproved.distDir, projectDir: unapproved.projectDir, project: "site-pages", checks: greenChecks(),
			wrangler: async (call) => { unapprovedCalls.push(call); return { code: 0, stdout: "", stderr: "" }; },
		});
		expect(noStory.ok).toBe(false);
		expect(noStory.refused).toBe(true);
		expect(unapprovedCalls).toHaveLength(0);
		expect(noStory.findings.some((x) => x.code === "SITE_PUBLISH_STORY_DIGEST")).toBe(true);
		expect(noStory.text).toContain("story not approved");
		expect(noStory.text).toContain("story digest");
	});

	test("control publishes: approved story, picked direction, green passes and checks reach wrangler with the exact dist digest", async () => {
		const f = makeFixture();
		const calls: WranglerCall[] = [];
		const out = await publishSite({
			distDir: f.distDir, projectDir: f.projectDir, project: "site-pages", preview: true,
			checks: greenChecks(),
			wrangler: async (call) => { calls.push(call); return { code: 0, stdout: "uploaded", stderr: "" }; },
		});
		expect(out.ok).toBe(true);
		expect(out.overall).toBe("OK");
		expect(out.code).toBe(0);
		expect(out.distDigest).toBe(f.distDigest);
		expect(out.pageDigest).toBe(f.pageDigest);
		expect(calls).toHaveLength(1);
		expect(calls[0].distDigest).toBe(f.distDigest);
		expect(calls[0].pageDigest).toBe(f.pageDigest);
		expect(calls[0].argv).toEqual(["wrangler", "pages", "deploy", f.distDir, "--project-name", "site-pages", "--branch", "preview"]);
		expect(out.text).toContain(f.distDigest);
	});

	test("refuses before wrangler when frontend check fails", async () => {
		const f = makeFixture();
		const calls: WranglerCall[] = [];
		const out = await publishSite({
			distDir: f.distDir, projectDir: f.projectDir, project: "site-pages",
			checks: { frontendCheck: async () => ({ ok: false, text: "F3_LAYOUT: verifier failed" }) },
			wrangler: async (call) => { calls.push(call); return { code: 0, stdout: "", stderr: "" }; },
		});
		expect(out.ok).toBe(false);
		expect(out.refused).toBe(true);
		expect(calls).toHaveLength(0);
		expect(out.findings.some((x) => x.code === "SITE_PUBLISH_FRONTEND_CHECK_FAILED")).toBe(true);
		expect(out.text).toContain("frontend check failed");
	});

	test("site publish is registered and refuses missing --project before any wrangler call", async () => {
		expect(siteCommand.subcommands?.some((sub) => sub.name === "publish")).toBe(true);
		const request = { command: siteCommand, flags: new Map<string, string | true>(), json: false, robot: false, argument: "dist" } as ParsedCommand;
		const result = await sitePublishCommand(request);
		expect(result.code).toBe(2);
		expect(result.data.code).toBe("SITE_ARGS");
		expect(String(result.data.text)).toContain("--project");
	});

	test("floors wording: site score says floors met and never PASS", async () => {
		const dir = ownedTmp("site-publish-score").path;
		const refA = { title: "ref-a", visuals: { count: 5, records: [{ box: { w: 600, h: 400 } }, { box: { w: 300, h: 200 } }, { box: { w: 300, h: 200 } }, { box: { w: 200, h: 150 } }, { box: { w: 200, h: 150 } }], svg_median_primitives: 15, svg_with_labels: 3, share_with_rest: 1, share_with_equivalent: 0, share_with_motion: 0.6 } };
		const refB = { title: "ref-b", visuals: { count: 7, records: Array.from({ length: 7 }, () => ({ box: { w: 280, h: 154 } })), svg_median_primitives: 10, svg_with_labels: 1, share_with_rest: 1, share_with_equivalent: 0, share_with_motion: 0 } };
		const good = { title: "ours", visuals: { count: 6, records: [{ box: { w: 900, h: 600 }, kind: "canvas", motion: { js: true }, equivalent: { list: true }, controls: 2 }, { box: { w: 300, h: 200 } }, { box: { w: 300, h: 200 } }, { box: { w: 300, h: 200 } }, { box: { w: 300, h: 200 } }, { box: { w: 300, h: 200 } }], svg_median_primitives: 20, svg_with_labels: 4, share_with_rest: 1, share_with_equivalent: 1, share_with_motion: 0.5 } };
		const pageFile = join(dir, "page.json");
		const refAFile = join(dir, "ref-a.json");
		const refBFile = join(dir, "ref-b.json");
		writeFileSync(pageFile, JSON.stringify(good));
		writeFileSync(refAFile, JSON.stringify(refA));
		writeFileSync(refBFile, JSON.stringify(refB));

		const request = {
			command: siteCommand, flags: new Map<string, string | true>(), json: false, robot: false,
			argument: `${pageFile} ${refAFile} ${refBFile}`,
		} as ParsedCommand;
		const result = await siteScoreCommand(request);
		const data = result.data as { text: string; rows: { verdict: string }[] };
		expect(result.code).toBe(0);
		expect(data.text).toContain("floors met");
		expect(JSON.stringify(result)).not.toContain("PASS");
		expect(data.rows.every((r) => r.verdict !== "PASS")).toBe(true);

		const cli = runSync([process.execPath, join(REPO_ROOT, "src/cli.ts"), "site", "score", pageFile, refAFile, refBFile], { cwd: REPO_ROOT, deadline_s: fixtureDeadlineS(120) });
		const stdout = new TextDecoder().decode(cli.stdout);
		expect(cli.rc, stdout).toBe(0);
		expect(stdout).toContain("floors met");
		expect(stdout).not.toContain("PASS");
	});
});
