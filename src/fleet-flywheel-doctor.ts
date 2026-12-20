// doctor --scope fleet: Agent Flywheel Kernel invariant 6 (no ringleader), the
// "Communication purgatory" anti-pattern and stuck pending input, measured from
// the live fleet. Read-only except flushPending with apply, which sends keys.
import { Database } from "bun:sqlite";
import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import type { Finding } from "./diagnostics.ts";
import { verifyEvidenceReference } from "./evidence-reference.ts";
import { admitActuator, type AdmissionInput } from "./actuator-admission.ts";
import { paneIsBusy } from "./fleet-watch.ts";
import { tmuxSocketArgs } from "./tmux-socket.ts";
export { tmuxSocketArgs } from "./tmux-socket.ts";
import { gateFleetWake, loadFleetLiveset, tmuxLivesetTarget } from "./fleet-liveset.ts";
import type { FleetLiveset, LivesetRefusal } from "./fleet-liveset.ts";

export const DIRECTOR_IDLE_LIMIT_MS = 20 * 60_000;
export const PURGATORY_WINDOW_MS = 2 * 60 * 60_000;
export const PURGATORY_MIN_SENDS = 6;
export const PURGATORY_RATIO = 3;
const ATTRIBUTION_DEPTH = 500;

export type FleetProcess = { pid: number; ppid: number; args: string };
export type MailSends = { repo: string; seat: string; count: number };
export interface FleetIo {
	nowMs(): number;
	/** Runs tmux against the resolved fleet socket; null when tmux fails. */
	tmux(args: readonly string[]): string | null;
	processes(): FleetProcess[];
	/** Open omp session transcript paths per pid (lsof). */
	openSessionFiles(pids: readonly number[]): Map<number, string[]>;
	mtimeMs(path: string): number | null;
	sleep(ms: number): void;
	/** Agent Mail messages sent at or after sinceUs, grouped by project and sender; a string is the unavailability reason. */
	mailSends(sinceUs: number): MailSends[] | string;
	readFile(path: string): string | null;
	git(repo: string, args: readonly string[]): string | null;
	liveset?: () => FleetLiveset;
}

/** Session transcripts live under ~/.omp/agent/sessions or ~/.omp/profiles/<name>/agent/sessions. */
const SESSION_FILE = /\/\.omp\/(?:profiles\/[^/]+\/)?agent\/sessions\/.+\.jsonl$/;
const OMP_ARGV = /(?:^|[\s/])omp(?:\s|$)/;

type Pane = { session: string; window: number; pane: number; pid: number; id: string };
const PANE_FORMAT = "#{session_name}\t#{window_index}\t#{pane_index}\t#{pane_pid}\t#{pane_id}";

function parsePanes(text: string): Pane[] {
	const panes: Pane[] = [];
	for (const line of text.split("\n")) {
		const [session, window, pane, pid, id] = line.split("\t");
		if (!session || window === undefined || pane === undefined || pid === undefined || !id) continue;
		const parsed = { session, window: Number(window), pane: Number(pane), pid: Number(pid), id };
		if ([parsed.window, parsed.pane, parsed.pid].every(Number.isSafeInteger)) panes.push(parsed);
	}
	return panes;
}

function ompDescendants(root: number, children: Map<number, FleetProcess[]>): number[] {
	const found: number[] = [];
	const queue = [root];
	for (let index = 0; index < queue.length; index++) {
		for (const child of children.get(queue[index]!) ?? []) {
			if (OMP_ARGV.test(child.args)) found.push(child.pid);
			queue.push(child.pid);
		}
	}
	return found;
}

type FleetPane = Pane & { target: string; omp: boolean; idle_ms: number | null; session_files: number };
const NO_TMUX = "No live tmux server answered list-panes; fleet panes were not inspected";
const NO_TMUX_ACTION = "Run on the fleet host; set TMUX_TMPDIR when the fleet uses a private socket directory.";

/**
 * Every tmux pane with whether an omp process runs under it and how long that
 * process has been idle: now minus the newest mtime of the omp session
 * transcripts it holds open (lsof). Null idle means no transcript was found.
 */
function observeFleet(io: FleetIo): FleetPane[] | null {
	const listed = io.tmux(["list-panes", "-a", "-F", PANE_FORMAT]);
	if (listed === null) return null;
	const now = io.nowMs();
	const children = new Map<number, FleetProcess[]>();
	for (const proc of io.processes()) children.set(proc.ppid, [...(children.get(proc.ppid) ?? []), proc]);
	const panes = parsePanes(listed).map((pane) => ({ pane, omp: ompDescendants(pane.pid, children) }));
	const files = io.openSessionFiles(panes.flatMap((entry) => entry.omp));
	return panes.map(({ pane, omp }) => {
		const paths = omp.flatMap((pid) => files.get(pid) ?? []);
		const mtimes = paths.map((path) => io.mtimeMs(path)).filter((value): value is number => value !== null);
		return { ...pane, target: `${pane.session}:${pane.window}.${pane.pane}`, omp: omp.length > 0,
			idle_ms: mtimes.length ? Math.max(0, now - Math.max(...mtimes)) : null, session_files: paths.length };
	});
}

