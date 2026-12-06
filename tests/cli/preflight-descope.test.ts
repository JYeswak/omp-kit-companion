import { expect, test } from "bun:test";

const { preflightBead } = await import(process.env.PREFLIGHT_MODULE ?? "../../src/preflight.ts");

const ORIGINAL = [
	"- [x] [a] [build] control `bun test a` -> rc 0",
	"- [ ] [b] [build] planted `bun test b` -> rc 1",
].join("\n");

async function inReview(over: { acceptance?: string; comments?: string[] }) {
	const bead = {
		id: "kit-1", status: "in_progress", assignee: "Author", updated_at: "2026-12-05T00:00:00Z", labels: [],
		description: `GOAL: x\n\n## Original acceptance (before omp-kit verify moved [live] to kit-2)\n${ORIGINAL}\n\n## Later\ntext`,
		acceptance_criteria: over.acceptance ?? ORIGINAL,
		comments: (over.comments ?? []).map((text, i) => ({ id: i, text, created_at: "2026-12-05T00:00:00Z" })),
	};
	const env = await preflightBead("in-review", process.cwd(), "kit-1", { read: async () => [bead] });
	return env.findings.filter((f: { code: string }) => f.code === "ACCEPTANCE_DESCOPED");
}

test("unchanged boxes are not flagged", async () => {
	expect(await inReview({})).toEqual([]);
});

test("a deleted box is flagged and named", async () => {
	const found = await inReview({ acceptance: "- [x] [a] [build] control `bun test a` -> rc 0" });
	expect(found).toHaveLength(1);
	expect(found[0].detail).toContain("[b] deleted");
	expect(found[0].blocking).toBe(false);
});

test("an unticked box is flagged", async () => {
	const found = await inReview({ acceptance: ORIGINAL.replace("- [x] [a]", "- [ ] [a]") });
	expect(found).toHaveLength(1);
	expect(found[0].detail).toContain("[a] unticked");
});

test("a reworded box is flagged as reworded, not deleted", async () => {
	const found = await inReview({ acceptance: ORIGINAL.replace("planted `bun test b` -> rc 1", "planted `true` -> rc 0") });
	expect(found).toHaveLength(1);
	expect(found[0].detail).toContain("[b] reworded");
});

test("a Supersedes: line naming the box admits the change; naming another box does not", async () => {
	const dropped = "- [x] [a] [build] control `bun test a` -> rc 0";
	expect(await inReview({ acceptance: dropped, comments: ["Supersedes: [b] moved to kit-2"] })).toEqual([]);
	expect(await inReview({ acceptance: `${dropped}\nSupersedes: [b]` })).toEqual([]);
	expect(await inReview({ acceptance: dropped, comments: ["Supersedes: [a] unrelated"] })).toHaveLength(1);
});
