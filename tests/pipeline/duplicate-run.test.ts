/**
 * DUPRUN1: one live conveyor driver per bead and result dir. A second start of the same bead is refused
 * with ROLE_IN_FLIGHT naming the live driver pid, while two different beads still start side by side.
 */
import { expect, test } from "bun:test";
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS, runFixtureAsync } from "../cli/fixture-process.ts";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { makeHarness } from "./harness.ts";
import type { Harness } from "./harness.ts";

const moduleUrl = new URL(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts", import.meta.url).href;

function paths(name: string): string {
	return `src/${name}.txt tests/${name}.test.txt changelog.d/${name}.md`;
}

function ledgerOf(h: Harness, bead: string): PipelineLedger | null {
	const path = join(h.resultDir, `${bead}.json`);
	return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) as PipelineLedger : null;
}

async function waitFor(check: () => boolean, label: string): Promise<void> {
	const deadline = performance.now() + fixtureDeadlineS(20) * 1000;
	while (!check() && performance.now() < deadline) await Bun.sleep(25);
	if (!check()) throw new Error(`timed out waiting for ${label}`);
}

function startServeOnce(h: Harness, tag: string, flags: Record<string, string | true>) {
	const pidFile = join(h.dir, `${tag}.pid`);
	const code = `import { renameSync, writeFileSync } from "node:fs";
const pidFile = ${JSON.stringify(pidFile)};
writeFileSync(pidFile + ".tmp", String(process.pid));
renameSync(pidFile + ".tmp", pidFile);
const m = await import(${JSON.stringify(moduleUrl)});
await m.pipelineCommand({ command: { name: "pipeline", description: "", usage: "", example: "", flags: [], subcommands: [], runnable: true }, flags: new Map(Object.entries(${JSON.stringify(flags)})), argument: "serve", json: true, robot: false });`;
	const promise = runFixtureAsync([process.execPath, "-e", code], { cwd: h.repo, env: { ...h.env, PIPELINE_TIMEOUT_S: "600" }, floor_s: 90 });
	return { pidFile, promise };
}

/**
 * Wrap the harness fake role runner so every role spawn appends start/end to events.log and the builder of
 * holdBead waits until releaseFile exists or untilLine appears in events.log.
 */
function holdRoles(h: Harness, holdBead: string, releaseFile: string, untilLine: string | null): () => string[] {
	const events = join(h.dir, "events.log");
	writeFileSync(events, "");
	renameSync(join(h.bin, "omp"), join(h.bin, "omp.base"));
	const until = untilLine === null ? "" : untilLine;
	writeFileSync(join(h.bin, "omp"), `#!/bin/sh
if [ "$1" = "usage" ]; then exec "${h.bin}/omp.base" "$@"; fi
prompt=""
for a in "$@"; do case "$a" in @*) prompt="\${a#@}";; esac; done
bead=$(sed -n 's/.*"bead":"\\([^"]*\\)".*/\\1/p' "$prompt" | head -1)
role=$(sed -n 's/.*"role":"\\([^"]*\\)".*/\\1/p' "$prompt" | head -1)
echo "start $bead $role" >> "${events}"
if [ "$bead $role" = "${holdBead} builder" ]; then
	n=0
	while [ "$n" -lt 1200 ]; do
		[ -f "${releaseFile}" ] && break
		if [ -n "${until}" ] && grep -q -x "${until}" "${events}" 2>/dev/null; then break; fi
		sleep 0.1
		n=$((n + 1))
	done
fi
"${h.bin}/omp.base" "$@"
rc=$?
echo "end $bead $role" >> "${events}"
exit "$rc"
`);
	chmodSync(join(h.bin, "omp"), 0o755);
	return () => readFileSync(events, "utf8").split("\n").filter((line: string) => line !== "");
}

test("a duplicate start of the same bead is refused with ROLE_IN_FLIGHT naming the live driver pid", async () => {
	const h = await makeHarness();
	h.mkBead("kit-dup", { paths: paths("dup") });
	h.setReady(["kit-dup"]);
	const releaseFile = join(h.dir, "release-dup");
	const events = holdRoles(h, "kit-dup", releaseFile, null);
	const first = startServeOnce(h, "serve-dup", {
		"--repo": h.repo, "--result-dir": h.resultDir, "--board-channel": "testchan", "--once": true, "--max-concurrent": "1",
	});
	let firstPid = "";
	try {
		await waitFor(() => existsSync(first.pidFile) && events().includes("start kit-dup builder"), "the first driver to start its builder");
		firstPid = readFileSync(first.pidFile, "utf8").trim();
		const second = await h.run("serve", {
			"--repo": h.repo, "--result-dir": h.resultDir, "--board-channel": "testchan", "--once": true, "--max-concurrent": "1",
		});
		expect(second.code).toBe(0);
		const refused = second.data["refused"] as { bead: string; code: string; detail: string }[];
		expect(refused).toEqual([expect.objectContaining({ bead: "kit-dup", code: "ROLE_IN_FLIGHT" })]);
		expect(refused[0]?.detail).toContain(firstPid);
		const direct = await h.run("run", {
			"--bead": "kit-dup", "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, "--board-channel": "testchan",
		});
		expect(direct.code).toBe(0);
		expect(direct.data["state"]).toBe("BLOCKED:ROLE_IN_FLIGHT");
		expect(String(direct.data["detail"])).toContain(firstPid);
		expect(events().filter((line) => line === "start kit-dup builder").length).toBe(1);
	} finally {
		writeFileSync(releaseFile, "go\n");
		const result = await first.promise;
		expect(result.rc).toBe(0);
	}
	expect(ledgerOf(h, "kit-dup")?.state).toBe("CLOSED");
}, fixtureDeadlineS(120) * 1000);

test("two different beads on one result dir still start side by side while one is live", async () => {
	const h = await makeHarness();
	h.mkBead("kit-x", { paths: paths("x") });
	h.mkBead("kit-y", { paths: paths("y") });
	h.setReady(["kit-x", "kit-y"]);
	const releaseFile = join(h.dir, "release-x");
	const events = holdRoles(h, "kit-x", releaseFile, "start kit-y builder");
	const child = startServeOnce(h, "serve-pair", {
		"--repo": h.repo, "--result-dir": h.resultDir, "--board-channel": "testchan", "--once": true, "--max-concurrent": "2",
	});
	try {
		await waitFor(() => events().includes("start kit-x builder") && events().includes("start kit-y builder"), "both distinct beads to start");
		expect(events().filter((line) => line === "start kit-x builder").length).toBe(1);
		expect(events().filter((line) => line === "start kit-y builder").length).toBe(1);
	} finally {
		writeFileSync(releaseFile, "go\n");
		await child.promise;
	}
	expect(ledgerOf(h, "kit-x")?.state).toBe("CLOSED");
	expect(ledgerOf(h, "kit-y")?.state).toBe("CLOSED");
}, fixtureDeadlineS(120) * 1000);
