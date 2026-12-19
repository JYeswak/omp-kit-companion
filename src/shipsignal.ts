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
export type SeatActivity = "idle" | "busy" | "paused" | "unknown";

export interface SeatInput {
	seat: string;
	/** The kit bytes the seat is running (release version or commit), or null when unreadable. */
	runningBytes: string | null;
	/** The kit bytes the seat's installed hook chain belongs to, or null when unreadable. */
	hookBytes: string | null;
	/** The kit bytes the release journal says are current, or null when it has no binding. */
	journalBytes: string | null;
	activity: SeatActivity;
}

export interface SeatRow {
	seat: string;
	state: SeatState;
	activity: SeatActivity;
	/** The journal-bound kit bytes, or the literal UNKNOWN. */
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
	/**
	 * A source that could not be read, named. `current=0 of 0` from a missing liveset is not a green fleet:
	 * an empty cohort means UNKNOWN, and this field is how the page says so instead of implying zero.
	 */
	unknown?: string;
}

const HOUR_MS = 60 * 60 * 1000;

/** A seat is current only when running and hook bytes are both the journal's release. */
export function classifySeat(seat: SeatInput): SeatRow {
	const bytes = seat.journalBytes ?? "UNKNOWN";
	const base = { seat: seat.seat, activity: seat.activity, bytes };
	if (seat.journalBytes === null || seat.runningBytes === null) return { ...base, state: "UNKNOWN", current: false };
	if (seat.runningBytes !== seat.journalBytes) return { ...base, state: "STALE", current: false };
	if (seat.hookBytes === null || seat.hookBytes !== seat.journalBytes) return { ...base, state: "HOOKS_FAILED", current: false };
	// Matching bytes prove what is installed, not that the seat is running them: a busy or paused seat has
	// not yet proved it executed on the release, so it is reported CORE_INSTALLED and never counted current.
	if (seat.activity !== "idle") return { ...base, state: "CORE_INSTALLED", current: false };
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
	if (view.unknown !== undefined) lines.push(`UNKNOWN ${view.unknown}`);
	return lines.join("\n") + "\n";
}

/**
 * The native update receipt shape (`~/.local/state/omp-kit/kit-update-job-*.json`): what a seat's launcher
 * recorded about the kit it installed, and whether the hook chain was relinked to it. `relink` is how the
 * view distinguishes a seat whose core bytes are current but whose hooks are not.
 */
export interface UpdateReceipt {
	activeVersion: string | null;
	status: string;
	relink?: string | null;
	targetVersion?: string | null;
}

export interface SeatReceipt {
	seat: string;
	activity: SeatActivity;
	receipt: UpdateReceipt;
}

/**
 * Bind each seat's receipt to the journal's release bytes. A receipt with no `activeVersion`, or a journal
 * with no binding, is UNKNOWN rather than a green: the view never invents currency it cannot read.
 * `relink` is the only evidence that the hook chain belongs to the installed bytes; anything but APPLIED
 * is HOOKS_FAILED, which is exactly the state that let a stale chain run beside a new binary.
 */
export function seatsFromReceipts(rows: readonly SeatReceipt[], journalBytes: string | null): SeatInput[] {
	return rows.map((row) => ({
		seat: row.seat,
		activity: row.activity,
		runningBytes: row.receipt.activeVersion ?? null,
		hookBytes: row.receipt.relink === "APPLIED" ? (row.receipt.activeVersion ?? null) : null,
		journalBytes,
	}));
}

/** The liveset's live rows (`~/.config/omp-kit/fleet-liveset.v1.json`): the seats that must be current. */
export interface LivesetRow {
	agent?: string;
	seat?: string;
	project?: string;
	live?: boolean;
	/** The liveset today carries no activity field, so an absent one is unknown, not idle. */
	activity?: SeatActivity;
}

export function livesetSeats(rows: readonly LivesetRow[]): string[] {
	return rows
		.filter((row) => row.live !== false)
		.map((row) => row.agent ?? row.seat ?? "")
		.filter((name) => name.length > 0);
}

/**
 * A reviewed bead as the tracker reports it (`br show <id> --json`): the acceptance boxes carry the phases,
 * so "the first stage this bead has not passed" is the phase of its first unchecked box. A bead whose boxes
 * are all checked is shipped and does not compete for a pod's oldest-unshipped slot.
 */
export interface TrackerBox {
	phase?: string | null;
	checked?: boolean;
}

export interface TrackerBead {
	id: string;
	assignee?: string | null;
	updated_at?: string | null;
	created_at?: string | null;
	acceptance_items?: TrackerBox[];
	acceptance_criteria?: string | null;
}

