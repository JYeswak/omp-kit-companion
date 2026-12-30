/**
 * RESVDEFER1 (ompkit-2xovj): a path held by another run never makes a bead terminal. `omp-kit reserve` refuses a held path with
 * RESERVATION_CONFLICT; at the builder's admit and at the seat's custody move before land that is a wait (DEFERRED:reservation, the
 * holder named, nothing held across it), and a land that defers releases the seat's hold and re-takes it just before the retry.
 *
 * The module under test is loaded by the harness through PIPELINE_MODULE, so a planted box points this same file at the parent
 * commit's src/bead-pipeline.ts, where the same refusals end BLOCKED:reservation.
 */
import { expect, test } from "bun:test";
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { makeHarness } from "./harness.ts";
import type { Harness } from "./harness.ts";

const SEAT = "TestSeat";
const builderOf = (bead: string): string => `${SEAT}-builder-${bead}`;

function flags(h: Harness, bead: string): Record<string, string | true> {
	return { "--bead": bead, "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, "--board-channel": "testchan" };
}

function ledgerOf(h: Harness, bead: string): PipelineLedger {
	return JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineLedger;
}

interface BeadRow { status: string; assignee: string | null }
const beadOf = (h: Harness, bead: string): BeadRow => (JSON.parse(readFileSync(h.beadFile(bead), "utf8")) as BeadRow[])[0] as BeadRow;

function spawns(h: Harness, bead: string, role: "builder" | "reviewer"): number {
	return h.calls("omp").filter((line) => line.includes(`--agent-name ${SEAT}-${role}-${bead}`)).length;
}

const table = (h: Harness, name = "holds"): Record<string, string> =>
	existsSync(join(h.dir, `${name}.json`)) ? (JSON.parse(readFileSync(join(h.dir, `${name}.json`), "utf8")) as Record<string, string>) : {};
const seed = (h: Harness, holds: Record<string, string>): void => writeFileSync(join(h.dir, "holds.json"), JSON.stringify(holds));
const heldBy = (paths: string[], who: string): Record<string, string> => Object.fromEntries(paths.map((path) => [path, who]));

const CONVERGE_BUSY = JSON.stringify({ errors: [{ code: "LAND_PUBLICATION_REFUSED", message: "CONVERGE_BUSY: pid 4242 holds the converge lock", remediation: "retry" }] });

/**
 * A reservation table that behaves like the Board's: `reserve` grants every path no other holder has and refuses the call with the
 * real RESERVATION_CONFLICT error when any is held (what it granted stays held), `release` drops only the caller's own holds. The
 * nth `land` is refused with the nth line of `landRefusals` (empty or missing: the harness stub); the table is snapshotted at each land.
 */
function installBoard(h: Harness, landRefusals: string[] = []): void {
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
rc = 0
if verb == "reserve":
    others = sorted({holds[p] for p in paths if holds.get(p, who) != who})
    for p in paths:
        if holds.get(p, who) == who: holds[p] = who
    if others:
        print(json.dumps({"errors": [{"code": "RESERVATION_CONFLICT", "message": "held by " + ", ".join(others)}]}))
        rc = 1
else:
    for p in paths:
        if holds.get(p) == who: del holds[p]
    # A release that answers nonzero while the hold is gone (it expired, or the acknowledgement was lost): release-fail.txt counts how many, once a land has been attempted.
    fail = os.path.join(os.path.dirname(path), "release-fail.txt")
    if os.path.exists(fail) and os.path.exists(os.path.join(os.path.dirname(path), "land.log")):
        left = int(open(fail).read() or "0")
        if left > 0:
            open(fail, "w").write(str(left - 1))
            rc = 1
json.dump(holds, open(path, "w"))
sys.exit(rc)
`);
	writeFileSync(join(h.dir, "land-script.txt"), `${landRefusals.join("\n")}\n`);
	const kit = join(h.bin, "omp-kit");
	renameSync(kit, join(h.bin, "omp-kit.base"));
	writeFileSync(kit, `#!/bin/sh
case "$1" in
reserve|release)
	exec python3 "${h.dir}/holds.py" "${h.dir}/holds.json" "$@";;
land)
	echo "land" >> "${h.dir}/land.log"
	n=$(wc -l < "${h.dir}/land.log" | tr -d ' ')
	cp "${h.dir}/holds.json" "${h.dir}/holds-at-land-$n.json" 2>/dev/null || printf '{}' > "${h.dir}/holds-at-land-$n.json"
	line=$(sed -n "\${n}p" "${h.dir}/land-script.txt")
	if [ -n "$line" ]; then printf '%s\\n' "$line"; exit 1; fi
	exec "${h.bin}/omp-kit.base" "$@";;
