import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { COMMANDS } from "../../src/commands.ts";
import { PROFILE_RECIPE_KINDS } from "../../src/profile-recipes.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { type CliOutputScan, scanCliOutput } from "./cli-bundle-fixture.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

// OUTPUTIDS1: this file renders every CLI surface, so its cost follows host load. A fixed 120 s
// default timed out at load 28 and refused a land whose change was unrelated to it.
setDefaultTimeout(Math.round(fixtureDeadlineS(120) * 1000));
afterAll(cleanupAllOwnedTmp);

const cli = resolve(import.meta.dir, "../../src/cli.ts");
const batchCli = resolve(import.meta.dir, "cli-bundle-fixture.ts");
const scratch = join(import.meta.dir, "../../var/agent-tmp");
const home = ownedTmp("output-ids", { root: scratch }).path;
afterAll(() => rmSync(home, { recursive: true, force: true }));

const surfaces: string[][] = [
	[], ["--version"], ["-V"], ["help"],
	...COMMANDS.map((command) => ["help", command.name]),
	...COMMANDS.flatMap((command) => (command.subcommands ?? []).map((child) => ["help", command.name, child.name])),
	["capabilities", "--json"], ["schema", "--json"], ["quickstart"], ["examples"], ["examples", "mcp"],
	...PROFILE_RECIPE_KINDS.map((kind) => ["examples", kind]),
	["status", "--json"], ["doctor", "--json"], ["test", "--json"],
	// Refusal and usage-error paths render remediation text too.
	["update", "--apply", "--json"], ["undo", "not-a-receipt", "--json"], ["no-such-command"],
];

test("rendered CLI output never names internal tracker ids", async () => {
	const { XDG_STATE_HOME: _state, XDG_DATA_HOME: _data, XDG_CONFIG_HOME: _config, ...inherited } = process.env;
	const hits: { argv: string; id: string }[] = [];
	const silent: { argv: string; code: number }[] = [];
	// The release suite also forbids downloading OMP source into an isolated fixture HOME.
	const options = { cwd: home, env: { ...inherited, HOME: home, OMP_KIT_OMP_SRC_FETCH: "0" }, floor_s: 120 };
	// Only the same declarative surfaces that used the bundle share a process.
	const declarative = (args: string[]) => args.length === 0 ||
		["--version", "-V", "help", "capabilities", "schema", "quickstart", "examples", "no-such-command"].includes(args[0]!);
	const batch = surfaces.filter(declarative);
	const decoder = new TextDecoder();
	const bundle = await Bun.build({ entrypoints: [batchCli], target: "bun", outdir: home });
	const entry = bundle.outputs.find(output => output.kind === "entry-point");
	if (!entry) throw new Error("declarative CLI probe bundle produced no entry point");
	const results = runFixture([process.execPath, entry.path, JSON.stringify(batch)], options);
	if (results.rc !== 0) throw new Error(`declarative CLI probe failed (${results.rc}): ${decoder.decode(results.stderr)}`);
	const scans: CliOutputScan[] = JSON.parse(decoder.decode(results.stdout));
	if (scans.length !== batch.length) throw new Error(`declarative CLI probe returned ${scans.length} verdicts for ${batch.length} argv sets`);
	let index = 0;
	for (const args of surfaces) {
		const argv = `omp-kit ${args.join(" ")}`.trim();
		let scan: CliOutputScan;
		if (declarative(args)) {
			scan = scans[index++]!;
		} else {
			const result = runFixture([process.execPath, cli, ...args], options);
			scan = scanCliOutput(result.rc ?? -1, decoder.decode(result.stdout), decoder.decode(result.stderr));
		}
		if (scan.silent) silent.push({ argv, code: scan.code });
		for (const id of scan.ids) hits.push({ argv, id });
	}
	// A surface that printed nothing would pass the scan vacuously.
	expect(silent, `surfaces with empty stdout+stderr (expected none): ${JSON.stringify(silent)}`).toEqual([]);
	expect(hits, `internal ids in rendered output (expected none) over ${surfaces.length} surfaces: ${JSON.stringify(hits)}`).toEqual([]);
}, Math.round(fixtureDeadlineS(120) * 1000));
