import { afterAll, expect, test } from "bun:test";
import { mkdirSync, readdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { seatSendFixture } from "./seat-send-fixture.ts";

// NATIVESEND1a (ompkit-5197gm.8): the send path resolves the target pane
// once, queries its command, and looks up that pane's fresh kit-seat record.

const repoRoot = resolve(import.meta.dir, "../..");
const scratchRoot = join(repoRoot, "var", "agent-tmp");
mkdirSync(scratchRoot, { recursive: true });
const scratchTmp = ownedTmp("send-target", { root: scratchRoot });
const scratch = scratchTmp.path;
afterAll(() => scratchTmp.cleanup());

function displayTargets(calls: string[][], field: string): string[] {
	return calls
		.filter((argv) => argv.includes("display-message") && argv.includes(field))
		.map((argv) => argv[argv.indexOf("-t") + 1] ?? "");
}

test("planted: SESSION=other with an index pane verifies against the resolved pane id", async () => {
	const f = await seatSendFixture({ scratch, pane: "20", probeTo: "%20" });
	const result = await f.prove({ session: "other", pane: "1" });
	expect(result.status).toBe("OK");
	expect(result.sends).toBe(1);
	expect(result.drop_path).toBeNull();
	const probes = displayTargets(f.calls, "#{pane_id}");
	expect(probes).toEqual(["other:1"]);
	const commandQueries = displayTargets(f.calls, "#{pane_current_command}");
	expect(commandQueries).toEqual(["%20"]);
	expect(f.calls.some((argv) => argv[0] === "ntm" || argv.includes("send-keys") || argv.includes("paste"))).toBe(false);
	expect(f.h.sent).toHaveLength(1);
	expect(readdirSync(f.dropDir)).toEqual([]);
});

test("planted: a failed probe falls back to the qualified target and refuses NO_SEAT", async () => {
	const f = await seatSendFixture({ scratch, pane: "20", probeTo: null });
	const result = await f.prove({ session: "other", pane: "1" });
	expect(result).toMatchObject({ status: "ADMISSION_REFUSED", code: "NO_SEAT", sends: 0, drop_path: null });
	expect(result.detail).toContain("NO_SEAT");
	expect(displayTargets(f.calls, "#{pane_id}")).toEqual(["other:1"]);
	expect(displayTargets(f.calls, "#{pane_current_command}")).toEqual(["other:1"]);
	expect(f.h.inboxFiles()).toEqual([]);
	expect(f.h.sent).toEqual([]);
});

test("planted: a %id pane needs no probe and is used verbatim", async () => {
	const f = await seatSendFixture({ scratch, pane: "5" });
	const result = await f.prove({ session: "other", pane: "%5" });
	expect(result.status).toBe("OK");
	expect(result.sends).toBe(1);
	expect(displayTargets(f.calls, "#{pane_id}")).toEqual([]);
	expect(displayTargets(f.calls, "#{pane_current_command}")).toEqual(["%5"]);
	expect(f.calls.some((argv) => argv[0] === "ntm" || argv.includes("send-keys") || argv.includes("paste"))).toBe(false);
	expect(f.h.sent).toHaveLength(1);
});

test("planted: another pane's fresh seat record is never accepted", async () => {
	const f = await seatSendFixture({ scratch, pane: "5" });
	const result = await f.prove({ session: "s", pane: "%99" });
	expect(result).toMatchObject({ status: "ADMISSION_REFUSED", code: "NO_SEAT", sends: 0, drop_path: null });
	expect(result.detail).toContain("NO_SEAT");
	expect(f.h.inboxFiles()).toEqual([]);
	expect(f.h.sent).toEqual([]);
	expect(readdirSync(f.dropDir)).toEqual([]);
});
