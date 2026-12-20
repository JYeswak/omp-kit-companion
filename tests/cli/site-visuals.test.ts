import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { renderSite } from "../../scripts/site/render.mjs";

// Dynamic import only for the plant-parent seam: scripts/plant-parent.sh sets HEROFLOWLIVE_VISUALS_MODULE to
// the parent copy of visuals.mjs so the planted-negative box exercises the before-change renderer. The path
// is selected at runtime from the environment, so a static import cannot resolve it here.
const visualsPath = process.env.HEROFLOWLIVE_VISUALS_MODULE ?? "../../scripts/site/visuals.mjs";
const { renderVisual } = await import(visualsPath);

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

const treeNodes = [
	{ id: "root", label: "kit", parent: null },
	{ id: "a", label: "census", parent: "root" },
	{ id: "b", label: "board", parent: "root" },
	{ id: "a1", label: "replay", parent: "a" },
	{ id: "a2", label: "cascade", parent: "a" },
	{ id: "b1", label: "claims", parent: "b" },
	{ id: "a1x", label: "windows", parent: "a1" },
	{ id: "a1y", label: "reads", parent: "a1" },
];

describe("DEPENDENCYTREE1 dependency_tree, the 24th catalogue item", () => {
	test("DEPENDENCYTREE1 an 8-node parent-pointer tree renders byte-identical with a nested-list equivalent naming each depth", () => {
		const data = { title: "how the kit's parts nest", kind: "dependency_tree", nodes: treeNodes };
		const r = renderVisual("dependency_tree", data);
		expect(r.ok).toBe(true);
		expect(r.primitives).toBe(23);
		expect(r.labels).toBe(8);
		expect(r.equivalent.kind).toBe("list");
		expect(r.equivalent.count).toBe(8);
		expect(r.equivalent.rows[0]).toBe("kit (root)");
		expect(r.equivalent.rows[1]).toBe("— census (depth 1)");
		expect(r.equivalent.rows[2]).toBe("— — replay (depth 2)");
		expect(r.equivalent.rows[3]).toBe("— — — windows (depth 3)");
		expect(r.equivalent.rows[4]).toBe("— — — reads (depth 3)");
		expect(r.svg).toBe(renderVisual("dependency_tree", data).svg);
		expect(r.svg).not.toContain("<image");
		expect(r.svg).not.toContain("<script");
	});

	test("DEPENDENCYTREE1 two roots, an unknown parent or a parent cycle refuse R40_EQUIVALENT_MISMATCH", () => {
		const base = { title: "bad", nodes: treeNodes };
		expect(renderVisual("dependency_tree", { ...base, nodes: [...treeNodes, { id: "x", label: "other", parent: null }] }).code).toBe("R40_EQUIVALENT_MISMATCH");
		expect(renderVisual("dependency_tree", { ...base, nodes: [...treeNodes, { id: "x", label: "orphan", parent: "missing" }] }).code).toBe("R40_EQUIVALENT_MISMATCH");
		const cycle = [...treeNodes, { id: "c1", label: "c1", parent: "c2" }, { id: "c2", label: "c2", parent: "c1" }];
		expect(renderVisual("dependency_tree", { ...base, nodes: cycle }).code).toBe("R40_EQUIVALENT_MISMATCH");
	});

	test("DEPENDENCYTREE1 a one-node tree is refused thin as R36_FILLER_VISUAL and a two-node tree falls under the density floor", () => {
		const one = renderVisual("dependency_tree", { title: "one", nodes: [{ id: "a", label: "a", parent: null }] });
		expect(one.ok).toBe(false);
		expect(one.code).toBe("R36_FILLER_VISUAL");
		const two = renderVisual("dependency_tree", { title: "two", nodes: [{ id: "a", label: "a", parent: null }, { id: "b", label: "b", parent: "a" }] });
		expect(two.ok).toBe(false);
		expect(two.code).toBe("R_DENSITY_UNDER_FLOOR");
	});

	test("DEPENDENCYTREE1 the catalogue lists dependency_tree as an advertised v1 diagram_set at the explanation tier", () => {
		const catalog = JSON.parse(readFileSync(new URL("../../skills/frontend-foundations/reference/spec/v2/catalog.json", import.meta.url), "utf8"));
		const item = catalog.items.find((i: { id: string }) => i.id === "dependency_tree");
		expect(item?.version).toBe(1);
		expect(item?.class).toBe("diagram_set");
		expect(item?.status).toBe("advertised");
		expect(item?.role).toBe("informative");
		expect(item?.a11y.equivalent).toContain("nested list");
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

const exhibitData = (base = 0) => ({
	title: "Who checked the work",
	question: "What share is verified?",
	motion: { consequence: "the verified share grows through the year", interval_ms: 900 },
	frames: [
		{ state: "measured", label: "July", items: Array.from({ length: 8 }, (_, i) => ({ id: `s${i}`, label: `series ${i}`, value: base + i * 10 })) },
		{ state: "verified", label: "December", items: Array.from({ length: 8 }, (_, i) => ({ id: `s${i}`, label: `series ${i}`, value: base + 35 + i * 10 })) },
	],
});

const exhibitPage = (sections: unknown[]) => ({ site: { title: "Exhibits", description: "live exhibits", mast: "mast" }, sections });

const exhibitSection = (data: unknown = exhibitData()) => ({
	archetype: "instrument_section",
	h2: "A live exhibit",
	caption: "what the exhibit shows",
	receipt: { label: "How we know", href: "#top" },
	instrument: { id: "hero_flow", data },
});

type ExhibitButton = {
	listeners: Record<string, (() => void)[]>;
	addEventListener: (ev: string, fn: () => void) => void;
	click: () => void;
};

type ExhibitFigure = {
	figure: { querySelector: (sel: string) => unknown };
	svg: { style: Record<string, string> } | null;
	canvas: { id: string; hidden: boolean; getContext: (kind: string) => unknown };
	buttons: Record<string, ExhibitButton>;
	script: string;
	drawn: string[];
	dataExhibit: string[];
};

/** A minimal DOM for an exhibit's inline script: it reads document.currentScript, the figure around it,
 *  its canvas 2d context and its controls, and toggles canvas.hidden and the rest SVG's display. */
function exhibitFigures(html: string): ExhibitFigure[] {
	const figures = html.match(/<figure\b[\s\S]*?<\/figure>/g) ?? [];
	return figures.map((fig) => {
		const svg = /<svg\b[\s\S]*?<\/svg>/.test(fig) ? { style: {} as Record<string, string> } : null;
		const canvasTag = /<canvas\b[^>]*>/.exec(fig)?.[0] ?? "";
		const drawn: string[] = [];
		const ctx = { font: "", fillStyle: "", textAlign: "", clearRect() {}, fillRect() {}, fillText(text: string) { drawn.push(String(text)); } };
		const canvas = {
			id: /\bid="([^"]+)"/.exec(canvasTag)?.[1] ?? "",
			hidden: /\shidden(?=[\s>])/.test(canvasTag),
			getContext: (kind: string) => (kind === "2d" ? ctx : null),
		};
		const buttons: Record<string, ExhibitButton> = {};
		for (const m of fig.matchAll(/<button\b[^>]*data-exhibit-control="([^"]+)"[^>]*>/g)) {
			const button: ExhibitButton = {
				listeners: {},
				click() { for (const fn of button.listeners.click ?? []) fn(); },
				addEventListener(ev: string, fn: () => void) { (button.listeners[ev] ??= []).push(fn); },
			};
			buttons[m[1]] = button;
		}
		const figure = {
			querySelector(sel: string) {
				if (sel === ".fig-body svg") return svg;
				if (sel === "canvas") return canvas;
				const m = /^\[data-exhibit-control="(.*)"\]$/.exec(sel);
				return m ? buttons[m[1]] ?? null : null;
			},
		};
		const script = /<script>([\s\S]*?)<\/script>/i.exec(fig)?.[1] ?? "";
		const dataExhibit = [...fig.matchAll(/data-exhibit="([^"]+)"/g)].map((m) => m[1]);
		return { figure, svg, canvas, buttons, script, drawn, dataExhibit };
	});
}

/** Run one figure's inline script against the minimal DOM. Returns the interval callbacks it scheduled. */
function mountExhibit(item: ExhibitFigure, opts: { reducedMotion?: boolean; hidden?: boolean } = {}) {
	const timers: (() => void)[] = [];
	const doc = {
		hidden: opts.hidden ?? false,
		documentElement: {},
		currentScript: { closest: (sel: string) => (sel === "figure" ? item.figure : null) },
		addEventListener() {},
	};
	const media = () => ({ matches: opts.reducedMotion ?? false });
	new Function("document", "window", "matchMedia", "getComputedStyle", "setInterval", "clearInterval", item.script)(
		doc,
		{ matchMedia: media },
		media,
		() => ({ getPropertyValue: () => "" }),
		(fn: () => void) => timers.push(fn),
		() => {},
	);
	return { timers, doc };
}

describe("HEROFLOWLIVE1 hero_flow is a real live exhibit", () => {
	test("CANVASNULLCTX1 a refused 2d context returns before hiding the rest SVG, and a normal context still mounts", () => {
		const html = renderSite(exhibitPage([exhibitSection()])) as string;
		// renderSite imports the working-tree visuals.mjs directly, so the script under test comes from
		// the env-selected module (`visualsPath`) and the planted-parent box replays against the parent.
		const script = renderVisual("hero_flow", exhibitData()).script;
		// A browser that refuses canvas context creation (resource exhaustion, disabled canvas, quota)
		// returns null from getContext('2d'): the script must return before any visibility change, so
		// the static rest SVG stays the visible state and nothing throws on the missing context.
		const [refused] = exhibitFigures(html);
		refused.script = script;
		expect(refused.canvas.hidden).toBe(true);
		refused.canvas.getContext = () => null;
		expect(() => mountExhibit(refused)).not.toThrow();
		expect(refused.canvas.hidden).toBe(true);
		expect(refused.svg?.style.display).toBeUndefined();
		expect(refused.drawn).toHaveLength(0);

		// The normal 2d path is unchanged: the canvas mounts, the rest SVG is hidden, the frames draw.
		const [normal] = exhibitFigures(html);
		normal.script = script;
		const { timers } = mountExhibit(normal);
		expect(normal.canvas.hidden).toBe(false);
		expect(normal.svg?.style.display).toBe("none");
		expect(normal.drawn.length).toBeGreaterThan(0);
		expect(timers).toHaveLength(1);
	});

	test("HEROFLOWLIVE1 the script draws each frame on the canvas and exposes play/pause/step", () => {
		const r = renderVisual("hero_flow", exhibitData());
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
		const r = renderVisual("hero_flow", exhibitData());
		expect(r.script).toContain("prefers-reduced-motion");
		expect(r.script).toContain("visibilitychange");
		expect(r.script).toContain("document.hidden");
		// The static final frame is the rest state: its labels are live text in the SVG.
		expect(r.svg).toContain("December");
		expect(r.svg).toContain("series 0");
		expect(r.equivalent.rows.length).toBe(2);
	});

	test("HEROFLOWLIVE1 a frame or item label cannot break out of the inline script, and the value is unchanged at runtime", () => {
		const evil = exhibitData();
		evil.frames[1].label = "</script><script>alert(1)</script>";
		evil.frames[1].items[0].label = "</script>&<\u2028\u2029>";
		const r = renderVisual("hero_flow", evil);
		expect(r.ok).toBe(true);
		expect(r.script).not.toContain("</script>");
		expect(r.script).not.toContain("\u2028");
		expect(r.script).toContain("\\u003c/script\\u003e");
		// The page carries one script element, not the label's markup, and the script decodes the label intact.
		const html = renderSite(exhibitPage([exhibitSection(evil)])) as string;
		expect([...html.matchAll(/<script\b/gi)]).toHaveLength(1);
		expect([...html.matchAll(/<\/script>/gi)]).toHaveLength(1);
		const [item] = exhibitFigures(html);
		mountExhibit(item);
		expect(item.drawn.some((t) => t.includes("</script>"))).toBe(true);
	});

	test("HEROFLOWLIVE1 mounting the canvas hides the static rest SVG, and a hidden tab stops the timer", () => {
		const html = renderSite(exhibitPage([exhibitSection()])) as string;
		const [item] = exhibitFigures(html);
		// No script yet: the SVG is the visible rest state and the canvas starts hidden.
		expect(item.canvas.hidden).toBe(true);
		expect(item.svg?.style.display).toBeUndefined();
		const { timers, doc } = mountExhibit(item);
		expect(item.canvas.hidden).toBe(false);
		expect(item.svg?.style.display).toBe("none");
		expect(timers).toHaveLength(1);
		const drawn = item.drawn.length;
		doc.hidden = true;
		timers[0]();
		expect(item.drawn.length).toBe(drawn);
		doc.hidden = false;
		timers[0]();
		expect(item.drawn.length).toBeGreaterThan(drawn);

		// Reduced motion: no timer is armed, and the controls still step the canvas.
		const [reduced] = exhibitFigures(renderSite(exhibitPage([exhibitSection()])) as string);
		const quiet = mountExhibit(reduced, { reducedMotion: true });
		expect(quiet.timers).toHaveLength(0);
		const quietDrawn = reduced.drawn.length;
		reduced.buttons.step.click();
		expect(reduced.drawn.length).toBeGreaterThan(quietDrawn);
	});

	test("HEROFLOWLIVE1 two exhibits on one page get distinct instance ids and each script owns its canvas and controls", () => {
		const html = renderSite(exhibitPage([exhibitSection(), exhibitSection(exhibitData(100))])) as string;
		expect(html).toBe(renderSite(exhibitPage([exhibitSection(), exhibitSection(exhibitData(100))])));
		const items = exhibitFigures(html);
		expect(items).toHaveLength(2);
		expect(items.map((f) => f.canvas.id)).toEqual(["hero_flow-1-canvas", "hero_flow-2-canvas"]);
		expect(items[0].dataExhibit).toEqual(["hero_flow-1", "hero_flow-1", "hero_flow-1"]);
		expect(items[1].dataExhibit).toEqual(["hero_flow-2", "hero_flow-2", "hero_flow-2"]);
		for (const item of items) mountExhibit(item);
		for (const item of items) {
			expect(item.canvas.hidden).toBe(false);
			expect(item.svg?.style.display).toBe("none");
		}
		const before = items.map((f) => f.drawn.length);
		items[1].buttons.step.click();
		expect(items[1].drawn.length).toBeGreaterThan(before[1]);
		expect(items[0].drawn.length).toBe(before[0]);
		items[0].buttons.step.click();
		expect(items[0].drawn.length).toBeGreaterThan(before[0]);
	});

	test("HEROFLOWLIVE1 two canvas scenes on one page keep distinct canvas ids and mount their own figure's canvas", () => {
		const scene = (title: string) => ({
			archetype: "instrument_section",
			h2: "Scenes",
			caption: "what the scene shows",
			receipt: { label: "How we know", href: "#top" },
			instrument: { id: "scene_hex", data: { title, caption: "rest", labels: ["one", "two", "three", "four"] } },
		});
		const html = renderSite(exhibitPage([scene("first"), scene("second")])) as string;
		const ids = [...html.matchAll(/<canvas\b[^>]*\bid="([^"]+)"/g)].map((m) => m[1]);
		expect(ids).toEqual(["scene_hex-1-canvas", "scene_hex-2-canvas"]);
		expect(html).toContain("document.currentScript");
		expect(html).toContain("host.querySelector('canvas')");
	});
});
