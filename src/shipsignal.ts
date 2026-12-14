/**
 * SHIPSIGNAL1 (ompkit-z87i5): the read-only view that states the three timestamps the release objective
 * needs — public artifact, first running canary, every eligible seat current.
 *
 * Two questions, one page:
 *  - per pod: the oldest bead that has been reviewed but not shipped, with its age, the first stage it has
 *    not passed, and its owner. That is "what is holding the pipeline".
 *  - per seat: the kit bytes it is actually running, bound to the release journal, or UNKNOWN. A seat is
 *    current only when its running bytes and its hook bytes are both the journal's release; a busy or
 *    paused seat is reported as such and never counted as current, and never confused with a stale one.
 *
 * Read-only by construction: every input is passed in, and this module performs no I/O.
 */

/** What a seat's kit bytes prove. `CORE_INSTALLED` is the only current state. */
export type SeatState = "CORE_INSTALLED" | "HOOKS_FAILED" | "STALE" | "UNKNOWN";

/** Activity is not state: a busy stale seat is still stale, and is never counted as current. */
export type SeatActivity = "idle" | "busy" | "paused";

export interface SeatInput {
	seat: string;
	/** The release commit the seat's running binary reports, or null when unreadable. */
	runningSha: string | null;
	/** The release commit the seat's installed hook chain belongs to, or null when unreadable. */
	hookSha: string | null;
	/** The release commit the journal says is current, or null when the journal has no binding. */
	journalSha: string | null;
	activity: SeatActivity;
}

export interface SeatRow {
	seat: string;
	state: SeatState;
	activity: SeatActivity;
	/** The journal-bound release commit, or the literal UNKNOWN. */
	bytes: string;
	current: boolean;
}

export interface StageInput {
	name: string;
	passed: boolean;
}

export interface BeadInput {
	bead: string;
	owner: string;
	/** ISO-8601 instant the bead reached review; the age is measured from here. */
	reviewedAt: string;
	stages: StageInput[];
}

export interface PodInput {
	pod: string;
	beads: BeadInput[];
}

export interface PodRow {
	pod: string;
	bead: string;
	owner: string;
	ageHours: number;
	/** The first stage the oldest reviewed bead has not passed. */
	stage: string;
}

export interface SignalView {
	pods: PodRow[];
	seats: SeatRow[];
	/** Running seats whose bytes are not the journal's release. Never includes busy or paused seats. */
	current: SeatRow[];
}

const HOUR_MS = 60 * 60 * 1000;

/** A seat is current only when running and hook bytes are both the journal's release. */
export function classifySeat(seat: SeatInput): SeatRow {
	const bytes = seat.journalSha ?? "UNKNOWN";
	const base = { seat: seat.seat, activity: seat.activity, bytes };
	if (seat.journalSha === null || seat.runningSha === null) return { ...base, state: "UNKNOWN", current: false };
	if (seat.runningSha !== seat.journalSha) return { ...base, state: "STALE", current: false };
	if (seat.hookSha === null || seat.hookSha !== seat.journalSha) return { ...base, state: "HOOKS_FAILED", current: false };
	return { ...base, state: "CORE_INSTALLED", current: true };
}

/** The first stage a bead has not passed, or null when every stage passed (it is shipped). */
export function firstUnpassedStage(bead: BeadInput): string | null {
	return bead.stages.find((stage) => !stage.passed)?.name ?? null;
}

/**
 * The oldest reviewed-but-unshipped bead per pod. A bead with no unpassed stage is shipped and does not
 * compete; an unreadable review instant is treated as oldest, because an unknown age must not hide a bead.
 */
export function oldestUnshipped(pods: readonly PodInput[], now: Date): PodRow[] {
	const rows: PodRow[] = [];
	for (const pod of pods) {
		const candidates = pod.beads
			.map((bead) => ({ bead, stage: firstUnpassedStage(bead) }))
			.filter((entry): entry is { bead: BeadInput; stage: string } => entry.stage !== null);
		if (candidates.length === 0) continue;
		const oldest = candidates.reduce((best, entry) => {
			const bestMs = Date.parse(best.bead.reviewedAt);
			const entryMs = Date.parse(entry.bead.reviewedAt);
			if (Number.isNaN(entryMs)) return entry;
			if (Number.isNaN(bestMs)) return best;
			return entryMs < bestMs ? entry : best;
		});
		const reviewedMs = Date.parse(oldest.bead.reviewedAt);
		rows.push({
			pod: pod.pod,
			bead: oldest.bead.bead,
			owner: oldest.bead.owner,
			ageHours: Number.isNaN(reviewedMs) ? -1 : Math.round(((now.getTime() - reviewedMs) / HOUR_MS) * 10) / 10,
			stage: oldest.stage,
		});
	}
	return rows;
}

/** Build the whole view from injected inputs. No I/O, no tracker write, no counter mutation. */
export function buildSignal(pods: readonly PodInput[], seats: readonly SeatInput[], now: Date): SignalView {
	const seatRows = seats.map(classifySeat);
	return {
		pods: oldestUnshipped(pods, now),
		seats: seatRows,
		current: seatRows.filter((row) => row.current),
	};
}

/** The page a seat reads. `STALE` and `HOOKS_FAILED` are never printed as green. */
export function renderSignal(view: SignalView): string {
	const lines: string[] = [];
	lines.push("pod\tbead\tage_h\tstage\towner");
	for (const row of view.pods) lines.push(`${row.pod}\t${row.bead}\t${row.ageHours}\t${row.stage}\t${row.owner}`);
	lines.push("seat\tstate\tactivity\tbytes");
	for (const row of view.seats) lines.push(`${row.seat}\t${row.state}\t${row.activity}\t${row.bytes}`);
	lines.push(`current=${view.current.length} of ${view.seats.length}`);
	return lines.join("\n") + "\n";
}
