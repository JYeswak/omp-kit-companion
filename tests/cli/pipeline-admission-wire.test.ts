/** CLI-CHECK-WIRE1: the native grammar and help expose the existing nonmutating pipeline check surface. */
import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { lineCount, moduleSizeFinding } from "../../scripts/module-size-check.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import type * as CommandsModule from "../../src/commands.ts";
import { makeHarness } from "../pipeline/harness.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";

const root = join(import.meta.dir, "../..");
const driver = "src/commands.ts";
// The exact parent module is selected by plant-parent.sh (CONVEYOR_PARENT_MODULE).
const mod = (await import(process.env["CONVEYOR_PARENT_MODULE"] ?? join(root, driver))) as typeof CommandsModule;
const CHECK_USAGE = "pipeline check --bead ID [--repo PATH] [--parent SHA] [--paths PATH...] [--result-dir DIR] [--json]";
const CHECK_FLAGS = ["--bead", "--repo", "--parent", "--paths", "--result-dir"];
const CONTROL = "- [ ] [a] [build] control: the affected check passes: `bun test ./tests/local.test.ts` -> rc 0";
const PLANTED = "- [ ] [a] [build] planted: the known bad case fails: `bun test ./tests/local.test.ts -t known-bad` -> rc 1 and prints AssertionError: known-bad";

type SchemaShape = {
	type?: "object" | "array" | "string" | "boolean" | "number" | "null" | ("object" | "array" | "string" | "boolean" | "number" | "null")[];
	required?: readonly string[];
	properties?: Readonly<Record<string, SchemaShape>>;
	items?: SchemaShape;
	enum?: readonly unknown[];
	anyOf?: readonly SchemaShape[];
};

function conforms(value: unknown, shape: SchemaShape): boolean {
	if (shape.anyOf) return shape.anyOf.some((option) => conforms(value, option));
	if (shape.enum && !shape.enum.includes(value)) return false;
	if (Array.isArray(shape.type)) return shape.type.some((type) => conforms(value, { ...shape, type }));
	if (shape.type === "null") return value === null;
	if (shape.type === "array") {
		if (!Array.isArray(value)) return false;
		const items = shape.items;
		return !items || value.every((entry) => conforms(entry, items));
	}
	if (shape.type === "object") {
		if (!value || typeof value !== "object" || Array.isArray(value)) return false;
		const record = value as Record<string, unknown>;
		if (shape.required?.some((key) => !(key in record))) return false;
		return Object.entries(shape.properties ?? {}).every(([key, property]) => !(key in record) || conforms(record[key], property));
	}
	return !shape.type || typeof value === shape.type;
}

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

test("conveyor cli_check_wire CONTROL", async () => {
	const scratch = ownedTmp("pipeline-admission-wire");
	try {
		const fixture = scratch.path;
		const home = join(fixture, "home");
		const tracker = join(fixture, ".beads");
		const tmp = join(fixture, "tmp");
		mkdirSync(home, { recursive: true });
		mkdirSync(tracker, { recursive: true });
		mkdirSync(tmp, { recursive: true });
		const beadFile = join(tracker, "issues.jsonl");
		const trackerBefore = JSON.stringify([{ id: "kit-wire", status: "open", description: "isolated tracker fixture" }]) + "\n";
		writeFileSync(beadFile, trackerBefore);
		const env = {
			PATH: process.env["PATH"] ?? "/usr/bin:/bin",
			HOME: home,
			TMPDIR: tmp,
			XDG_CONFIG_HOME: join(home, "xdg-config"),
			XDG_STATE_HOME: join(home, "xdg-state"),
			XDG_DATA_HOME: join(home, "xdg-data"),
			XDG_CACHE_HOME: join(home, "xdg-cache"),
			BUN_RUNTIME_TRANSPILER_CACHE_PATH: join(fixture, "bun-cache"),
			AGENT_NAME: "",
			BOARD_PROFILE: "",
			FLEET_MAIL_BACKEND: "",
			NO_COLOR: "1",
		};
		const cli = (args: string[]) => runFixtureAsync([process.execPath, join(root, "src", "cli.ts"), ...args], { cwd: fixture, env, floor_s: 30 });

		// Help names the valid argv and the read-only predicate, never granting authorization.
		const help = await cli(["help", "pipeline", "check", "--json"]);
		expect(help.rc, text(help.stderr)).toBe(0);
		const helpText = JSON.parse(text(help.stdout)).data.text as string;
		expect(helpText).toContain(`Usage: omp-kit ${CHECK_USAGE}`);
		expect(helpText).toContain("read-only, writes nothing and grants no authorization");
		for (const flag of ["--bead ID", "--repo PATH", "--parent SHA", "--paths PATH", "--result-dir DIR"]) expect(helpText).toContain(flag);
		expect(helpText).not.toContain("--apply");

		// An unknown option is refused before any handler or tracker call.
		const unknown = await cli(["pipeline", "check", "--bogus", "--json"]);
		expect(unknown.rc).toBe(2);
		const unknownEnvelope = JSON.parse(text(unknown.stdout));
		expect(unknownEnvelope.ok).toBe(false);
		expect(unknownEnvelope.errors[0]).toMatchObject({ code: "UNKNOWN_FLAG", message: "Unknown flag: --bogus" });

		// The no-write predicate is visible from the installed CLI: --apply is not a valid option for check.
		const apply = await cli(["pipeline", "check", "--apply", "--json"]);
		expect(apply.rc).toBe(2);
		const applyEnvelope = JSON.parse(text(apply.stdout));
		expect(applyEnvelope.errors[0]).toMatchObject({ code: "INVALID_FLAG", message: "--apply is not valid for check" });

		// The grammar schema exposes the same nonmutating predicate and the shared check data model.
		const schema = await cli(["schema", "--json"]);
		expect(schema.rc, text(schema.stderr)).toBe(0);
		const schemaData = JSON.parse(text(schema.stdout)).data;
		const pipeline = (schemaData.commands as CommandsModule.Command[]).find((command) => command.name === "pipeline");
		const check = pipeline?.subcommands?.find((command) => command.name === "check");
		expect(check).toMatchObject({ name: "check", usage: CHECK_USAGE, runnable: false, mutation: false });
		expect(check?.flags.map((flag) => flag.name)).toEqual(CHECK_FLAGS);
		expect(check?.description).toContain("writes nothing and grants no authorization");
		expect(schemaData.command_data["pipeline check"]).toBeDefined();

		// The isolated tracker is untouched by help, refusals and schema inspection.
		expect(readFileSync(beadFile, "utf8")).toBe(trackerBefore);
		expect(readdirSync(tracker)).toEqual(["issues.jsonl"]);
	} finally {
		scratch.cleanup();
	}
}, fixtureDeadlineS(30) * 1000);

