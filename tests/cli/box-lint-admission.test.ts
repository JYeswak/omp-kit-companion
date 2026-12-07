// BOXLINTADMIT1 (ompkit-91owl): host-load is refused; role-less acceptances are advisory unless admission mode.
import { expect, test } from "bun:test";
import { run } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

interface Finding { index: number; letter: string | null; reason: string; detail: string }
interface Verdict { boxes: number; replayable: boolean; refused: Finding[]; legacy: Finding[]; advisory: Finding[] }
// plant-parent.sh points BOX_LINT_MODULE at the parent copy; a static import cannot.
const { judgeItem } = await import(process.env.BOX_LINT_MODULE ?? "../../scripts/box-lint.ts") as {
	judgeItem: (item: { id: string; acceptance: string; baseline: string | null }, opts?: { admission?: boolean }) => Verdict;
};
const CONTROL = "- [ ] [a] [build] control: the suite passes `bun test ./tests/x.test.ts` -> rc 0\n";
const PLANTED = "- [ ] [b] [build] planted: the parent fails `sh scripts/plant-parent.sh src/x.ts X_MODULE -- bun test ./tests/x.test.ts` -> rc 1\n";
const HOG = "- [ ] [a] [build] control: the gate waits under load `sh -c 'for i in 1 2 3; do perl -e \"alarm 600; 1 while 1\" & done; bun test ./tests/x.test.ts'` -> rc 0\n";
const judge = (acceptance: string, baseline: string | null = null, opts?: { admission?: boolean }) =>
	judgeItem({ id: "t", acceptance, baseline }, opts);
const reasons = (found: Finding[]) => found.map(entry => entry.reason);

test("host-load: a new box starting background perl busy loops is refused, naming the box and the fix", () => {
	const verdict = judge(HOG + PLANTED);
	expect(reasons(verdict.refused)).toContain("host-load");
	const hog = verdict.refused.find(entry => entry.reason === "host-load");
	expect(hog).toMatchObject({ index: 1, letter: "a" });
	expect(hog!.detail).toContain("1 while 1");
	expect(hog!.detail).toContain("preload or a stub");
	expect(verdict.replayable).toBe(true);
});

test("host-load: an unchanged hog is legacy, and an admissible pair with no hog passes", () => {
	const unchanged = judge(HOG + PLANTED, HOG + PLANTED);
	expect(unchanged.refused.filter(entry => entry.reason === "host-load")).toEqual([]);
	expect(reasons(unchanged.legacy)).toContain("host-load");
	const clean = judge(CONTROL + PLANTED);
	expect(clean).toMatchObject({ boxes: 2, replayable: true, refused: [], legacy: [], advisory: [] });
});

test("advisory: a control-only acceptance keeps rc and puts the conveyor text in advisory, never refused", () => {
	const verdict = judge(CONTROL);
	expect(verdict.refused).toEqual([]);
	expect(reasons(verdict.advisory)).toEqual(["not-admissible"]);
	expect(verdict.advisory[0]!.detail).toContain("no planted box: write `planted:` as the leading word of one acceptance box");
	expect(verdict.replayable).toBe(true);
});

test("advisory: a planted-only acceptance is advisory, never refused", () => {
	const verdict = judge(PLANTED);
	expect(verdict.refused).toEqual([]);
	expect(verdict.advisory[0]!.detail).toContain("no control box: write `control:` as the leading word of one acceptance box");
});

test("admission mode: judgeItem refuses not-admissible, and an unchanged acceptance stays legacy", () => {
	const created = judge(CONTROL, null, { admission: true });
	expect(reasons(created.refused)).toEqual(["not-admissible"]);
	expect(created.advisory).toEqual([]);
	const unchanged = judge(CONTROL, CONTROL, { admission: true });
	expect(unchanged.refused).toEqual([]);
	expect(reasons(unchanged.legacy)).toEqual(["not-admissible"]);
});

test("admission mode: the CLI flag refuses not-admissible", async () => {
	const result = await run(["bun", "scripts/box-lint.ts", "--admission"], {
		deadline_s: fixtureDeadlineS(30),
		stdin: JSON.stringify({ items: [{ id: "t", acceptance: CONTROL, baseline: null }] }),
	});
	expect(result.rc).toBe(0);
	const doc = JSON.parse(new TextDecoder().decode(result.stdout)) as { items: Verdict[] };
	expect(reasons(doc.items[0]!.refused)).toEqual(["not-admissible"]);
	expect(doc.items[0]!.advisory).toEqual([]);
});
