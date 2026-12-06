/**
 * RELEASEDEFER1 (ompkit-ugweb): a Board outage while the seat releases the builder's hold at the custody move, after a green build,
 * is a deferral like the reserve side's (ADMITDEFER1): the run ends DEFERRED:board-unavailable with the candidate and review kept,
 * and the next tick releases first, then reserves, and proceeds. A release refused for another reason stays BLOCKED:reservation.
 *
 * The module under test is loaded by the harness through PIPELINE_MODULE, so a planted box points this same file at the parent
 * commit's src/bead-pipeline.ts, where the outage ends BLOCKED:reservation.
 */
import { expect, test } from "bun:test";
import { chmodSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { makeHarness } from "./harness.ts";
import type { Harness } from "./harness.ts";

function flags(h: Harness, bead: string): Record<string, string | true> {
	return { "--bead": bead, "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, "--board-channel": "testchan" };
}

function ledgerOf(h: Harness, bead: string): PipelineLedger {
	return JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineLedger;
}

/** Script the nth call of `omp-kit release`: a line `RC|TEXT` makes that call exit RC printing TEXT; `pass` runs the harness stub. */
function scriptRelease(h: Harness, script: string[]): { calls: () => number } {
	const kit = join(h.bin, "omp-kit");
	renameSync(kit, join(h.bin, "omp-kit.base"));
	writeFileSync(join(h.dir, "script-release.txt"), `${script.join("\n")}\n`);
	writeFileSync(kit, `#!/bin/sh
case "$1" in
	release)
		echo "$*" >> "${h.dir}/wrap-release.log"
		n=$(wc -l < "${h.dir}/wrap-release.log" | tr -d ' ')
		line=$(sed -n "\${n}p" "${h.dir}/script-release.txt")
		case "$line" in
			""|pass) ;;
			*) printf '%s\\n' "\${line#*|}"; exit "\${line%%|*}";;
		esac;;
esac
exec "${join(h.bin, "omp-kit.base")}" "$@"
`);
	chmodSync(kit, 0o755);
	return {
		calls: () => {
			try {
				return readFileSync(join(h.dir, "wrap-release.log"), "utf8").split("\n").filter((line) => line.trim() !== "").length;
			} catch {
				return 0;
			}
		},
	};
}

const spawns = (h: Harness, bead: string, role: "builder" | "reviewer"): number => h.calls("omp").filter((line) => line.includes(`--agent-name TestSeat-${role}-${bead}`)).length;

test("release-defer: a Board outage releasing the builder's hold defers, the next tick releases then reserves and closes; a non-Board refusal stays terminal", async () => {
	const h = await makeHarness();
	h.mkBead("kit-rd1");
	const kit = scriptRelease(h, ["1|BOARD_UNAVAILABLE: Error: BOARD_INVENTORY_INCOMPLETE: claimed tasks after start: request failed"]);
	const first = await h.run("run", flags(h, "kit-rd1"));
	expect(first.data["state"]).toBe("DEFERRED:board-unavailable");
	const held = ledgerOf(h, "kit-rd1");
	expect(held.deferredFrom).toBe("RESERVING");
	expect(held.shas.candidate).toMatch(/^[0-9a-f]{40}$/);
	expect(held.roles.reviewer.outcome).toBe("APPROVE");
	expect(held.reservation.released).toBe(false);
	expect(kit.calls()).toBe(1);

	const done = await h.run("run", flags(h, "kit-rd1"));
	expect(done.data["state"]).toBe("CLOSED");
	expect(kit.calls()).toBeGreaterThanOrEqual(2);
	expect(spawns(h, "kit-rd1", "builder")).toBe(1);
	expect(spawns(h, "kit-rd1", "reviewer")).toBe(1);

	// A release refused because the caller does not own the hold is not a request failure: it stays BLOCKED:reservation.
	const h2 = await makeHarness();
	h2.mkBead("kit-rd2");
	scriptRelease(h2, ["1|NOT_OWNER: src/work.txt is held by OtherSeat"]);
	const other = await h2.run("run", flags(h2, "kit-rd2"));
	expect(other.data["state"]).toBe("BLOCKED:reservation");
	expect(ledgerOf(h2, "kit-rd2").state).toBe("BLOCKED:reservation");
}, fixtureDeadlineS(300) * 1000);
