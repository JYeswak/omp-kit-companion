/**
 * CLAIMNOTICE1 (ompkit-2xyunz): claim-witness load/unjudged findings are non-blocking notices,
 * so a missing new test file no longer refuses pipeline admit (preflight claim passes), while a
 * planted witness already green at the parent still blocks VACUOUS_WITNESS before admit.
 */
import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import { makeHarness } from "./harness.ts";
import type { Harness } from "./harness.ts";

const sourceRoot = resolve(import.meta.dir, "../..");

/** A PIPELINE_KIT shim that runs the real CLI preflight claim in the bead's repo. */
function installRealKit(h: Harness): string {
	const kitBin = join(h.dir, "kit-bin");
	mkdirSync(kitBin, { recursive: true });
	const br = join(kitBin, "br");
	writeFileSync(br, `#!/bin/sh
if [ "$1" = "dep" ] && [ "$2" = "list" ]; then echo '[]'; exit 0; fi
exec ${JSON.stringify(join(h.bin, "br"))} "$@"
`);
	chmodSync(br, 0o755);
	const script = join(h.dir, "real-omp-kit");
	writeFileSync(script, `#!/bin/sh
if [ "$1" != "preflight" ] || [ "$2" != "claim" ]; then exec ${JSON.stringify(join(h.bin, "omp-kit"))} "$@"; fi
repo=""; prev=""
for a in "$@"; do
	if [ "$prev" = "--project" ]; then repo="$a"; fi
	prev="$a"
done
if [ -n "$repo" ]; then cd "$repo" || exit 1; fi
PATH=${JSON.stringify(kitBin)}:"$PATH"
export PATH
exec bun ${JSON.stringify(join(sourceRoot, "src/cli.ts"))} "$@"
`);
	chmodSync(script, 0o755);
	return script;
}

function runPipeline(h: Harness, bead: string, extraEnv: Record<string, string> = {}) {
	return h.run("run", { "--bead": bead, "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, "--board-channel": "testchan" }, extraEnv);
}

const CONTROL = "- [ ] [a] [build] control: the build is present: `git grep -q 'pipeline build' -- src` -> rc 0";

test("CLAIMNOTICE1_ADMIT_MISSING a missing new test file passes admit as a non-blocking notice", async () => {
	const h = await makeHarness();
	h.mkBead("ompkit-cn1", {
		boxes: [
			CONTROL,
			"- [ ] [b] [build] planted: new test file exists: `bun test ./tests/cli/absent.test.ts` -> 0 fail",
		],
		paths: "tests/cli/absent.test.ts",
	});
	const { data } = await runPipeline(h, "ompkit-cn1", { PIPELINE_KIT: installRealKit(h), KIT_RESERVE_RC: "1" });
	expect(String(data["state"]), String(data["detail"])).toBe("BLOCKED:reservation");
}, fixtureDeadlineS(120) * 1000);

test("CLAIMNOTICE1_ADMIT_VACUOUS a planted witness already green at the parent blocks admit preflight", async () => {
	const h = await makeHarness({
		files: {
			"tests/green.test.ts": [
				'import { expect, test } from "bun:test";',
				'test("already true", () => { expect(1).toBe(1); });',
				"",
			].join("\n"),
		},
	});
	h.mkBead("ompkit-cn2", {
		boxes: [
			CONTROL,
			"- [ ] [b] [build] planted: behavior passes at parent: `bun test ./tests/green.test.ts` -> 0 fail",
		],
	});
	const { data } = await runPipeline(h, "ompkit-cn2", { PIPELINE_KIT: installRealKit(h) });
	expect(String(data["state"])).toBe("BLOCKED:admit:preflight");
	expect(String(data["detail"])).toContain("preflight claim refused");
}, fixtureDeadlineS(120) * 1000);
