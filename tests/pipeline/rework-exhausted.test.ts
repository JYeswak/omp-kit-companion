/**
 * A rework-exhausted run keeps the terminal code BLOCKED:rework-exhausted, but it is published only with a named durable
 * owner and the explicit action `needs-spec`: both are written to the ledger before the terminal state reaches the tracker
 * or the Board. The bead is then handed to that owner with a compare-and-swap write (`br update --if-unchanged <updated_at>`),
 * so an ownership change between the read and the write cannot be overwritten; a missing stamp is refused, an unassigned
 * bead is routed, and a closed, deferred or foreign-held bead is left alone. A would-be handoff with no valid owner is
 * refused rather than published unowned.
 *
 * Every case drives the real pipeline through the harness fixtures (strict tracker policy, REWORK verdicts); none of them
 * reads source text. The harness tracker has no `updated_at`, so the cases that need one wrap its `br` in a stand-in that
 * stamps rows, enforces `--if-unchanged`, bumps the stamp on every write and can plant an ownership change at a chosen
 * moment. The module under test is loaded through PIPELINE_MODULE (harness.ts) like its neighbours.
 */
import { expect, test } from "bun:test";
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { makeHarness } from "./harness.ts";
import type { Harness } from "./harness.ts";

interface BeadRow { status: string; assignee: string | null }

const exhaust = { OMP_REVIEWER_VERDICT: "REWORK" };

/**
 * `br` with a typed version stamp. `show` adds `updated_at` to a row that has none; `update --if-unchanged V` fails (rc 1)
 * when the stamp is not V; every successful update re-stamps the row. Every update attempt is logged to cas.log, the
 * refused ones too. Plants, selected by env:
 *   CAS_AT_COMMENT=<name|NONE>  the terminal bead comment is followed by the bead changing hands (NONE: becoming unassigned);
 *   CAS_RACE_AT_BLOCK=1         the first conditional update to `blocked` finds the bead already reassigned to PeerSeat,
 *                               i.e. the ownership change lands exactly between the handoff's read and its write.
 */
function installCasBr(h: Harness): { attempts: () => string[] } {
	const real = join(h.bin, "br");
	renameSync(real, join(h.bin, "br.real"));
	writeFileSync(join(h.dir, "cas-br.py"), `import json, os, subprocess, sys, uuid
DIR, REAL = ${JSON.stringify(h.dir)}, ${JSON.stringify(join(h.bin, "br.real"))}
args = sys.argv[1:]
verb = args[0] if args else ""
def row_path(bead): return os.path.join(DIR, "br-%s.json" % bead)
def patch(path, **changes):
    doc = json.load(open(path))
    doc[0].update(changes)
    json.dump(doc, open(path, "w"))
def restamp(path): patch(path, updated_at=uuid.uuid4().hex)
def passthrough(): sys.exit(subprocess.call([REAL] + args))
if verb == "show" and len(args) > 1 and os.path.exists(row_path(args[1])):
    if "updated_at" not in json.load(open(row_path(args[1])))[0]: patch(row_path(args[1]), updated_at="v0")
    passthrough()
at_comment = os.environ.get("CAS_AT_COMMENT")
if verb == "comments" and at_comment and "BLOCKED:rework-exhausted" in " ".join(args):
    patch(row_path(args[2]), assignee=None if at_comment == "NONE" else at_comment)
    restamp(row_path(args[2]))
    passthrough()
if verb == "update" and os.path.exists(row_path(args[1])):
    path = row_path(args[1])
    open(os.path.join(DIR, "cas.log"), "a").write(" ".join(args) + "\\n")
    to_blocked = "--status" in args and args[args.index("--status") + 1] == "blocked"
    marker = os.path.join(DIR, "race-done")
    race = os.environ.get("CAS_RACE_AT_BLOCK")
    if race and "--if-unchanged" in args and to_blocked and not os.path.exists(marker):
        open(marker, "w").write("1")
        if race != "SAME_BUILDER": patch(path, assignee="PeerSeat")
        restamp(path)
    if os.environ.get("CAS_RACE_AT_RELEASE") and to_blocked and "--assignee" in args and args[args.index("--assignee") + 1] == "":
        patch(path, assignee="PeerSeat")
        restamp(path)
    if "--if-unchanged" in args:
        want = args[args.index("--if-unchanged") + 1]
        if json.load(open(path))[0].get("updated_at") != want:
            sys.stderr.write("STALE: updated_at changed since %s\\n" % want)
            sys.exit(1)
    rc = subprocess.call([REAL] + args)
    if rc == 0: restamp(path)
    sys.exit(rc)
passthrough()
`);
	writeFileSync(real, `#!/bin/sh\nexec python3 "${join(h.dir, "cas-br.py")}" "$@"\n`);
	chmodSync(real, 0o755);
	return { attempts: () => { try { return readFileSync(join(h.dir, "cas.log"), "utf8").split("\n").filter(Boolean); } catch { return []; } } };
}