/** Kernel invariant 6: the director (pane x.1 of the first window) is busy while every worker has been idle >= 20 min. */
export function inspectDirectorDoingWork(io: FleetIo): Finding[] {
	const panes = observeFleet(io);
	if (panes === null) return [{ component: "DIRECTOR_DOING_WORK", status: "UNVERIFIED", reason: NO_TMUX, recommended_action: NO_TMUX_ACTION }];
	const sessions = new Map<string, FleetPane[]>();
	for (const pane of panes) sessions.set(pane.session, [...(sessions.get(pane.session) ?? []), pane]);
	const rows: Finding[] = [];
	const checked: string[] = [];
	for (const [session, members] of sessions) {
		const firstWindow = Math.min(...members.map((pane) => pane.window));
		const director = members.find((pane) => pane.window === firstWindow && pane.pane === 1);
		if (!director?.omp) continue;
		const workers = members.filter((pane) => pane !== director && pane.omp);
		if (!workers.length) continue;
		checked.push(session);
		const state = (pane: FleetPane) => ({ target: pane.target, omp: true, busy: paneIsBusy(io.tmux(["capture-pane", "-p", "-t", pane.target]) ?? ""),
			idle_ms: pane.idle_ms, session_files: pane.session_files });
		const directorState = state(director);
		if (!directorState.busy) continue;
		const workerStates = workers.map(state);
		if (!workerStates.every((worker) => !worker.busy && worker.idle_ms !== null && worker.idle_ms >= DIRECTOR_IDLE_LIMIT_MS)) continue;
		const minIdle = Math.min(...workerStates.map((worker) => worker.idle_ms!));
		rows.push({ component: "DIRECTOR_DOING_WORK", status: "DEGRADED",
			reason: `WARN ${session}: director ${directorState.target} is busy while all ${workerStates.length} worker pane(s) have been idle >= ${Math.floor(minIdle / 60_000)} min`,
			recommended_action: "Kernel invariant 6: the director coordinates through artifacts; dispatch the work to an idle worker instead of doing it in the director pane.",
			evidence: { level: "WARN", session, director: directorState, workers: workerStates, idle_limit_ms: DIRECTOR_IDLE_LIMIT_MS, idle_source: "max mtime of omp session transcripts held open (lsof) by the pane's omp process" } });
	}
	if (!rows.length) rows.push({ component: "DIRECTOR_DOING_WORK", status: "OK",
		reason: `No session has a busy director with every worker idle >= ${DIRECTOR_IDLE_LIMIT_MS / 60_000} min (${checked.length} session(s) with a director and workers checked)`,
		recommended_action: "No action required.", evidence: { sessions_checked: checked } });
	return rows;
}

