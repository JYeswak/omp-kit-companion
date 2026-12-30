import { expect, test } from "bun:test";
import { resolve } from "node:path";
import { checkPlanCitations } from "../../src/planning-cite.ts";

const root = resolve(import.meta.dir, "../..");
const next = "missing-prospective/next.test.ts";
const q = "`";
const opening = q.repeat(3) + "text";
const closing = q.repeat(3);
const heading = "### probe — Prospective checks";
const box = (words: string, path = next) => `- [ ] [a] [build] ${words} ${q}bun test ./${path}${q} -> rc 0`;
const unresolved = (line: number, artifact = next) => expect.objectContaining({ code: "CITATION_UNRESOLVED", line, artifact });
const missing = (line: number) => expect.objectContaining({ code: "CITATION_MISSING", line });
const check = (...lines: string[]) => checkPlanCitations(lines.join("\n"), { root });

test("PROSPECTIVEOPERAND exempts declared paths and command operands, not current claims in item fields", () => {
	const report = check(opening, heading,
		"WHAT:",
		`paths: ${next} missing-prospective/uses/tool.ts`,
		`plant-parent: missing-prospective/reads/parent.ts attempt [a]`,
		"WHY: FACT: The contract lives at package.json:1.",
		`FACT: The parent exists at ${next}.`,
		`The parser is defined in missing-prospective/parser.ts.`,
		"ACCEPTANCE:",
		box("control: the regression passes"),
		box("control: FACT: Release history was checked"),
		"NO-CLAIM: FACT: Follow-up was reviewed.",
		closing);
	expect(report.findings).toEqual([unresolved(7), unresolved(8, "missing-prospective/parser.ts"), missing(11), missing(12)]);
	expect(report.resolved_citations).toBe(1);
});

test("PLANCITETARGET1 checks D-F01 and keeps explicit markers and independent box claims in scope", () => {
	const planted = check(opening, "### probe Probe", "WHY:", `FACT: exists at ${next}`,
		"ACCEPTANCE:", box(`control: exists at ${next}`), closing);
	expect(planted.findings).toEqual([unresolved(4)]);

	const report = check(opening, heading, "ACCEPTANCE:",
		box(`control: the existing test lives at ${next}`),
		box("The suite exports package.json"),
		box(`FACT: exists at ${next}`),
		box(`control: TARGET: the new test lives at ${next}`),
		box(`control: exists at ${next}`, "another-prospective.test.ts"),
		box("planted: passes at missing-prospective/reads/elsewhere.ts"),
		closing);
	expect(report.findings).toEqual([unresolved(4), missing(5), unresolved(6), unresolved(8), unresolved(9, "missing-prospective/reads/elsewhere.ts")]);
});

test("PLANCITETARGET1 checks prose on a paths declaration", () => {
	const report = check(opening, heading, "WHAT:",
		"paths: src/definitely-missing-file.ts already exists and passes today",
		"paths: src/a.ts src/b.ts already exists and passes today",
		"paths: src/definitely-missing-file.ts exists.",
		"paths: a/b.ts c/d.md",
		closing);
	expect(report.findings).toEqual([
		unresolved(4, "src/definitely-missing-file.ts"),
		unresolved(5, "src/a.ts"), unresolved(5, "src/b.ts"),
		unresolved(6, "src/definitely-missing-file.ts"),
	]);
	expect(report.target_statements).toBe(1);
});

test("PLANCITETARGET1 checks prose after a plant-parent file and symbol", () => {
	const report = check(opening, heading, "WHAT:",
		"plant-parent: src/definitely-missing-file.ts symbol and it exists today",
		closing);
	expect(report.findings).toEqual([unresolved(4, "src/definitely-missing-file.ts")]);
	expect(report.target_statements).toBe(0);
});

test("PLANCITETARGET1 does not exploit malformed fences or boxes to exempt a claim", () => {
	const obligation = box("the regression passes");
	for (const lines of [
		[opening, heading, "ACCEPTANCE:", obligation],
		[opening + " extra", heading, "ACCEPTANCE:", obligation, closing],
		[opening, "### -bad — Not an item", "ACCEPTANCE:", obligation, closing],
		[opening, "### bad- — Not an item", "ACCEPTANCE:", obligation, closing],
		[opening, "### Bad — Not an item", "ACCEPTANCE:", obligation, closing],
		[opening, "### probe", "ACCEPTANCE:", obligation, closing],
		[opening, "an example, not an item", "ACCEPTANCE:", obligation, closing],
		[opening, heading, "WHY:", obligation, closing],
		[opening, heading, "ACCEPTANCE:", obligation, closing + "md", closing],
		[opening, "unclosed outer item", opening, heading, "ACCEPTANCE:" + " " + obligation, closing],
	]) expect(check(...lines).findings).toEqual([unresolved(lines.findIndex(line => line.includes(obligation)) + 1, "./" + next)]);

	const malformed = [
		obligation.replace("[build]", "[unknown]"),
		obligation.replace("[a] ", ""),
		obligation.replace("[a]", "[v]"),
		obligation.replace("[ ]", "[x]"),
		obligation.replace("[build] ", ""),
		obligation.replace(" -> rc 0", " ->"),
		obligation.replace(" -> rc 0", " -> rc 0; rc 1"),
		obligation.replace(" -> rc 0", " -> 1 pass -> rc 0"),
		obligation.replace("passes ", "passes -> rc 1 "),
		`${obligation} ${q}bun test other.ts${q}`,
		`- [ ] [a] [build] the regression passes at ${next}`,
		`- [ ] [a] [build] ${q}bun test ${next} passes${q} -> rc 0`,
		`- [ ] [a] [build] the regression for ${next} passes ${q} ${q} -> rc 0`,
		`- [ ] [a] [build] the regression for ${next} passes ${q}${q} -> rc 0`,
	];
	for (const line of malformed) {
		const result = check(opening, heading, "ACCEPTANCE:", line, closing);
		expect(result.findings[0]).toEqual(expect.objectContaining({ code: "CITATION_UNRESOLVED", line: 4 }));
		expect(result.findings[0]?.claim.startsWith("- [")).toBe(true);
		expect(result.target_statements).toBe(0);
	}
});

