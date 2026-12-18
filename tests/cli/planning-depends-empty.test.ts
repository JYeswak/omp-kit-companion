// ompkit-tzd2f5: a present but empty `depends-on:` field means zero dependencies;
// an absent field is still refused with the existing required-field reason.
import { expect, test } from "bun:test";
// plant-parent.sh points PLANNING_CONVERT_MODULE at the parent copy; a static import cannot.
const { planSliceDigests } = await import(process.env.PLANNING_CONVERT_MODULE ?? "../../src/planning-convert.ts") as {
	planSliceDigests: (source: string) => Record<string, string>;
};

function planWithDependsOn(dependsLine: string | null): string {
	const lines = [
		"```text",
		"### empty-dep — Measure the empty dependency spelling",
		"type: task priority: 1",
		"labels: plan:core8, mission:core8, test:planning-convert",
	];
	if (dependsLine !== null) lines.push(dependsLine);
	lines.push(
		"existing: (new)",
		"discovered-from: planning-convert-test",
		"WHAT: (a) The converter accepts the empty dependency spelling.",
		"WHY: Authors naturally write a valueless field for no dependencies.",
		"ACCEPTANCE:",
		"- [a] [build] The native database contains this item with no dependencies.",
		"- [a] [build] Planted negative: omitting the field is still refused.",
		"NO-CLAIM: This fixture does not certify unrelated tracker state.",
		"```",
	);
	return lines.join("\n");
}

test("empty dependency field parses as zero dependencies", () => {
	const empty = planSliceDigests(planWithDependsOn("depends-on:"));
	expect(empty["empty-dep"]).toBeDefined();
	const none = planSliceDigests(planWithDependsOn("depends-on: (none)"));
	expect(empty["empty-dep"]).toBe(none["empty-dep"]);
});

test("absent depends-on field stays refused", () => {
	const missing = planSliceDigests(planWithDependsOn(null));
	expect(missing["empty-dep"]).toBeUndefined();
});