export const PENDING_IDLE_MS = 60_000;
export const STALE_STEER_MS = 5 * 60_000;
export const FLUSH_VERIFY_MS = 15_000;
/** A spinner glyph is not proof of work: a turn whose transcript is this stale is rechecked for a changing screen. */
export const FROZEN_TURN_IDLE_MS = 10 * 60_000;
export const FROZEN_RECHECK_MS = 60_000;
/** The native seat write carries this marker (src/tern-native.ts) to prove delivery. */
const KIT_SEND_MARKER = /\[kit-send-[0-9a-f]{12}\]/g;
/** QueuedMessagesBand (pi-tui prompt/queued-messages.ts): heading `Label · N` (ASCII theme `Label - N`), rows `N. text`, hint `└ ⌥↑ to edit`. */
const BAND_HEADING = /^\s*(Steering|After yield)(?: · | - )(\d+)$/;
const BAND_ROW = /^\s+\d+\. (.*)$/;
const BAND_HINT = /^\s*(?:└|`-) \S+ to edit$/;
/** Composer gutters: `❯ text` (borderless, rule, claude) or a box whose last row is merged into `╰─ text ─╯`. */
const PROMPT_LINE = /^❯(?: (.*))?$/;
const PROMPT_CONTINUATION = /^ {2}(\S.*)$/;
const BOX_BOTTOM = /^╰─(.*)─╯$/;
const BOX_ROW = /^│(.*)│$/;
/** Status-line spinner followed by the turn's elapsed time, e.g. `⠼ 15s`, `⠏ 23m`, `⠋ 1h5m`. */
const SPINNER_ELAPSED = /[\u2800-\u28ff] (?:(\d+)d)?(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?(?=[\s·>]|$)/;
const BOTTOM_WINDOW = 15;

export type QueuedBand = { start: number; groups: { label: string; count: number }[]; messages: string[] };

/** A nonempty queued-messages band with complete, consistently numbered groups, or null. */
export function parseQueuedBand(lines: readonly string[]): QueuedBand | null {
	for (let hint = lines.length - 1; hint >= Math.max(0, lines.length - BOTTOM_WINDOW); hint--) {
		if (!BAND_HINT.test(lines[hint]!)) continue;
		const groups: QueuedBand["groups"] = [];
		const messages: string[] = [];
		let start = hint;
		let groupRows = 0;
		let nextRowNumber = 0;
		for (let index = hint - 1; index >= 0; index--) {
			const heading = BAND_HEADING.exec(lines[index]!);
			const row = heading ? null : BAND_ROW.exec(lines[index]!);
			if (!heading && !row) break;
			if (heading) {
				const count = Number(heading[2]);
				if (!Number.isSafeInteger(count) || count <= 0 || count !== groupRows || nextRowNumber !== 1
					|| groups.some((group) => group.label === heading[1])) return null;
				groups.unshift({ label: heading[1]!, count });
				groupRows = 0;
				nextRowNumber = 0;
			} else {
				const number = Number.parseInt(lines[index]!.trimStart(), 10);
				if (!row![1]!.trim() || !Number.isSafeInteger(number) || number < 1
					|| (groupRows > 0 && number !== nextRowNumber - 1)) return null;
				messages.unshift(row![1]!);
				groupRows++;
				nextRowNumber = number;
			}
			start = index;
		}
		return groups.length && groupRows === 0 ? { start, groups, messages } : null;
	}
	return null;
}

/** Composer text ("" when empty) for the `❯` and box composers; null when no composer is recognized. */
export function parseComposer(lines: readonly string[]): string | null {
	for (let index = lines.length - 1; index >= Math.max(0, lines.length - BOTTOM_WINDOW); index--) {
		const prompt = PROMPT_LINE.exec(lines[index]!);
		if (!prompt) continue;
		const text = [prompt[1] ?? ""];
		for (let next = index + 1; next < lines.length; next++) {
			const continuation = PROMPT_CONTINUATION.exec(lines[next]!);
			if (!continuation) break;
			text.push(continuation[1]!);
		}
		return text.join("\n").trim();
	}
	const filled = lines.filter((line) => line.trim() !== "");
	const bottom = BOX_BOTTOM.exec(filled.at(-1) ?? "");
	if (!bottom || /^─*$/.test(bottom[1]!)) return null;
	const rows = [bottom[1]!];
	for (let index = filled.length - 2; index >= 0; index--) {
		const row = BOX_ROW.exec(filled[index]!);
		if (row) { rows.unshift(row[1]!); continue; }
		if (!filled[index]!.startsWith("╭")) return null;
		return rows.map((row) => row.trim()).filter(Boolean).join("\n");
	}
	return null;
}

/** Turn elapsed time from the status-line spinner in the bottom rows; null when no spinner is shown (idle). */
export function busyElapsedMs(lines: readonly string[], from = lines.length - 6): number | null {
	for (const line of lines.slice(Math.max(0, Math.min(from, lines.length - 6)))) {
		if (!paneIsBusy(line)) continue;
		const match = SPINNER_ELAPSED.exec(line);
		if (!match) return 0;
		const [, days = "0", hours = "0", minutes = "0", seconds = "0"] = match;
		return ((Number(days) * 24 + Number(hours)) * 60 + Number(minutes)) * 60_000 + Number(seconds) * 1000;
	}
	return null;
}

/** Only FLUSH is ever sent; SUBMIT and CLEAR name the remedy for a kit-send composer but stay report-only. */
export type PendingAction = "FLUSH" | "SUBMIT" | "CLEAR" | "ALERT";
export type PendingPane = {
	target: string; pane_id: string; shape: "QUEUED_BAND" | "COMPOSER_TEXT"; action: PendingAction;
	idle_ms: number; preview: string; band: QueuedBand["groups"] | null; composer: string | null;
};
export type StaleSteer = { target: string; pane_id: string; busy_ms: number; band: QueuedBand["groups"]; preview: string };
export type FrozenTurn = { target: string; pane_id: string; shown_ms: number; idle_ms: number; band: QueuedBand["groups"] | null; preview: string };
type PaneView = { lines: string[]; band: QueuedBand | null; composer: string | null; busyMs: number | null };

function viewPane(io: FleetIo, paneId: string): PaneView | null {
	const text = io.tmux(["capture-pane", "-p", "-t", paneId]);
	if (text === null) return null;
	const lines = text.split("\n").map((line) => line.trimEnd());
	while (lines.length && lines.at(-1) === "") lines.pop();
	const band = parseQueuedBand(lines);
	return { lines, band, composer: parseComposer(lines), busyMs: busyElapsedMs(lines, band?.start) };
}

/** Only a single complete queued message over an empty composer has an unambiguous dequeue payload. */
function pendingAction(view: PaneView): PendingAction | null {
	if (view.band) {
		const message = view.band.messages[0]!.trim();
		return view.composer === "" && view.band.groups.length === 1 && view.band.messages.length === 1
			&& !message.endsWith("…") && !message.endsWith("...") ? "FLUSH" : "ALERT";
	}
	if (!view.composer) return null;
	if (!view.composer.match(KIT_SEND_MARKER)) return "ALERT";
	return view.composer.replace(KIT_SEND_MARKER, "").trim() ? "SUBMIT" : "CLEAR";
}

export type PendingScan = { pending: PendingPane[]; stale: StaleSteer[]; frozen: FrozenTurn[]; checked: number; unmeasured: string[] };

/**
 * STUCK_PENDING: an omp pane with no spinner, idle >= 60 s by its session
 * transcript, showing a queued band or composer text. STALE_STEER: a band
 * shown while a live turn has been running >= 5 min. FROZEN_TURN: a spinner
 * glyph over a transcript untouched for 10 min and a screen identical across
 * two captures 60 s apart (the spinner and timer stopped drawing).
 */
export function scanPending(io: FleetIo): PendingScan | null {
	const panes = observeFleet(io);
	if (panes === null) return null;
	const scan: PendingScan = { pending: [], stale: [], frozen: [], checked: 0, unmeasured: [] };
	const suspects: { pane: FleetPane; view: PaneView; preview: string }[] = [];
	const staleCheck = (pane: FleetPane, view: PaneView, preview: string) => {
		if (view.band && view.busyMs !== null && view.busyMs >= STALE_STEER_MS) scan.stale.push({ target: pane.target, pane_id: pane.id, busy_ms: view.busyMs, band: view.band.groups, preview });
	};
	for (const pane of panes) {
		if (!pane.omp) continue;
		const view = viewPane(io, pane.id);
		if (!view) continue;
		scan.checked++;
		const preview = (view.band?.messages[0] ?? view.composer ?? "").slice(0, 80);
		if (view.busyMs !== null) {
			if (pane.idle_ms !== null && pane.idle_ms >= FROZEN_TURN_IDLE_MS) suspects.push({ pane, view, preview });
			else staleCheck(pane, view, preview);
			continue;
		}
		const action = pendingAction(view);
		if (!action) continue;
		if (pane.idle_ms === null) { scan.unmeasured.push(pane.target); continue; }
		if (pane.idle_ms < PENDING_IDLE_MS) continue;
		scan.pending.push({ target: pane.target, pane_id: pane.id, shape: view.band ? "QUEUED_BAND" : "COMPOSER_TEXT", action,
			idle_ms: pane.idle_ms, preview, band: view.band?.groups ?? null, composer: view.composer });
	}
	if (suspects.length) io.sleep(FROZEN_RECHECK_MS);
	for (const { pane, view, preview } of suspects) {
		const again = viewPane(io, pane.id);
		if (again && again.lines.join("\n") === view.lines.join("\n")) scan.frozen.push({ target: pane.target, pane_id: pane.id, shown_ms: view.busyMs!, idle_ms: pane.idle_ms!, band: view.band?.groups ?? null, preview });
		else if (again) staleCheck(pane, again, preview);
	}
	return scan;
}

export function inspectStuckPending(io: FleetIo): Finding[] {
	const scan = scanPending(io);
	if (scan === null) return [{ component: "STUCK_PENDING", status: "UNVERIFIED", reason: NO_TMUX, recommended_action: NO_TMUX_ACTION }];
	const rows: Finding[] = scan.pending.map((pane) => ({ component: "STUCK_PENDING", status: "DEGRADED",
		reason: `WARN ${pane.target} (${pane.pane_id}): ${pane.shape === "QUEUED_BAND" ? `queued ${pane.band!.map((group) => `${group.label} · ${group.count}`).join(", ")}` : "composer text"} idle ${Math.floor(pane.idle_ms / 1000)} s: "${pane.preview}"`,
		recommended_action: pane.action === "FLUSH" ? "omp-kit fleet flush-pending --apply --yes sends Alt+Up, verifies the restored draft, then Enter." : pane.action === "ALERT" ? "The queue payload or composer is ambiguous; inspect the pane, nothing will be sent." : `Report only: the composer holds a kit-send marker; ${pane.action === "SUBMIT" ? "submit" : "clear"} it by hand.`,
		evidence: { level: "WARN", target: pane.target, pane_id: pane.pane_id, shape: pane.shape, action: pane.action, idle_ms: pane.idle_ms, preview: pane.preview } }));
	rows.push(...scan.stale.map((pane): Finding => ({ component: "STALE_STEER", status: "DEGRADED",
		reason: `WARN ${pane.target} (${pane.pane_id}): queued ${pane.band.map((group) => `${group.label} · ${group.count}`).join(", ")} while the turn has run ${Math.floor(pane.busy_ms / 60_000)} min: "${pane.preview}"`,
		recommended_action: "Steering is not reaching the running turn; report only, no keys are sent into a running turn.",
		evidence: { level: "WARN", target: pane.target, pane_id: pane.pane_id, busy_ms: pane.busy_ms, preview: pane.preview } })));
	rows.push(...scan.frozen.map((pane): Finding => ({ component: "FROZEN_TURN", status: "DEGRADED",
		reason: `WARN ${pane.target} (${pane.pane_id}): spinner shows ${Math.floor(pane.shown_ms / 60_000)} min but the screen did not change in ${FROZEN_RECHECK_MS / 1000} s and the session transcript is ${Math.floor(pane.idle_ms / 60_000)} min old${pane.band ? `; queued ${pane.band.map((group) => `${group.label} · ${group.count}`).join(", ")}: "${pane.preview}"` : ""}`,
		recommended_action: "The turn is frozen, not working; report only, no keys are sent to a busy or frozen pane. Inspect the omp process.",
		evidence: { level: "WARN", target: pane.target, pane_id: pane.pane_id, shown_ms: pane.shown_ms, idle_ms: pane.idle_ms, recheck_ms: FROZEN_RECHECK_MS, preview: pane.preview } })));
	if (!scan.pending.length) rows.push({ component: "STUCK_PENDING", status: "OK",
		reason: `No idle omp pane holds a queued band or composer text (${scan.checked} omp pane(s) checked)`,
		recommended_action: "No action required.", evidence: { panes_checked: scan.checked, idle_unmeasured: scan.unmeasured } });
	if (!scan.stale.length) rows.push({ component: "STALE_STEER", status: "OK",
		reason: `No running turn has shown a queued band for >= ${STALE_STEER_MS / 60_000} min (${scan.checked} omp pane(s) checked)`,
		recommended_action: "No action required." });
	if (!scan.frozen.length) rows.push({ component: "FROZEN_TURN", status: "OK",
		reason: `No spinner sat on an unchanged screen over a transcript idle >= ${FROZEN_TURN_IDLE_MS / 60_000} min (${scan.checked} omp pane(s) checked)`,
		recommended_action: "No action required." });
	return rows;
}

export type FlushResult = PendingPane & { result: "PLANNED" | "STARTED" | "STILL_STUCK" | "ALERTED" | "REPORTED" | "SKIPPED_CHANGED" | "ADMISSION_REFUSED"; keys_sent: string[]; liveset_code?: LivesetRefusal["code"] };
export type FlushReport = { overall: "OK" | "CHANGED" | "FINDINGS" | "UNAVAILABLE"; applied: boolean; panes: FlushResult[]; stale_steer: StaleSteer[]; frozen_turn: FrozenTurn[]; liveset_code?: LivesetRefusal["code"] };

/**
 * Plan (default) or apply. Alt+Up is limited to one complete queued message over
 * an idle empty composer. Enter requires a fresh idle capture with that exact
 * nonempty draft and no remaining band. Captures and key sends are not atomic.
 */
export function flushPending(io: FleetIo, apply: boolean, admission?: AdmissionInput): FlushReport {
	const policy = apply ? io.liveset?.() : undefined;
	if (policy) {
		const held = gateFleetWake(policy, { project: null }, { action: "fleet-flush", flush: true, provisional: true });
		if (held) return { overall: "FINDINGS", applied: false, panes: [], stale_steer: [], frozen_turn: [], liveset_code: held.code };
	}
	const scan = scanPending(io);
	if (scan === null) return { overall: "UNAVAILABLE", applied: apply, panes: [], stale_steer: [], frozen_turn: [] };
	const panes: FlushResult[] = scan.pending.map((pane) => {
		if (!apply) return { ...pane, result: "PLANNED", keys_sent: [] };
		if (pane.action !== "FLUSH") return { ...pane, result: pane.action === "ALERT" ? "ALERTED" : "REPORTED", keys_sent: [] };
		if (admission !== undefined && admitActuator({ ...admission, packet: { ...admission.packet, action: "flush" } }).verdict === "REFUSE") {
			return { ...pane, result: "ADMISSION_REFUSED", keys_sent: [] };
		}
		const now = viewPane(io, pane.pane_id);
		if (!now || now.busyMs !== null || pendingAction(now) !== "FLUSH") return { ...pane, result: "SKIPPED_CHANGED", keys_sent: [] };
		const sent: string[] = [];
		const checkWake = () => {
			const current = io.liveset?.();
			return current ? gateFleetWake(current, tmuxLivesetTarget(io.tmux, pane.pane_id), { action: "fleet-flush", flush: true }) : null;
		};
		const held = checkWake();
		if (held) return { ...pane, result: "ADMISSION_REFUSED", keys_sent: sent, liveset_code: held.code };
		if (io.tmux(["send-keys", "-t", pane.pane_id, "M-Up"]) === null) return { ...pane, result: "STILL_STUCK", keys_sent: sent };
		sent.push("M-Up");
		io.sleep(400);
		const dequeued = viewPane(io, pane.pane_id);
		if (!dequeued || dequeued.busyMs !== null || dequeued.band !== null
			|| dequeued.lines.some((line) => BAND_HINT.test(line))
			|| !dequeued.composer || dequeued.composer !== now.band!.messages[0]!.trim()) {
			return { ...pane, result: "SKIPPED_CHANGED", keys_sent: sent };
		}
		const heldAfterDequeue = checkWake();
		if (heldAfterDequeue) return { ...pane, result: "ADMISSION_REFUSED", keys_sent: sent, liveset_code: heldAfterDequeue.code };
		if (io.tmux(["send-keys", "-t", pane.pane_id, "Enter"]) === null) return { ...pane, result: "STILL_STUCK", keys_sent: sent };
		sent.push("Enter");
		for (let waited = 1000; waited <= FLUSH_VERIFY_MS; waited += 1000) {
			io.sleep(1000);
			if (viewPane(io, pane.pane_id)?.busyMs != null) return { ...pane, result: "STARTED", keys_sent: sent };
		}
		return { ...pane, result: "STILL_STUCK", keys_sent: sent };
	});
	const bad = panes.some((pane) => pane.result !== "STARTED") || scan.stale.length > 0 || scan.frozen.length > 0;
	const changed = panes.some((pane) => pane.keys_sent.length > 0);
	return { overall: bad ? "FINDINGS" : changed ? "CHANGED" : "OK", applied: apply, panes, stale_steer: scan.stale, frozen_turn: scan.frozen };
}

/** Append one JSON line per run that found something; the service's evidence trail. */
export function logFlushReport(path: string, report: FlushReport, nowMs: number): void {
	if (!report.panes.length && !report.stale_steer.length && !report.frozen_turn.length) return;
	mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
	appendFileSync(path, `${JSON.stringify({ at: new Date(nowMs).toISOString(), ...report })}\n`, { mode: 0o600 });
}

type Issue = { id?: unknown; status?: unknown; assignee?: unknown; closed_at?: unknown; comments?: unknown };

function readIssues(io: FleetIo, repo: string): Issue[] | null {
	const text = io.readFile(join(repo, ".beads", "issues.jsonl"));
	if (text === null) return null;
	const issues: Issue[] = [];
	for (const line of text.split("\n")) {
		if (!line.trim()) continue;
		try { issues.push(JSON.parse(line) as Issue); } catch {}
	}
	return issues;
}

type Commit = { author: string; trailerValues: string[]; epochS: number };

function readCommits(io: FleetIo, repo: string): Commit[] | null {
	const text = io.git(repo, ["log", "-n", String(ATTRIBUTION_DEPTH), "--format=%ct%x1f%an%x1f%(trailers:only,unfold,separator=%x1e)%x1d"]);
	if (text === null) return null;
	return text.split("\x1d").map((record) => record.replace(/^\n/, "")).filter(Boolean).map((record) => {
		const [epoch = "0", author = "", trailers = ""] = record.split("\x1f");
		return { epochS: Number(epoch), author: author.trim(), trailerValues: trailers.split("\x1e").map((line) => line.slice(line.indexOf(":") + 1).trim()).filter(Boolean) };
	});
}

const NAME_TOKEN = /[A-Za-z0-9_-]+/g;
function attributes(commit: Commit, seat: string): boolean {
	const wanted = seat.toLowerCase();
	if (commit.author.toLowerCase() === wanted) return true;
	return commit.trailerValues.some((value) => (value.match(NAME_TOKEN) ?? []).some((token) => token.toLowerCase() === wanted));
}

/** Anti-pattern "Communication purgatory": a seat holding an in_progress bead sends more mail than it lands. */
export function inspectCommunicationPurgatory(io: FleetIo): Finding[] {
	const now = io.nowMs();
	const since = now - PURGATORY_WINDOW_MS;
	const sends = io.mailSends(since * 1000);
	if (typeof sends === "string") return [{ component: "COMMUNICATION_PURGATORY", status: "UNVERIFIED", reason: `Agent Mail store unavailable: ${sends}`, recommended_action: "Point AGENT_MAIL_STORAGE_ROOT at the live Agent Mail root (it holds storage.sqlite3)." }];
	const rows: Finding[] = [];
	let evaluated = 0;
	for (const { repo, seat, count } of sends) {
		if (count < PURGATORY_MIN_SENDS) continue;
		const issues = readIssues(io, repo);
		if (!issues) continue;
		const claimed = issues.filter((issue) => issue.status === "in_progress" && issue.assignee === seat).map((issue) => String(issue.id));
		if (!claimed.length) continue;
		evaluated++;
		const closes = issues.filter((issue) => issue.assignee === seat && typeof issue.closed_at === "string" && Date.parse(issue.closed_at) >= since).length;
		const commits = readCommits(io, repo);
		const base = { seat, repo, sends_2h: count, claimed_beads: claimed, closes_2h: closes };
		if (!commits || !commits.some((commit) => attributes(commit, seat))) {
			rows.push({ component: "COMMUNICATION_PURGATORY", status: "UNVERIFIED",
				reason: `UNKNOWN ${seat} in ${repo}: ${count} sends in 2 h, but no commit in the last ${ATTRIBUTION_DEPTH} names this seat as author or trailer, so its commits cannot be counted`,
				recommended_action: "Add a seat trailer (e.g. Agent: <seat>) to agent commits so landed work can be attributed.",
				evidence: { level: "UNKNOWN", ...base, commits_2h: null, git_readable: commits !== null } });
			continue;
		}
		const landed = commits.filter((commit) => commit.epochS * 1000 >= since && attributes(commit, seat)).length;
		if (count > (landed + closes) * PURGATORY_RATIO) rows.push({ component: "COMMUNICATION_PURGATORY", status: "DEGRADED",
			reason: `WARN ${seat} in ${repo}: ${count} Agent Mail sends in 2 h against ${landed} commit(s) and ${closes} bead close(s) while holding ${claimed.join(", ")}`,
			recommended_action: "Communication purgatory: stop messaging and land the claimed bead (commit, close) or release it.",
			evidence: { level: "WARN", ...base, commits_2h: landed } });
	}
	if (!rows.length) rows.push({ component: "COMMUNICATION_PURGATORY", status: "OK",
		reason: `No seat holding an in_progress bead sent >= ${PURGATORY_MIN_SENDS} messages and more than ${PURGATORY_RATIO}x its commits plus closes in 2 h (${evaluated} claimed seat(s) evaluated)`,
		recommended_action: "No action required.", evidence: { seats_evaluated: evaluated, mail_senders_2h: sends.length } });
	return rows;
}

export const EVIDENCE_WINDOW_MS = 24 * 60 * 60_000;
export const EVIDENCE_MAX_REPOS = 20;
export const EVIDENCE_MAX_REFS_PER_REPO = 20;
const EVIDENCE_MAX_COMMENT_CHARS = 512 * 1024;
const DONE_COMMENT = /^\s*(?:DONE|CLOSE|CLOSED|CLOSING)\b/i;
const REPORTED_FAILURES = /\b([1-9]\d*)\s+(?:fail(?:s|ed|ures?)?)\b/i;

/** The balanced JSON object that follows `result_ref` in a comment: the producer's own `result_ref` object, verbatim. */
function extractResultRef(text: string): { found: boolean; value: unknown } {
	const marker = text.indexOf("result_ref");
	if (marker < 0) return { found: false, value: undefined };
	const start = text.indexOf("{", marker);
	if (start < 0) return { found: true, value: undefined };
	let depth = 0, inString = false, escaped = false;
	for (let i = start; i < text.length; i++) {
		const ch = text[i]!;
		if (inString) { if (escaped) escaped = false; else if (ch === "\\") escaped = true; else if (ch === "\"") inString = false; continue; }
		if (ch === "\"") inString = true;
		else if (ch === "{") depth++;
		else if (ch === "}" && --depth === 0) {
			try { return { found: true, value: JSON.parse(text.slice(start, i + 1)) }; } catch { return { found: true, value: undefined }; }
		}
	}
	return { found: true, value: undefined };
}

/**
 * Retained evidence: a DONE/close comment in a known repo's tracker that cites a native full-test `result_ref`
 * (`result_ref: {json}`) is checked by verifyEvidenceReference against the retained bytes and the git-tracked
 * tracker pointer. A DONE that reports failures but carries no citation is incomplete too. Repos are the ones
 * that sent Agent Mail in the last 24 h; work is capped per repo and reads only readFile and git.
 */
export function inspectRetainedEvidence(io: FleetIo): Finding[] {
	const sends = io.mailSends((io.nowMs() - EVIDENCE_WINDOW_MS) * 1000);
	if (typeof sends === "string") return [{ component: "RETAINED_EVIDENCE", status: "UNVERIFIED", reason: `Agent Mail store unavailable, so no repository's DONE/close citations were checked: ${sends}`, recommended_action: "Point AGENT_MAIL_STORAGE_ROOT at the live Agent Mail root (it holds storage.sqlite3)." }];
	const repos = [...new Set(sends.map((row) => row.repo))].slice(0, EVIDENCE_MAX_REPOS);
	const rows: Finding[] = [];
	let verified = 0, citedChecked = 0, unreadable = 0;
	for (const repo of repos) {
		const issues = readIssues(io, repo);
		if (!issues) { unreadable++; continue; }
		const candidates: { bead: string; text: string }[] = [];
		for (const issue of issues) {
			if (typeof issue.id !== "string" || !Array.isArray(issue.comments)) continue;
			for (const comment of issue.comments) {
				const text: unknown = comment !== null && typeof comment === "object" && "text" in comment ? comment.text : undefined;
				if (typeof text === "string" && text.length <= EVIDENCE_MAX_COMMENT_CHARS && DONE_COMMENT.test(text)) candidates.push({ bead: issue.id, text });
			}
		}
		for (const { bead, text } of candidates.slice(-EVIDENCE_MAX_REFS_PER_REPO)) {
			const ref = extractResultRef(text);
			if (!ref.found) {
				const failures = REPORTED_FAILURES.exec(text);
				if (failures) rows.push({ component: "RETAINED_EVIDENCE", status: "DEGRADED",
					reason: `INCOMPLETE_EVIDENCE ${bead} in ${repo}: DONE reports ${failures[0]} but cites no retained result_ref (no retained log, citation or pointer)`,
					recommended_action: `Attach the native full-test result_ref (retained stdout/stderr, git citation, Agent Mail id) to the ${bead} DONE comment, or retract the result claim.`,
					evidence: { bead, repo, code: "NO_RESULT_REF", reported: failures[0] } });
				continue;
			}
			citedChecked++;
			const result = verifyEvidenceReference(io, { bead, reference: ref.value, pointers: [{ repository: repo, commit: "HEAD" }] });
			if (result.evidence === "VERIFIED") { verified++; continue; }
			const bad = result.checks.filter((check) => check.status !== "PASS");
			rows.push({ component: "RETAINED_EVIDENCE", status: result.evidence === "FAIL" ? "FAIL" : "UNVERIFIED",
				reason: `INCOMPLETE_EVIDENCE ${bead} in ${repo}: result_ref ${result.evidence}: ${bad.map((check) => `${check.code}${check.stream ? `(${check.stream})` : ""} ${check.detail}`).join("; ")}`,
				recommended_action: `Retain the cited logs in git and fix the ${bead} result_ref citation and pointer (bead id, sha256 and Agent Mail id together) before treating the DONE as complete.`,
				evidence: { bead, repo, evidence: result.evidence, suite: result.suite, checks: bad.map((check) => ({ name: check.name, stream: check.stream, status: check.status, code: check.code })) } });
		}
	}
	const noTracker = repos.length > 0 && unreadable === repos.length;
	if (!rows.length) rows.push({ component: "RETAINED_EVIDENCE", status: noTracker ? "UNVERIFIED" : "OK",
		reason: noTracker
			? `No tracker export could be read in ${repos.length} repo(s); DONE/close citations were not checked`
			: `${verified} of ${citedChecked} cited result_ref(s) verified across ${repos.length - unreadable} repo(s); no DONE reporting failures lacks a citation`,
		recommended_action: noTracker ? "Run on the host that holds the repos' .beads/issues.jsonl." : "No action required.",
		evidence: { repos: repos.length, unreadable, cited_checked: citedChecked, verified } });
	return rows;
}

