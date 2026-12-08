/**
 * SERVEPOOL1: serve keeps a pool of slots instead of awaiting whole chunks. A freed slot refills at once, a bead whose
 * paths overlap an in-flight run waits in the list instead of starting and deferring, and a deferred bead is retried
 * after a land.
 *
 * The module under test is loaded through PIPELINE_MODULE so the planted box can point this same test at the parent
 * commit's src/bead-pipeline.ts.
 */
import { expect, test } from "bun:test";
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { run as kitRun } from "../../src/kitlib/run.ts";
import { safePid } from "../../src/kitlib/proc.ts";
import { makeHarness } from "./harness.ts";
import type { Harness } from "./harness.ts";

const moduleUrl = new URL(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts", import.meta.url).href;

function paths(name: string, extra = ""): string {
	return `src/${name}.txt tests/${name}.test.txt changelog.d/${name}.md${extra}`;
}

function ledgerOf(h: Harness, bead: string): PipelineLedger | null {
	const path = join(h.resultDir, `${bead}.json`);
	return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) as PipelineLedger : null;
}

/**
 * Wrap the harness's fake role runner: every role spawn appends `start <bead> <role>` and `end <bead> <role>` to
 * events.log. With `hold`, the builder of `hold.slow` keeps its run open until the line `hold.until` is in that log, or
 * `hold.giveUp`, a line only a serve that broke the rule under test writes (so a planted run ends at once, not at the backstop).
 */
