/**
 * Default role labels carry the bead id, so beads served concurrently by one
 * seat never claim under the same label (the tracker admits one in_progress
 * bead per label: SEAT_BUSY). Explicit label flags still win.
 *
 * The module under test is loaded through PIPELINE_MODULE so the planted box
 * can point this same test at the parent commit's src/bead-pipeline.ts.
 */
import { expect, test } from "bun:test";
import { chmodSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import type * as PipelineExports from "../../src/bead-pipeline.ts";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { makeHarness, type Harness } from "./harness.ts";

type PipelineModule = typeof PipelineExports;
// Dynamic: the specifier is runtime-selected so a planted run can load the parent commit's module.
const mod = (await import(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts")) as PipelineModule;

/** `br update --claim` refuses SEAT_BUSY while the actor already holds another in_progress bead, like the tracker. */
function installSeatBusyBr(h: Harness): void {
	writeFileSync(join(h.dir, "claim.py"), `import fcntl, glob, json, os, sys
dirp, bead, args = sys.argv[1], sys.argv[2], sys.argv[3:]
actor = args[args.index("--actor") + 1] if "--actor" in args else ""
claim = "--claim" in args
path = os.path.join(dirp, "br-%s.json" % bead)
if claim:
    lock = open(os.path.join(dirp, "claim.lock"), "w"); fcntl.flock(lock, fcntl.LOCK_EX)
    for other in glob.glob(os.path.join(dirp, "br-*.json")):
        if other == path or os.path.basename(other) == "br-ready.json": continue
        row = json.load(open(other))[0]
        if row.get("status") == "in_progress" and row.get("assignee") == actor:
            sys.stderr.write("SEAT_BUSY: %s already holds 1 in_progress bead(s)\\n" % actor); sys.exit(4)
    d = json.load(open(path)); d[0]["assignee"] = actor; d[0]["status"] = "in_progress"
    json.dump(d, open(path, "w"))
`);
	const br = join(h.bin, "br");
	renameSync(br, join(h.bin, "br.base"));
	writeFileSync(br, `#!/bin/sh
if [ "$1" = "update" ]; then
	for a in "$@"; do
		if [ "$a" = "--claim" ]; then
			python3 "${h.dir}/claim.py" "${h.dir}" "$2" "$@" || exit $?
			echo "br $*" >> "${h.dir}/br.log"
			exit 0
		fi
	done
fi
exec "${h.bin}/br.base" "$@"
`);
	chmodSync(br, 0o755);
}

/** Every builder waits (bounded) until two builders run at once, so the two beads genuinely overlap. */
function installOverlapOmp(h: Harness, ticks: number): void {
	const omp = join(h.bin, "omp");
	renameSync(omp, join(h.bin, "omp.base"));
	writeFileSync(omp, `#!/bin/sh
case "$*" in
*"--agent-name "*-builder*)
	touch "${h.dir}/up-$(basename "$PWD")"
	i=0
	while [ "$(ls "${h.dir}" | grep -c '^up-')" -lt 2 ] && [ "$i" -lt ${String(ticks)} ]; do sleep 0.2; i=$((i+1)); done;;
esac
exec "${h.bin}/omp.base" "$@"
`);
	chmodSync(omp, 0o755);
}

function ledgerOf(h: Harness, bead: string): PipelineLedger {
	return JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineLedger;
}

async function withEnv<T>(h: Harness, body: () => Promise<T>): Promise<T> {
	const saved = new Map<string, string | undefined>();
	for (const [key, value] of Object.entries(h.env)) {
		saved.set(key, process.env[key]);
		process.env[key] = value;
	}
	try {
		return await body();
	} finally {
		for (const [key, value] of saved) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
}

test("two beads served concurrently get distinct default labels and neither is refused SEAT_BUSY", async () => {
	const h = await makeHarness();
	installSeatBusyBr(h);
	installOverlapOmp(h, Math.ceil(fixtureDeadlineS(10) * 5));
	h.mkBead("kit-lab1", { paths: "src/a.txt tests/a.txt changelog.d/lab1.md" });
	h.mkBead("kit-lab2", { paths: "src/b.txt tests/b.txt changelog.d/lab2.md" });
	h.setReady(["kit-lab1", "kit-lab2"]);
	const out = await withEnv(h, async () => mod.pipelineCommand(h.request("serve", {
		"--repo": h.repo, "--result-dir": h.resultDir, "--board-channel": "testchan", "--once": true, "--max-concurrent": "2",
	})));
	const beads = (out.data as Record<string, unknown>)["beads"] as { bead: string; state: string }[];
	expect(beads.map((row) => row.state).sort()).toEqual(["CLOSED", "CLOSED"]);
	const first = ledgerOf(h, "kit-lab1").labels;
	const second = ledgerOf(h, "kit-lab2").labels;
	for (const role of ["builder", "reviewer", "verifier"] as const) {
		expect(first[role]).not.toBe(second[role]);
		expect(first[role]).toContain("kit-lab1");
		expect(second[role]).toContain("kit-lab2");
	}
}, fixtureDeadlineS(180) * 1000);

test("explicit label flags still win over the bead-carrying defaults", async () => {
	const h = await makeHarness();
	h.mkBead("kit-lab3");
	const out = await withEnv(h, async () => mod.pipelineCommand(h.request("run", {
		"--bead": "kit-lab3", "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, "--board-channel": "testchan",
		"--builder-label": "PinnedBuilder", "--reviewer-label": "PinnedReviewer", "--verifier-label": "PinnedVerifier",
	})));
	expect((out.data as Record<string, unknown>)["state"]).toBe("CLOSED");
	expect(ledgerOf(h, "kit-lab3").labels).toEqual({ builder: "PinnedBuilder", reviewer: "PinnedReviewer", verifier: "PinnedVerifier" });
}, fixtureDeadlineS(120) * 1000);
