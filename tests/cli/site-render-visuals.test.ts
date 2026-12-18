import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { runSync } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

// Dynamic import only for the plant-parent seam: scripts/plant-parent.sh sets this env var to the
// parent copy of render.mjs so the planted-negative box exercises the before-change renderer.
const modPath = process.env.RENDERVISUALS_RENDER_MODULE ?? "../../scripts/site/render.mjs";
const { renderSite } = await import(modPath);

const sites = (sections: unknown[]) => ({ site: { title: "Catalogue hero page", description: "one page", mast: "mast" }, sections });

const frames = (n: number) => ({
	title: "Who checked the work",
	question: "What share of changes is verified?",
	motion: { consequence: "the verified share grows through the year", interval_ms: 900 },
	frames: [
		{ state: "measured", label: "first", items: Array.from({ length: n }, (_, i) => ({ id: `s${i}`, label: `series ${i}`, value: 10 + i })) },
		{ state: "verified", label: "last", items: Array.from({ length: n }, (_, i) => ({ id: `s${i}`, label: `series ${i}`, value: 40 + i })) },
	],
});

const heroContent = () => sites([
	{
		archetype: "hero",
		kicker: "k",
		headline: { text: "A live hero", accent: "live" },
		caption: "what the exhibit shows",
		ctas: [{ label: "Go", href: "#top", primary: true }],
		instrument: { id: "hero_flow", data: frames(8) },
	},
]);

const nodes = Array.from({ length: 6 }, (_, i) => ({ id: `n${i}`, label: `step ${i}` }));
const edges = Array.from({ length: 5 }, (_, i) => ({ from: `n${i}`, to: `n${i + 1}`, label: `edge ${i}` }));

describe("RENDERVISUALS1 site render dispatches v2 catalogue visuals", () => {
	test("RENDERVISUALS1 a hero_flow instrument slot renders as a v2 catalogue figure with its equivalent", () => {
		const html = renderSite(heroContent()) as string;
		expect(html).toContain('data-visual="hero_flow@1"');
		expect(html).toContain('data-instrument="hero_flow"');
		expect(html).toContain('class="inst-fallback"');
		expect(html).toContain("<canvas");
		expect(html).toContain("<script>");
		expect(html).toContain("<svg");
	});

	test("RENDERVISUALS1 instrument_section dispatches a diagram_set, a canvas_scene and a plate item", () => {
		const section = (instrument: unknown) => ({
			archetype: "instrument_section",
			h2: "A section",
			caption: "what it shows",
			receipt: { label: "How we know", href: "#top" },
			instrument,
		});
		const html = renderSite(sites([
			section({ id: "arch_map", data: { title: "map", nodes, edges } }),
			section({ id: "scene_hex", data: { title: "Six scarce nodes", caption: "rest", labels: ["one", "two", "three", "four"] } }),
			section({ id: "plate_section", data: { subject: "bench", labels: ["one", "two", "three", "four"].map((t, i) => ({ id: `l${i}`, text: t, x: 10 + i * 20, y: 20 + i * 12 })), callouts: [{ ids: ["l0"], text: "where it starts" }] } }),
		])) as string;
		for (const named of ["arch_map@1", "scene_hex@1", "plate_section@1"]) {
			expect(html).toContain(`data-visual="${named}"`);
			expect(html).toContain(`data-instrument="${named.split("@")[0]}"`);
		}
		expect(html).toContain('data-visual="scene_hex@1"');
	});

	test("RENDERVISUALS1 an unknown instrument id is still refused against the catalogue", () => {
		expect(() => renderSite(sites([{ archetype: "hero", kicker: "k", headline: { text: "A live hero", accent: "live" }, caption: "c", ctas: [{ label: "Go", href: "#top", primary: true }], instrument: { id: "no_such_visual", data: {} } }]))).toThrow(/R18_UNKNOWN_TOKEN/);
	});

	test("RENDERVISUALS1 site new hero scaffolds focal hero_flow@1 with a hero_flow instrument", () => {
		const dir = ownedTmp("site-render-visuals").path;
		const out = join(dir, "hero.json");
		const run = runSync([process.execPath, "scripts/site/new.mjs", "hero", out], { cwd: process.cwd(), deadline_s: fixtureDeadlineS(120) });
		expect(run.rc).toBe(0);
		const scaffold = JSON.parse(readFileSync(out, "utf8"));
		expect(scaffold.scaffold.focal).toBe("hero_flow@1");
		expect(scaffold.sections[0].instrument.id).toBe("hero_flow");
	});
});
