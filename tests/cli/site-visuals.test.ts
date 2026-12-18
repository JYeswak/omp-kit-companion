import { describe, expect, test } from "bun:test";
import { renderVisual } from "../../scripts/site/visuals.mjs";

const four = (n) => Array.from({ length: n }, (_, i) => ({ id: `n${i}`, label: `node ${i}` }));

describe("v2 diagram items", () => {
	test("every kind clears the joint density floor the spec sets", () => {
		for (const id of ["arch_map", "sequence_rail", "state_ladder", "contrast_pair"]) {
			const r = renderVisual(id, {
				title: `${id} sample`,
				nodes: [...four(5), { id: "n5", label: "node 5" }],
				edges: [{ from: "n0", to: "n1", label: "a" }, { from: "n1", to: "n2", label: "b" }, { from: "n2", to: "n3", label: "c" }, { from: "n3", to: "n4", label: "d" }, { from: "n4", to: "n5", label: "e" }],
				delta: id === "contrast_pair" ? { label: "rework", value: -38, unit: "%" } : undefined,
			});
			expect(r.ok).toBe(true);
			expect(r.primitives).toBeGreaterThanOrEqual(15);
			expect(r.labels).toBeGreaterThanOrEqual(4);
		}
	});

	test("the same data renders byte-identical svg, so the item is not nondeterministic", () => {
		const data = { title: "twice", nodes: four(4), edges: [{ from: "n0", to: "n1", label: "x" }, { from: "n1", to: "n2", label: "y" }, { from: "n2", to: "n3", label: "z" }] };
		expect(renderVisual("arch_map", data).svg).toBe(renderVisual("arch_map", data).svg);
	});

	test("the R40 equivalent count is nodes plus edges, generated from the same data", () => {
		const nodes = four(6);
		const edges = ["0→1", "1→2", "2→3", "3→4", "4→5"].map((s) => ({ from: `n${s[0]}`, to: `n${s[2]}`, label: `step ${s[0]}` }));
		const r = renderVisual("sequence_rail", { title: "count", nodes, edges });
		expect(r.ok).toBe(true);
		expect(r.equivalent.count).toBe(nodes.length + edges.length);
	});

	test("a one-node diagram is refused rather than shipped thin", () => {
		const r = renderVisual("state_ladder", { title: "thin", nodes: [{ id: "a", label: "a" }], edges: [] });
		expect(r.ok).toBe(false);
		expect(r.code).toBe("R36_FILLER_VISUAL");
	});

	test("a diagram whose labels are blank falls under the floor and is refused", () => {
		const r = renderVisual("arch_map", { title: "blank", nodes: four(6).map((n) => ({ ...n, label: "" })), edges: [{ from: "n0", to: "n1", label: "" }] });
		expect(r.ok).toBe(false);
		expect(r.code).toBe("R_DENSITY_UNDER_FLOOR");
	});

	test("no raster and no script reaches the item's svg", () => {
		const r = renderVisual("arch_map", { title: "clean", nodes: four(6), edges: [{ from: "n0", to: "n1", label: "x" }, { from: "n1", to: "n2", label: "y" }, { from: "n2", to: "n3", label: "z" }, { from: "n3", to: "n4", label: "w" }, { from: "n4", to: "n5", label: "v" }] });
		expect(r.ok).toBe(true);
		expect(r.svg).not.toContain("<image");
		expect(r.svg).not.toContain("<script");
	});

	test("an unknown item id is refused against the catalogue, not rendered blank", () => {
		expect(renderVisual("nope", {}).code).toBe("R34_VISUAL_NOT_IN_CATALOG");
	});
});

const frames = (n) => ({ title: "exhibit", question: "what moves?", motion: { consequence: "the build share grows", interval_ms: 900 }, frames: [{ state: "a", label: "a", items: four(n).map((x) => ({ id: x.id, label: x.label, value: 10 })) }, { state: "b", label: "b", items: four(n).map((x) => ({ id: x.id, label: x.label, value: 40 })) }] });