function traceRoles(h: Harness, hold?: { slow: string; until: string; giveUp: string }): () => string[] {
	const events = join(h.dir, "events.log");
	writeFileSync(events, "");
	renameSync(join(h.bin, "omp"), join(h.bin, "omp.base"));
	writeFileSync(join(h.bin, "omp"), `#!/bin/sh
if [ "$1" = "usage" ]; then exec "${h.bin}/omp.base" "$@"; fi
prompt=""
for a in "$@"; do case "$a" in @*) prompt="\${a#@}";; esac; done
bead=$(sed -n 's/.*"bead":"\\([^"]*\\)".*/\\1/p' "$prompt" | head -1)
role=$(sed -n 's/.*"role":"\\([^"]*\\)".*/\\1/p' "$prompt" | head -1)
echo "start $bead $role" >> "${events}"
if [ "$bead $role" = "${hold?.slow ?? "-"} builder" ]; then
	n=0
	while [ "$n" -lt 1200 ]; do
		if grep -q -x -e "${hold?.until ?? "-"}" -e "${hold?.giveUp ?? "-"}" "${events}"; then break; fi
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

/** Run `pipeline serve` with no --once (the loop never returns) in its own process, at two slots, until `done()` holds; then stop it. */
async function serveLoopUntil(h: Harness, intervalS: number, done: () => boolean): Promise<void> {
	const pidFile = join(h.dir, "serve.pid");
	const flags = { "--repo": h.repo, "--result-dir": h.resultDir, "--board-channel": "testchan", "--max-concurrent": "2", "--interval-s": String(intervalS) };
	const code = `import { renameSync, writeFileSync } from "node:fs";
const pidFile = ${JSON.stringify(pidFile)};
writeFileSync(pidFile + ".tmp", String(process.pid));
renameSync(pidFile + ".tmp", pidFile);
const m = await import(${JSON.stringify(moduleUrl)});
await m.pipelineCommand({ command: { name: "pipeline", description: "", usage: "", example: "", flags: [], subcommands: [], runnable: true }, flags: new Map(Object.entries(${JSON.stringify(flags)})), argument: "serve", json: true, robot: false });`;
	let over = false;
	const exited = kitRun(["bun", "-e", code], { env: { ...h.env, PIPELINE_TIMEOUT_S: "600" }, deadline_s: fixtureDeadlineS(200) }).then((result) => {
		over = true;
		return result;
	});
	const deadline = Date.now() + fixtureDeadlineS(150) * 1000;
	// A real child process signals through the filesystem; there is no event to await, so poll briefly.
	while (!done() && !over && Date.now() < deadline) await Bun.sleep(50);
	if (over) {
		const result = await exited;
		throw new Error(`the serve loop exited by itself (rc ${String(result.rc)}): ${new TextDecoder().decode(result.stderr).slice(0, 400)}`);
	}
	if (!existsSync(pidFile)) {
		await exited; // the owned process runner enforces its deadline; no PID has been proved safe to signal
		throw new Error("the serve loop did not publish its PID before the fixture deadline");
	}
	process.kill(safePid(Number(readFileSync(pidFile, "utf8"))), "SIGTERM");
	await exited;
}

test("the loop refills a freed slot while a long run is in flight, and a bead overlapping that run waits for it without deferring", async () => {
	const h = await makeHarness();
	// A is the long run: its builder stays open until C's whole run has ended. B and C are short. All three are path-disjoint.
	// D shares src/a.txt with A and is listed right behind it.
	h.mkBead("kit-a", { paths: paths("a") });
	h.mkBead("kit-d", { paths: paths("d", " src/a.txt") });
	h.mkBead("kit-b", { paths: paths("b") });
	h.mkBead("kit-c", { paths: paths("c") });
	const all = ["kit-a", "kit-d", "kit-b", "kit-c"];
	h.setReady(all);
	const events = traceRoles(h, { slow: "kit-a", until: "end kit-c verifier", giveUp: "start kit-d builder" });
	await serveLoopUntil(h, 1, () => all.every((bead) => ledgerOf(h, bead)?.state === "CLOSED"));
	expect(all.map((bead) => `${bead}:${String(ledgerOf(h, bead)?.state)}`)).toEqual(all.map((bead) => `${bead}:CLOSED`));
	const log = events();
	const at = (line: string): number => log.indexOf(line);
	const aBuilt = at("end kit-a builder");
	// Both slots fill at the start: B runs beside A.
	expect(at("start kit-b builder")).toBeGreaterThan(-1);
	expect(at("start kit-b builder")).toBeLessThan(aBuilt);
	// B's slot refills with C as soon as B ends, while A is still building.
	expect(at("start kit-c builder")).toBeGreaterThan(at("end kit-b verifier"));
	expect(at("start kit-c builder")).toBeLessThan(aBuilt);
	// D overlaps A: it is not started until A's whole run has ended, even though a slot stood free after C.
	expect(at("end kit-a verifier")).toBeGreaterThan(at("end kit-c verifier"));
	expect(at("start kit-d builder")).toBeGreaterThan(at("end kit-a verifier"));
	// It waited in the list: started once, never deferred.
	expect(log.filter((line) => line === "start kit-d builder").length).toBe(1);
	expect((ledgerOf(h, "kit-d")?.events ?? []).filter((line) => line.includes("DEFERRED"))).toEqual([]);
}, fixtureDeadlineS(300) * 1000);

test("the loop retries a bead deferred behind another holder's paths once a sibling has landed, without waiting for the interval", async () => {
	const h = await makeHarness();
	h.mkBead("kit-e", { paths: paths("e") });
	h.mkBead("kit-f", { paths: paths("f") });
	h.setReady(["kit-e", "kit-f"]);
	// Another seat holds src/e.txt until the first land of this serve: the reserve refuses it as the Board does.
	renameSync(join(h.bin, "omp-kit"), join(h.bin, "omp-kit.base"));
	writeFileSync(join(h.bin, "omp-kit"), `#!/bin/sh
if [ "$1" = "reserve" ]; then
	case " $* " in *" src/e.txt "*)
		if ! grep -q '^omp-kit land ' "${h.logPath("kit")}" 2>/dev/null; then
			echo "RESERVATION_CONFLICT: held by OtherSeat" >&2
			exit 1
		fi;;
	esac
fi
exec "${h.bin}/omp-kit.base" "$@"
`);
	chmodSync(join(h.bin, "omp-kit"), 0o755);
	const events = traceRoles(h);
	// The interval is an hour: only F's land can bring E back. Once F has closed, E gets a bounded while to follow.
	const graceMs = fixtureDeadlineS(8) * 1000;
	let fClosedAt = 0;
	await serveLoopUntil(h, 3600, () => {
		if (ledgerOf(h, "kit-e")?.state === "CLOSED") return true;
		if (ledgerOf(h, "kit-f")?.state !== "CLOSED") return false;
		if (fClosedAt === 0) fClosedAt = Date.now();
		// A started E is left to finish; an E that has not even started by now is not coming back before the interval.
		return !events().includes("start kit-e builder") && Date.now() - fClosedAt > graceMs;
	});
	expect(ledgerOf(h, "kit-f")?.state).toBe("CLOSED");
	expect(ledgerOf(h, "kit-e")?.state).toBe("CLOSED");
	// E deferred at its first admit (nothing built), then ran once, after F's run.
	expect((ledgerOf(h, "kit-e")?.events ?? []).some((line) => line.includes("DEFERRED:reservation"))).toBe(true);
	const log = events();
	expect(log.filter((line) => line === "start kit-e builder").length).toBe(1);
	expect(log.indexOf("start kit-e builder")).toBeGreaterThan(log.indexOf("end kit-f verifier"));
}, fixtureDeadlineS(300) * 1000);

test("a --once pass holds a bead that overlaps an in-flight run until that run ends, then starts it within its budget", async () => {
	const h = await makeHarness();
	h.mkBead("kit-g", { paths: paths("g") });
	h.mkBead("kit-h", { paths: paths("h", " src/g.txt") });
	h.setReady(["kit-g", "kit-h"]);
	const events = traceRoles(h);
	const out = await h.run("serve", { "--repo": h.repo, "--result-dir": h.resultDir, "--board-channel": "testchan", "--once": true, "--max-concurrent": "2" });
	expect(out.code).toBe(0);
	const log = events();
	expect(log.indexOf("end kit-g verifier")).toBeGreaterThan(-1);
	expect(log.indexOf("start kit-h builder")).toBeGreaterThan(log.indexOf("end kit-g verifier"));
	expect((ledgerOf(h, "kit-h")?.events ?? []).filter((line) => line.includes("DEFERRED"))).toEqual([]);
	const beads = out.data["beads"] as { bead: string; state: string }[];
	expect(beads.map((row) => `${row.bead}:${row.state}`)).toEqual(["kit-g:CLOSED", "kit-h:CLOSED"]);
	expect(out.data["deferred"]).toEqual([]);
}, fixtureDeadlineS(180) * 1000);
