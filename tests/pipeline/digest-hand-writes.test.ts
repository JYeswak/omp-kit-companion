// LANDSTATUS1 / SERVEON1 box [b]: the digest exposes one structured row per current bead beside its
// operator text, with the landed sha and the hand-tracker-write count (null when the audit log is
// unreadable, empty/comment-only, or has no close provenance bound to that ledger snapshot).
import { expect, test } from "bun:test";
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import { makeHarness, type Harness } from "./harness.ts";

interface DigestRow {
	bead: string;
	state: string;
	landed: string | null;
	hand_tracker_writes: number | null;
}

interface LedgerShape {
	bead: string;
	seat: string;
	labels: { builder: string; reviewer: string; verifier: string };
	shas: { landed: string | null };
	attempt: number;
	state: string;
	updatedAt: string;
	[key: string]: unknown;
}

function installAuditShim(h: Harness, delayBead?: string): void {
	const br = join(h.bin, "br");
	renameSync(br, join(h.bin, "br.base"));
	const loops = Math.round(fixtureDeadlineS(20) * 10);
	const slow = delayBead === undefined ? "" : `\tif [ "$3" = "${delayBead}" ]; then
\t\t: > "${h.dir}/audit-started"
\t\tn=0
\t\twhile [ ! -f "${h.dir}/audit-release" ] && [ "$n" -lt ${loops} ]; do sleep 0.1; n=$((n + 1)); done
\t\t[ -f "${h.dir}/audit-release" ] || exit 1
\tfi
`;
	writeFileSync(
		br,
		`#!/bin/sh
if [ "$1" = "audit" ] && [ "$2" = "log" ]; then
${slow}\tf="${h.dir}/audit-$3.json"
\tif [ -f "$f" ]; then cat "$f"; exit 0; fi
\texit 1
fi
exec "${join(h.bin, "br.base")}" "$@"
`,
	);
	chmodSync(br, 0o755);
}

function writeLedgerCopy(h: Harness, template: LedgerShape, bead: string, overrides: Partial<LedgerShape> = {}): LedgerShape {
	const copy: LedgerShape = {
		...template,
		bead,
		attempt: 1,
		labels: {
			builder: `${template.seat}-builder-${bead}`,
			reviewer: `${template.seat}-reviewer-${bead}`,
			verifier: `${template.seat}-verifier-${bead}`,
		},
		...overrides,
	};
	writeFileSync(join(h.resultDir, `${bead}.json`), JSON.stringify(copy));
	return copy;
}

async function waitFor(check: () => boolean, label: string): Promise<void> {
	const deadline = performance.now() + fixtureDeadlineS(20) * 1000;
	while (!check() && performance.now() < deadline) await Bun.sleep(25);
	if (!check()) throw new Error(`timed out waiting for ${label}`);
}

