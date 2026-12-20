/**
 * Bounded live SELFDRIVE1 proof: needs an explicitly authorized disposable seat
 * (OMP_KIT_SELFDRIVE_LIVE_AUTHORIZED=1), its pane alias and its already-owned
 * repository. It never creates or resets a repo, starts or kills a seat, or writes
 * a composer. It reads the fresh seat record, runs omp-kit next in that seat's
 * repo and dispatches through that seat's kit-seat request/receipt channel.
 * Missing prerequisites are SKIP; an unpassable live readback is LIVEREADBACK,
 * never a fabricated build PASS.
 */
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { next } from "../../src/next.ts";
import { findSeatRecordForPane, seatChannelStateDir } from "../../src/seat-channel.ts";
import { dispatchSelfdrive, seatChannelTransport } from "../../src/selfdrive.ts";

export type LiveProbeResult = { ok: boolean; skipped: boolean; message: string };

function skip(message: string): LiveProbeResult { return { ok: true, skipped: true, message }; }

/** Run one bounded live proof; returns ok=false only for a real failed assertion. */
export async function runLiveSelfdriveProbe(env: Record<string, string | undefined> = process.env): Promise<LiveProbeResult> {
	const seat = env.OMP_KIT_SELFDRIVE_LIVE_SEAT?.trim() ?? "";
	const pane = env.OMP_KIT_SELFDRIVE_LIVE_PANE?.trim() ?? "";
	const authorized = env.OMP_KIT_SELFDRIVE_LIVE_AUTHORIZED === "1";
	if (!authorized || seat === "" || pane === "") {
		return skip("SKIP SELFDRIVE1 live: no explicitly authorized disposable seat; set OMP_KIT_SELFDRIVE_LIVE_AUTHORIZED=1 OMP_KIT_SELFDRIVE_LIVE_SEAT=<seat> OMP_KIT_SELFDRIVE_LIVE_PANE=<pane>");
	}
	const timeoutS = Number(env.OMP_KIT_SELFDRIVE_LIVE_TIMEOUT_S ?? "30");
	if (!Number.isFinite(timeoutS) || timeoutS <= 0) return { ok: false, skipped: false, message: "FAIL SELFDRIVE1 live: OMP_KIT_SELFDRIVE_LIVE_TIMEOUT_S must be a positive number" };
	const stateDir = seatChannelStateDir(env);
	const before = findSeatRecordForPane(stateDir, pane, { now: Date.now });
	if (before.status !== "FRESH") {
		return skip(`SKIP SELFDRIVE1 live: no fresh seat record for pane ${pane} (${before.reason}); the authorized disposable seat must be running and publishing its record`);
	}
	if (before.record.tui !== true || typeof before.record.editor_text !== "string") {
		return skip(`SKIP SELFDRIVE1 live: seat record for pane ${pane} is not a fresh TUI composer; use the disposable TUI seat`);
	}
	const repo = resolve(before.record.repo);
	if (!existsSync(repo)) return { ok: false, skipped: false, message: `FAIL SELFDRIVE1 live: the authorized seat's bound repository is not readable (${repo})` };
	const configuredRepo = env.OMP_KIT_SELFDRIVE_LIVE_REPO?.trim();
	if (configuredRepo !== undefined && configuredRepo !== "" && resolve(configuredRepo) !== repo) {
		return skip(`SKIP SELFDRIVE1 live: OMP_KIT_SELFDRIVE_LIVE_REPO (${resolve(configuredRepo)}) is not the authorized seat's bound repo (${repo}); bind the disposable seat to its existing owned repo`);
	}
	const beforeHash = before.record.editor_sha256;
	const tmp = ownedTmp("selfdrive-live");
	try {
		const nextResult = await next({ role: "worker", repo, agent: seat, resultDir: join(tmp.path, "next") });
		if (nextResult.code !== 0 || !nextResult.data.next_action) {
			return { ok: false, skipped: false, message: `FAIL SELFDRIVE1 live: omp-kit next produced no action (code ${String(nextResult.code)})` };
		}
		const transport = seatChannelTransport({ repo, pane, env, timeoutS });
		const liveComposer = await transport.composerState();
		if (liveComposer === "unknown") {
			return skip(`SKIP SELFDRIVE1 live: the authorized seat's composer readback is UNKNOWN; no prompt or composer write attempted`);
		}
		if (liveComposer === "draft-present") {
			let sends = 0;
			const draft = await dispatchSelfdrive({ repo, seat, resultDir: join(tmp.path, "draft"), nextResult,
				composerState: transport.composerState,
				deliver: async () => { sends += 1; return { status: "OK", proof_kind: "send-delivered" }; }, now: Date.now });
			const unchanged = findSeatRecordForPane(stateDir, pane, { now: Date.now, cwd: repo });
			if (draft.outcome !== "DRAFT_PRESENT" || draft.delivered || sends !== 0 || unchanged.status !== "FRESH" || unchanged.record.editor_sha256 !== beforeHash) {
				return { ok: false, skipped: false, message: `FAIL SELFDRIVE1 live: draft-bearing composer was not preserved (outcome ${draft.outcome}, sends ${String(sends)})` };
			}
			return skip("SKIP SELFDRIVE1 live: real draft-bearing composer preserved untouched (DRAFT_PRESENT, hash unchanged); clear the disposable seat's composer to prove a fresh prompt submitted");
		}
		const resultDir = join(tmp.path, "result");
		const first = await dispatchSelfdrive({ repo, seat, resultDir, nextResult, composerState: transport.composerState, deliver: transport.deliver, now: Date.now });
		if (!first.delivered || first.outcome !== "DELIVERED" || first.proof_kind === null || first.proof_kind === "unproven") {
			return { ok: false, skipped: false, message: `FAIL SELFDRIVE1 live: fresh prompt was not proven delivered (outcome ${first.outcome}, delivered ${String(first.delivered)}, proof_kind ${String(first.proof_kind)})` };
		}
		const second = await dispatchSelfdrive({ repo, seat, resultDir, nextResult, composerState: transport.composerState, deliver: transport.deliver, now: Date.now });
		if (second.delivered || second.outcome !== "STALE_SUPPRESSED") {
			return { ok: false, skipped: false, message: `FAIL SELFDRIVE1 live: duplicate digest was not suppressed (outcome ${second.outcome}, delivered ${String(second.delivered)})` };
		}
		const unproven = await dispatchSelfdrive({ repo, seat, resultDir: join(tmp.path, "unproven"), nextResult,
			composerState: transport.composerState, deliver: async () => ({ status: "OK" }), now: Date.now });
		if (unproven.delivered || unproven.outcome !== "DELIVERY_UNPROVEN") {
			return { ok: false, skipped: false, message: `FAIL SELFDRIVE1 live: status OK was recorded delivered (outcome ${unproven.outcome}, delivered ${String(unproven.delivered)})` };
		}
		const after = findSeatRecordForPane(stateDir, pane, { now: Date.now, cwd: repo });
		if (after.status === "FRESH" && after.record.editor_sha256 !== beforeHash) {
			return { ok: false, skipped: false, message: "FAIL SELFDRIVE1 live: the disposable seat's composer hash changed" };
		}
		return skip("LIVEREADBACK SELFDRIVE1 live: fresh prompt proven delivered, duplicate digest suppressed, status OK not delivered, empty live composer hash unchanged; draft-bearing composer readback remains a LIVEREADBACK child (no live PASS)");
	} finally { tmp.cleanup(); }
}

if (import.meta.main) {
	const result = await runLiveSelfdriveProbe();
	console.log(result.message);
	process.exit(result.ok ? 0 : 1);
}