function runFlags(h: Harness, bead: string): Record<string, string> {
	return { "--bead": bead, "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, "--board-channel": "testchan" };
}

function beadOf(h: Harness, bead: string): BeadRow {
	return (JSON.parse(readFileSync(h.beadFile(bead), "utf8")) as BeadRow[])[0] as BeadRow;
}

function ledgerOf(h: Harness, bead: string): PipelineLedger {
	return JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineLedger;
}

/** An update that names a handoff owner as assignee without the compare-and-swap stamp: the write that must never happen. */
function unconditionalHandoffWrites(attempts: string[], bead: string, owner: string): string[] {
	return attempts.filter((line) => line.startsWith(`update ${bead} `) && line.includes(`--assignee ${owner}`) && !line.includes("--if-unchanged"));
}

/** A Board CLI that copies the run's ledger as it stands at the moment of the blocker post, and records the post. */
function installBoardSnapshot(h: Harness, bead: string): { ledgerAtPost: () => PipelineLedger; posts: () => string[]; env: Record<string, string> } {
	const script = join(h.bin, "board-snapshot");
	writeFileSync(script, `#!/bin/sh\ncp "${join(h.resultDir, `${bead}.json`)}" "${join(h.dir, "ledger-at-post.json")}"\nprintf '%s\\n' "$*" >> "${join(h.dir, "board-posts.log")}"\n`);
	chmodSync(script, 0o755);
	return {
		ledgerAtPost: () => JSON.parse(readFileSync(join(h.dir, "ledger-at-post.json"), "utf8")) as PipelineLedger,
		posts: () => readFileSync(join(h.dir, "board-posts.log"), "utf8").split("\n").filter(Boolean),
		env: { OMP_KIT_BOARD_CLI: script },
	};
}

test("a rework-exhausted run names its lead and action needs-spec before publishing, and hands the bead to the lead under compare-and-swap", async () => {
	const h = await makeHarness();
	h.mkBead("kit-rwx1");
	const cas = installCasBr(h);
	const board = installBoardSnapshot(h, "kit-rwx1");
	const out = await h.run("run", runFlags(h, "kit-rwx1"), { ...exhaust, ...board.env });
	expect(out.data["state"]).toBe("BLOCKED:rework-exhausted");
	expect(ledgerOf(h, "kit-rwx1").handoff).toMatchObject({ owner: "TestLead", action: "needs-spec", via: "lead" });
	// Written before the Board post, not patched in afterwards.
	const atPost = board.ledgerAtPost();
	expect(atPost.state).toBe("BLOCKED:rework-exhausted");
	expect(atPost.handoff).toMatchObject({ owner: "TestLead", action: "needs-spec" });
	// Routed to the owner, not cleared: blocked and assigned, written only under the stamp it just read.
	expect(beadOf(h, "kit-rwx1")).toEqual({ ...beadOf(h, "kit-rwx1"), status: "blocked", assignee: "TestLead" });
	const routed = cas.attempts().filter((line) => line.includes("--assignee TestLead"));
	expect(routed.length).toBe(1);
	expect(routed[0]).toMatch(/--if-unchanged \S+/);
	expect(unconditionalHandoffWrites(cas.attempts(), "kit-rwx1", "TestLead")).toEqual([]);
	expect(ledgerOf(h, "kit-rwx1").events.some((line) => /handed off claim: kit-rwx1 blocked, assigned to TestLead/.test(line))).toBe(true);
	const post = board.posts();
	expect(post.length).toBe(1);
	expect(post[0]).toContain("@TestLead");
	expect(post[0]).toContain("needs-spec");
}, fixtureDeadlineS(180) * 1000);

test("a lead that is a run-scoped role label is not an owner: the verified running driver seat takes the bead", async () => {
	const h = await makeHarness();
	h.mkBead("kit-rwx2");
	installCasBr(h);
	// The first builder label ends with the run once a rework rotates it away.
	const out = await h.run("run", runFlags(h, "kit-rwx2"), { ...exhaust, PIPELINE_LEAD: "TestSeat-builder-kit-rwx2" });
	expect(out.data["state"]).toBe("BLOCKED:rework-exhausted");
	expect(ledgerOf(h, "kit-rwx2").handoff).toMatchObject({ owner: "TestSeat", action: "needs-spec", via: "seat" });
	expect(beadOf(h, "kit-rwx2")).toEqual({ ...beadOf(h, "kit-rwx2"), status: "blocked", assignee: "TestSeat" });
}, fixtureDeadlineS(180) * 1000);

test("an unstamped seat is refused before claiming a bead or starting a checkout", async () => {
	const h = await makeHarness();
	const bead = "kit-rwx-invalid";
	h.mkBead(bead);
	const out = await h.run("run", runFlags(h, bead), { AGENT_NAME: "Test+Seat" });
	expect(out).toMatchObject({ errors: [{ code: "NO_SEAT_IDENTITY" }] });
	expect(out.code).not.toBe(0);
	expect(beadOf(h, bead)).toMatchObject({ status: "open", assignee: null });
	expect(existsSync(join(h.resultDir, `${bead}.json`))).toBe(false);
	expect(h.calls("ovnfs")).toEqual([]);
}, fixtureDeadlineS() * 1000);

test("a would-be exhausted handoff with no valid owner is refused, never published unowned", async () => {
	const h = await makeHarness();
	h.mkBead("kit-rwx3");
	const board = installBoardSnapshot(h, "kit-rwx3");
	// The seat can stamp a checkout, but neither identity is a durable tracker assignee.
	const out = await h.run("run", runFlags(h, "kit-rwx3"), { ...exhaust, ...board.env, AGENT_NAME: "Test:Seat", PIPELINE_LEAD: "lead one" });
	expect(out.data["state"]).toBe("BLOCKED:handoff-owner");
	expect(String(out.data["detail"])).toContain("rework-exhausted handoff refused: no durable owner");
	const ledger = ledgerOf(h, "kit-rwx3");
	expect(ledger.state).toBe("BLOCKED:handoff-owner");
	expect(ledger.handoff).toBeUndefined();
	// The ledger never carried the exhausted code, at the post or after it.
	expect(board.ledgerAtPost().state).toBe("BLOCKED:handoff-owner");
	expect(board.ledgerAtPost().handoff).toBeUndefined();
	expect(board.posts().every((line) => !/needs-spec/.test(line))).toBe(true);
}, fixtureDeadlineS(180) * 1000);

test("a bead a peer took before the handoff reads it is left with the peer", async () => {
	const h = await makeHarness();
	h.mkBead("kit-rwx4");
	const cas = installCasBr(h);
	const out = await h.run("run", runFlags(h, "kit-rwx4"), { ...exhaust, CAS_AT_COMMENT: "PeerSeat" });
	expect(out.data["state"]).toBe("BLOCKED:rework-exhausted");
	const row = beadOf(h, "kit-rwx4");
	expect(row.assignee).toBe("PeerSeat");
	expect(row.status).not.toBe("blocked");
	expect(cas.attempts().some((line) => line.includes("--assignee TestLead"))).toBe(false);
	expect(ledgerOf(h, "kit-rwx4").events.some((line) => /handoff kept: kit-rwx4 is assigned to PeerSeat/.test(line))).toBe(true);
}, fixtureDeadlineS(180) * 1000);

test("an ownership change between the handoff's read and its write loses to the stamp and is never overwritten", async () => {
	const h = await makeHarness();
	h.mkBead("kit-rwx5");
	const cas = installCasBr(h);
	const out = await h.run("run", runFlags(h, "kit-rwx5"), { ...exhaust, CAS_RACE_AT_BLOCK: "1" });
	expect(out.data["state"]).toBe("BLOCKED:rework-exhausted");
	// The write was attempted under the stale stamp, refused, and not retried unconditionally.
	expect(cas.attempts().filter((line) => line.includes("--assignee TestLead")).length).toBe(1);
	expect(unconditionalHandoffWrites(cas.attempts(), "kit-rwx5", "TestLead")).toEqual([]);
	expect(cas.attempts().some((line) => /^update kit-rwx5 --assignee /.test(line))).toBe(false);
	const row = beadOf(h, "kit-rwx5");
	expect(row.assignee).toBe("PeerSeat");
	expect(row.status).not.toBe("blocked");
	expect(String(out.data["detail"])).toContain("handoff not routed");
	expect(String(out.data["detail"])).toContain("STALE");
}, fixtureDeadlineS(180) * 1000);

test.each([false, true])("a stamp loss with the run still holding the bead releases only its own claim (late takeover: %s)", async (peerTakesRelease: boolean) => {
	const h = await makeHarness();
	const bead = "kit-rwx9";
	h.mkBead(bead);
	const cas = installCasBr(h);
	const board = installBoardSnapshot(h, bead);
	const out = await h.run("run", runFlags(h, bead), {
		...exhaust, ...board.env, CAS_RACE_AT_BLOCK: "SAME_BUILDER", ...(peerTakesRelease ? { CAS_RACE_AT_RELEASE: "1" } : {}),
	});
	expect(out.data["state"]).toBe("BLOCKED:rework-exhausted");
	expect(String(out.data["detail"])).toContain("handoff not routed");
	expect(String(out.data["detail"])).toContain("STALE");
	const row = beadOf(h, bead);
	if (peerTakesRelease) {
		expect(row.assignee).toBe("PeerSeat");
		expect(row.status).not.toBe("blocked");
		expect(String(out.data["detail"])).toContain("conditional release refused");
	} else {
		expect(row.status).toBe("blocked");
		expect(row.assignee).toBeNull();
	}
	const release = cas.attempts().filter((line) => line.includes("--status blocked --assignee  "));
	expect(release.length).toBe(1);
	expect(release[0]).toContain("--if-unchanged");
	expect(board.posts().join("\n")).toContain("Intended handoff only; confirm the tracker assignee");
}, fixtureDeadlineS(180) * 1000);

test("a row with no updated_at gives no compare-and-swap proof: the handoff is refused and the bead is not written", async () => {
	const h = await makeHarness();
	h.mkBead("kit-rwx6");
	// The harness tracker row carries no updated_at.
	const out = await h.run("run", runFlags(h, "kit-rwx6"), exhaust);
	expect(out.data["state"]).toBe("BLOCKED:rework-exhausted");
	expect(String(out.data["detail"])).toContain("handoff not routed");
	expect(String(out.data["detail"])).toContain("updated_at");
	const row = beadOf(h, "kit-rwx6");
	expect(row.status).not.toBe("blocked");
	expect(row.assignee).not.toBe("TestLead");
	expect(h.calls("br").some((line) => line.includes("update kit-rwx6") && line.includes("--assignee"))).toBe(false);
}, fixtureDeadlineS(180) * 1000);

test("an unassigned bead is routed to the owner under the stamp, not stranded", async () => {
	const h = await makeHarness();
	h.mkBead("kit-rwx7");
	const cas = installCasBr(h);
	const out = await h.run("run", runFlags(h, "kit-rwx7"), { ...exhaust, CAS_AT_COMMENT: "NONE" });
	expect(out.data["state"]).toBe("BLOCKED:rework-exhausted");
	expect(beadOf(h, "kit-rwx7")).toEqual({ ...beadOf(h, "kit-rwx7"), status: "blocked", assignee: "TestLead" });
	expect(unconditionalHandoffWrites(cas.attempts(), "kit-rwx7", "TestLead")).toEqual([]);
}, fixtureDeadlineS(180) * 1000);

test("another terminal state keeps its release: blocked with no assignee and no handoff", async () => {
	const h = await makeHarness();
	h.mkBead("kit-rwx8");
	const out = await h.run("run", runFlags(h, "kit-rwx8"), { KIT_RESERVE_RC: "1" });
	expect(out.data["state"]).toBe("BLOCKED:reservation");
	expect(ledgerOf(h, "kit-rwx8").handoff).toBeUndefined();
	expect(beadOf(h, "kit-rwx8")).toEqual({ ...beadOf(h, "kit-rwx8"), status: "blocked", assignee: null });
}, fixtureDeadlineS(60) * 1000);