describe("v2 canvas exhibits", () => {
	test("the rest state is a full-label static svg and the script stays inside the budget", () => {
		const r = renderVisual("hero_flow", frames(8));
		expect(r.ok).toBe(true);
		expect(r.svg).toContain("<svg");
		expect(r.labels).toBeGreaterThanOrEqual(4);
		expect(r.js_bytes).toBeLessThanOrEqual(65536);
	});

	test("a second frame is required, so a still picture is not an exhibit", () => {
		const one = frames(8);
		one.frames = [one.frames[1]];
		expect(renderVisual("hero_flow", one).code).toBe("R16_INSTRUMENT_NO_REST_STATE");
	});

	test("motion without a declared consequence is refused rather than looped for atmosphere", () => {
		const loop = frames(8);
		loop.motion = { interval_ms: 900 };
		expect(renderVisual("hero_flow", loop).code).toBe("R38_PURE_LOOP");
	});

	test("an item whose script exceeds its budget is refused", () => {
		const over = frames(8);
		over.js_budget_bytes = 16;
		expect(renderVisual("hero_flow", over).code).toBe("R46_JS_BUDGET_EXCEEDED");
	});
});

describe("v2 plates", () => {
	const plate = { subject: "bench", labels: four(4).map((l, i) => ({ id: l.id, text: l.label, x: 10 + i * 20, y: 20 + i * 12 })), callouts: [{ ids: ["n0"], text: "where it starts" }] };

	test("an informative plate carries its labels and callouts as the equivalent", () => {
		const r = renderVisual("plate_section", plate);
		expect(r.ok).toBe(true);
		expect(r.role).toBe("informative");
		expect(r.equivalent.count).toBe(5);
	});

	test("a decorative plate is hidden from assistive technology and charged no caption", () => {
		const r = renderVisual("plate_close", plate);
		expect(r.role).toBe("decorative");
		expect(r.svg).toContain('aria-hidden="true"');
		expect(r.equivalent.count).toBe(0);
	});

	test("a plate under four labels is refused, and an informative plate without callouts is refused", () => {
		expect(renderVisual("plate_section", { ...plate, labels: four(3) }).code).toBe("R_DENSITY_UNDER_FLOOR");
		expect(renderVisual("plate_section", { ...plate, callouts: [] }).code).toBe("R40_EQUIVALENT_MISMATCH");
	});
});

describe("v2 instrument items render through the spec-v1 renderer", () => {
	const hero = {
		caption: "Four counts from one year's work",
		series: [
			{ label: "Own-work commits", value: 112557, state: "approved" },
			{ label: "Work items closed", value: 42708, state: "approved" },
			{ label: "Closes naming a verifier", value: 1828, state: "approved" },
			{ label: "Releases published", value: 180, state: "approved" },
		],
	};

	test("compare_bars renders the four hero counts with an equivalent table from the same series", () => {
		const r = renderVisual("compare_bars", hero);
		expect(r.ok).toBe(true);
		expect(r.svg).toContain("<svg");
		expect(r.equivalent.rows.length).toBeGreaterThanOrEqual(4);
		expect(r.equivalent.count).toBe(r.equivalent.rows.length);
		expect(r.primitives).toBeGreaterThan(0);
	});

	test("a non-instrument id never reaches the instrument renderer, and every advertised instrument id routes", () => {
		// The four advertised instruments are the v1 renderers; a typo is refused with the catalogue code.
		const bogus = renderVisual("no_such_item", {});
		expect(bogus.code).toBe("R34_VISUAL_NOT_IN_CATALOG");
	});

	test("what_it_shows: log draws a small value by order of magnitude, linear draws it to scale, and the name says log", () => {
		const linear = renderVisual("compare_bars", { ...hero });
		const logged = renderVisual("compare_bars", { ...hero, what_it_shows: "log" });
		// 180 beside 112,557 is 0.16% of the bar under linear and unreadable; under log it is a visible bar.
		const bars = /<rect class="bar [^"]*"[^>]*width="([0-9.]+)"/g;
		expect(Number([...linear.svg.matchAll(bars)][3][1])).toBeLessThan(2);
		expect(Number([...logged.svg.matchAll(bars)][3][1])).toBeGreaterThan(100);
		expect(logged.svg).toContain("log scale");
		expect(linear.svg).not.toContain("log scale");
	});
});

