/**
 * One custody holder per phase: the owned paths are reserved under the label
 * the builder runs as (so fleet-guard accepts its tracked edits), moved to the
 * seat after APPROVE and before land, and released from whichever holder
 * holds them when the run ends.
 *
 * The module under test is loaded through PIPELINE_MODULE so the planted box
 * can point this same test at the parent commit's src/bead-pipeline.ts.
 */
import { expect, test } from "bun:test";
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import type * as PipelineExports from "../../src/bead-pipeline.ts";
import { makeHarness, type Harness } from "./harness.ts";

type PipelineModule = typeof PipelineExports;
// Dynamic: the specifier is runtime-selected so a planted run can load the parent commit's module.
const mod = (await import(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts")) as PipelineModule;

const SEAT = "TestSeat";
/** The default builder label: it carries the bead id. */
const builderOf = (bead: string): string => `${SEAT}-builder-${bead}`;
/** The default declared paths of a harness bead (product file, test, release note and the work file), in declared order. */
const declared = (bead: string): string[] => ["work.txt", "src/work.txt", "tests/work.test.txt", `changelog.d/${bead.split("-").at(-1)}.md`];
/** The paths a candidate that touched all of them reserves at land: git's sorted diff order. */
const atLand = (bead: string): string[] => [...declared(bead)].sort();
/** A hold table in which `who` holds every path in `paths`. */
const held = (paths: string[], who: string): Record<string, string> => Object.fromEntries(paths.map((path) => [path, who]));

/**
 * Stateful reservation table: `omp-kit reserve|release` act as AGENT_NAME,
 * a path held by another holder refuses the reserve, and a release only drops
 * the caller's own holds. The table is snapshotted whenever a role process
 * starts and when the land runs, so the test sees who held what at that time.
 */
function installHoldTable(h: Harness): void {
	writeFileSync(join(h.dir, "holds.py"), `import json, os, sys
path, verb, args = sys.argv[1], sys.argv[2], sys.argv[3:]
paths, i = [], 0
while i < len(args):
    if args[i] in ("--reason", "--project", "--ttl"): i += 2
    elif args[i].startswith("--"): i += 1
    else: paths.append(args[i]); i += 1
who = os.environ["AGENT_NAME"]
try: holds = json.load(open(path))
except FileNotFoundError: holds = {}
if verb == "reserve":
    rc = int(os.environ.get("KIT_RESERVE_RC", "0"))
    if rc: sys.exit(rc)
    for p in paths:
        if holds.get(p, who) != who:
            sys.stderr.write("held by %s\\n" % holds[p]); sys.exit(1)
    for p in paths: holds[p] = who
else:
    for p in paths:
        if holds.get(p) == who: del holds[p]
json.dump(holds, open(path, "w"))
`);
	const kit = join(h.bin, "omp-kit");
	renameSync(kit, join(h.bin, "omp-kit.base"));
	writeFileSync(kit, `#!/bin/sh
case "$1" in
reserve|release)
	echo "AGENT_NAME=$AGENT_NAME omp-kit $*" >> "${h.dir}/holds.log"
	exec python3 "${h.dir}/holds.py" "${h.dir}/holds.json" "$@";;
land)
	echo "AGENT_NAME=$AGENT_NAME omp-kit $1" >> "${h.dir}/holds.log"
	cp "${h.dir}/holds.json" "${h.dir}/holds-at-land.json" 2>/dev/null || printf '{}' > "${h.dir}/holds-at-land.json"
	exec "${h.bin}/omp-kit.base" "$@";;
*) exec "${h.bin}/omp-kit.base" "$@";;
esac
`);
	chmodSync(kit, 0o755);
	const omp = join(h.bin, "omp");
	renameSync(omp, join(h.bin, "omp.base"));
	writeFileSync(omp, `#!/bin/sh
if [ "$1" != "usage" ]; then
	cp "${h.dir}/holds.json" "${h.dir}/holds-at-$AGENT_NAME.json" 2>/dev/null || printf '{}' > "${h.dir}/holds-at-$AGENT_NAME.json"
fi
exec "${h.bin}/omp.base" "$@"
`);
	chmodSync(omp, 0o755);
}

function table(h: Harness, name: string): Record<string, string> | null {
	const file = join(h.dir, `${name}.json`);
	return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as Record<string, string>) : null;
}

function holdLog(h: Harness): string[] {
	return existsSync(join(h.dir, "holds.log")) ? readFileSync(join(h.dir, "holds.log"), "utf8").split("\n").filter(Boolean) : [];
}

async function runPipeline(h: Harness, bead: string, extraEnv: Record<string, string> = {}): Promise<{ code: number; data: Record<string, unknown> }> {
	const merged: Record<string, string> = { ...h.env, ...extraEnv };
	const saved = new Map<string, string | undefined>();
	for (const [key, value] of Object.entries(merged)) {
		saved.set(key, process.env[key]);
		process.env[key] = value;
	}
	try {
		const out = await mod.pipelineCommand(h.request("run", {
			"--bead": bead, "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, "--board-channel": "testchan",
		}));
		return { code: out.code, data: out.data as Record<string, unknown> };
	} finally {
		for (const [key, value] of saved) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
}

test("declared paths: the builder holds them during the build, the seat holds them at land, nothing is left", async () => {
	const h = await makeHarness();
	installHoldTable(h);
	h.mkBead("kit-hold1");
	const out = await runPipeline(h, "kit-hold1");
	expect(out.data["state"]).toBe("CLOSED");
	expect(table(h, `holds-at-${builderOf("kit-hold1")}`)).toEqual(held(declared("kit-hold1"), builderOf("kit-hold1")));
	expect(table(h, "holds-at-land")).toEqual(held(atLand("kit-hold1"), SEAT));
	expect(table(h, "holds")).toEqual({});
	// The reviewer and verifier never reserve or release anything.
	expect(holdLog(h).filter((line) => /AGENT_NAME=TestSeat-(reviewer|verifier)-/.test(line))).toEqual([]);
}, fixtureDeadlineS(120) * 1000);

test("derived paths: the builder holds the derived path during the build and the seat reserves the candidate paths for land", async () => {
	const h = await makeHarness({ files: { "src/keep.txt": "one\n", "tests/keep.txt": "one\n" }, landed: { "src/keep.txt": "one\npipeline build\n", "tests/keep.txt": "one\npipeline build\n" } });
	installHoldTable(h);
	h.mkBead("kit-hold2", {
		paths: null,
		boxes: [
			"- [ ] [a] [build] control: the derived files are built: `grep -q 'pipeline build' src/keep.txt && grep -q 'pipeline build' tests/keep.txt` -> rc 0",
			"- [ ] [b] [build] planted: it fails: `false` -> rc 1",
		],
	});
	const out = await runPipeline(h, "kit-hold2");
	expect(out.data["state"]).toBe("CLOSED");
	const ledger = JSON.parse(readFileSync(join(h.resultDir, "kit-hold2.json"), "utf8")) as { derivedPaths?: { path: string; basis: string }[] };
	expect(ledger.derivedPaths).toEqual([{ path: "src/keep.txt", basis: "exists" }, { path: "tests/keep.txt", basis: "exists" }]);
	expect(table(h, `holds-at-${builderOf("kit-hold2")}`)).toEqual(held(["src/keep.txt", "tests/keep.txt"], builderOf("kit-hold2")));
	expect(table(h, "holds-at-land")).toEqual(held(["src/keep.txt", "tests/keep.txt"], SEAT));
	expect(table(h, "holds")).toEqual({});
}, fixtureDeadlineS(120) * 1000);

test("a run blocked while the builder holds the paths releases them as the builder", async () => {
	const h = await makeHarness();
	installHoldTable(h);
	h.mkBead("kit-hold3");
	const out = await runPipeline(h, "kit-hold3", { OMP_BUILDER_VERDICT: "BLOCKED" });
	expect(String(out.data["state"])).toMatch(/^(BLOCKED|PARKED):/);
	expect(table(h, `holds-at-${builderOf("kit-hold3")}`)).toEqual(held(declared("kit-hold3"), builderOf("kit-hold3")));
	expect(table(h, "holds")).toEqual({});
	expect(holdLog(h)).toContain(`AGENT_NAME=${builderOf("kit-hold3")} omp-kit release ${declared("kit-hold3").join(" ")} --project ${h.repo}`);
}, fixtureDeadlineS(60) * 1000);

test("a run blocked at land releases the paths from the seat that holds them by then", async () => {
	const h = await makeHarness();
	installHoldTable(h);
	h.mkBead("kit-hold4");
	const red = { KIT_LAND_RC: "1", PIPELINE_DEFER_MAX_TICKS: "1" };
	// The first refusal is a deferral: the wait holds no path (RESVDEFER1), so no same-path bead is blocked behind it.
	const first = await runPipeline(h, "kit-hold4", red);
	expect(first.data["state"]).toBe("DEFERRED:land-red-main");
	expect(table(h, "holds")).toEqual({});
	// The retry re-takes the seat's hold before it lands; past the tick limit the refusal is terminal and the hold is released.
	const out = await runPipeline(h, "kit-hold4", red);
	expect(String(out.data["state"])).toMatch(/^BLOCKED:/);
	expect(table(h, "holds-at-land")).toEqual(held(atLand("kit-hold4"), SEAT));
	expect(table(h, "holds")).toEqual({});
	expect(holdLog(h)).toContain(`AGENT_NAME=${SEAT} omp-kit release ${atLand("kit-hold4").join(" ")} --project ${h.repo}`);
}, fixtureDeadlineS(120) * 1000);

test("a rework builder runs under a new label and its hold follows it", async () => {
	const h = await makeHarness();
	installHoldTable(h);
	h.mkBead("kit-hold5");
	const out = await runPipeline(h, "kit-hold5", { OMP_REVIEWER_VERDICT: "REWORK" });
	expect(out.data["state"]).toBe("BLOCKED:rework-exhausted");
	expect(table(h, `holds-at-${builderOf("kit-hold5")}-r1`)).toEqual(held(declared("kit-hold5"), `${builderOf("kit-hold5")}-r1`));
	expect(table(h, `holds-at-${builderOf("kit-hold5")}-r2`)).toEqual(held(declared("kit-hold5"), `${builderOf("kit-hold5")}-r2`));
	expect(table(h, "holds")).toEqual({});
}, fixtureDeadlineS(120) * 1000);
