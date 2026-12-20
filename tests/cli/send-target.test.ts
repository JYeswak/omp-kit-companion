import { afterAll, expect, test } from "bun:test";
import { mkdirSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { seatSendFixture } from "./seat-send-fixture.ts";

const repoRoot = resolve(import.meta.dir, "../..");
const scratchRoot = join(repoRoot, "var", "agent-tmp");
mkdirSync(scratchRoot, { recursive: true });
const scratchTmp = ownedTmp("send-target", { root: scratchRoot });
const scratch = scratchTmp.path;
afterAll(() => scratchTmp.cleanup());

test("planted: another pane's fresh seat record is never accepted", async () => {
	const f = await seatSendFixture({ scratch, pane: "5" });
	const result = await f.prove({ pane: "tern:99" });
	expect(result).toMatchObject({ status: "ADMISSION_REFUSED", code: "NO_SEAT", sends: 0, drop_path: null });
	expect(result.detail).toContain("NO_SEAT");
	expect(f.h.inboxFiles()).toEqual([]);
	expect(f.h.sent).toEqual([]);
	expect(readdirSync(f.dropDir)).toEqual([]);
});
