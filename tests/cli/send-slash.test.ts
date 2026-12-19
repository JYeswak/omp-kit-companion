import { afterAll, expect, test } from "bun:test";
import { mkdirSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { seatSendFixture } from "./seat-send-fixture.ts";

// NATIVESEND1a (ompkit-5197gm.8): pi.sendMessage custom messages are not
// composer slash expansion, so a slash control is refused SLASH_UNPROVABLE
// and nothing is written or delivered; plain messages still carry a marker.

const repoRoot = resolve(import.meta.dir, "../..");
const scratchRoot = join(repoRoot, "var", "agent-tmp");
mkdirSync(scratchRoot, { recursive: true });
const scratchTmp = ownedTmp("send-slash-test", { root: scratchRoot });
const scratch = scratchTmp.path;
afterAll(() => scratchTmp.cleanup());

test("planted: /resume is refused SLASH_UNPROVABLE with no request or delivery", async () => {
	const f = await seatSendFixture({ scratch });
	const got = await f.prove({ message: "/resume does-not-exist" });
	expect(got).toMatchObject({ status: "ADMISSION_REFUSED", code: "SLASH_UNPROVABLE", sends: 0, drop_path: null });
	expect(got.detail).toContain("SLASH_UNPROVABLE");
	expect(f.h.inboxFiles()).toEqual([]);
	expect(f.h.sent).toEqual([]);
	expect(f.calls.some((argv) => argv[0] === "ntm" || argv.includes("send-keys") || argv.includes("paste"))).toBe(false);
	expect(readdirSync(f.dropDir)).toEqual([]);
});

test("planted: another slash control (/goal pause) is refused the same way", async () => {
	const f = await seatSendFixture({ scratch });
	const got = await f.prove({ message: "/goal pause" });
	expect(got).toMatchObject({ status: "ADMISSION_REFUSED", code: "SLASH_UNPROVABLE", sends: 0, drop_path: null });
	expect(f.h.inboxFiles()).toEqual([]);
	expect(f.h.sent).toEqual([]);
});

test("control: a plain message still appends the marker and delivers once", async () => {
	const f = await seatSendFixture({ scratch });
	const got = await f.prove({ message: "hello" });
	expect(got.status).toBe("OK");
	expect(got.sends).toBe(1);
	expect(got.marker).toMatch(/^kit-send-[0-9a-f]{12}$/);
	expect(f.h.sent).toHaveLength(1);
	const content = f.h.sent[0]!.content;
	expect(content).toContain("hello");
	expect(content).toMatch(/\[kit-send-[0-9a-f]{12}\]$/);
	expect(content.endsWith(`[${got.marker}]`)).toBe(true);
});