export function inspectFleetScope(io: FleetIo): Finding[] {
	return [...inspectDirectorDoingWork(io), ...inspectCommunicationPurgatory(io), ...inspectStuckPending(io), ...inspectRetainedEvidence(io)];
}

function run(command: string, args: readonly string[], env?: NodeJS.ProcessEnv): string | null {
	const result = spawnSync(command, args, { encoding: "utf8", timeout: 10_000, maxBuffer: 64 * 1024 * 1024, ...(env ? { env } : {}) });
	return result.status === 0 ? result.stdout : null;
}


export function liveFleetIo(env: NodeJS.ProcessEnv = process.env): FleetIo {
	const socket = tmuxSocketArgs(env);
	return {
		nowMs: () => Date.now(),
		tmux: (args) => run("tmux", [...socket, ...args]),
		processes: () => (run("ps", ["-axo", "pid=,ppid=,args="]) ?? "").split("\n").flatMap((line) => {
			const match = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line);
			return match ? [{ pid: Number(match[1]), ppid: Number(match[2]), args: match[3]! }] : [];
		}),
		openSessionFiles: (pids) => {
			const map = new Map<number, string[]>();
			if (!pids.length) return map;
			let current = 0;
			// lsof exits 1 when any pid has vanished; its partial stdout is still valid.
			const out = spawnSync("lsof", ["-a", "-p", pids.join(","), "-Fpn"], { encoding: "utf8", timeout: 10_000, maxBuffer: 64 * 1024 * 1024 }).stdout ?? "";
			for (const line of out.split("\n")) {
				if (line.startsWith("p")) current = Number(line.slice(1));
				else if (line.startsWith("n") && SESSION_FILE.test(line)) map.set(current, [...(map.get(current) ?? []), line.slice(1)]);
			}
			return map;
		},
		mtimeMs: (path) => { try { return statSync(path).mtimeMs; } catch { return null; } },
		sleep: (ms) => Bun.sleepSync(ms),
		mailSends: (sinceUs) => {
			const root = env.AGENT_MAIL_STORAGE_ROOT;
			if (!root) return "AGENT_MAIL_STORAGE_ROOT is unset";
			const path = join(root, "storage.sqlite3");
			if (!existsSync(path)) return `${path} does not exist`;
			let db: Database | undefined;
			try {
				db = new Database(path, { readonly: true });
				return db.query("SELECT p.human_key AS repo, a.name AS seat, COUNT(*) AS count FROM messages m JOIN agents a ON a.id = m.sender_id JOIN projects p ON p.id = m.project_id WHERE m.created_ts >= ? GROUP BY p.human_key, a.name").all(sinceUs) as MailSends[];
			} catch (error) { return `${path} unreadable: ${error instanceof Error ? error.message : String(error)}`; }
			finally { db?.close(); }
		},
		readFile: (path) => { try { return readFileSync(path, "utf8"); } catch { return null; } },
		git: (repo, args) => run("git", ["-C", repo, ...args]),
		liveset: () => loadFleetLiveset(env),
	};
}