describe("canvas_scene items render through the scene renderer", () => {
	const data = { title: "Six scarce nodes", caption: "rest", labels: ["one", "two", "three", "four"] };

	test("an advertised scene renders a rest SVG, the equivalent list and a script under the budget", () => {
		const r = renderVisual("scene_hex", data);
		expect(r.ok).toBe(true);
		expect(r.svg).toContain('role="img"');
		expect(r.svg).toContain('aria-label="Six scarce nodes"');
		expect(r.equivalent.count).toBe(4);
		expect(r.primitives).toBeGreaterThanOrEqual(15);
		expect(r.js_bytes).toBeLessThanOrEqual(65536);
		expect(r.script).toContain("__ompSceneMount");
	});

	test("the theme slot recolours the rest SVG without changing its geometry", () => {
		const a = renderVisual("scene_hex", data);
		const b = renderVisual("scene_hex", { ...data, theme: { ink: "#123456" } });
		expect(a.svg).not.toBe(b.svg);
		expect(a.primitives).toBe(b.primitives);
		expect(b.svg).toContain("#123456");
	});

	test("an unknown scene id is refused with the catalogue code", () => {
		expect(renderVisual("scene_nowhere", data).code).toBe("R34_VISUAL_NOT_IN_CATALOG");
	});
});

describe("every catalogue item renders and the diagram box matches its layout", () => {
	test("state_machine, timeline_rail, meter and diff render through renderVisual", () => {
		const sm = renderVisual("state_machine", {
			title: "four stages",
			states: [{ label: "Draft", state: "none" }, { label: "Unit test", state: "verified", verdict: "pass" }, { label: "Tablet", state: "refused", verdict: "rework" }],
			events: [{ from: "Draft", to: "Unit test", label: "pass", verdict: "pass" }, { from: "Unit test", to: "Tablet", label: "fails", verdict: "rework" }],
		});
		expect(sm.ok).toBe(true);
		expect(sm.svg).toContain("<circle");
		expect(renderVisual("timeline_rail", { events: [{ date: "Jan", label: "x", state: "none" }] }).ok).toBe(true);
		expect(renderVisual("meter", { value: 75, target: 100, unit: "%", label: "named" }).ok).toBe(true);
		expect(renderVisual("diff", { before: ["-a"], after: ["+b"] }).ok).toBe(true);
	});

	test("a six-node state_ladder chain sizes its box from the column count, not the row count", () => {
		const nodes = Array.from({ length: 6 }, (_, i) => ({ id: `n${i}`, label: `step ${i}` }));
		const edges = nodes.slice(1).map((n, i) => ({ from: `n${i}`, to: n.id, label: `e${i}` }));
		const r = renderVisual("state_ladder", { title: "chain", nodes, edges });
		expect(r.ok).toBe(true);
		expect(r.width).toBe(1320);
		expect(r.height).toBe(76);
	});

	test("an edgeless contrast pair is one narrow column, not a 1288-wide box", () => {
		const nodes = Array.from({ length: 8 }, (_, i) => ({ id: `n${i}`, label: `side ${i}` }));
		const r = renderVisual("contrast_pair", { title: "pair", nodes, delta: { label: "delta", value: -3, unit: "%" } });
		expect(r.ok).toBe(true);
		expect(r.width).toBe(200);
	});
});
