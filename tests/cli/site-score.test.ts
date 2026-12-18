import { describe, expect, test } from "bun:test";

// Dynamic import only for the plant-parent seam: scripts/plant-parent.sh sets this env var to the
// parent copy of score.mjs so the planted-negative box exercises the before-change scorer.
const modPath = process.env.HEROLIVEAXIS_SCORE_MODULE ?? "../../scripts/site/score.mjs";
const { scoreExtracts, summarize } = await import(modPath);

/** A reference page shaped like the measured ones: 5 visuals, dense svg, no accessible equivalent. */
const refA = { title: "ref-a", visuals: { count: 5, records: [{ box: { w: 600, h: 400 } }, { box: { w: 300, h: 200 } }, { box: { w: 300, h: 200 } }, { box: { w: 200, h: 150 } }, { box: { w: 200, h: 150 } }], svg_median_primitives: 15, svg_with_labels: 3, share_with_rest: 1, share_with_equivalent: 0, share_with_motion: 0.6 } };
const refB = { title: "ref-b", visuals: { count: 7, records: [{ box: { w: 280, h: 154 } }, { box: { w: 280, h: 154 } }, { box: { w: 280, h: 154 } }, { box: { w: 280, h: 154 } }, { box: { w: 280, h: 154 } }, { box: { w: 280, h: 154 } }, { box: { w: 280, h: 154 } }], svg_median_primitives: 10, svg_with_labels: 1, share_with_rest: 1, share_with_equivalent: 0, share_with_motion: 0 } };

/** A page that clears every floor and every composition axis. */
const good = { title: "ours", visuals: { count: 6, records: [{ box: { w: 900, h: 600 }, kind: "canvas", motion: { js: true }, equivalent: { list: true }, controls: 2 }, { box: { w: 300, h: 200 } }, { box: { w: 300, h: 200 } }, { box: { w: 300, h: 200 } }, { box: { w: 300, h: 200 } }, { box: { w: 300, h: 200 } }], svg_median_primitives: 20, svg_with_labels: 4, share_with_rest: 1, share_with_equivalent: 1, share_with_motion: 0.5 } };

const refs = [summarize(refA), summarize(refB)];

