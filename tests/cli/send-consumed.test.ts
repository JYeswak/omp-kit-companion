import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { seatInboxDir, seatReceiptPath } from "../../extensions/kit-seat.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { seatSendFixture } from "./seat-send-fixture.ts";

// NATIVESEND1a (ompkit-5197gm.8): delivery is a typed receipt. Accepted is
// not delivered until turn_start is observed; a refused receipt sends 0.

const repoRoot = resolve(import.meta.dir, "../..");
const scratchRoot = join(repoRoot, "var", "agent-tmp");
mkdirSync(scratchRoot, { recursive: true });
const scratchTmp = ownedTmp("send-consumed-test", { root: scratchRoot });
const scratch = scratchTmp.path;
afterAll(() => scratchTmp.cleanup());

test("control: tick + turn_start consumes the request and reports OK", async () => {
	const f = await seatSendFixture({ scratch });
	const got = await f.prove({ message: "fixture probe line one" });
	expect(got.status).toBe("OK");
	expect(got.sends).toBe(1);
	expect(got.drop_path).toBeNull();
	expect(f.h.sent).toHaveLength(1);
	expect(f.h.sent[0]!.content).toContain("fixture probe line one");
	expect(f.h.sent[0]!.content).toContain(got.marker);
	const requests = f.h.inboxFiles().filter((name) => name.endsWith(".json") && !name.endsWith(".receipt.json"));
	expect(requests).toEqual([]);
	expect(got.receipt_path ?? "").toContain(f.h.stateDir);
});

test("planted: accepted receipt without an observed delivery is PENDING_SUBMIT", async () => {
	const f = await seatSendFixture({ scratch, onWait: async (h) => { await h.tick(); } });
	const got = await f.prove({ message: "accepted only" });
	expect(got).toMatchObject({ status: "PENDING_SUBMIT", code: "SEAT_ACCEPTED_UNOBSERVED", sends: 1, drop_path: null });
	expect(got.detail).toContain("SEAT_ACCEPTED_UNOBSERVED");
	expect(f.h.sent).toHaveLength(1);
	const requests = f.h.inboxFiles().filter((name) => name.endsWith(".json") && !name.endsWith(".receipt.json"));
	expect(requests).toEqual([]);
	const receipts = f.h.inboxFiles().filter((name) => name.endsWith(".receipt.json"));
	expect(receipts).toHaveLength(1);
});

test("planted: a refused receipt reports ADMISSION_REFUSED with its code and sends 0", async () => {
	const f = await seatSendFixture({
		scratch,
		onWait: async (h, clock) => {
			const inbox = seatInboxDir(h.stateDir, h.pane);
			const names = readdirSync(inbox).filter((name) => name.endsWith(".json") && !name.endsWith(".receipt.json"));
			for (const name of names) {
				const raw = readFileSync(join(inbox, name), "utf8");
				const request = JSON.parse(raw) as { request_id: string; nonce: string; pane_id: string; repo: string; session_id: string; session_file: string };
				writeFileSync(seatReceiptPath(h.stateDir, h.pane, request.request_id), JSON.stringify({
					schema: 1, request_id: request.request_id,
					payload_sha256: createHash("sha256").update(raw).digest("hex"),
					repo: request.repo, session_id: request.session_id, session_file: request.session_file,
					pane_id: request.pane_id, nonce: request.nonce,
					status: "refused", ok: false, code: "JOSHUA_PAUSED_GOAL", state: null, written_at: clock,
				}));
				rmSync(join(inbox, name), { force: true });
			}
		},
	});
	const got = await f.prove({ message: "refused by seat" });
	expect(got).toMatchObject({ status: "ADMISSION_REFUSED", code: "JOSHUA_PAUSED_GOAL", sends: 0, drop_path: null });
	expect(got.detail).toContain("JOSHUA_PAUSED_GOAL");
	expect(f.h.sent).toEqual([]);
});
