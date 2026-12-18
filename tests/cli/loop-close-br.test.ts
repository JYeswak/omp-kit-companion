// LOOPCLOSEBR1 (ompkit-69hrx): loop-close's production br argv carries the kit-standard no-auto flags, so a br call
// under tracker contention does not auto-import or auto-flush the shared tracker JSONL on every call.
//
// Runtime-selected on purpose: scripts/plant-parent.sh swaps the module under test through LOOP_CLOSE_MODULE so the
// same case fails against the parent, which builds bare br argv.
import { expect, test } from "bun:test";
import type * as LoopClose from "../../src/loop-close.ts";

const loopClose: typeof LoopClose = await import(process.env.LOOP_CLOSE_MODULE ?? "../../src/loop-close.ts");
type ArgvBuilder = (argv: readonly string[], env?: Readonly<Record<string, string | undefined>>) => string[];
// The parent module has no loopCloseBrArgv export; typeof keeps the read checked without a cast.
const buildArgv: ArgvBuilder | undefined = typeof loopClose.loopCloseBrArgv === "function" ? loopClose.loopCloseBrArgv : undefined;

test("LOOPCLOSEBR1: every br verb loop-close runs carries --no-auto-import and --no-auto-flush", () => {
	expect(typeof buildArgv).toBe("function");
	const cases: [string[], string[]][] = [
		[["list", "--label", "loop-close", "--limit", "0", "--json"], ["br", "--no-auto-import", "--no-auto-flush", "list", "--label", "loop-close", "--limit", "0", "--json"]],
		[["create", "--title", "x", "--json"], ["br", "--no-auto-import", "--no-auto-flush", "create", "--title", "x", "--json"]],
		[["update", "ompkit-1", "--status", "open", "--json"], ["br", "--no-auto-import", "--no-auto-flush", "update", "ompkit-1", "--status", "open", "--json"]],
		[["show", "ompkit-1", "--json"], ["br", "--no-auto-import", "--no-auto-flush", "show", "ompkit-1", "--json"]],
	];
	for (const [argv, expected] of cases) {
		expect(buildArgv!(argv, {})).toEqual(expected);
	}
});

test("LOOPCLOSEBR1: --db is added only when BEADS_DB is set, after the verb arguments", () => {
	expect(typeof buildArgv).toBe("function");
	expect(buildArgv!(["list", "--json"], { BEADS_DB: "/work/proj/.beads/beads.db" })).toEqual([
		"br", "--no-auto-import", "--no-auto-flush", "list", "--json", "--db", "/work/proj/.beads/beads.db",
	]);
	expect(buildArgv!(["list", "--json"], { BEADS_DB: "" })).toEqual(["br", "--no-auto-import", "--no-auto-flush", "list", "--json"]);
	expect(buildArgv!(["list", "--json"], {})).toEqual(["br", "--no-auto-import", "--no-auto-flush", "list", "--json"]);
});
