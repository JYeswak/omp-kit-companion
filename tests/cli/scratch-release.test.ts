import { afterAll, afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { releaseScratch, type InspectDeps, type LivenessDeps, type ScratchRunner, type SeatIdentity } from "../../src/scratch.ts";

afterAll(cleanupAllOwnedTmp);

const repo = resolve(import.meta.dir, "../..");
const scratchParent = join(repo, "var", "agent-tmp");
mkdirSync(scratchParent, { recursive: true });
const NOW = Date.parse("2026-10-18T20:00:00.000Z");
const CREATED = "2026-10-18T17:32:44.000Z";

const cleanup: string[] = [];
const saved = { roots: process.env.OMP_KIT_SCRATCH_ROOTS, state: process.env.XDG_STATE_HOME };
afterEach(() => {
	for (const dir of cleanup.splice(0)) rmSync(dir, { recursive: true, force: true });
	for (const [key, value] of [["OMP_KIT_SCRATCH_ROOTS", saved.roots], ["XDG_STATE_HOME", saved.state]] as const) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
});

const clearRun: ScratchRunner = () => ({ code: 1, stdout: "", stderr: "" });
const noPid: LivenessDeps = { signalAlive: () => false, psVisible: () => false, processStart: () => null,
	probe: (owner) => ({ state: "dead", evidence: { pid: owner.pid, recorded_start: owner.start, observed_start: null, stat: null, signal0: "esrch", reason: "planted: no such pid" } }) };
const deps = (extra: Partial<InspectDeps> = {}): InspectDeps => ({ liveness: noPid, run: clearRun, now: NOW, ...extra });
const caller = (agent: string, session: string): SeatIdentity => ({ agent, sessions: [session], main: session, own: session });
const ownerJson = (overrides: Record<string, string | number> = {}) => JSON.stringify({
	pid: 424242,
	label: "work",
	repo,
	created: CREATED,
	agent: "RecordedOwner",
	session: "session-old",
	capability_sha256: createHash("sha256").update("lost-token").digest("hex"),
	...overrides,
});

function fixture(owner?: string): { dir: string; root: string; home: string } {
	const root = ownedTmp("release-cap", { root: scratchParent }).path;
	const home = ownedTmp("release-cap-home", { root: scratchParent }).path;
	cleanup.push(root, home);
	process.env.OMP_KIT_SCRATCH_ROOTS = root;
	process.env.XDG_STATE_HOME = join(home, "state");
	mkdirSync(process.env.XDG_STATE_HOME, { recursive: true });
	const dir = join(root, `work.${process.pid}`);
	mkdirSync(dir);
	if (owner !== undefined) writeFileSync(join(dir, ".owner"), owner);
	return { dir, root, home };
}

test("a recorded owner releases its own scratch in a later session without the lost capability; a different actor is refused naming the owner", () => {
	const owned = fixture(ownerJson());
	const released = releaseScratch(owned.dir, owned.home, deps({ callerSeat: () => caller("RecordedOwner", "session-new") }), { bin: "throwaway", owner: true });
	expect(released).toMatchObject({ ok: true, changed: true, reason: "owner-released" });

	const tampered = fixture(ownerJson());
	const refused = releaseScratch(tampered.dir, tampered.home, deps({ callerSeat: () => caller("DifferentActor", "session-new") }), { bin: "throwaway", owner: true });
	expect(refused).toMatchObject({ ok: false, changed: false, reason: "caller-not-owner" });
	expect(refused.detail).toContain("RecordedOwner");
});

test("owner release still refuses an ownerless directory and a tampered owner record", () => {
	const ownerless = fixture();
	expect(releaseScratch(ownerless.dir, ownerless.home, deps({ callerSeat: () => caller("RecordedOwner", "session-new") }), { bin: "throwaway", owner: true }))
		.toMatchObject({ ok: false, changed: false, reason: "bin-needs-structured-owner" });

	const tampered = fixture(ownerJson({ agent: "TamperedOwner" }));
	const refused = releaseScratch(tampered.dir, tampered.home, deps({ callerSeat: () => caller("RecordedOwner", "session-new") }), { bin: "throwaway", owner: true });
	expect(refused).toMatchObject({ ok: false, changed: false, reason: "caller-not-owner" });
	expect(refused.detail).toContain("TamperedOwner");
});