describe("site score", () => {
	test("a page that clears floors and medians passes", () => {
		const r = scoreExtracts(summarize(good), refs);
		expect(r.ok).toBe(true);
		expect(r.rows.map((x) => x.axis)).toContain("hero_dominance");
	});

	test("the accessible-equivalent floor is absolute, so a reference-shaped page fails it", () => {
		const r = scoreExtracts(summarize(refA), refs);
		const row = r.rows.find((x) => x.axis === "a11y_equivalent");
		expect(row.verdict).toBe("FAIL");
		expect(row.threshold).toBe(1.0);
	});

	test("a page below the reference median on hero dominance fails that axis, not the others", () => {
		const flat = { title: "flat", visuals: { count: 6, records: Array.from({ length: 6 }, () => ({ box: { w: 300, h: 200 } })), svg_median_primitives: 20, svg_with_labels: 4, share_with_rest: 1, share_with_equivalent: 1 } };
		const r = scoreExtracts(summarize(flat), refs);
		expect(r.rows.find((x) => x.axis === "hero_dominance").verdict).toBe("FAIL");
		expect(r.rows.find((x) => x.axis === "svg_with_labels").verdict).toBe("PASS");
	});

	test("the count axis is a band: one visual fails, twelve fail, six passes", () => {
		const one = { title: "one", visuals: { count: 1, records: [{ box: { w: 900, h: 600 } }], svg_median_primitives: 20, svg_with_labels: 4, share_with_rest: 1, share_with_equivalent: 1 } };
		const twelve = { title: "twelve", visuals: { count: 12, records: Array.from({ length: 12 }, () => ({ box: { w: 300, h: 200 } })), svg_median_primitives: 20, svg_with_labels: 4, share_with_rest: 1, share_with_equivalent: 1 } };
		expect(scoreExtracts(summarize(one), refs).rows.find((x) => x.axis === "visual_count").verdict).toBe("FAIL");
		expect(scoreExtracts(summarize(twelve), refs).rows.find((x) => x.axis === "visual_count").verdict).toBe("FAIL");
		expect(scoreExtracts(summarize(good), refs).rows.find((x) => x.axis === "visual_count").verdict).toBe("PASS");
	});

describe("HEROLIVEAXIS1 hero_is_live_object", () => {
	/** Today's BTP hero: the largest visual is a static two-bar svg; its CTA links are interactives in the box. */
	const btp = { title: "btp", visuals: { count: 3, records: [{ box: { x: 40, y: 300, w: 566, h: 120 }, kind: "svg", primitives: 2, motion: {}, equivalent: { list: true } }, { box: { x: 40, y: 900, w: 300, h: 200 }, kind: "svg", equivalent: { list: true } }] }, interactives: [{ top: 340, name: "Start" }, { top: 1200, name: "Later" }] };

	/** A FrankenChemistry-shaped hero: one big live canvas with a control and a complete equivalent. */
	const reference = { title: "chemistry", visuals: { count: 2, records: [{ box: { x: 0, y: 0, w: 874, h: 676 }, kind: "canvas", context: true, motion: { js: true }, equivalent: { list: true }, controls: 4 }, { box: { x: 40, y: 900, w: 280, h: 154 }, kind: "svg" }] }, interactives: [{ top: 120, name: "Run" }] };

	test("HEROLIVEAXIS1 the static BTP-shaped hero fails and a live reference-shaped hero passes", () => {
		const rows = scoreExtracts(summarize(btp), refs).rows;
		expect(rows.find((x) => x.axis === "hero_is_live_object").verdict).toBe("FAIL");
		const live = scoreExtracts(summarize(reference), refs).rows;
		expect(live.find((x) => x.axis === "hero_is_live_object").verdict).toBe("PASS");
	});

	test("HEROLIVEAXIS1 a large decorative static SVG and a live hero without a control both fail", () => {
		const decorative = { title: "decorative", visuals: { count: 2, records: [{ box: { x: 0, y: 0, w: 900, h: 600 }, kind: "svg", hidden: true, aria: { role: "presentation" }, motion: { css: true }, equivalent: { list: true } }, { box: { x: 0, y: 800, w: 280, h: 154 }, kind: "svg" }] }, interactives: [] };
		expect(scoreExtracts(summarize(decorative), refs).rows.find((x) => x.axis === "hero_is_live_object").verdict).toBe("FAIL");
		const noControl = { title: "no control", visuals: { count: 2, records: [{ box: { x: 0, y: 0, w: 874, h: 676 }, kind: "canvas", context: true, motion: { js: true }, equivalent: { list: true }, controls: 0 }, { box: { x: 0, y: 900, w: 280, h: 154 }, kind: "svg" }] }, interactives: [] };
		expect(scoreExtracts(summarize(noControl), refs).rows.find((x) => x.axis === "hero_is_live_object").verdict).toBe("FAIL");
	});

	test("HEROLIVEAXIS1 svg primitives are not a pass condition any more", () => {
		expect(scoreExtracts(summarize(reference), refs).rows.map((x) => x.axis)).not.toContain("svg_median_primitives");
	});

	test("HEROLIVEAXIS1 an ambient canvas with only a header nav link in its vertical band fails, and so does a static svg with a hover transition", () => {
		const ambient = { title: "ambient", visuals: { count: 2, records: [{ box: { x: 0, y: 0, w: 874, h: 676 }, kind: "canvas", context: true, motion: { js: true }, equivalent: { list: true } }, { box: { x: 0, y: 900, w: 280, h: 154 }, kind: "svg" }] }, interactives: [{ el: "a.site-nav", role: "", top: 8, left: 8, w: 80, h: 20 }] };
		expect(scoreExtracts(summarize(ambient), refs).rows.find((x) => x.axis === "hero_is_live_object").verdict).toBe("FAIL");
		const hover = { title: "hover", visuals: { count: 2, records: [{ box: { x: 0, y: 0, w: 900, h: 600 }, kind: "svg", motion: { css: true }, equivalent: { list: true } }, { box: { x: 0, y: 900, w: 280, h: 154 }, kind: "svg" }] }, interactives: [{ el: "a.site-nav", role: "", top: 8, left: 8, w: 80, h: 20 }] };
		expect(scoreExtracts(summarize(hover), refs).rows.find((x) => x.axis === "hero_is_live_object").verdict).toBe("FAIL");
	});

	test("HEROLIVEAXIS1 a real button inside the hero box passes while a link elsewhere in the band does not", () => {
		const liveWithButton = { title: "button", visuals: { count: 2, records: [{ box: { x: 0, y: 0, w: 874, h: 676 }, kind: "canvas", context: true, motion: { js: true }, equivalent: { list: true } }, { box: { x: 0, y: 900, w: 280, h: 154 }, kind: "svg" }] }, interactives: [{ el: "a.site-nav", role: "", top: 8, left: 8, w: 80, h: 20 }, { el: "button.exhibit-play", role: "", top: 200, left: 40, w: 70, h: 28 }] };
		expect(scoreExtracts(summarize(liveWithButton), refs).rows.find((x) => x.axis === "hero_is_live_object").verdict).toBe("PASS");
	});
});

	test("an extract with no visuals scores null rather than passing silently", () => {
		const empty = { title: "empty", visuals: { count: 0, records: [] } };
		const r = scoreExtracts(summarize(empty), refs);
		expect(r.ok).toBe(false);
		expect(r.rows.find((x) => x.axis === "hero_dominance").page_value).toBeNull();
	});
});
