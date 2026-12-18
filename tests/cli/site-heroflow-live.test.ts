import { describe, expect, test } from "bun:test";

// Dynamic import only for the plant-parent seam: scripts/plant-parent.sh sets this env var to the
// parent copy of visuals.mjs so the planted-negative box exercises the before-change renderer.
const modPath = process.env.HEROFLOWLIVE_VISUALS_MODULE ?? "../../scripts/site/visuals.mjs";
const { renderVisual } = await import(modPath);

const items = (base: number) => Array.from({ length: 8 }, (_, i) => ({ id: `s${i}`, label: `series ${i}`, value: base + i * 10 }));
const data = () => ({
	title: "Who checked the work",
	question: "What share is verified?",
	motion: { consequence: "the verified share grows through the year", interval_ms: 900 },
	frames: [
		{ state: "measured", label: "July", items: items(0) },
		{ state: "verified", label: "December", items: items(35) },
	],
});

describe("HEROFLOWLIVE1 hero_flow is a real live exhibit", () => {
	test("HEROFLOWLIVE1 the script draws each frame on the canvas and exposes play/pause/step", () => {
		const r = renderVisual("hero_flow", data());
		expect(r.ok).toBe(true);
		// The canvas path must actually draw: a context, cleared and painted per frame.
		expect(r.script).toContain("getContext");
		expect(r.script).toContain("clearRect");
		expect(r.script).toContain("fillRect");
		// The controls are declared and wired by id, and the page renders one button per control.
		expect(r.controls.map((c: { id: string }) => c.id)).toEqual(["play", "pause", "step"]);
		expect(r.script).toContain('data-exhibit-control="\'+t+\'"');
	});

	test("HEROFLOWLIVE1 autoplay pauses under reduced motion and while the tab is hidden, and the SVG rest state remains", () => {
		const r = renderVisual("hero_flow", data());
		expect(r.script).toContain("prefers-reduced-motion");
		expect(r.script).toContain("visibilitychange");
		expect(r.script).toContain("document.hidden");
		// The static final frame is the rest state: its labels are live text in the SVG.
		expect(r.svg).toContain("December");
		expect(r.svg).toContain("series 0");
		expect(r.equivalent.rows.length).toBe(2);
	});
});
