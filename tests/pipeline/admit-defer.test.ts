/**
 * ADMITTEDDEFER1 (ompkit-cylsy): a refusal that clears by itself (load, disk, concurrency, a held declared path, a red main,
 * a busy converge lock, a busy-machine gate, an unreachable Board) is a deferral: the ledger is the non-terminal
 * `DEFERRED:<code>`, holds nothing the cap counts, appends no event per tick, posts nothing, and the next tick re-enters only the
 * station it left. Past PIPELINE_DEFER_MAX_TICKS the refusal ends as the terminal state it always was.
 *
 * The module under test is loaded by the harness through PIPELINE_MODULE, so a planted box points this same file at the parent
 * commit's src/bead-pipeline.ts, where the same refusals end BLOCKED.
 */
import { expect, test } from "bun:test";
import { chmodSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { makeHarness } from "./harness.ts";
import type { Harness } from "./harness.ts";

const CAPACITY_WAIT = { PIPELINE_FAKE_HOST_EXHAUSTED: "1", PIPELINE_MEASURED_CPU_BUDGET: "32", PIPELINE_MEASURED_CPU_USED: "0" };

function flags(h: Harness, bead: string): Record<string, string | true> {
	return { "--bead": bead, "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, "--board-channel": "testchan" };
}

function ledgerOf(h: Harness, bead: string): PipelineLedger {
	return JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineLedger;
}

interface BeadRow { status: string; assignee: string | null }
const beadOf = (h: Harness, bead: string): BeadRow => (JSON.parse(readFileSync(h.beadFile(bead), "utf8")) as BeadRow[])[0] as BeadRow;

/** Role spawns the driver made for a bead: the fake omp logs every call with its `--agent-name`. */
function spawns(h: Harness, bead: string, role: "builder" | "reviewer" | "verifier"): number {
	return h.calls("omp").filter((line) => line.includes(`--agent-name TestSeat-${role}-${bead}`)).length;
}

/** Posts that report a refusal: the BLOCKED bead comment and Board mentions. A deferral makes neither (the in_review APPROVE comment belongs to the build, not to a refusal). */
function noise(h: Harness, bead: string): number {
	return h.calls("br").filter((line) => line.includes(`comments add ${bead}`) && /BLOCKED|DEFERRED/.test(line)).length + h.calls("vb").length;
}

/**
 * Script the nth call of `omp-kit reserve` and `omp-kit land`: a line `RC|TEXT` makes that call exit RC printing TEXT; `pass` (or a
 * missing line) runs the harness stub. Every call to either verb is logged, so a test counts them.
 */
function scriptKit(h: Harness, script: { reserve?: string[]; land?: string[] }): { calls: (verb: "reserve" | "land") => number } {
	const kit = join(h.bin, "omp-kit");
	renameSync(kit, join(h.bin, "omp-kit.base"));
	for (const verb of ["reserve", "land"] as const) writeFileSync(join(h.dir, `script-${verb}.txt`), `${(script[verb] ?? []).join("\n")}\n`);
	writeFileSync(kit, `#!/bin/sh
case "$1" in
	reserve|land)
		echo "$*" >> "${h.dir}/wrap-$1.log"
		n=$(wc -l < "${h.dir}/wrap-$1.log" | tr -d ' ')
		line=$(sed -n "\${n}p" "${h.dir}/script-$1.txt")
		case "$line" in
			""|pass) ;;
			*) printf '%s\\n' "\${line#*|}"; exit "\${line%%|*}";;
		esac;;
esac
exec "${join(h.bin, "omp-kit.base")}" "$@"
`);
	chmodSync(kit, 0o755);
	return {
		calls: (verb) => {
			try {
				return readFileSync(join(h.dir, `wrap-${verb}.log`), "utf8").split("\n").filter((line) => line.trim() !== "").length;
			} catch {
				return 0;
			}
		},
	};
}

const refused = (rc: number, text: string): string => `${String(rc)}|${text}`;
const times = (count: number, line: string): string[] => Array.from({ length: count }, () => line);

test("admit gates (capacity, disk, concurrency) defer and the next tick admits the same bead; needs-spec and verify-fail stay terminal", async () => {
	const h = await makeHarness();
	h.mkBead("kit-ad1");

	const first = await h.run("run", flags(h, "kit-ad1"), CAPACITY_WAIT);
	expect(first.data["state"]).toBe("DEFERRED:admit:capacity");
	const deferred = first.data["deferred"] as { code: string; reason: string; since: string; ticks: number };
	expect(deferred.code).toBe("admit:capacity");
	expect(deferred.reason).toContain("physically exhausted");
	expect(deferred.ticks).toBe(1);
	expect(ledgerOf(h, "kit-ad1").state).toBe("DEFERRED:admit:capacity");
	// It took no claim and posted nothing.
	expect(beadOf(h, "kit-ad1")).toEqual({ ...beadOf(h, "kit-ad1"), status: "open", assignee: null });
	expect(h.calls("br").filter((line) => line.includes("update kit-ad1")).length).toBe(0);
	expect(noise(h, "kit-ad1")).toBe(0);
	const eventsAfterFirst = ledgerOf(h, "kit-ad1").events.length;

	// The same pressure again: one more tick, no more events.
	const second = await h.run("run", flags(h, "kit-ad1"), CAPACITY_WAIT);
	expect(second.data["state"]).toBe("DEFERRED:admit:capacity");
	expect((second.data["deferred"] as { ticks: number; since: string }).ticks).toBe(2);
	expect((second.data["deferred"] as { since: string }).since).toBe(deferred.since);
	expect(ledgerOf(h, "kit-ad1").events.length).toBe(eventsAfterFirst);

	// serve lists the wait and the digest counts it from the ledger.
	h.setReady(["kit-ad1"]);
	const served = await h.run("serve", { "--repo": h.repo, "--result-dir": h.resultDir, "--board-channel": "testchan", "--once": true, "--max-concurrent": "1" }, CAPACITY_WAIT);
	expect((served.data["deferred"] as { bead: string; code: string; ticks: number }[]).map((row) => `${row.bead}:${row.code}:${String(row.ticks)}`)).toEqual(["kit-ad1:admit:capacity:3"]);
	const digest = await h.run("digest", { "--result-dir": h.resultDir });
	expect(digest.data["deferred_ticks"]).toEqual({ "kit-ad1": 3 });
	expect(String(digest.data["digest"])).toContain("kit-ad1 DEFERRED:admit:capacity");
	expect(String(digest.data["digest"])).toContain("deferred_ticks=3");

	// Pressure clears: the next tick admits the same bead and it closes with one builder and one reviewer.
	const third = await h.run("run", flags(h, "kit-ad1"));
	expect(third.data["state"]).toBe("CLOSED");
	expect(spawns(h, "kit-ad1", "builder")).toBe(1);
	expect(spawns(h, "kit-ad1", "reviewer")).toBe(1);
	expect(ledgerOf(h, "kit-ad1").deferredTicks).toBeUndefined();

	// Disk and concurrency are the same wait. The pressure comes from the fake reading, not from an unreachable
	// need: ADMITDISKVOL1 makes a need larger than the volume's capacity terminal, and this fixture's volume is
	// whatever the host has - an impossible need here would now be a configuration defect, not a simulated disk.
	h.mkBead("kit-ad2");
	const disk = await h.run("run", flags(h, "kit-ad2"), { PIPELINE_DISK_NEED_BYTES: "1024", PIPELINE_FAKE_FREE_BYTES: "0" });
	expect(disk.data["state"]).toBe("DEFERRED:admit:disk");
	h.mkBead("kit-ad3");
	// kit-ad2's deferred ledger stands in for an in-flight run once it is rewritten as BUILDING: the cap of one is then full.
	const busy = ledgerOf(h, "kit-ad2");
	busy.state = "BUILDING";
	delete busy.deferredFrom;
	delete busy.deferredSince;
	delete busy.deferredTicks;
	writeFileSync(join(h.resultDir, "kit-ad2.json"), JSON.stringify(busy));
	const capped = await h.run("run", flags(h, "kit-ad3"), { PIPELINE_MAX_AGENTS: "1" });
	expect(capped.data["state"]).toBe("DEFERRED:admit:concurrency");

	// A permanent refusal is still terminal: no control box (needs-spec), and a verifier FAIL.
	h.mkBead("kit-ad4", { boxes: ["- [ ] [a] [build] first: it runs: `true` -> rc 0"] });
	const needsSpec = await h.run("run", flags(h, "kit-ad4"), CAPACITY_WAIT);
	expect(needsSpec.data["state"]).toBe("BLOCKED:needs-spec");
	h.mkBead("kit-ad5");
	const failed = await h.run("run", flags(h, "kit-ad5"), { OMP_VERIFIER_VERDICT: "FAIL" });
	expect(failed.data["state"]).toBe("BLOCKED:verify-fail");
	// A malformed cap is a configuration error, not a wait.
	h.mkBead("kit-ad6");
	const misconfigured = await h.run("run", flags(h, "kit-ad6"), { PIPELINE_MAX_AGENTS: "zero" });
	expect(misconfigured.data["state"]).toBe("BLOCKED:admit:concurrency-config");
}, fixtureDeadlineS(240) * 1000);

test("six-deferred beads are admitted in cap-sized batches, none refused admit:concurrency by another's deferred ledger", async () => {
	const h = await makeHarness();
	const beads = ["kit-sd1", "kit-sd2", "kit-sd3", "kit-sd4", "kit-sd5", "kit-sd6"];
	// Distinct owned paths per bead so serve's in-flight path disjointness never serializes the cap-sized batch.
	for (const bead of beads) h.mkBead(bead, { paths: `src/work-${bead}.txt tests/work-${bead}.txt changelog.d/${bead.split("-").at(-1)}.md` });
	for (const bead of beads) {
		const out = await h.run("run", flags(h, bead), CAPACITY_WAIT);
		expect(out.data["state"]).toBe("DEFERRED:admit:capacity");
	}
	h.setReady(beads);
	const serve = (): Promise<{ data: Record<string, unknown> }> => h.run("serve", { "--repo": h.repo, "--result-dir": h.resultDir, "--board-channel": "testchan", "--once": true, "--max-concurrent": "5" }, { PIPELINE_MAX_AGENTS: "5" });
	// One tick starts the cap's worth (five); the sixth, still deferred, is picked on the next.
	const batch1 = (await serve()).data["beads"] as { bead: string; state: string }[];
	expect(batch1.length).toBe(5);
	const batch2 = (await serve()).data["beads"] as { bead: string; state: string }[];
	expect(batch2.length).toBe(1);
	const states = [...batch1, ...batch2].map((row) => `${row.bead}=${row.state}`).sort();
	expect(states).toEqual(beads.map((bead) => `${bead}=CLOSED`));
	for (const bead of beads) {
		expect(ledgerOf(h, bead).events.some((line) => line.includes("admit:concurrency"))).toBe(false);
		expect(spawns(h, bead, "builder")).toBe(1);
	}
}, fixtureDeadlineS(300) * 1000);

test("land-defer: a land refused for a held reservation keeps the candidate and the review, retries only the land, and blocks past the tick limit", async () => {
	const h = await makeHarness();
	h.mkBead("kit-ld1");
	scriptKit(h, { land: [refused(1, "RESERVED_BY: src/work.txt held by OtherSeat"), refused(1, "RESERVED_BY: src/work.txt held by OtherSeat"), refused(1, "RESERVED_BY: src/work.txt held by OtherSeat")] });

	const first = await h.run("run", flags(h, "kit-ld1"));
	expect(first.data["state"]).toBe("DEFERRED:land-reservation");
	const held = ledgerOf(h, "kit-ld1");
	expect(held.state).toBe("DEFERRED:land-reservation");
	expect(held.deferredFrom).toBe("LANDING");
	expect(held.shas.candidate).toMatch(/^[0-9a-f]{40}$/);
	expect(held.roles.reviewer.outcome).toBe("APPROVE");
	expect(held.checkouts.some((entry) => entry.role === "builder")).toBe(true);
	expect(noise(h, "kit-ld1")).toBe(0);
	expect(h.calls("omp").length).toBeGreaterThan(0);
	const spawned = h.calls("omp").length;

	// Two more ticks refused the same way add no event and spawn nothing.
	for (const ticks of [2, 3]) {
		const again = await h.run("run", flags(h, "kit-ld1"));
		expect(again.data["state"]).toBe("DEFERRED:land-reservation");
		expect((again.data["deferred"] as { ticks: number }).ticks).toBe(ticks);
		expect(ledgerOf(h, "kit-ld1").events.length).toBe(held.events.length);
	}
	expect(h.calls("omp").length).toBe(spawned);
	expect(ledgerOf(h, "kit-ld1").shas.candidate).toBe(held.shas.candidate);

	// The reservation frees: only the land runs again, and the bead closes with one builder and one reviewer.
	const done = await h.run("run", flags(h, "kit-ld1"));
	expect(done.data["state"]).toBe("CLOSED");
	expect(spawns(h, "kit-ld1", "builder")).toBe(1);
	expect(spawns(h, "kit-ld1", "reviewer")).toBe(1);
	expect(ledgerOf(h, "kit-ld1").roles.reviewer.outcome).toBe("APPROVE");

	// Past the tick limit the refusal is the terminal state it always was, with the count in its detail and the one Board mention.
	const h2 = await makeHarness();
	h2.mkBead("kit-ld2");
	scriptKit(h2, { land: times(6, refused(1, "RESERVED_BY: src/work.txt held by OtherSeat")) });
	const limit = { PIPELINE_DEFER_MAX_TICKS: "2" };
	expect((await h2.run("run", flags(h2, "kit-ld2"), limit)).data["state"]).toBe("DEFERRED:land-reservation");
	expect((await h2.run("run", flags(h2, "kit-ld2"), limit)).data["state"]).toBe("DEFERRED:land-reservation");
	expect(h2.calls("vb").length).toBe(0);
	const blocked = await h2.run("run", flags(h2, "kit-ld2"), limit);
	expect(blocked.data["state"]).toBe("BLOCKED:land-reservation");
	expect(String(blocked.data["detail"])).toContain("after 2 deferred tick(s)");
	expect(h2.calls("vb").length).toBe(1);
	expect(beadOf(h2, "kit-ld2").assignee).toBeNull();
}, fixtureDeadlineS(300) * 1000);

test("a red main at land defers as DEFERRED:land-red-main and a landed-green main lets the same candidate land", async () => {
	const h = await makeHarness();
	h.mkBead("kit-rm1");
	const red = await h.run("run", flags(h, "kit-rm1"), { KIT_LAND_RC: "1", KIT_LAND_TEXT: "RED MAIN andon: main-role FAIL" });
	expect(red.data["state"]).toBe("DEFERRED:land-red-main");
	expect(noise(h, "kit-rm1")).toBe(0);
	const candidate = ledgerOf(h, "kit-rm1").shas.candidate;
	const green = await h.run("run", flags(h, "kit-rm1"));
	expect(green.data["state"]).toBe("CLOSED");
	expect(ledgerOf(h, "kit-rm1").shas.candidate).toBe(candidate);
	expect(spawns(h, "kit-rm1", "builder")).toBe(1);
	expect(spawns(h, "kit-rm1", "reviewer")).toBe(1);
}, fixtureDeadlineS(180) * 1000);

test("land-gate-tempfail: a busy-machine gate exit defers the land and a RED fresh gate does not", async () => {
	const h = await makeHarness();
	h.mkBead("kit-gt1");
	const tempfail = JSON.stringify({ errors: [{ code: "LAND_GATE_TEMPFAIL", message: "scripts/fresh-gate.sh exited 75 on a busy machine; gate log /scratch/gate-kit-gt1.log", remediation: "retry when load falls" }] });
	scriptKit(h, { land: [refused(75, tempfail)] });
	const first = await h.run("run", flags(h, "kit-gt1"));
	expect(first.data["state"]).toBe("DEFERRED:land-gate-tempfail");
	expect(String((first.data["deferred"] as { reason: string }).reason)).toContain("/scratch/gate-kit-gt1.log");
	const held = ledgerOf(h, "kit-gt1");
	expect(held.shas.candidate).toMatch(/^[0-9a-f]{40}$/);
	expect(held.roles.reviewer.outcome).toBe("APPROVE");
	expect(noise(h, "kit-gt1")).toBe(0);
	const done = await h.run("run", flags(h, "kit-gt1"));
	expect(done.data["state"]).toBe("CLOSED");
	expect(spawns(h, "kit-gt1", "builder")).toBe(1);
	expect(spawns(h, "kit-gt1", "reviewer")).toBe(1);

	// A gate that said RED is not a wait: no DEFERRED ledger, no deferral event (what it does instead is not pinned here).
	const h2 = await makeHarness();
	h2.mkBead("kit-gt2");
	scriptKit(h2, { land: [refused(2, "FRESH-GATE: RED")] });
	const red = await h2.run("run", flags(h2, "kit-gt2"));
	expect(String(red.data["state"]).startsWith("DEFERRED:")).toBe(false);
	expect(ledgerOf(h2, "kit-gt2").state.startsWith("DEFERRED:")).toBe(false);
	expect(ledgerOf(h2, "kit-gt2").events.some((line) => line.includes("DEFERRED"))).toBe(false);
}, fixtureDeadlineS(300) * 1000);

test("board-defer: an unreachable Board at the custody move defers it and the next tick retries only the reserve; another holder defers too, a bare refusal is terminal", async () => {
	const h = await makeHarness();
	h.mkBead("kit-bd1");
	// Reserve call 1 is the builder's admit, call 2 the seat's custody move after APPROVE and the green replay.
	const kit = scriptKit(h, { reserve: ["pass", refused(1, "BOARD_UNAVAILABLE: Error: BOARD_INVENTORY_INCOMPLETE: claimed tasks after start: request failed")] });
	const first = await h.run("run", flags(h, "kit-bd1"));
	expect(first.data["state"]).toBe("DEFERRED:board-unavailable");
	const held = ledgerOf(h, "kit-bd1");
	expect(held.deferredFrom).toBe("RESERVING");
	expect(held.shas.candidate).toMatch(/^[0-9a-f]{40}$/);
	expect(held.roles.reviewer.outcome).toBe("APPROVE");
	expect(noise(h, "kit-bd1")).toBe(0);
	expect(kit.calls("reserve")).toBe(2);
	const replays = h.calls("ovnfs").filter((line) => line.includes("new --name") && line.includes("-replay-")).length;
	expect(replays).toBe(1);

	const done = await h.run("run", flags(h, "kit-bd1"));
	expect(done.data["state"]).toBe("CLOSED");
	expect(kit.calls("reserve")).toBe(3);
	expect(spawns(h, "kit-bd1", "builder")).toBe(1);
	expect(spawns(h, "kit-bd1", "reviewer")).toBe(1);
	expect(h.calls("ovnfs").filter((line) => line.includes("new --name") && line.includes("-replay-")).length).toBe(replays);

	// A path held by another holder is not a request failure but it is a wait too: DEFERRED:reservation (RESVDEFER1).
	const h2 = await makeHarness();
	h2.mkBead("kit-bd2");
	scriptKit(h2, { reserve: ["pass", refused(1, "RESERVED_BY_OTHER: src/work.txt held by OtherSeat")] });
	const other = await h2.run("run", flags(h2, "kit-bd2"));
	expect(other.data["state"]).toBe("DEFERRED:reservation");
	expect(ledgerOf(h2, "kit-bd2").deferredFrom).toBe("RESERVING");

	// A refusal that names no holder is not a wait: it stays BLOCKED:reservation.
	const h3 = await makeHarness();
	h3.mkBead("kit-bd3");
	scriptKit(h3, { reserve: ["pass", refused(1, "")] });
	const bare = await h3.run("run", flags(h3, "kit-bd3"));
	expect(bare.data["state"]).toBe("BLOCKED:reservation");
	expect(ledgerOf(h3, "kit-bd3").state).toBe("BLOCKED:reservation");
}, fixtureDeadlineS(300) * 1000);

test("land-converge-busy: a land refused for the converge lock defers, retries only the land, and ends BLOCKED:land-1 past the tick limit", async () => {
	const h = await makeHarness();
	h.mkBead("kit-cb1");
	const busy = JSON.stringify({ errors: [{ code: "LAND_PUBLICATION_REFUSED", message: "CONVERGE_BUSY: pid 4242 holds the converge lock", remediation: "retry" }] });
	const gitLock = JSON.stringify({
		ok: false,
		data: { overall: "REFUSED", convergence: { pushed: false, reason: "CONVERGE_REF_LOCKED" } },
		errors: [{ code: "LAND_PUBLICATION_REFUSED", message: "The exact checked candidate was not published", remediation: "retry" }],
	});
	const kit = scriptKit(h, { land: [refused(1, busy), refused(1, gitLock)] });
	const first = await h.run("run", flags(h, "kit-cb1"));
	expect(first.data["state"]).toBe("DEFERRED:land-converge-busy");
	const held = ledgerOf(h, "kit-cb1");
	expect(held.shas.candidate).toMatch(/^[0-9a-f]{40}$/);
	expect(held.roles.reviewer.outcome).toBe("APPROVE");
	expect(noise(h, "kit-cb1")).toBe(0);
	const gitBlocked = await h.run("run", flags(h, "kit-cb1"));
	expect(gitBlocked.data["state"]).toBe("DEFERRED:land-converge-busy");
	const stillHeld = ledgerOf(h, "kit-cb1");
	expect(stillHeld.deferredFrom).toBe("LANDING");
	expect(stillHeld.shas.candidate).toBe(held.shas.candidate);
	expect(stillHeld.reparents).toEqual(held.reparents);
	expect(noise(h, "kit-cb1")).toBe(0);
	const done = await h.run("run", flags(h, "kit-cb1"));
	expect(done.data["state"]).toBe("CLOSED");
	expect(kit.calls("land")).toBe(3);
	expect(spawns(h, "kit-cb1", "builder")).toBe(1);
	expect(spawns(h, "kit-cb1", "reviewer")).toBe(1);

	const h2 = await makeHarness();
	h2.mkBead("kit-cb2");
	scriptKit(h2, { land: times(4, refused(1, busy)) });
	const limit = { PIPELINE_DEFER_MAX_TICKS: "1" };
	expect((await h2.run("run", flags(h2, "kit-cb2"), limit)).data["state"]).toBe("DEFERRED:land-converge-busy");
	const blocked = await h2.run("run", flags(h2, "kit-cb2"), limit);
	expect(blocked.data["state"]).toBe("BLOCKED:land-1");
	expect(String(blocked.data["detail"])).toContain("after 1 deferred tick(s)");
}, fixtureDeadlineS(300) * 1000);

test("admit-reservation-defer: declared paths held by another holder defer the admit and return the claim; a bare refusal stays terminal", async () => {
	const h = await makeHarness();
	h.mkBead("kit-ar1");
	const held = refused(1, "RESERVED_BY_OTHER: work.txt held by OtherSeat");
	const kit = scriptKit(h, { reserve: [held, held] });
	const first = await h.run("run", flags(h, "kit-ar1"));
	expect(first.data["state"]).toBe("DEFERRED:reservation");
	// The claim taken before the reserve went back in the same step; nothing was built or posted.
	expect(beadOf(h, "kit-ar1")).toEqual({ ...beadOf(h, "kit-ar1"), status: "open", assignee: null });
	expect(spawns(h, "kit-ar1", "builder")).toBe(0);
	expect(noise(h, "kit-ar1")).toBe(0);
	expect(h.calls("ovnfs").filter((line) => line.includes("new --name")).length).toBe(0);
	const eventsAfterFirst = ledgerOf(h, "kit-ar1").events.length;

	const second = await h.run("run", flags(h, "kit-ar1"));
	expect(second.data["state"]).toBe("DEFERRED:reservation");
	expect((second.data["deferred"] as { ticks: number }).ticks).toBe(2);
	expect(ledgerOf(h, "kit-ar1").events.length).toBe(eventsAfterFirst);
	expect(beadOf(h, "kit-ar1")).toEqual({ ...beadOf(h, "kit-ar1"), status: "open", assignee: null });

	// The paths are free on the third tick: the same ledger admits and the bead closes.
	const third = await h.run("run", flags(h, "kit-ar1"));
	expect(third.data["state"]).toBe("CLOSED");
	expect(kit.calls("reserve")).toBeGreaterThanOrEqual(3);
	expect(spawns(h, "kit-ar1", "builder")).toBe(1);
	expect(spawns(h, "kit-ar1", "reviewer")).toBe(1);

	// Past the tick limit it is the old BLOCKED:reservation, with one Board mention.
	const h2 = await makeHarness();
	h2.mkBead("kit-ar2");
	scriptKit(h2, { reserve: times(4, held) });
	const limit = { PIPELINE_DEFER_MAX_TICKS: "1" };
	expect((await h2.run("run", flags(h2, "kit-ar2"), limit)).data["state"]).toBe("DEFERRED:reservation");
	expect(h2.calls("vb").length).toBe(0);
	const blocked = await h2.run("run", flags(h2, "kit-ar2"), limit);
	expect(blocked.data["state"]).toBe("BLOCKED:reservation");
	expect(h2.calls("vb").length).toBe(1);

	// A refusal that names no other holder is not a wait: BLOCKED at once.
	const h3 = await makeHarness();
	h3.mkBead("kit-ar3");
	scriptKit(h3, { reserve: [refused(1, "")] });
	const bare = await h3.run("run", flags(h3, "kit-ar3"));
	expect(bare.data["state"]).toBe("BLOCKED:reservation");
}, fixtureDeadlineS(300) * 1000);