*) exec "${h.bin}/omp-kit.base" "$@";;
esac
`);
	chmodSync(kit, 0o755);
}

test("builder admit: a path another run holds defers the bead naming the holder, returns the claim and every granted path, and the next tick runs once the holder lets go", async () => {
	const h = await makeHarness();
	installBoard(h);
	h.mkBead("kit-rv1");
	// OtherSeat holds one of the declared paths; the reserve grants the other three and is refused.
	seed(h, { "src/work.txt": "OtherSeat" });

	const first = await h.run("run", flags(h, "kit-rv1"));
	expect(first.data["state"]).toBe("DEFERRED:reservation");
	expect(String(first.data["detail"])).toContain("OtherSeat");
	const ledger = ledgerOf(h, "kit-rv1");
	expect(ledger.state).toBe("DEFERRED:reservation");
	expect(ledger.deferredFrom).toBe("ADMITTED");
	expect(ledger.reservation.released).toBe(true);
	// The wait holds nothing: the three granted paths went back, only the other run's hold stands.
	expect(table(h)).toEqual({ "src/work.txt": "OtherSeat" });
	expect(beadOf(h, "kit-rv1")).toEqual({ ...beadOf(h, "kit-rv1"), status: "open", assignee: null });
	expect(spawns(h, "kit-rv1", "builder")).toBe(0);
	expect(h.calls("vb").length).toBe(0);

	// The holder releases: the same bead admits, builds under its own hold and closes.
	seed(h, {});
	const done = await h.run("run", flags(h, "kit-rv1"));
	expect(done.data["state"]).toBe("CLOSED");
	expect(spawns(h, "kit-rv1", "builder")).toBe(1);
	expect(table(h)).toEqual({});

	// A hold that never clears ends as the terminal state it always was, past the tick limit, with the hold gone.
	const h2 = await makeHarness();
	installBoard(h2);
	h2.mkBead("kit-rv2");
	seed(h2, { "src/work.txt": "OtherSeat" });
	const limit = { PIPELINE_DEFER_MAX_TICKS: "1" };
	expect((await h2.run("run", flags(h2, "kit-rv2"), limit)).data["state"]).toBe("DEFERRED:reservation");
	expect((await h2.run("run", flags(h2, "kit-rv2"), limit)).data["state"]).toBe("BLOCKED:reservation");
	expect(table(h2)).toEqual({ "src/work.txt": "OtherSeat" });
	expect(builderOf("kit-rv2")).toBe("TestSeat-builder-kit-rv2");
}, fixtureDeadlineS(240) * 1000);

test("custody move: a path another run took while the build ran defers after the review, holds nothing, and the next tick reserves and lands without a second review", async () => {
	const h = await makeHarness({ files: { "src/work-kit-rv3.txt": "base\n", "tests/work-kit-rv3.txt": "base\n" }, landed: { "src/work-kit-rv3.txt": "base\npipeline build\n", "tests/work-kit-rv3.txt": "base\npipeline build\n" } });
	installBoard(h);
	// No declared paths: DERIVEPATHS1 derives the two acceptance files, which the builder holds; the release-note
	// fragment is added to the packet paths but not held during the build, so OtherSeat can take it.
	h.mkBead("kit-rv3", {
		paths: null,
		boxes: [
			"- [ ] [a] [build] control: the derived files are built: `grep -q 'pipeline build' src/work-kit-rv3.txt && grep -q 'pipeline build' tests/work-kit-rv3.txt` -> rc 0",
			"- [ ] [b] [build] planted: it fails: `false` -> rc 1",
		],
	});
	// OtherSeat takes the derived src path at the reviewer spawn, as a racing run can between the builder's release
	// and the seat's reserve; the rest of the derived set is free and must be released with the deferral.
	const omp = join(h.bin, "omp");
	renameSync(omp, join(h.bin, "omp.base"));
	writeFileSync(omp, `#!/bin/sh