test("conveyor cli_check_wire P_CLI_CHECK_WIRE", async () => {
	const pipeline = mod.COMMANDS.find((command) => command.name === "pipeline");
	const check = pipeline?.subcommands?.find((command) => command.name === "check");
	if (check === undefined) console.error("not ok P_CLI_CHECK_WIRE");
	expect(check).toBeDefined();
	if (check === undefined) return;

	// Native parser and help options match the existing check surface, and the no-write predicate is explicit.
	expect(check.usage).toBe(CHECK_USAGE);
	expect(check.flags.map((flag) => flag.name)).toEqual(CHECK_FLAGS);
	expect(check.flags.find((flag) => flag.name === "--paths")?.repeatable).toBe(true);
	expect(check.mutation).toBe(false);
	expect(check.flags.map((flag) => flag.name)).not.toContain("--apply");
	expect(check.flags.map((flag) => flag.name)).not.toContain("--yes");
	expect(check.description).toContain("read-only, writes nothing and grants no authorization");
	expect(pipeline?.usage).toContain("check");
	const schema = check.dataSchema as unknown as SchemaShape;
	expect(schema.required).toEqual(["overall", "ok", "text"]);

	const h = await makeHarness();
	// Unterminated acceptance outcome on an otherwise eligible fixture: exact reason, no native claim.
	h.mkBead("kit-wire-bad", { boxes: [CONTROL, PLANTED, "- [ ] [a] [build] never closed: `abc -> rc 0"], paths: "tests/local.test.ts", plantParent: "work.txt one [a]" });
	const bad = await h.run("check", { "--bead": "kit-wire-bad", "--repo": h.repo, "--result-dir": h.resultDir, "--parent": h.parent });
	expect(bad.code).toBe(2);
	expect(bad.data).toMatchObject({ overall: "REFUSED", ok: false, state: "BLOCKED:needs-spec",
		issues: [{ code: "REPLAY_ARGV", field: "acceptance", detail: "acceptance boxes omp-kit verify cannot replay: [a] no-command" }],
		nextArgv: ["br", "show", "kit-wire-bad", "--json", "--no-auto-import", "--no-auto-flush"],
		text: "REPLAY_ARGV: acceptance boxes omp-kit verify cannot replay: [a] no-command" });
	expect(bad.data.contract).toBeUndefined();
	expect(conforms(bad.data, schema)).toBe(true);

	// Valid preview returns the shared replay contract and remains read-only.
	h.mkBead("kit-wire-good", { boxes: [CONTROL, PLANTED], paths: "tests/local.test.ts", plantParent: "work.txt one [a]" });
	const trackerBefore = readFileSync(h.beadFile("kit-wire-good"), "utf8");
	const clean = await h.run("check", { "--bead": "kit-wire-good", "--repo": h.repo, "--result-dir": h.resultDir, "--parent": h.parent });
	expect(clean.code).toBe(0);
	expect(clean.data).toMatchObject({ overall: "READY", ok: true, text: "replay contract ready; nothing ran", contract: {
		bead: "kit-wire-good", parent: h.parent, repo: h.repo, resultDir: h.resultDir, ownedPaths: ["tests/local.test.ts"] } });
	expect(conforms(clean.data, schema)).toBe(true);
	for (const tool of ["omp", "vb", "ovnfs", "omp-kit"]) expect(h.calls(tool)).toEqual([]);
	expect(readFileSync(h.beadFile("kit-wire-good"), "utf8")).toBe(trackerBefore);
}, fixtureDeadlineS(30) * 1000);

test("module ceiling cli_check_wire", () => {
	// Immediate parent d1040d99bb9378d5be1faca847312e337c9f50ef; measured from its Git blob.
	const parent = { lines: 1615, bytes: 205441, longestByteLine: 2798 };
	const measure = (file: string) => {
		const content = readFileSync(join(root, file), "utf8");
		return { lines: lineCount(content), bytes: Buffer.byteLength(content), longestByteLine: content.split("\n").reduce((max, line) => Math.max(max, Buffer.byteLength(line)), 0) };
	};
	const candidate = measure(driver);
	expect(moduleSizeFinding(driver, candidate.lines, parent.lines)).toBeNull();
	expect(moduleSizeFinding(driver, parent.lines + 1, parent.lines)).toContain("grew");
	expect(candidate.lines).toBeLessThanOrEqual(parent.lines);
	expect(candidate.longestByteLine).toBeLessThanOrEqual(parent.longestByteLine);
	console.log(`cli_check_wire module ceiling ${JSON.stringify({ parent, candidate })}`);
});
