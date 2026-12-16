// PIPEOMPPATH1 (2026-12-16): the pipeline spawns its roles with `omp -p`, so a run whose PATH lacks omp claimed the
// bead, reserved its paths and opened a checkout before failing BLOCKED:spawn-failed on ENOENT (measured 2026-12-04
// 21:21Z, chief chain run for ompkit-y011g under a supervised service env). The role binary is now resolved once,
// before any side effect: a missing or non-executable omp refuses OMP_NOT_FOUND with nothing claimed, and every
// spawn uses the one absolute path. Every assertion here reads the run's observable outcome — exit code, the shim
// logs, the bead record, the spawned argv[0] — so the planted box fails on the outcome at the parent commit, never
// on a missing import.
import { expect, test } from "bun:test";
import { chmodSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { makeHarness } from "./harness.ts";
import type { Harness } from "./harness.ts";

function flags(h: Harness, bead: string): Record<string, string | true> {
	return { "--bead": bead, "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, "--board-channel": "testchan" };
}

/** A PATH-shaped bin dir carrying every shim except omp, so resolution can fail while the fixture still runs. */
function withoutOmp(h: Harness): string {
	const dir = join(h.dir, "bin-no-omp");
	mkdirSync(dir, { recursive: true });
	for (const name of ["br", "vb", "omp-kit", "ovnfs"]) {
		copyFileSync(join(h.bin, name), join(dir, name));
		chmodSync(join(dir, name), 0o755);
	}
	return dir;
}

test("a run whose PATH lacks omp refuses before claiming, reserving or checking out", async () => {
	const h = await makeHarness();
	h.mkBead("kit-omp1");
	const out = await h.run("run", flags(h, "kit-omp1"), { PATH: `${withoutOmp(h)}:/usr/bin:/bin`, PIPELINE_OMP: "" });
	// refusal() exits 2, so the caller sees OMP_NOT_FOUND rather than BLOCKED:spawn-failed after side effects.
	expect(out.code).toBe(2);
	// Nothing ran: no tracker write, no kit call (preflight or reserve), no checkout.
	expect(h.calls("br")).toEqual([]);
	expect(h.calls("kit")).toEqual([]);
	expect(h.calls("ovnfs")).toEqual([]);
	// The bead is untouched: still open and unassigned.
	const row = (JSON.parse(readFileSync(h.beadFile("kit-omp1"), "utf8")) as Record<string, unknown>[])[0] as Record<string, unknown>;
	expect(row["status"]).toBe("open");
	expect(row["assignee"]).toBeNull();
});

test("a PIPELINE_OMP that names no executable file is refused instead of spawned", async () => {
	const h = await makeHarness();
	h.mkBead("kit-omp2");
	const missing = join(h.dir, "no-such-omp");
	const out = await h.run("run", flags(h, "kit-omp2"), { PIPELINE_OMP: missing });
	expect(out.code).toBe(2);
	expect(h.calls("br")).toEqual([]);
	expect(h.calls("kit")).toEqual([]);
	const row = (JSON.parse(readFileSync(h.beadFile("kit-omp2"), "utf8")) as Record<string, unknown>[])[0] as Record<string, unknown>;
	expect(row["status"]).toBe("open");
});

test("the builder is spawned through the absolute PIPELINE_OMP", async () => {
	const h = await makeHarness();
	h.mkBead("kit-omp3");
	const stand = join(h.dir, "omp-stand-in");
	const log = join(h.dir, "stand-in.log");
	writeFileSync(stand, `#!/bin/sh\nprintf '%s\\n' "$0" >> "${log}"\nexit 0\n`);
	chmodSync(stand, 0o755);
	await h.run("run", flags(h, "kit-omp3"), { PIPELINE_OMP: stand });
	const spawned = readFileSync(log, "utf8").split("\n").filter((line) => line.trim() !== "");
	expect(spawned.length).toBeGreaterThan(0);
	expect(new Set(spawned)).toEqual(new Set([stand]));
});

test("a bare omp on PATH is resolved to an absolute path, never spawned by name", async () => {
	const h = await makeHarness();
	h.mkBead("kit-omp4");
	const dir = join(h.dir, "bin-path-omp");
	const log = join(h.dir, "path-omp.log");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "omp"), `#!/bin/sh\nprintf '%s\\n' "$0" >> "${log}"\nexit 0\n`);
	chmodSync(join(dir, "omp"), 0o755);
	// No PIPELINE_OMP: the resolve must find this omp on PATH and hand the spawn its absolute path.
	await h.run("run", flags(h, "kit-omp4"), { PATH: `${dir}:${h.bin}:/usr/bin:/bin`, PIPELINE_OMP: "" });
	const spawned = readFileSync(log, "utf8").split("\n").filter((line) => line.trim() !== "");
	expect(new Set(spawned)).toEqual(new Set([join(dir, "omp")]));
});
