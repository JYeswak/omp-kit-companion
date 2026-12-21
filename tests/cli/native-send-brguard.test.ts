import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, watch, writeFileSync } from "node:fs";
import { delimiter, join } from "node:path";
import { seatInboxDir, seatRecordPath, type SeatRequest } from "../../extensions/kit-seat.ts";
import { cleanupAllOwnedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";
import { makeHarness, type Harness } from "./kit-seat-harness.ts";

afterAll(cleanupAllOwnedTmp);

const scriptDir = realpathSync(join(import.meta.dir, "../../scripts"));
const page = `
import datetime as dt
import sys
from br_create_guard_core import project_policy, send_sweep_page

now = dt.datetime(2026, 12, 21, 9, tzinfo=dt.timezone.utc)
rows = [{"id": f"sweep-{i:02}", "title": f"Review item {i}", "created_by": "FixtureActor",
         "created_at": (now - dt.timedelta(minutes=21 - i)).isoformat()}
        for i in reversed(range(21))]
send_sweep_page(project_policy(sys.argv[1]), rows, "FixtureActor", now)
`;

function runPage(h: Harness) {
	const bin = join(h.root, "bin");
	mkdirSync(bin);
	// Plant the old transport's failure without starting an installed CLI or contacting a live seat.
	writeFileSync(join(bin, "omp-kit"), "#!/bin/sh\nprintf 'legacy send transport unavailable\\n' >&2\nexit 99\n", { mode: 0o700 });
	const config = join(h.root, "fleet-watch.json");
	writeFileSync(config, JSON.stringify({ sessions: [{ repo: h.repo,
		coordinatorSession: "fixture-director", coordinatorPane: `tern:${h.pane}` }] }));
	return runFixtureAsync(["python3", "-c", page, h.repo], { cwd: h.repo, env: {
		HOME: h.root, PATH: [bin, process.env.PATH].join(delimiter), PYTHONPATH: scriptDir,
		BR_SHIM_PROJECT: h.repo, KIT_SEAT_STATE_DIR: h.stateDir, OMP_KIT_FLEET_WATCH_CONFIG: config,
	} });
}

test("creation sweep reaches only the director through one request with a delivered receipt", async () => {
	const h = await makeHarness();
	await h.fire("session_start");
	const recordPath = seatRecordPath(h.stateDir, realpathSync(h.sessionFile), h.pane);
	const record = JSON.parse(readFileSync(recordPath, "utf8"));
	writeFileSync(recordPath, JSON.stringify({ ...record, updated_at: Date.now() }));

	const inbox = seatInboxDir(h.stateDir, h.pane);
	mkdirSync(inbox, { recursive: true });
	const ready = Promise.withResolvers<string[]>();
	const watcher = watch(inbox, () => {
		const requests = h.inboxFiles().filter(name => !name.startsWith(".") && name.endsWith(".json"));
		if (requests.length > 0) ready.resolve(requests);
	});
	const pending = runPage(h);
	const requests = await Promise.race([ready.promise, pending.then(() => [])]).finally(() => watcher.close());
	const raw = requests.length === 1 ? readFileSync(join(inbox, requests[0]!)) : null;
	if (raw !== null) {
		await h.tick();
		await h.fire("turn_start");
	}
	const result = await pending;
	const stderr = new TextDecoder().decode(result.stderr);
	expect(stderr).toBe("");
	expect(result.rc).toBe(0);
	expect(requests).toHaveLength(1);
	const request = JSON.parse(raw!.toString()) as SeatRequest;
	expect(request).toMatchObject({ pane_id: h.pane, repo: realpathSync(h.repo), session_id: h.sessionId });
	expect(h.sent).toHaveLength(1);
	const message = h.sent[0]!;
	expect(message).toMatchObject({ deliverAs: "followUp", triggerTurn: true });
	expect(message.content).toContain("Creation sweep: 21 beads by FixtureActor in the preceding UTC hour.");
	expect(message.content.split("\n").filter(line => line.startsWith("- sweep-"))).toEqual(
		Array.from({ length: 21 }, (_, i) => `- sweep-${String(i).padStart(2, "0")}: Review item ${i}`),
	);
	expect(h.receiptOf(request.request_id)).toMatchObject({
		request_id: request.request_id, nonce: request.nonce, pane_id: h.pane,
		payload_sha256: createHash("sha256").update(raw!).digest("hex"), status: "delivered", code: "OK", observed: "turn_start",
	});
	expect(h.requestExists(request.request_id)).toBe(false);
}, fixtureDeadlineS() * 1000);

test("unreachable director is named NO_SEAT and the full review list remains visible", async () => {
	const h = await makeHarness();
	const result = await runPage(h);
	const stderr = new TextDecoder().decode(result.stderr);
	expect(result.rc).toBe(0); // A notification failure cannot undo a successful bead create.
	expect(stderr).toContain("NO_SEAT");
	expect(stderr).toContain(`tern:${h.pane}`);
	expect(stderr.split("\n").filter(line => line.startsWith("- sweep-"))).toEqual(
		Array.from({ length: 21 }, (_, i) => `- sweep-${String(i).padStart(2, "0")}: Review item ${i}`),
	);
	expect(h.inboxFiles()).toEqual([]);
}, fixtureDeadlineS() * 1000);
