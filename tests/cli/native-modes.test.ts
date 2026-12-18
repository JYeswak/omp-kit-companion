/**
 * NATIVEMODES1 (ompkit-df90aq): the kit arms a seat goal through omp's native
 * session-mode API and never types into a pane.
 *
 * The module under test arrives via KIT_SESSION_MODES (plant-parent points it
 * at the parent commit's copy, which lacks the module); a static import cannot.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type * as Real from "../../extensions/kit-session-modes.ts";

// Exception to ts-no-dynamic-import: the specifier is genuinely runtime-selected —
// plant-parent runs this test with KIT_SESSION_MODES pointed at the parent copy.
const modPath = process.env.KIT_SESSION_MODES ?? "../../extensions/kit-session-modes.ts";
const mod = (await import(modPath)) as typeof Real;

type SetReq = Record<string, unknown>;
type Host = { sessionModes?: { getState?: () => unknown; set: (req: SetReq) => unknown | Promise<unknown> } };

function fakeHost(next: (req: SetReq) => unknown, seen: SetReq[]): Host {
	return {
		sessionModes: {
			set: (req: SetReq) => {
				seen.push(req);
				return next(req);
			},
		},
	};
}

test("goal arming goes through sessionModes.set for enter and resume with a typed result", async () => {
	const seen: SetReq[] = [];
	const host = fakeHost(() => ({ ok: true, state: { mode: "goal" } }), seen);
	const enter = await mod.armSeatGoal(host, { objective: "land the native goal transport", tokenBudget: 512 });
	expect(enter).toMatchObject({ delivered: true, code: "ok" });
	expect(seen).toHaveLength(1);
	expect(seen[0]).toMatchObject({ mode: "goal", action: "enter", objective: "land the native goal transport", tokenBudget: 512 });

	const resumeSeen: SetReq[] = [];
	const resumeHost = fakeHost(() => ({ ok: true, changed: true }), resumeSeen);
	const resume = await mod.armSeatGoal(resumeHost, { objective: "same goal", resume: true });
	expect(resume).toMatchObject({ delivered: true, code: "changed" });
	expect(resumeSeen[0]).toMatchObject({ mode: "goal", action: "resume" });

	// The transport never types into a pane, a draft area, or a message bus:
	// its only host call is sessionModes.set.
	const source = readFileSync(join(import.meta.dir, "../../extensions/kit-session-modes.ts"), "utf8");
	const lower = source.toLowerCase();
	for (const token of ["sendusermessage", "paste", "seteditortext", "sendmessage"]) {
		expect(lower.includes(token)).toBe(false);
	}
	expect(typeof host.sessionModes!.set).toBe("function");
});

test("draft and refusal: a held draft is untouched and a refused transition keeps its typed code", async () => {
	// A seat whose draft area holds uncommitted text: the draft object is
	// handed beside the host and must read back identical after arming.
	const draft = { text: "half-written plan review note" };
	const seen: SetReq[] = [];
	const host: Host & { draftArea: { read: () => string } } = {
		sessionModes: {
			set: (req: SetReq) => {
				seen.push(req);
				return { ok: true, state: { mode: "goal" } };
			},
		},
		draftArea: { read: () => draft.text },
	};
	const armed = await mod.armSeatGoal(host, { objective: "arm without touching the draft" });
	expect(armed).toMatchObject({ delivered: true, code: "ok" });
	expect(seen).toHaveLength(1);
	expect(host.draftArea.read()).toBe("half-written plan review note");

	// A refused transition (busy, disabled) is recorded as its typed code,
	// never as delivered — for both thrown rejections and ok:false replies.
	const busySeen: SetReq[] = [];
	const busy = await mod.armSeatGoal(fakeHost(() => Promise.reject(Object.assign(new Error("session busy"), { code: "busy" })), busySeen), {
		objective: "arm while busy",
	});
	expect(busy).toMatchObject({ delivered: false, code: "busy" });

	const disabled = await mod.armSeatGoal(fakeHost(() => ({ ok: false, code: "disabled" }), []), {
		objective: "arm while disabled",
	});
	expect(disabled).toMatchObject({ delivered: false, code: "disabled" });

	// No live session is the labelled disabled path (respawn), not a delivery.
	const bare = await mod.armSeatGoal({}, { objective: "arm with no session" });
	expect(bare).toMatchObject({ delivered: false, code: "disabled" });

	// An empty objective is rejected before any host call.
	const calls: SetReq[] = [];
	const empty = await mod.armSeatGoal(fakeHost(() => ({ ok: true }), calls), { objective: "   " });
	expect(empty).toMatchObject({ delivered: false, code: "invalid_request" });
	expect(calls).toHaveLength(0);
});