test("LANDSTATUS1 the digest exposes data.beads[] per current bead with nonempty snapshot-bound provenance", async () => {
	const h = await makeHarness();
	h.mkBead("kit-dw1", { status: "open" });
	const ran = await h.run("run", { "--bead": "kit-dw1", "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, "--board-channel": "testchan" });
	expect(ran.data["state"]).toBe("CLOSED");
	const ledger = JSON.parse(readFileSync(join(h.resultDir, "kit-dw1.json"), "utf8")) as LedgerShape;
	expect(ledger.shas.landed).toBe(h.landed);
	const before = new Date(Date.parse(ledger.updatedAt) - 60_000).toISOString();
	const after = new Date(Date.parse(ledger.updatedAt) + 60_000).toISOString();
	const event = (actor: string, to: string, timestamp = before) => ({ event_type: "status_changed", actor, old_value: "open", new_value: to, timestamp });
	for (const bead of ["kit-dw2", "kit-dw3", "kit-dw4", "kit-dw5", "kit-dw6", "kit-dw7", "kit-dw8"]) writeLedgerCopy(h, ledger, bead);
	// An archived attempt repeats the bead id and must not add a second row or another tracker audit read.
	writeFileSync(join(h.resultDir, "kit-dw1.attempt1.json"), JSON.stringify({ ...ledger, attempt: 1, state: "BLOCKED:rework", shas: { ...ledger.shas, landed: null } }));
	installAuditShim(h);
	const writeAudit = (bead: string, events: unknown[], issueId = bead) => writeFileSync(join(h.dir, `audit-${bead}.json`), JSON.stringify({ issue_id: issueId, events }));
	writeAudit("kit-dw1", [event(ledger.labels.builder, "in_progress"), event(ledger.seat, "in_review"), event(ledger.seat, "closed"), { event_type: "commented", actor: "josh", timestamp: before }]);
	writeAudit("kit-dw2", [event(ledger.seat, "in_progress"), event(ledger.seat, "in_review"), event(ledger.seat, "closed"), event("josh", "rework")]);
	// kit-dw3 has no audit file: `br audit log` exits 1 and its count is UNKNOWN (null), never a false zero.
	writeAudit("kit-dw4", []);
	writeAudit("kit-dw5", [{ event_type: "commented", actor: ledger.seat, comment: "done", timestamp: before }]);
	writeAudit("kit-dw6", [event(ledger.seat, "in_progress"), event(ledger.seat, "in_review"), event(ledger.seat, "closed", after)]);
	writeAudit("kit-dw7", [event(ledger.seat, "closed")], "some-other-bead");
	writeAudit("kit-dw8", [event(ledger.seat, "closed"), event("josh", "rework", after)]);

	const digest = await h.run("digest", { "--result-dir": h.resultDir });
	expect(digest.code).toBe(0);
	const rows = digest.data["beads"] as DigestRow[];
	expect(rows).toEqual([
		{ bead: "kit-dw1", state: "CLOSED", landed: h.landed, hand_tracker_writes: 0 },
		{ bead: "kit-dw2", state: "CLOSED", landed: h.landed, hand_tracker_writes: 1 },
		{ bead: "kit-dw3", state: "CLOSED", landed: h.landed, hand_tracker_writes: null },
		{ bead: "kit-dw4", state: "CLOSED", landed: h.landed, hand_tracker_writes: null },
		{ bead: "kit-dw5", state: "CLOSED", landed: h.landed, hand_tracker_writes: null },
		{ bead: "kit-dw6", state: "CLOSED", landed: h.landed, hand_tracker_writes: null },
		{ bead: "kit-dw7", state: "CLOSED", landed: h.landed, hand_tracker_writes: null },
		{ bead: "kit-dw8", state: "CLOSED", landed: h.landed, hand_tracker_writes: 1 },
	]);
	expect(rows.filter((row) => row.state === "CLOSED" && row.hand_tracker_writes === 0).map((row) => row.bead)).toEqual(["kit-dw1"]);
	expect(digest.data["hand_tracker_writes"]).toEqual({ "kit-dw1": 0, "kit-dw2": 1, "kit-dw3": null, "kit-dw4": null, "kit-dw5": null, "kit-dw6": null, "kit-dw7": null, "kit-dw8": 1 });
	expect(digest.data["break_glass"]).toMatchObject({ window_days: 7 });
	expect(typeof digest.data["digest"]).toBe("string");
}, fixtureDeadlineS(120) * 1000);

test("LANDSTATUS1 a BLOCKED attempt1 -> CLOSED attempt2 swap during the audit read stays on the same ledger snapshot", async () => {
	const h = await makeHarness();
	h.mkBead("kit-race", { status: "open" });
	const ran = await h.run("run", { "--bead": "kit-race", "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, "--board-channel": "testchan" });
	expect(ran.data["state"]).toBe("CLOSED");
	const template = JSON.parse(readFileSync(join(h.resultDir, "kit-race.json"), "utf8")) as LedgerShape;
	const ledgerPath = join(h.resultDir, "kit-race.json");
	const oldAt = new Date(Date.parse(template.updatedAt) - 3_600_000).toISOString();
	const closeAt = new Date(Date.parse(template.updatedAt) - 1_800_000).toISOString();
	const newAt = new Date(Date.parse(template.updatedAt) + 60_000).toISOString();
	const newSha = "b".repeat(40);
	writeFileSync(ledgerPath, JSON.stringify({ ...template, state: "BLOCKED:rework", attempt: 1, updatedAt: oldAt, shas: { ...template.shas, landed: null } }));
	writeFileSync(join(h.dir, "audit-kit-race.json"), JSON.stringify({ issue_id: "kit-race", events: [{ event_type: "status_changed", actor: template.seat, old_value: "in_review", new_value: "closed", timestamp: closeAt }] }));
	installAuditShim(h, "kit-race");

	const pending = h.run("digest", { "--result-dir": h.resultDir });
	await waitFor(() => existsSync(join(h.dir, "audit-started")), "digest to await the tracker audit");
	// While digest awaits `br audit log`, the bead legally moves BLOCKED attempt1 -> CLOSED attempt2 with a new landed sha.
	writeFileSync(ledgerPath, JSON.stringify({ ...template, state: "CLOSED", attempt: 2, updatedAt: newAt, shas: { ...template.shas, landed: newSha } }));
	writeFileSync(join(h.dir, "audit-release"), "release\n");
	const digest = await pending;
	expect(digest.code).toBe(0);
	expect(digest.data["beads"]).toEqual([{ bead: "kit-race", state: "BLOCKED:rework", landed: null, hand_tracker_writes: null }]);
	expect(String(digest.data["digest"])).toContain("kit-race BLOCKED:rework landed=-");
	expect(String(digest.data["digest"])).not.toContain(newSha);
	const onDisk = JSON.parse(readFileSync(ledgerPath, "utf8")) as LedgerShape;
	expect(onDisk.state).toBe("CLOSED");
	expect(onDisk.shas.landed).toBe(newSha);
}, fixtureDeadlineS(120) * 1000);
