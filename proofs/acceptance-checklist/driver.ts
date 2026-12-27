// One case in, one answer out, through the real parser: number, tick and first tag of every box.
// Imported by path at run time: `proof check` also runs this on a copy of the project with a planted mistake.
const { parseBoxes } = await import(`${process.env.PROOF_ROOT}/src/verify.ts`);
export {};
const plain: Record<string, string> = { "⏎": "\n", "⇥": "\t", "␍": "\r" };
for (const line of (await Bun.stdin.text()).split("\n").slice(0, -1)) {
	const boxes = parseBoxes(line.replace(/[⏎⇥␍]/g, sign => plain[sign]!));
	console.log(boxes.map((box: { item: number; checked: boolean; letter: string | null; phase: string | null }) =>
		`${box.item}${box.checked ? "x" : "o"}${box.letter ?? box.phase!.split(" ")[0]}`).join(" ") || "no box");
}
