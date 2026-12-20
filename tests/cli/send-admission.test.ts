import { afterAll, expect, test } from "bun:test";
import { mkdirSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import type { AdmissionInput } from "../../src/actuator-admission.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { seatSendFixture } from "./seat-send-fixture.ts";

// ompkit-bj08.5: pause/custody negatives through the real send branch.

const repoRoot = resolve(import.meta.dir, "../..");
const scratchRoot = join(repoRoot, "var", "agent-tmp");
mkdirSync(scratchRoot, { recursive: true });
const scratchTmp = ownedTmp("send-admission", { root: scratchRoot });
const scratch = scratchTmp.path;
afterAll(() => scratchTmp.cleanup());

function snapshot(authority: "ACTIVE" | "PAUSED"): AdmissionInput {
	return {
		launcherBinding: "none",
		authority,
		authorityConfirmed: true,
		authorityGeneration: "gen-7",
		launchers: [],
		keeper: null,
		packet: { action: "send", ownedAction: "send", generation: "gen-7" },
		governedActions: ["send"],
	};
}

test("[b] planted: paused authority refuses through real proveSend with zero effects", async () => {
	const f = await seatSendFixture({ scratch });
	const result = await f.prove({ admission: snapshot("PAUSED") });
	expect(result.status).toBe("ADMISSION_REFUSED");
	expect(result.sends).toBe(0);
	expect(result.drop_path).toBeNull();
	expect(result.detail).toContain("admission refused");
	expect(f.h.inboxFiles()).toEqual([]);
	expect(f.h.sent).toEqual([]);
	expect(readdirSync(f.dropDir)).toEqual([]);
});

test("[b] admitted send proceeds through the real branch", async () => {
	const f = await seatSendFixture({ scratch });
	const result = await f.prove({ message: "hello", admission: snapshot("ACTIVE") });
	expect(result.status).toBe("OK");
	expect(result.sends).toBe(1);
	expect(f.h.sent).toHaveLength(1);
});
