import { expect, jest, test } from "bun:test";
import { fixtureDeadlineS } from "./fixture-process.ts";

// Exception to ts-no-dynamic-import: the specifier is genuinely runtime-selected —
// plant-parent runs this test with VERIFY_MODULE pointed at the parent commit's copy.
const modPath = process.env.VERIFY_MODULE ?? "../../src/verify.ts";
const mod = (await import(modPath)) as {
	witnessRunsAgainstParent: (command: string) => boolean;
};

jest.setTimeout(fixtureDeadlineS(30) * 1_000);

test("plain and env forms recognised", () => {
	expect(typeof mod.witnessRunsAgainstParent, "witnessRunsAgainstParent is exported (parent has no fix)").toBe("function");
	const full = "bun test ./tests/cli/env-plant-form.test.ts -t 'plain and env forms recognised'";
	expect(mod.witnessRunsAgainstParent(`sh scripts/plant-parent.sh src/verify.ts VERIFY_MODULE -- ${full}`)).toBe(true);
	expect(mod.witnessRunsAgainstParent(`scripts/plant-parent.sh src/verify.ts VERIFY_MODULE -- ${full}`)).toBe(true);
	expect(mod.witnessRunsAgainstParent(`env PLANT_PARENT=abc123 sh scripts/plant-parent.sh src/verify.ts VERIFY_MODULE -- ${full}`)).toBe(true);
	expect(mod.witnessRunsAgainstParent(`env sh scripts/plant-parent.sh src/verify.ts VERIFY_MODULE -- ${full}`)).toBe(true);
	expect(mod.witnessRunsAgainstParent(`env A=1 PLANT_PARENT=abc123 sh scripts/plant-parent.sh src/verify.ts VERIFY_MODULE -- ${full}`)).toBe(true);
	expect(mod.witnessRunsAgainstParent(`sh scripts/plant-parent.sh src/verify.ts VERIFY_MODULE -- ${full}; echo hi`)).toBe(false);
	expect(mod.witnessRunsAgainstParent(`env PLANT_PARENT=abc123 sh scripts/plant-parent.sh src/verify.ts VERIFY_MODULE -- ${full}; echo hi`)).toBe(false);
});

test("empty refused and env full recognised", () => {
	expect(typeof mod.witnessRunsAgainstParent, "witnessRunsAgainstParent is exported (parent has no fix)").toBe("function");
	const full = "bun test ./tests/cli/env-plant-form.test.ts -t 'empty refused and env full recognised'";
	expect(mod.witnessRunsAgainstParent("sh scripts/plant-parent.sh src/verify.ts VERIFY_MODULE --")).toBe(false);
	expect(mod.witnessRunsAgainstParent("env PLANT_PARENT=abc123 sh scripts/plant-parent.sh src/verify.ts VERIFY_MODULE --")).toBe(false);
	expect(mod.witnessRunsAgainstParent(`env PLANT_PARENT=abc123 sh scripts/plant-parent.sh src/verify.ts VERIFY_MODULE -- ${full}`)).toBe(true);
});
