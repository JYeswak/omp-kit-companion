import { describe, expect, test } from "bun:test";
import { catalogCounts, filterCatalog } from "../../src/site.ts";

const items = [
	{ id: "hero_flow", class: "live_canvas_exhibit", tier: "hero", status: "advertised" },
	{ id: "arch_map", class: "diagram_set", tier: "explanation", status: "advertised" },
	{ id: "state_ladder", class: "diagram_set", tier: "explanation", status: "advertised" },
	{ id: "card_receipt", class: "image_card", tier: "evidence", status: "blocked" },
	{ id: "meter", class: "instrument", tier: "evidence", status: "supported" },
];

describe("site catalog filter", () => {
	test("defaults to advertised items only, so a blocked class cannot count as available", () => {
		expect(filterCatalog(items, {}).map((i) => i.id)).toEqual(["hero_flow", "arch_map", "state_ladder"]);
	});

	test("a class filter keeps the status default", () => {
		expect(filterCatalog(items, { class: "diagram_set" }).map((i) => i.id)).toEqual(["arch_map", "state_ladder"]);
		expect(filterCatalog(items, { class: "image_card" })).toEqual([]);
	});

	test("status all lists blocked and supported rows too", () => {
		expect(filterCatalog(items, { status: "all" })).toHaveLength(5);
	});

	test("an unknown class is empty rather than an error, so a typo cannot pass silently as 'everything'", () => {
		expect(filterCatalog(items, { class: "diagramset" })).toEqual([]);
	});

	test("counts cover every item regardless of the filter", () => {
		expect(catalogCounts(items)).toEqual({ live_canvas_exhibit: 1, diagram_set: 2, image_card: 1, instrument: 1 });
	});
});
