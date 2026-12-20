import { expect, test } from "bun:test";
import { paneLockPath } from "../../src/send.ts";

test("paneLockPath stays a sibling send-locks path keyed by destination", () => {
	const drop = "/state/x/drop";
	expect(paneLockPath(drop, "lk", "1")).toBe("/state/x/send-locks/lk_1.lock");
});
