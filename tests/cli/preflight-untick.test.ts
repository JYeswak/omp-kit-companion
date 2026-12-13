import { expect, test } from "bun:test";

// PREFLIGHTGAP1 (ompkit-t7cn7.14): `preflight in-review` promises every check the transition will face, so the
// unticked [build]/[landed] refusal must appear here before the act refuses it. The seam lets the planted run
// point PREFLIGHT_MODULE at the parent's src/preflight.ts.
const { preflightBead } = await import(process.env.PREFLIGHT_MODULE ?? "../../src/preflight.ts");

const TICKED = [
	"- [x] [a] [build] control `bun test a` -> rc 0",
	"- [x] [b] [build] planted `bun test b` -> rc 1",
].join("\n");

/** One in_progress bead, read from a fixture, judged by the real preflight. */
async function inReview(acceptance: string, over: { createdAt?: string } = {}) {
	const bead = {
		id: "kit-1", status: "in_progress", assignee: "Author", labels: [], description: "GOAL: x",
		created_at: over.createdAt ?? "2026-12-05T00:00:00Z",
		updated_at: "2026-12-05T00:00:00Z", acceptance_criteria: acceptance, comments: [],
	};
	const env = await preflightBead("in-review", process.cwd(), "kit-1", { read: async () => [bead] });
	return {
		all: env.findings,
		unticked: env.findings.filter((f: { code: string }) => f.code === "AC_UNTICKED_BUILD_LANDED"),
		ok: env.ok,
	};
}

test("PREFLIGHTGAP1 unticked build boxes block the in-review preflight exactly as the act refuses them", async () => {
	const found = await inReview(TICKED.replace("- [x] [a]", "- [ ] [a]"));
	expect(found.unticked).toHaveLength(1);
	expect(found.unticked[0].blocking).toBe(true);
	expect(found.unticked[0].detail).toContain("item 1");
	expect(found.ok).toBe(false);
});

test("a fully ticked bead reads OK, so the new check does not refuse ordinary work", async () => {
	const found = await inReview(TICKED);
	expect(found.unticked).toEqual([]);
	expect(found.ok).toBe(true);
});

test("live-only boxes left unticked stay OK: the act does not require them", async () => {
	const acceptance = `${TICKED}\n- [ ] [v] [live] live readback after deploy`;
	const found = await inReview(acceptance);
	expect(found.unticked).toEqual([]);
});

test("a bead older than the phase cutover keeps its legacy notice and is not refused", async () => {
	const found = await inReview(TICKED.replace("- [x] [a]", "- [ ] [a]"), { createdAt: "2026-01-01T00:00:00Z" });
	expect(found.unticked).toEqual([]);
	expect(found.all.some((f: { code: string }) => f.code === "AC_PHASE_LEGACY")).toBe(true);
	expect(found.ok).toBe(true);
});

test("every unticked build box is named, not just the first", async () => {
	const acceptance = "- [ ] [a] [build] one `true` -> rc 0\n- [ ] [b] [landed] two `true` -> rc 0";
	const found = await inReview(acceptance);
	expect(found.unticked).toHaveLength(1);
	expect(found.unticked[0].detail).toContain("item 1");
	expect(found.unticked[0].detail).toContain("item 2");
});