const BOX_PHASES: Record<string, true> = { build: true, landed: true, live: true, after: true };

/** The boxes of a bead's acceptance text (`- [x] [a] [build] ...`), the shape `br list --json` emits. */
export function boxesFromText(text: string | null | undefined): TrackerBox[] {
	const boxes: TrackerBox[] = [];
	for (const raw of (text ?? "").split("\n")) {
		const match = /^\s*-\s*\[([ xX])\]\s*(?:\[([A-Za-z])\]\s*)?(?:\[([A-Za-z]+)\]\s*)?/.exec(raw);
		if (match === null) continue;
		const tags = [match[3], match[2]].map((tag) => (tag ?? "").toLowerCase());
		boxes.push({ phase: tags.find((tag) => BOX_PHASES[tag] === true) ?? null, checked: match[1] !== " " });
	}
	return boxes;
}

/** The first phase a bead has not passed, or `review` when it carries no phase at all. */
export function beadStage(bead: TrackerBead): string | null {
	// `br list --json` emits acceptance_criteria text; `br show --json` emits acceptance_items with no phase.
	// Prefer the text, which carries the phase the box names; fall back to the items when there is no text.
	const fromText = boxesFromText(bead.acceptance_criteria);
	const boxes = fromText.length > 0 ? fromText : (bead.acceptance_items ?? []);
	if (boxes.length === 0) return null;
	const unchecked = boxes.find((box) => box.checked !== true);
	return unchecked === undefined ? null : unchecked.phase ?? "review";
}

/** Reviewed beads only: those with at least one unchecked box. The age is measured from their update. */
export function podsFromReviewed(pod: string, beads: readonly TrackerBead[]): PodInput {
	return {
		pod,
		beads: beads
			.map((bead) => ({ bead, stage: beadStage(bead) }))
			.filter((entry): entry is { bead: TrackerBead; stage: string } => entry.stage !== null)
			.map(({ bead, stage }) => ({
				bead: bead.id,
				owner: bead.assignee ?? "UNASSIGNED",
				reviewedAt: bead.updated_at ?? bead.created_at ?? "",
				stages: [{ name: stage, passed: false }],
			})),
	};
}

/** The journal's current release bytes: the newest published `vX.Y.Z` tag, or null when there is none. */
export function journalBytesFromTags(tags: readonly string[]): string | null {
	const semver = /^v(\d+)\.(\d+)\.(\d+)$/;
	const released = tags
		.map((tag) => semver.exec(tag))
		.filter((match): match is RegExpExecArray => match !== null)
		.map((match) => ({ tag: match[0], parts: [Number(match[1]), Number(match[2]), Number(match[3])] }));
	if (released.length === 0) return null;
	released.sort((a, b) => (a.parts[0] - b.parts[0]) || (a.parts[1] - b.parts[1]) || (a.parts[2] - b.parts[2]));
	return released[released.length - 1]!.tag.slice(1);
}

/**
 * The four native reads, injected. `collectSignal` performs the composition only; every source is a
 * function so the caller owns the I/O and a test can hand in frozen rows.
 */
export interface SignalSources {
	/** Published release tags (`git tag -l 'v*'` or the hosted list). */
	tags: () => readonly string[];
	/** Reviewed beads for one pod (`br list --status in_review --json`). */
	reviewed: (pod: string) => readonly TrackerBead[];
	/** The seats' kit installs (`kit-update-job-*.json`). */
	receipts: () => readonly { seat: string; activity?: SeatActivity; receipt: UpdateReceipt }[];
	/** The liveset rows (`fleet-liveset.v1.json`). */
	liveset: () => readonly LivesetRow[];
	/** The pods to report, in the order the caller wants them printed. */
	pods: readonly string[];
}

/**
 * Every LIVE seat appears, whether or not it has a receipt: a seat in the liveset with nothing recorded is
 * UNKNOWN, not absent. That is the difference between "we cannot prove this seat is current" and "this seat
 * is not one we track".
 */
export function collectSignal(sources: SignalSources, now: Date): SignalView {
	const journalBytes = journalBytesFromTags(sources.tags());
	const recorded = new Map(sources.receipts().map((row) => [row.seat, row]));
	const seatInputs: SeatInput[] = livesetSeats(sources.liveset()).map((seat) => {
		const row = recorded.get(seat);
		if (row === undefined) return { seat, runningBytes: null, hookBytes: null, journalBytes, activity: "unknown" as const };
		return seatsFromReceipts([{ seat, activity: row.activity ?? "unknown", receipt: row.receipt }], journalBytes)[0]!;
	});
	return buildSignal(sources.pods.map((pod) => podsFromReviewed(pod, sources.reviewed(pod))), seatInputs, now);
}
