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
		const nodes = four(4);
		const edges = [{ from: "n0", to: "n1", label: "x" }, { from: "n1", to: "n2", label: "y" }];
		const r = renderVisual("sequence_rail", { title: "count", nodes, edges });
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
		const r = renderVisual("arch_map", { title: "clean", nodes: four(4), edges: [{ from: "n0", to: "n1", label: "x" }] });
		expect(r.svg).not.toContain("<image");
		expect(r.svg).not.toContain("<script");
	});
});
