import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { runChecks } from "../../scripts/site/check.mjs";

// Dynamic import only for the plant-parent seam: scripts/plant-parent.sh sets this env var to the
// parent copy of render.mjs so the planted-negative box exercises the before-change renderer.
const modPath = process.env.GAPSTATUS_RENDER_MODULE ?? "../../scripts/site/render.mjs";
const { renderSite } = await import(modPath);

type CheckResult = { ok: boolean; failed: { code: string; detail?: unknown }[]; results: { code: string; ok: boolean }[] };
const check = runChecks as (html: string, tk?: unknown, opts?: { readGapBead?: (id: string) => unknown }) => CheckResult;

const fixture = JSON.parse(readFileSync(new URL("../../scripts/site/fixtures/content.btp.json", import.meta.url), "utf8"));

// Rows shaped like `br show <id> --json` returns them: status, assignee, closed_at, close_reason, labels.
const BEADS: Record<string, Record<string, unknown>> = {
	"ompkit-planned1": { id: "ompkit-planned1", status: "open", assignee: "", labels: [] },
	"ompkit-building1": { id: "ompkit-building1", status: "in_progress", assignee: "PeachLeopard", labels: [] },
	"ompkit-shipped1": {
		id: "ompkit-shipped1",
		status: "closed",
		assignee: "FoggyTower",
		closed_at: "2026-12-19T06:25:41.423753Z",
		close_reason: "verified by VerifyKitA (family: deepseek) on export 12059719f14f385857a9f4e814e4b75efb9900da",
		labels: ["frontend", "release:0.2.221"],
	},
};

const GAPS = [
	{ text: "The planner names the work before the page exists", bead: "ompkit-planned1" },
	{ text: "The renderer reads the tracker at build", bead: "ompkit-building1" },
	{ text: "The checker refuses a status the tracker does not say", bead: "ompkit-shipped1" },
];

const content = (gaps: unknown[] = GAPS) => ({ ...structuredClone(fixture), story: { gaps } });

const encode = (s: string) => new TextEncoder().encode(s);
const result = (rc: number, stdout: string) => ({ rc, stdout: encode(stdout), stderr: new Uint8Array(), timed_out: false, killed: false, truncated: false, elapsed_s: 0 });

/** A stand-in for the bounded `br show <id> --json` read, recording every argv. */
function fakeRun(calls: string[][]) {
	return (argv: string[]) => {
		calls.push([...argv]);
		const id = argv[2];
		const bead = BEADS[id];
		if (!bead) return result(3, JSON.stringify({ error: { code: "ISSUE_NOT_FOUND", message: `Issue not found: ${id}` } }));
		return result(0, JSON.stringify([bead]));
	};
}

const fakeRead = (id: string) => (BEADS[id] ? { ok: true, bead: BEADS[id] } : { ok: false, reason: `issue not found: ${id}` });
const codes = (res: CheckResult) => res.failed.map((f) => f.code);

describe("GAPSTATUS1 story gaps resolve their status from the tracker", () => {
	test("GAPSTATUS1 render derives each gap status from br show id json", () => {
		const calls: string[][] = [];
		const savedDb = process.env.BEADS_DB;
		delete process.env.BEADS_DB;
		let html: string;
		try {
			html = renderSite(content(), { run: fakeRun(calls), cwd: "/nowhere" }) as string;
		} finally {
			if (savedDb === undefined) delete process.env.BEADS_DB;
			else process.env.BEADS_DB = savedDb;
		}
		expect(calls).toEqual([
			["br", "show", "ompkit-planned1", "--json", "--no-auto-import", "--no-auto-flush"],
			["br", "show", "ompkit-building1", "--json", "--no-auto-import", "--no-auto-flush"],
			["br", "show", "ompkit-shipped1", "--json", "--no-auto-import", "--no-auto-flush"],
		]);
		expect(html).toContain('data-gap-bead="ompkit-planned1" data-gap-status="planned"');
		expect(html).toContain('data-gap-bead="ompkit-building1" data-gap-status="being built"');
		expect(html).toContain('data-gap-bead="ompkit-shipped1" data-gap-status="shipped" data-gap-release="0.2.221" data-gap-date="2026-12-19"');
		expect(html).toContain("being built by PeachLeopard");
		expect(html).toContain("shipped in 0.2.221 on 2026-12-19 · verified by VerifyKitA");
	});

	test("GAPSTATUS1 site check passes a page whose rendered status matches the tracker", () => {
		const html = renderSite(content(), { run: fakeRun([]) }) as string;
		const res = check(html, undefined, { readGapBead: fakeRead });
		expect(res.failed).toEqual([]);
		expect(res.ok).toBe(true);
		const gapRules = res.results.filter((r) => ["R48_GAP_WITHOUT_BEAD", "R49_GAP_STATUS_UNDECLARED", "R50_GAP_STATUS_DRIFT"].includes(r.code));
		expect(gapRules.map((r) => `${r.code}:${r.ok}`)).toEqual(["R48_GAP_WITHOUT_BEAD:true", "R49_GAP_STATUS_UNDECLARED:true", "R50_GAP_STATUS_DRIFT:true"]);
	});

	test("GAPSTATUS1 site check refuses a gap with no bead id", () => {
		const html = renderSite(content([{ text: "A gap nobody owns" }]), { run: fakeRun([]) }) as string;
		const res = check(html, undefined, { readGapBead: fakeRead });
		expect(codes(res)).toContain("R48_GAP_WITHOUT_BEAD");
	});

	test("GAPSTATUS1 site check refuses a rendered status that disagrees with the tracker", () => {
		const html = renderSite(content(), { run: fakeRun([]) }) as string;
		const drifted = html.replace('data-gap-bead="ompkit-planned1" data-gap-status="planned"', 'data-gap-bead="ompkit-planned1" data-gap-status="shipped"');
		expect(drifted).not.toBe(html);
		const res = check(drifted, undefined, { readGapBead: fakeRead });
		expect(codes(res)).toContain("R50_GAP_STATUS_DRIFT");
	});

	test("GAPSTATUS1 site check refuses a status word outside planned/being built/shipped", () => {
		const html = renderSite(content(), { run: fakeRun([]) }) as string;
		const odd = html.replace('data-gap-status="planned"', 'data-gap-status="someday"');
		expect(odd).not.toBe(html);
		const res = check(odd, undefined, { readGapBead: fakeRead });
		expect(codes(res)).toContain("R49_GAP_STATUS_UNDECLARED");
	});

	test("GAPSTATUS1 site check refuses a bead the tracker cannot resolve", () => {
		const html = renderSite(content([{ text: "Unresolved work", bead: "ompkit-ghost1" }]), { run: fakeRun([]) }) as string;
		expect(html).toContain('data-gap-bead="ompkit-ghost1" data-gap-status="unproven"');
		expect(codes(check(html, undefined, { readGapBead: fakeRead }))).toContain("R49_GAP_STATUS_UNDECLARED");
		const typed = html.replace('data-gap-status="unproven"', 'data-gap-status="planned"');
		expect(typed).not.toBe(html);
		expect(codes(check(typed, undefined, { readGapBead: fakeRead }))).toContain("R50_GAP_STATUS_DRIFT");
	});
});
