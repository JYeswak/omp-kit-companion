/**
 * GATEAPPROVE1 (ompkit-nh3nv): a HIGH-risk bead needs a second, fresh non-author
 * APPROVE before it lands.
 *
 * Runner:
 *
 *   bun test ./tests/pipeline/gate-approval.test.ts
 *
 * TEST SEAM: the module under test is loaded through PIPELINE_MODULE so the
 * planted control can point it at the parent commit's src/high-risk-review.ts (which
 * does not exist there, so the planted control exercises the import boundary).
 * The RED-GREEN control for the classifier is scripts/fresh-gate.sh itself: the
 * config lists it, so the list is proven to name a real gate.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, test } from "bun:test";

type Module = {
	highRiskPatterns: (toml: string) => { gates: string[]; authority: string[] };
	classifyPaths: (patterns: readonly string[], paths: readonly string[]) => { hit: boolean; matched: string[] };
	chain: (init: { mode: "off" | "flag"; flag: boolean; reviewedBy: string | null; checkedBy: string | null }) => string;
	openChain: (chained: string, args: { mode: "off" | "flag"; flag: boolean; now: string; reviewer: string }) => string;
	acceptSecondReview: (chained: string, args: { reviewedBy: string | null; builder: string; firstReviewer: string; seat: string }) => string;
};

let m: Module;
beforeAll(async () => {
	m = (await import(process.env["PIPELINE_MODULE"] ?? "../../src/high-risk-review.ts")) as unknown as Module;
});

const here = dirnameOf(import.meta.url);
function dirnameOf(url: string): string {
	return join(new URL(".", url).pathname, "..", "..");
}
const toml = readFileSync(join(here, "config", "high-risk-paths.toml"), "utf8");

describe("high-risk classifier", () => {
	test("control: every listed gate and authority pattern classifies HIGH, including the list itself", () => {
		const { gates, authority } = m.highRiskPatterns(toml);
		const patterns = [...gates, ...authority];
		for (const p of ["config/high-risk-paths.toml", "src/land.ts", "src/verify.ts", "scripts/commit-preflight.py", "scripts/fresh-gate.sh", ".githooks/pre-commit", "src/fleet-guard/custody.ts"]) {
			expect(m.classifyPaths(patterns, [p]).hit, p).toBe(true);
		}
	});
	test("control: a near-miss is not HIGH, so ordinary beads do not pay a second review", () => {
		const { gates, authority } = m.highRiskPatterns(toml);
		const patterns = [...gates, ...authority];
		for (const p of ["src/bead-pipeline.ts", "src/landing.ts", "docs/README.md", "scripts/fresh-gate.md"]) {
			expect(m.classifyPaths(patterns, [p]).hit, p).toBe(false);
		}
	});
	test("control: the classifier names each file that made the diff HIGH", () => {
		const { gates, authority } = m.highRiskPatterns(toml);
		const r = m.classifyPaths([...gates, ...authority], ["docs/x.md", "scripts/fresh-gate.sh", "src/verify.ts"]);
		expect(r.hit).toBe(true);
		expect(r.matched).toEqual(["scripts/fresh-gate.sh", "src/verify.ts"]);
	});
	test("planted: an unknown pattern group or a missing schema_version is refused, never read as an empty list", () => {
		expect(() => m.highRiskPatterns("schema_version = 1\n[patterns]\nweird = [\n\"x\",\n]\n")).toThrow();
		expect(() => m.highRiskPatterns("[patterns]\ngates = [\n\"x\",\n]\n")).toThrow();
	});
	test("control: the committed list exists and names at least one gate and one authority path, so deleting it fails a test rather than silently disabling the guard", () => {
		const { gates, authority } = m.highRiskPatterns(toml);
		expect(gates.length).toBeGreaterThan(0);
		expect(authority.length).toBeGreaterThan(0);
		expect(gates).toContain("scripts/fresh-gate.sh");
		expect(authority).toContain("src/land.ts");
	});
	test("planted: a list that parses to zero patterns is refused, so an emptied file cannot pass as a clean diff", () => {
		expect(() => m.highRiskPatterns("schema_version = 1\n[patterns]\ngates = [\n]\nauthority = [\n]\n")).toThrow();
	});
	test("planted: quoted patterns with and without trailing commas parse, and a bare word is refused", () => {
		const ok = m.highRiskPatterns('schema_version = 1\n[patterns]\ngates = [\n"scripts/fresh-gate.sh",\n"scripts/x.sh"\n]\nauthority = [\n"src/land.ts",\n]\n');
		expect(ok.gates).toEqual(["scripts/fresh-gate.sh", "scripts/x.sh"]);
		expect(ok.authority).toEqual(["src/land.ts"]);
		expect(() => m.highRiskPatterns('schema_version = 1\n[patterns]\ngates = [\nfresh-gate.sh\n]\nauthority = [\n"src/land.ts",\n]\n')).toThrow();
	});
});

describe("second review chain", () => {
	test("control: with the flag set the chain opens and names the reviewer it waits for", () => {
		const c = m.chain({ mode: "off", flag: false, reviewedBy: null, checkedBy: null });
		const opened = m.openChain(c, { mode: "off", flag: true, now: "2026-12-09T05:00:00Z", reviewer: "seat-reviewer-2" });
		expect(opened).toContain("second review open");
		expect(opened).toContain("seat-reviewer-2");
	});
	test("control: without the flag a LOW bead's chain stays closed", () => {
		const c = m.chain({ mode: "off", flag: false, reviewedBy: null, checkedBy: null });
		const opened = m.openChain(c, { mode: "off", flag: false, now: "t", reviewer: "r2" });
		expect(opened).toContain('"mode":"off"');
		expect(opened).not.toContain("second review open");
	});
	test("planted: the second APPROVE must be fresh; builder, the first reviewer and the seat are all refused", () => {
		const c = m.chain({ mode: "off", flag: false, reviewedBy: null, checkedBy: null });
		const opened = m.openChain(c, { mode: "off", flag: true, now: "t", reviewer: "r2" });
		expect(() => m.acceptSecondReview(opened, { reviewedBy: "seat-builder-b", builder: "seat-builder-b", firstReviewer: "seat-reviewer", seat: "seat" })).toThrow();
		expect(() => m.acceptSecondReview(opened, { reviewedBy: "seat-reviewer", builder: "seat-builder-b", firstReviewer: "seat-reviewer", seat: "seat" })).toThrow();
		expect(() => m.acceptSecondReview(opened, { reviewedBy: "seat", builder: "seat-builder-b", firstReviewer: "seat-reviewer", seat: "seat" })).toThrow();
		expect(m.acceptSecondReview(opened, { reviewedBy: "seat-reviewer-2", builder: "seat-builder-b", firstReviewer: "seat-reviewer", seat: "seat" })).toContain("seat-reviewer-2");
	});
	test("planted: a chain is a same-run string, never a terminal state the run could park in", () => {
		const c = m.chain({ mode: "off", flag: false, reviewedBy: null, checkedBy: null });
		expect(typeof c).toBe("string");
		expect(c).not.toContain("PARKED:");
	});
});