label=""; prev=""
for a in "$@"; do if [ "$prev" = "--agent-name" ]; then label="$a"; fi; prev="$a"; done
case "$label" in *-reviewer-*) printf '{"src/work-kit-rv3.txt":"OtherSeat"}' > "${h.dir}/holds.json";; esac
exec "${h.bin}/omp.base" "$@"
`);
	chmodSync(omp, 0o755);
	const candidatePaths = ["src/work-kit-rv3.txt", "tests/work-kit-rv3.txt"];

	const first = await h.run("run", flags(h, "kit-rv3"));
	expect(first.data["state"]).toBe("DEFERRED:reservation");
	expect(String(first.data["detail"])).toContain("OtherSeat");
	const held = ledgerOf(h, "kit-rv3");
	expect(held.derivedPaths).toEqual([{ path: "src/work-kit-rv3.txt", basis: "exists" }, { path: "tests/work-kit-rv3.txt", basis: "exists" }]);
	expect(held.deferredFrom).toBe("RESERVING");
	expect(held.roles.reviewer.outcome).toBe("APPROVE");
	expect(held.shas.candidate).toMatch(/^[0-9a-f]{40}$/);
	// The free derived path the refused reserve granted was released with the deferral.
	expect(table(h)).toEqual({ "src/work-kit-rv3.txt": "OtherSeat" });
	expect(h.calls("vb").length).toBe(0);

	seed(h, {});
	const done = await h.run("run", flags(h, "kit-rv3"));
	expect(done.data["state"]).toBe("CLOSED");
	expect(spawns(h, "kit-rv3", "builder")).toBe(1);
	expect(spawns(h, "kit-rv3", "reviewer")).toBe(1);
	expect(table(h, "holds-at-land-1")).toEqual(heldBy(candidatePaths, SEAT));
	expect(table(h)).toEqual({});
}, fixtureDeadlineS(240) * 1000);

test("deferred at land: the wait holds no path, and the retry re-takes the seat's hold before the land and closes", async () => {
	const h = await makeHarness();
	installBoard(h, [CONVERGE_BUSY]);
	h.mkBead("kit-rv4");
	const candidatePaths = ["changelog.d/rv4.md", "src/work.txt", "tests/work.test.txt", "work.txt"];

	const first = await h.run("run", flags(h, "kit-rv4"));
	expect(first.data["state"]).toBe("DEFERRED:land-converge-busy");
	// The land ran under the seat's hold (it was refused, not skipped), and the deferral let it go: another bead on these paths can start.
	expect(table(h, "holds-at-land-1")).toEqual(heldBy(candidatePaths, SEAT));
	expect(table(h)).toEqual({});
	expect(ledgerOf(h, "kit-rv4").shas.candidate).toMatch(/^[0-9a-f]{40}$/);

	const done = await h.run("run", flags(h, "kit-rv4"));
	expect(done.data["state"]).toBe("CLOSED");
	expect(table(h, "holds-at-land-2")).toEqual(heldBy(candidatePaths, SEAT));
	expect(table(h)).toEqual({});
	// One build and one review across both ticks.
	expect(spawns(h, "kit-rv4", "builder")).toBe(1);
	expect(spawns(h, "kit-rv4", "reviewer")).toBe(1);
}, fixtureDeadlineS(240) * 1000);

test("a land deferred behind a lost race does not block a second bead on the same paths", async () => {
	const h = await makeHarness();
	installBoard(h, [CONVERGE_BUSY]);
	h.mkBead("kit-rv5");
	h.mkBead("kit-rv6");
	const first = await h.run("run", flags(h, "kit-rv5"));
	expect(first.data["state"]).toBe("DEFERRED:land-converge-busy");
	// The second bead declares the same paths and starts while the first waits (the cause of the four BLOCKED:reservation runs).
	const second = await h.run("run", flags(h, "kit-rv6"));
	expect(second.data["state"]).toBe("CLOSED");
	const retry = await h.run("run", flags(h, "kit-rv5"));
	expect(retry.data["state"]).toBe("CLOSED");
	expect(table(h)).toEqual({});
}, fixtureDeadlineS(300) * 1000);

test("a land deferred behind a release the Board answered nonzero is reconciliation-required: land is not invoked until a reserve is acknowledged", async () => {
	const candidatePaths = ["changelog.d/rv7.md", "src/work.txt", "tests/work.test.txt", "work.txt"];
	const landCalls = (h: Harness): number => (existsSync(join(h.dir, "land.log")) ? readFileSync(join(h.dir, "land.log"), "utf8").split("\n").filter(Boolean).length : 0);

	// The release fails once (the hold is gone either way): the next tick releases and reserves again, and only then lands.
	const h = await makeHarness();
	installBoard(h, [CONVERGE_BUSY]);
	h.mkBead("kit-rv7");
	writeFileSync(join(h.dir, "release-fail.txt"), "1");
	const first = await h.run("run", flags(h, "kit-rv7"));
	expect(first.data["state"]).toBe("DEFERRED:land-converge-busy");
	const waiting = ledgerOf(h, "kit-rv7");
	expect(waiting.reservation.released).toBe(false);
	expect(waiting.reservation.pending).toBe(true);
	expect(table(h)).toEqual({});
	expect(landCalls(h)).toBe(1);

	const done = await h.run("run", flags(h, "kit-rv7"));
	expect(done.data["state"]).toBe("CLOSED");
	expect(landCalls(h)).toBe(2);
	expect(table(h, "holds-at-land-2")).toEqual(heldBy(candidatePaths, SEAT));

	// The release keeps failing: the reserve is never acknowledged, so land is not invoked again and the run ends BLOCKED:reservation.
	const h2 = await makeHarness();
	installBoard(h2, [CONVERGE_BUSY]);
	h2.mkBead("kit-rv8");
	writeFileSync(join(h2.dir, "release-fail.txt"), "2");
	expect((await h2.run("run", flags(h2, "kit-rv8"))).data["state"]).toBe("DEFERRED:land-converge-busy");
	const stuck = await h2.run("run", flags(h2, "kit-rv8"));
	expect(stuck.data["state"]).toBe("BLOCKED:reservation");
	expect(landCalls(h2)).toBe(1);
	expect(table(h2)).toEqual({});
}, fixtureDeadlineS(300) * 1000);

test("a ledger replayed from persisted LANDING with its hold released and no deferral marker takes the seat's hold before the land", async () => {
	const h = await makeHarness();
	installBoard(h, [CONVERGE_BUSY]);
	h.mkBead("kit-rv9");
	const candidatePaths = ["changelog.d/rv9.md", "src/work.txt", "tests/work.test.txt", "work.txt"];
	expect((await h.run("run", flags(h, "kit-rv9"))).data["state"]).toBe("DEFERRED:land-converge-busy");

	// The tick was interrupted after the deferral state was cleared and before the hold was re-taken: LANDING, released, nothing pending, no marker.
	const file = join(h.resultDir, "kit-rv9.json");
	const persisted = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
	persisted["state"] = "LANDING";
	delete persisted["deferredFrom"];
	delete persisted["deferredSince"];
	delete persisted["deferredTicks"];
	writeFileSync(file, JSON.stringify(persisted));
	const before = ledgerOf(h, "kit-rv9").reservation;
	expect(before.released).toBe(true);
	expect(before.pending).not.toBe(true);
	expect(table(h)).toEqual({});

	const done = await h.run("run", flags(h, "kit-rv9"));
	expect(done.data["state"]).toBe("CLOSED");
	expect(table(h, "holds-at-land-2")).toEqual(heldBy(candidatePaths, SEAT));
	expect(table(h)).toEqual({});
}, fixtureDeadlineS(300) * 1000);
