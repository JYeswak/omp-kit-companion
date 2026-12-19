import { describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";
import { checkCredits, FRAMING, JEFFREY_AUTHOR, loadJsmIndex, PAID_SERVICE_URL } from "../../skills/frontend-foundations/scripts/credits.mjs";
import { renderSite } from "../../scripts/site/render.mjs";
import { runChecks } from "../../scripts/site/check.mjs";
import { checkFrontend } from "../../skills/frontend-foundations/scripts/check.mjs";

// CREDIT1 (ompkit-jh6fwx): every third-party tool or skill a page tells a reader to use names its
// author and source, a JSM-library skill names Jeffrey Emanuel's paid service, and the page shows
// the same credit next to its install line.

const jeff = (overrides: Record<string, unknown> = {}) => ({
	command_or_path: "brew install dicklesworthstone/tap/ntm",
	author: JEFFREY_AUTHOR,
	source_url: "https://github.com/Dicklesworthstone/ntm",
	license: "open-source LicenseRef-MIT-OpenAI-Anthropic-Rider",
	...overrides,
});
const other = (overrides: Record<string, unknown> = {}) => ({
	command_or_path: "bun --version",
	author: "Oven (Jarred Sumner)",
	source_url: "https://bun.sh/docs/installation",
	license: "open-source MIT",
	...overrides,
});
const codes = (doc: unknown, opts: { jsm?: Set<string>; page?: string | null } = {}) =>
	checkCredits(doc, { jsm: opts.jsm ?? new Set<string>(), page: opts.page ?? null }).findings.map((f: { code: string }) => f.code);

const page = () =>
	renderSite({
		site: { title: "Tracked tools" },
		sections: [{ archetype: "opener", eyebrow: "chapter", h2: "The tools we drive", lede: "Each one belongs to someone." }],
		install: [jeff(), other()],
	}) as string;

describe("CREDIT1 the story's install items name their author, source and license", () => {
	test("CREDIT1-refuses a bare-string install (v3's current lessons.json shape)", () => {
		expect(codes({ install: ["brew install dicklesworthstone/tap/ntm", "brew install dicklesworthstone/tap/dcg"] })).toEqual(["CREDIT_MISSING", "CREDIT_MISSING"]);
		expect(checkCredits({ install: ["ntm"] }).findings[0].detail).toContain("bare string");
	});
	test("CREDIT1-refuses a missing author, a missing http source and a non-array install", () => {
		expect(codes({ install: [jeff({ author: "" })] })).toEqual(["CREDIT_MISSING"]);
		expect(codes({ install: [jeff({ source_url: "ntm" })] })).toEqual(["CREDIT_MISSING"]);
		expect(codes({ install: { command_or_path: "ntm" } })).toEqual(["CREDIT_MISSING"]);
	});
	test("CREDIT1-refuses a license outside the three forms, and 'ours' for Jeffrey's work", () => {
		expect(codes({ install: [jeff({ license: "MIT-ish" })] })).toEqual(["CREDIT_LICENSE_INVALID"]);
		expect(codes({ install: [jeff({ license: undefined })] })).toEqual(["CREDIT_LICENSE_INVALID"]);
		expect(codes({ install: [jeff({ license: "ours" })] })).toEqual(["CREDIT_LICENSE_INVALID"]);
		expect(codes({ install: [other({ license: "ours" })] })).toEqual([]);
	});
	test("CREDIT1-passes a fully credited story", () => {
		const res = checkCredits({ install: [jeff(), other()] });
		expect(res.ok).toBe(true);
		expect(res.authors.map((a: { author: string }) => a.author).sort()).toEqual([JEFFREY_AUTHOR, "Oven (Jarred Sumner)"].sort());
	});
	test("CREDIT1-a story with no install list has nothing to refuse", () => {
		expect(codes({ sections: [] })).toEqual([]);
	});
});

describe("CREDIT1 a JSM-flagged skill names Jeffrey Emanuel's paid service", () => {
	const jsm = new Set(["beads-workflow", "beads-br"]);
	const skill = (overrides: Record<string, unknown> = {}) =>
		jeff({ command_or_path: "/skill beads-workflow", source_url: PAID_SERVICE_URL, license: "paid", ...overrides });
	test("CREDIT1-refuses a JSM skill with no paid_service_url", () => {
		expect(codes({ install: [skill()] }, { jsm })).toEqual(["CREDIT_PAID_SERVICE_MISSING"]);
		expect(codes({ install: [skill({ command_or_path: "/skill beads-br", paid_service_url: "https://example.org/skills" })] }, { jsm }))
			.toEqual(["CREDIT_PAID_SERVICE_MISSING"]);
	});
	test("CREDIT1-passes the same item with the paid-service link", () => {
		expect(codes({ install: [skill({ paid_service_url: PAID_SERVICE_URL })] }, { jsm })).toEqual([]);
	});
	test("CREDIT1-an item that declares library: jsm is held to the same rule without the index", () => {
		expect(codes({ install: [skill({ library: "jsm" })] })).toEqual(["CREDIT_PAID_SERVICE_MISSING"]);
		expect(codes({ install: [skill({ library: "jsm", paid_service_url: `${PAID_SERVICE_URL}/` })] })).toEqual([]);
	});
	test("CREDIT1-the shipped jsm index marks his library, so a bare skill name is caught", () => {
		const index = loadJsmIndex();
		expect(index.has("beads-workflow")).toBe(true);
		expect(index.has("ab-testing")).toBe(true);
		expect(index.size).toBeGreaterThan(50);
		expect(codes({ install: [skill({ command_or_path: "beads-workflow" })] }, { jsm: index })).toEqual(["CREDIT_PAID_SERVICE_MISSING"]);
	});
});

describe("CREDIT1 the page carries the credit next to every install line", () => {
	test("CREDIT1-render emits a credits section with the framing and one credited line per item", () => {
		const html = page();
		expect(html).toContain('id="credits"');
		expect(html).toContain(FRAMING);
		for (const item of [jeff(), other()]) {
			expect(html).toContain(item.author);
			expect(html).toContain(item.source_url);
			expect(html).toContain(item.license);
			expect(html).toContain(item.command_or_path);
		}
		// The opener-only probe page fails markup rules it never claimed to satisfy; the credit rules must not add one.
		expect(runChecks(html, undefined, { story: { install: [jeff(), other()] }, jsm: new Set() }).failed.filter((f: { code: string }) => f.code.startsWith("CREDIT_"))).toEqual([]);
	});
	test("CREDIT1-render refuses a story with a bare-string install", () => {
		expect(() => renderSite({ site: { title: "t" }, sections: [{ archetype: "opener", eyebrow: "e", h2: "h", lede: "l" }], install: ["ntm"] }))
			.toThrow(/CREDIT_MISSING/);
	});
	test("CREDIT1-render refuses a content-authored credits section", () => {
		expect(() => renderSite({ site: { title: "t" }, sections: [{ archetype: "opener", id: "credits", eyebrow: "e", h2: "h", lede: "l" }] }))
			.toThrow(/CREDIT_SECTION_RESERVED/);
	});
	test("CREDIT1-check refuses a page that drops an author or the credits section", () => {
		const story = { install: [jeff(), other()] };
		const html = page();
		const droppedAuthor = html.replaceAll(other().author, "a friend");
		expect(runChecks(droppedAuthor, undefined, { story, jsm: new Set() }).failed.some((f: { code: string }) => f.code === "CREDIT_PAGE_OMITS_AUTHOR")).toBe(true);
		const droppedSource = html.replaceAll(other().source_url, "https://example.invalid/bun");
		expect(runChecks(droppedSource, undefined, { story, jsm: new Set() }).failed.some((f: { code: string }) => f.code === "CREDIT_PAGE_OMITS_AUTHOR")).toBe(true);
		const droppedSection = html.replace(/<section class="credits"[\s\S]*?<\/section>/, "");
		expect(runChecks(droppedSection, undefined, { story, jsm: new Set() }).failed.some((f: { code: string }) => f.code === "CREDIT_NO_SECTION")).toBe(true);
	});
	test("CREDIT1-check --story reads the data alone and names CREDIT_MISSING", () => {
		const dir = ownedTmp("credit1-story", { bead: "ompkit-jh6fwx" });
		try {
			const lessons = join(dir.path, "lessons.json");
			writeFileSync(lessons, JSON.stringify({ install: ["brew install dicklesworthstone/tap/ntm"] }));
			const check = join(import.meta.dir, "../../scripts/site/check.mjs");
			const res = runFixture([process.execPath, check, "--story", lessons], { cwd: dir.path, label: "site-check-story" });
			expect(res.rc).toBe(1);
			const parsed = JSON.parse(new TextDecoder().decode(res.stdout));
			expect(parsed.ok).toBe(false);
			expect(parsed.failed.map((f: { code: string }) => f.code)).toContain("CREDIT_MISSING");
			writeFileSync(lessons, JSON.stringify({ install: [jeff(), other()] }));
			const good = runFixture([process.execPath, check, "--story", lessons], { cwd: dir.path, label: "site-check-story-ok" });
			expect(good.rc).toBe(0);
			expect(JSON.parse(new TextDecoder().decode(good.stdout)).ok).toBe(true);
		} finally {
			dir.cleanup();
		}
	});
});

describe("CREDIT1 the installed verb names the refusal code", () => {
	test("CREDIT1-site-credits: v3's bare-string lessons.json is refused with CREDIT_MISSING; the credited one passes", () => {
		const dir = ownedTmp("credit1-verb", { bead: "ompkit-jh6fwx" });
		try {
			const lessons = join(dir.path, "lessons.json");
			writeFileSync(lessons, JSON.stringify({ install: ["brew install dicklesworthstone/tap/ntm"] }));
			const cli = resolve(import.meta.dir, "../../src/cli.ts");
			const refused = runFixture([process.execPath, cli, "site", "credits", lessons, "--json"], { cwd: dir.path, label: "site-credits" });
			expect(refused.rc).toBe(1);
			const body = JSON.parse(new TextDecoder().decode(refused.stdout));
			expect(body.data.code).toBe("CREDIT_MISSING");
			writeFileSync(lessons, JSON.stringify({ install: [jeff(), other()] }));
			const passed = runFixture([process.execPath, cli, "site", "credits", lessons, "--json"], { cwd: dir.path, label: "site-credits-ok" });
			expect(passed.rc).toBe(0);
			expect(JSON.parse(new TextDecoder().decode(passed.stdout)).data.overall).toBe("OK");
		} finally {
			dir.cleanup();
		}
	});
});

describe("CREDIT1 frontend check runs the same contract on a public page", () => {
	const foundations = () => {
		const f: Record<string, unknown> = {};
		for (let n = 0; n <= 29; n++) {
			f[`F${n}`] = { choice: "default", verifier: { argv: [process.execPath, "-e", "process.exit(0)"], timeoutMs: fixtureDeadlineS(10) * 1000 } };
		}
		return f;
	};
	const run = async (install: unknown) => {
		const dir = ownedTmp("credit1-frontend", { bead: "ompkit-jh6fwx" });
		try {
			mkdirSync(join(dir.path, "dist"), { recursive: true });
			writeFileSync(join(dir.path, "dist", "index.html"), "<!doctype html><title>page</title>");
			writeFileSync(join(dir.path, "frontend.foundations.json"), JSON.stringify({
				buildDir: "dist",
				questionsNotAsked: [{ question: "Whose tools do we teach?", answer: "answered by install" }],
				story: { thesis: "the tools are someone's work", beats: [1, 2, 3].map((n) => ({ finding: `f${n}`, evidence: `e${n}`, turningPoint: `t${n}`, cost: `c${n}`, visual: `v${n}` })) },
				foundations: foundations(),
				install,
			}));
			const problems: string[] = [];
			const status = await checkFrontend(new Map(), {
				cwd: dir.path,
				reference: resolve(import.meta.dir, "../../skills/frontend-foundations/references/foundations.md"),
				run: async () => ({ rc: 0, stdout: "", stderr: "" }),
				out: () => {},
				err: (line: string) => problems.push(line),
			});
			return { status, problems };
		} finally {
			dir.cleanup();
		}
	};
	test("CREDIT1-frontend check refuses a bare-string install and passes a credited one", async () => {
		const refused = await run(["ntm"]);
		expect(refused.status).toBe(1);
		expect(refused.problems.some((p) => p.includes("CREDIT_MISSING"))).toBe(true);
		const jsmSkill = await run([jeff({ command_or_path: "/skill beads-workflow", source_url: PAID_SERVICE_URL, license: "paid" })]);
		expect(jsmSkill.problems.some((p) => p.includes("CREDIT_PAID_SERVICE_MISSING"))).toBe(true);
		const passed = await run([jeff(), other({ command_or_path: "/skill brass-tacks", source_url: PAID_SERVICE_URL, license: "paid", paid_service_url: PAID_SERVICE_URL })]);
		expect(passed.problems.filter((p) => p.startsWith("credits:"))).toEqual([]);
	});
});