test("PLANCITETARGET1 stops the exemption at field and fence boundaries", () => {
	const report = check(opening, heading,
		`paths: ${next}; FACT: historical review completed.`,
		`paths: FACT: approval was recorded.`,
		"plant-parent: The scanner exports package.json.",
		`ACCEPTANCE: ${box("planted: exists in " + next, `'${next}'`)}`,
		box("control: exists in " + next + " elsewhere"),
		box("control: exists at " + next, `${next}.bak`),
		box("control: exists at artifact", "artifact"),
		box("TARGET: run the acceptance test"),
		`NO-CLAIM: ${box("control: the regression passes")}`,
		closing,
		box("the regression passes"),
		"- [ ] [a] [build] FACT: a malformed box is not an exemption",
		`paths: ${next} missing-prospective/uses/tool.ts`);
	expect(report.findings).toEqual([missing(3), missing(4), missing(5), unresolved(7), unresolved(8), unresolved(11, "./" + next), unresolved(13, "./" + next), missing(14),
		unresolved(15), unresolved(15, "missing-prospective/uses/tool.ts")]);
	expect(report.target_statements).toBe(6);
});

test("PLANCITETARGET1 distinguishes prose and malformed fences from closed code examples", () => {
	for (const lang of ["", "md", "markdown", "text"]) {
		const report = check(closing + lang, "FACT: a fact cannot borrow evidence", closing);
		expect(report.findings).toEqual([missing(2)]);
	}
	expect(check(closing + "js", "FACT: a code example is not a claim", closing, "FACT: now review the prose").findings).toEqual([missing(4)]);
	expect(check(closing + "js", "FACT: unclosed code cannot hide a claim").findings).toEqual([missing(2)]);
	expect(check().status).toBe("PASS");
});

test("PLANCITETARGET1 admits only the syntax owned by the item and box grammar", () => {
	const good = check(`  ${opening}`, "  ###  probe \t — Valid draft item",
		`plant-parent: missing-prospective/uses/parent.ts \t Namespace.checkChild  [phase]`,
		"plant-parent: missing-prospective/uses/another.ts Registry.scan",
		"ACCEPTANCE:",
		box(`control:exists at \t${next}`).replace("-> rc 0", "-> \trc \t42"),
		`  ${closing}`);
	expect(good.findings).toEqual([]);
	expect(good.target_statements).toBe(3);

	const obligation = box("the check passes");
	for (const fence of [
		[opening, "Example ### probe — Not a heading", "ACCEPTANCE:", obligation, closing],
		[closing + "markdown", heading, "ACCEPTANCE:", obligation, closing],
		[opening, heading, "WHAT:", obligation, closing],
		[opening, heading, "", obligation, closing],
	]) expect(check(...fence).findings).toEqual([unresolved(4, "./" + next)]);
	expect(check(closing + " broken " + closing + "js", "FACT: malformed opener", closing).findings).toEqual([missing(2)]);
	expect(check(closing + "js extra", "FACT: malformed opener", closing).findings).toEqual([missing(2)]);
	expect(check(opening, heading, "ACCEPTANCE:", obligation, closing, obligation).findings).toEqual([unresolved(6, "./" + next)]);
	expect(check("Preamble is not a fence.", opening, heading, "ACCEPTANCE:", obligation, closing).findings).toEqual([]);

	const declarations = check(opening, heading, "WHAT:",
		`The editor exports paths: ${next}`,
		`plant-parent: The editor uses ${next} Root.check`,
		`WHY: ${next} reads`,
		"paths:",
		closing);
	expect(declarations.findings).toEqual([unresolved(4), unresolved(5), unresolved(6)]);
	expect(declarations.target_statements).toBe(0);
});

test("PLANCITETARGET1 checks the words rather than a substring of an expected operand", () => {
	const other = "missing-prospective/another.ts";
	const words = `the control: the record exists at ${next}`;
	const report = check(opening, heading, "ACCEPTANCE:",
		box(`control:   exists at ${next}`),
		box(`exists cat ${next}`, "c" + next),
		box(`exists at ${next} and ${other}`, `"${next} and ${other}"`),
		box(words),
		box("control-site: FACT: an annotation is not at the start of the obligation"),
		closing);
	expect(report.findings).toEqual([unresolved(5), unresolved(6), unresolved(6, other),
		expect.objectContaining({ code: "CITATION_UNRESOLVED", line: 7, claim: words })]);
});
