import { describe, expect, test } from "bun:test";
import { scoreExtracts, summarize } from "../../scripts/site/score.mjs";

/** A reference page shaped like the measured ones: 5 visuals, dense svg, no accessible equivalent. */
const refA = { title: "ref-a", visuals: { count: 5, records: [{ box: { w: 600, h: 400 } }, { box: { w: 300, h: 200 } }, { box: { w: 300, h: 200 } }, { box: { w: 200, h: 150 } }, { box: { w: 200, h: 150 } }], svg_median_primitives: 15, svg_with_labels: 3, share_with_rest: 1, share_with_equivalent: 0, share_with_motion: 0.6 } };
const refB = { title: "ref-b", visuals: { count: 7, records: [{ box: { w: 280, h: 154 } }, { box: { w: 280, h: 154 } }, { box: { w: 280, h: 154 } }, { box: { w: 280, h: 154 } }, { box: { w: 280, h: 154 } }, { box: { w: 280, h: 154 } }, { box: { w: 280, h: 154 } }], svg_median_primitives: 10, svg_with_labels: 1, share_with_rest: 1, share_with_equivalent: 0, share_with_motion: 0 } };

/** A page that clears every floor and every composition axis. */
const good = { title: "ours", visuals: { count: 6, records: [{ box: { w: 900, h: 600 } }, { box: { w: 300, h: 200 } }, { box: { w: 300, h: 200 } }, { box: { w: 300, h: 200 } }, { box: { w: 300, h: 200 } }, { box: { w: 300, h: 200 } }], svg_median_primitives: 20, svg_with_labels: 4, share_with_rest: 1, share_with_equivalent: 1, share_with_motion: 0.5 } };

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
		expect(r.rows.find((x) => x.axis === "svg_median_primitives").verdict).toBe("PASS");
	});

	test("the count axis is a band: one visual fails, twelve fail, six passes", () => {
		const one = { title: "one", visuals: { count: 1, records: [{ box: { w: 900, h: 600 } }], svg_median_primitives: 20, svg_with_labels: 4, share_with_rest: 1, share_with_equivalent: 1 } };
		const twelve = { title: "twelve", visuals: { count: 12, records: Array.from({ length: 12 }, () => ({ box: { w: 300, h: 200 } })), svg_median_primitives: 20, svg_with_labels: 4, share_with_rest: 1, share_with_equivalent: 1 } };
		expect(scoreExtracts(summarize(one), refs).rows.find((x) => x.axis === "visual_count").verdict).toBe("FAIL");
		expect(scoreExtracts(summarize(twelve), refs).rows.find((x) => x.axis === "visual_count").verdict).toBe("FAIL");
		expect(scoreExtracts(summarize(good), refs).rows.find((x) => x.axis === "visual_count").verdict).toBe("PASS");
	});

	test("an extract with no visuals scores null rather than passing silently", () => {
		const empty = { title: "empty", visuals: { count: 0, records: [] } };
		const r = scoreExtracts(summarize(empty), refs);
		expect(r.ok).toBe(false);
		expect(r.rows.find((x) => x.axis === "hero_dominance").page_value).toBeNull();
	});
});
