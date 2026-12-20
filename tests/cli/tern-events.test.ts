import { expect, test } from "bun:test";
import { validateTernEventKinds } from "../../src/tern-events.ts";

const committedArtifact = new URL("../../docs/native/tern-event-kinds.json", import.meta.url);

test("validates the captured Tern event kinds", async () => {
	const artifact = process.env.TERN_EVENT_KINDS_FIXTURE ?? committedArtifact;
	const file = Bun.file(artifact);
	expect(await file.exists()).toBe(true);
	expect(validateTernEventKinds(await file.json())).toEqual([]);
});

test.each([
	["tern_version", undefined],
	["tern_version", " "],
	["captured_at", undefined],
	["captured_at", "2026-02-30T00:00:00Z"],
	["kinds", undefined],
	["kinds", []],
	["kinds", [{ kind: "program-change", event: "program_changed" }]],
	["kinds", [{ kind: "pane-exit", event: "pane-exit" }]],
	["provenance", undefined],
	["provenance", { command: "tern events", exit_code: 124 }],
	["provenance", { command: "timeout 10 tern events", exit_code: 1 }],
] as const)("rejects invalid %s (%j) in a populated capture", async (field, value) => {
	const capture = await Bun.file(committedArtifact).json();
	expect(validateTernEventKinds({ ...capture, [field]: value })).toEqual([field]);
});
