import { describe, expect, test } from "bun:test";

// Dynamic import only for the plant-parent seam: scripts/plant-parent.sh sets this env var to the
// parent copy of render.mjs so the planted-negative box exercises the before-change renderer.
const modPath = process.env.GAPSTATUS_RENDER_MODULE ?? "../../scripts/site/render.mjs";
const { renderSite } = await import(modPath);
const { checkGapStatus } = await import("../../scripts/site/check.mjs");

// The tracker read is injected: these tests are offline and deterministic, and no fixture bead
// id exists in a real tracker. The record shape is `br show <id> --json`'s.
const records: Record<string, Record<string, unknown>> = {
	"ompkit-planfixture": { id: "ompkit-planfixture", status: "open" },
	"ompkit-buildfixture": { id: "ompkit-buildfixture", status: "in_progress", assignee: "Ada" },
	"ompkit-shipfixture": { id: "ompkit-shipfixture", status: "closed", release: "0.2.223", closed_at: "2026-12-19T08:30:00Z" },
};
const readBead = (id: string) => records[id] ?? null;

const content = (gaps: unknown[]) => ({
	site: { title: "Gap status page", description: "one page" },
	story: { gaps },
	sections: [
		{
			archetype: "opener",
			eyebrow: "chapter one",
			h2: "The page names what is still planned",
			lede: "Every gap below is data; its status comes from the tracker at build.",
		},
	],
});

const render = (gaps: unknown[], reader = readBead) => renderSite(content(gaps), { readBead: reader }) as string;

describe("GAPSTATUS1 story gaps derive their status from the tracker", () => {
	test("GAPSTATUS1 control: open, in_progress and closed beads render planned, being built by the assignee, and shipped in release on date", () => {
		const html = render([
			{ text: "A shared vocabulary for what an agent may touch.", bead: "ompkit-planfixture" },
			{ text: "The conveyor reads spend before it dispatches.", bead: "ompkit-buildfixture" },
			{ text: "The release note names each closed bead.", bead: "ompkit-shipfixture" },
		]);
		expect(html).toContain('data-gap-status="planned" data-gap-bead="ompkit-planfixture"');
		expect(html).toContain(">planned<");
		expect(html).toContain('data-gap-status="being-built" data-gap-bead="ompkit-buildfixture"');
		expect(html).toContain(">being built by Ada<");
		expect(html).toContain('data-gap-status="shipped" data-gap-bead="ompkit-shipfixture"');
		expect(html).toContain(">shipped in 0.2.223 on 2026-12-19<");
		// Rendering the same content twice is byte-identical: the status is data, not a clock read.
		expect(render([
			{ text: "A shared vocabulary for what an agent may touch.", bead: "ompkit-planfixture" },
			{ text: "The conveyor reads spend before it dispatches.", bead: "ompkit-buildfixture" },
			{ text: "The release note names each closed bead.", bead: "ompkit-shipfixture" },
		])).toBe(html);
	});

	test("GAPSTATUS1 control: site check passes a page whose rendered status matches the tracker", () => {
		const html = render([
			{ text: "planned work", bead: "ompkit-planfixture" },
			{ text: "work in flight", bead: "ompkit-buildfixture" },
			{ text: "delivered work", bead: "ompkit-shipfixture" },
		]);
		const res = checkGapStatus(html, readBead);
		expect(res.findings).toEqual([]);
		expect(res.ok).toBe(true);
	});

	test("GAPSTATUS1 planted: a gap with no bead id is refused", () => {
		const html = render([{ text: "A gap someone forgot to file." }]);
		expect(html).toContain('class="gap"');
		const res = checkGapStatus(html, readBead);
		expect(res.ok).toBe(false);
		expect(res.findings.map((f: { code: string }) => f.code)).toContain("GAP_NO_BEAD");
	});

	test("GAPSTATUS1 planted: a status outside planned, being built and shipped is refused", () => {
		const html = render([{ text: "planned work", bead: "ompkit-planfixture" }]);
		const tampered = html.replace('data-gap-status="planned"', 'data-gap-status="in-flight"');
		expect(tampered).not.toBe(html);
		const res = checkGapStatus(tampered, readBead);
		expect(res.ok).toBe(false);
		expect(res.findings.map((f: { code: string }) => f.code)).toContain("GAP_STATUS_WORD");
	});

	test("GAPSTATUS1 planted: a rendered status that disagrees with the tracker is refused", () => {
		const html = render([{ text: "delivered work", bead: "ompkit-shipfixture" }]);
		const relabelled = html.replace("shipped in 0.2.223 on 2026-12-19", "shipped in 0.2.999 on 2026-12-19");
		expect(relabelled).not.toBe(html);
		const drift = checkGapStatus(relabelled, readBead);
		expect(drift.ok).toBe(false);
		expect(drift.findings.map((f: { code: string }) => f.code)).toContain("GAP_STATUS_DRIFT");

		// A retokened gap keeps the word but claims a tracker status the record does not have.
		const retokened = html.replace('data-gap-status="shipped" data-gap-bead', 'data-gap-status="planned" data-gap-bead').replace("shipped in 0.2.223 on 2026-12-19", "planned");
		const res = checkGapStatus(retokened, readBead);
		expect(res.ok).toBe(false);
		expect(res.findings.map((f: { code: string }) => f.code)).toContain("GAP_STATUS_DRIFT");
	});

	test("GAPSTATUS1 planted: a bead the tracker cannot read is refused, never rendered as planned", () => {
		const html = render([{ text: "a bead from another tracker", bead: "ompkit-absentfixture" }]);
		expect(html).toContain('data-gap-status="unknown"');
		const res = checkGapStatus(html, readBead);
		expect(res.ok).toBe(false);
		expect(res.findings.map((f: { code: string }) => f.code)).toContain("GAP_BEAD_UNREADABLE");
	});
});
