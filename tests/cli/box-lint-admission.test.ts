// BOXLINTADMIT1 (ompkit-91owl): host-load is refused; role-less acceptances are advisory unless admission mode.
import { expect, test } from "bun:test";
import { run } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

interface Finding { index: number; letter: string | null; reason: string; detail: string }
interface Verdict { boxes: number; replayable: boolean; refused: Finding[]; legacy: Finding[]; advisory: Finding[] }
// plant-parent.sh points BOX_LINT_MODULE at the parent copy; a static import cannot.
const { judgeItem } = await import(process.env.BOX_LINT_MODULE ?? "../../scripts/box-lint.ts") as {
	judgeItem: (item: { id: string; acceptance: string; baseline: string | null; description?: string; labels?: string[] }, opts?: { admission?: boolean }) => Verdict;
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

test("bare-test-path: a new box naming bun test on a bare relative path or directory is refused with the file named; ./ and absolute paths pass", () => {
	const bare = "- [ ] [a] [build] control: the suite passes `bun test tests/cli/x.test.ts -t X` -> rc 0\n- [ ] [b] [build] planted: the suite fails `bun test ./tests/cli/y.test.ts` -> rc 1\n";
	const verdict = judge(bare);
	expect(reasons(verdict.refused)).toEqual(["bare-test-path"]);
	expect(verdict.refused[0]!.detail).toContain("tests/cli/x.test.ts");
	expect(verdict.refused[0]!.detail).toContain("./tests/cli/x.test.ts");
	expect(verdict.replayable).toBe(false);
	const directory = judge("- [ ] [a] [build] control: the suite passes `bun test tests` -> rc 0\n- [ ] [b] [build] planted: the suite fails `false` -> rc 1");
	expect(reasons(directory.refused)).toEqual(["bare-test-path"]);
	expect(directory.refused[0]!.detail).toContain("(tests)");
	expect(directory.refused[0]!.detail).toContain("./tests");
	const nested = judge("- [ ] [a] [build] control: the suite passes `sh -c 'cd x && bun test tests/cli/x.test.ts'` -> rc 0\n- [ ] [b] [build] planted: the suite fails `false` -> rc 1");
	expect(reasons(nested.refused)).toEqual(["bare-test-path"]);
	const control = judge("- [ ] [a] [build] control: the suite passes `bun test ./tests/cli/x.test.ts -t \"bun test tests/y.test.ts\"` -> rc 0\n- [ ] [b] [build] planted: the suite fails `bun test /abs/tests/cli/y.test.ts -t X` -> rc 1\n");
	expect(control).toMatchObject({ boxes: 2, replayable: true, refused: [], legacy: [], advisory: [] });
	const echo = judge("- [ ] [a] [build] control: the suite prints `sh -c 'echo bun test tests/y.test.ts'` -> rc 0\n- [ ] [b] [build] planted: the suite fails `false` -> rc 1");
	expect(echo.refused).toEqual([]);
});

test("bare-test-path: redirections, comments and non-runner -- are ignored; plant-parent -- still refuses", () => {
	const clean = judge("- [ ] [a] [build] control: the suite passes `bun test ./tests/cli/x.test.ts 2>/dev/null # ok` -> rc 0\n- [ ] [b] [build] planted: the suite fails `bun test /abs/tests/cli/y.test.ts 2>&1` -> rc 1\n");
	expect(clean).toMatchObject({ boxes: 2, replayable: true, refused: [], legacy: [], advisory: [] });
	const echo = judge("- [ ] [a] [build] control: helper prints `echo -- bun test tests/x.test.ts` -> rc 0\n- [ ] [b] [build] planted: fails `false` -> rc 1\n");
	expect(echo.refused).toEqual([]);
	const wrapper = judge("- [ ] [a] [build] control: passes `sh scripts/plant-parent.sh src/x.ts X -- bun test tests/cli/x.test.ts` -> rc 0\n- [ ] [b] [build] planted: fails `false` -> rc 1\n");
	expect(reasons(wrapper.refused)).toEqual(["bare-test-path"]);
});

test("plant-outside-paths: a planted box outside the bead's declared paths is refused unless PLANT_PARENT is pinned", () => {
	const box = "- [ ] [a] [build] planted: the parent fails `sh scripts/plant-parent.sh src/other.ts OTHER_MOD -- bun test ./tests/x.test.ts` -> rc 1\n";
	const item = { id: "plant-outside", acceptance: box, baseline: null, description: "paths: src/x.ts\n", labels: [] as string[] };
	const refused = judgeItem(item);
	expect(reasons(refused.refused)).toContain("plant-outside-paths");
	expect(refused.refused.find(entry => entry.reason === "plant-outside-paths")?.detail).toContain("PLANT_PARENT=");
	const pinned = box.replace("`sh scripts", "`PLANT_PARENT=0123456789abcdef0123456789abcdef01234567 sh scripts");
	expect(reasons(judgeItem({ ...item, acceptance: pinned }).refused)).toEqual([]);
	const covered = box.replace("src/other.ts", "src/x.ts");
	expect(reasons(judgeItem({ ...item, acceptance: covered }).refused)).toEqual([]);
	expect(reasons(judgeItem({ ...item, description: "", labels: ["path:src/other.ts"] }).refused)).toEqual([]);
	const unchanged = judgeItem({ ...item, baseline: box });
	expect(reasons(unchanged.refused)).toEqual([]);
	expect(reasons(unchanged.legacy)).toContain("plant-outside-paths");
});

test("admission mode: the CLI names a zero-box bead's missing prerequisite without changing ordinary lint", async () => {
	const prose = "Legacy acceptance was never recorded as runnable boxes.";
	const items = [
		{ id: "legacy", acceptance: prose, baseline: prose },
		{ id: "new", acceptance: "", baseline: null },
		{ id: "ready", acceptance: CONTROL + PLANTED, baseline: null },
	];
	const call = async (flags: string[]) => {
		const entry = process.env.BOX_LINT_MODULE ?? "scripts/box-lint.ts";
		const result = await run(["bun", entry, ...flags], {
			deadline_s: fixtureDeadlineS(30),
			stdin: JSON.stringify({ items }),
		});
		expect(result.rc).toBe(0);
		const doc = JSON.parse(new TextDecoder().decode(result.stdout)) as { items: Verdict[] };
		expect(doc.items).toHaveLength(items.length);
		return doc.items;
	};
	const [legacy, empty, ready] = await call(["--admission"]);
	for (const verdict of [legacy, empty]) expect(verdict!.replayable).toBe(false);
	expect(legacy!.legacy[0]?.detail).toContain("no runnable acceptance boxes");
	expect(legacy!.refused).toEqual([]);
	expect(empty!.refused[0]?.detail).toContain("no runnable acceptance boxes");
	expect(ready).toMatchObject({ boxes: 2, replayable: true, refused: [], legacy: [], advisory: [] });

	const ordinary = await call([]);
	for (const verdict of ordinary.slice(0, 2)) {
		expect(verdict).toMatchObject({ boxes: 0, replayable: false, refused: [], legacy: [], advisory: [] });
	}
});
