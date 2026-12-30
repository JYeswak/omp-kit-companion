// LANDSTATUS1 / SERVEON1 box [b]: the digest exposes one structured row per current bead beside its
// operator text, with the landed sha and the hand-tracker-write count (null when the audit log is unreadable).
import { expect, test } from "bun:test";
import { chmodSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import { makeHarness, type Harness } from "./harness.ts";

interface DigestRow {
	bead: string;
	state: string;
	landed: string | null;
	hand_tracker_writes: number | null;
}

function installAuditShim(h: Harness): void {
	const br = join(h.bin, "br");
	renameSync(br, join(h.bin, "br.base"));
	writeFileSync(
		br,
		`#!/bin/sh
if [ "$1" = "audit" ] && [ "$2" = "log" ]; then
	f="${h.dir}/audit-$3.json"
	if [ -f "$f" ]; then cat "$f"; exit 0; fi
	exit 1
fi
exec "${join(h.bin, "br.base")}" "$@"
`,
	);
	chmodSync(br, 0o755);
}

test("LANDSTATUS1 the digest exposes data.beads[] per current bead with hand-tracker-write provenance", async () => {
	const h = await makeHarness();
	h.mkBead("kit-dw1", { status: "open" });
	const ran = await h.run("run", { "--bead": "kit-dw1", "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, "--board-channel": "testchan" });
	expect(ran.data["state"]).toBe("CLOSED");
	const ledgerPath = join(h.resultDir, "kit-dw1.json");
	const ledger = JSON.parse(readFileSync(ledgerPath, "utf8")) as {
		bead: string;
		seat: string;
		labels: { builder: string; reviewer: string; verifier: string };
		shas: { landed: string | null };
		attempt: number;
	};
	expect(ledger.shas.landed).toBe(h.landed);
	// Two more current ledgers: one hand-moved and one whose audit log cannot be read.
	for (const bead of ["kit-dw2", "kit-dw3"]) {
		writeFileSync(
			join(h.resultDir, `${bead}.json`),
			JSON.stringify({
				...ledger,
				bead,
				attempt: 1,
				labels: {
					builder: `${ledger.seat}-builder-${bead}`,
					reviewer: `${ledger.seat}-reviewer-${bead}`,
					verifier: `${ledger.seat}-verifier-${bead}`,
				},
			}),
		);
	}
	// An archived attempt repeats the bead id and must not add a second row or another tracker audit read.
	writeFileSync(
		join(h.resultDir, "kit-dw1.attempt1.json"),
		JSON.stringify({ ...ledger, attempt: 1, state: "BLOCKED:rework", shas: { ...ledger.shas, landed: null } }),
	);
	installAuditShim(h);
	const event = (actor: string, to: string) => ({ event_type: "status_changed", actor, old_value: "open", new_value: to });
	writeFileSync(join(h.dir, "audit-kit-dw1.json"), JSON.stringify({ issue_id: "kit-dw1", events: [event(ledger.labels.builder, "in_progress"), event(ledger.seat, "in_review"), event(ledger.seat, "closed"), { event_type: "commented", actor: "josh" }] }));
	writeFileSync(join(h.dir, "audit-kit-dw2.json"), JSON.stringify({ issue_id: "kit-dw2", events: [event(ledger.seat, "in_progress"), event(ledger.seat, "in_review"), event(ledger.seat, "closed"), event("josh", "rework")] }));
	// kit-dw3 has no audit file: `br audit log` exits 1 and its count is UNKNOWN (null), never a false zero.

	const digest = await h.run("digest", { "--result-dir": h.resultDir });
	expect(digest.code).toBe(0);
	const rows = digest.data["beads"] as DigestRow[];
	expect(rows).toEqual([
		{ bead: "kit-dw1", state: "CLOSED", landed: h.landed, hand_tracker_writes: 0 },
		{ bead: "kit-dw2", state: "CLOSED", landed: h.landed, hand_tracker_writes: 1 },
		{ bead: "kit-dw3", state: "CLOSED", landed: h.landed, hand_tracker_writes: null },
	]);
	expect(rows.filter((row) => row.state === "CLOSED" && row.hand_tracker_writes === 0).map((row) => row.bead)).toEqual(["kit-dw1"]);
	expect(digest.data["hand_tracker_writes"]).toEqual({ "kit-dw1": 0, "kit-dw2": 1, "kit-dw3": null });
	expect(digest.data["break_glass"]).toMatchObject({ window_days: 7 });
	expect(typeof digest.data["digest"]).toBe("string");
}, fixtureDeadlineS(120) * 1000);
