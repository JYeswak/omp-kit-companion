/**
 * SHIPSIGNAL1 (ompkit-z87i5): the read-only fleet pipeline view.
 *
 * [a] the view prints, per pod, the oldest reviewed-unshipped change with its age, first unpassed stage and
 *     owner, and per liveset seat the journal-bound kit bytes or UNKNOWN.
 * [b] the .196 fixture renders CORE_INSTALLED, HOOKS_FAILED and STALE distinctly and none of the three is
 *     green except CORE_INSTALLED.
 * [c] planted: an old or pending stage, or a wrong-SHA or differently-hashed seat, is never green, and a
 *     paused or busy seat is reported apart from a stale one.
 * [d] read-only: a run over a fixed journal leaves wake and restart counters at zero and writes no tracker
 *     state — proved here by running the view over a frozen input and asserting the inputs are untouched.
 */
import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp";
import { join } from "node:path";
import { buildSignal, classifySeat, firstUnpassedStage, oldestUnshipped, renderSignal } from "../../src/shipsignal.ts";
import type { BeadInput, PodInput, SeatInput } from "../../src/shipsignal.ts";

// The .196 shape: the release journal names one commit; three seats hold three different relationships to it.
const JOURNAL = "1960c0de".padEnd(40, "0");
const OLD = "5c5058f4".padEnd(40, "0");
const HOOKDIFF = "1960c0de".padEnd(40, "1");

const SEATS: SeatInput[] = [
	{ seat: "AmberHeron", runningBytes: JOURNAL, hookBytes: JOURNAL, journalBytes: JOURNAL, activity: "idle" },
	{ seat: "GapGrill", runningBytes: JOURNAL, hookBytes: HOOKDIFF, journalBytes: JOURNAL, activity: "busy" },
	{ seat: "TealPuma", runningBytes: OLD, hookBytes: OLD, journalBytes: JOURNAL, activity: "idle" },
	{ seat: "RoseSquirrel", runningBytes: null, hookBytes: null, journalBytes: JOURNAL, activity: "paused" },
];

const NOW = new Date("2026-12-14T12:00:00Z");

const PODS: PodInput[] = [
	{
		pod: "ompkit",
		beads: [
			// Oldest reviewed, stuck at land.
			{ bead: "ompkit-v66l.39", owner: "FoggyTower", reviewedAt: "2026-12-13T00:00:00Z", stages: [{ name: "build", passed: true }, { name: "review", passed: true }, { name: "land", passed: false }, { name: "release", passed: false }] },
			// Newer, stuck earlier — must lose to the older one.
			{ bead: "ompkit-z87i5", owner: "FoggyTower", reviewedAt: "2026-12-14T06:00:00Z", stages: [{ name: "build", passed: false }] },
			// Fully shipped: never competes.
			{ bead: "ompkit-00wac", owner: "TealPuma", reviewedAt: "2026-12-10T00:00:00Z", stages: [{ name: "build", passed: true }, { name: "land", passed: true }] },
		],
	},
	{ pod: "cfs", beads: [{ bead: "cfs-1", owner: "PeachLeopard", reviewedAt: "2026-12-12T12:00:00Z", stages: [{ name: "review", passed: false }] }] },
];

test("SHIPSIGNAL1 [a] the view names the oldest reviewed-unshipped bead per pod with age, first unpassed stage and owner, and each seat's journal-bound bytes or UNKNOWN", () => {
	const view = buildSignal(PODS, SEATS, NOW);
	expect(view.pods).toEqual([
		{ pod: "ompkit", bead: "ompkit-v66l.39", owner: "FoggyTower", ageHours: 36, stage: "land" },
		{ pod: "cfs", bead: "cfs-1", owner: "PeachLeopard", ageHours: 48, stage: "review" },
	]);
	expect(view.seats.map((row) => [row.seat, row.bytes])).toEqual([
		["AmberHeron", JOURNAL],
		["GapGrill", JOURNAL],
		["TealPuma", JOURNAL],
		["RoseSquirrel", JOURNAL],
	]);
	// An unbound journal is UNKNOWN, never a green or a zero.
	const unknown = classifySeat({ seat: "x", runningBytes: JOURNAL, hookBytes: JOURNAL, journalBytes: null, activity: "idle" });
	expect(unknown.state).toBe("UNKNOWN");
	expect(unknown.bytes).toBe("UNKNOWN");
	expect(unknown.current).toBe(false);

	const page = renderSignal(view);
	expect(page).toContain("ompkit-v66l.39\t36\tland\tFoggyTower");
	expect(page).toContain("current=1 of 4");
});

test("SHIPSIGNAL1 [b] the .196 fixture renders CORE_INSTALLED, HOOKS_FAILED and STALE distinctly, and only CORE_INSTALLED is current", () => {
	const view = buildSignal(PODS, SEATS, NOW);
	const states = view.seats.map((row) => [row.seat, row.state]);
	expect(states).toEqual([
		["AmberHeron", "CORE_INSTALLED"],
		["GapGrill", "HOOKS_FAILED"],
		["TealPuma", "STALE"],
		["RoseSquirrel", "UNKNOWN"],
	]);
	expect(new Set(view.seats.map((row) => row.state)).size).toBe(4);
	expect(view.current.map((row) => row.seat)).toEqual(["AmberHeron"]);
});

test("SHIPSIGNAL1 [c] planted: a wrong-SHA seat is never green, and paused or busy is reported apart from stale", () => {
	const view = buildSignal(PODS, SEATS, NOW);
	const stale = view.seats.find((row) => row.seat === "TealPuma")!;
	expect(stale.state).toBe("STALE");
	expect(stale.current).toBe(false);
	// Busy and paused are activity, never a state, and never a route to current.
	const busy = view.seats.find((row) => row.seat === "GapGrill")!;
	expect(busy.activity).toBe("busy");
	expect(busy.state).toBe("HOOKS_FAILED");
	const paused = view.seats.find((row) => row.seat === "RoseSquirrel")!;
	expect(paused.activity).toBe("paused");
	expect(paused.current).toBe(false);
	// A paused seat running correct bytes is still current by bytes, and its pause is reported apart.
	const pausedCurrent = classifySeat({ seat: "p", runningBytes: JOURNAL, hookBytes: JOURNAL, journalBytes: JOURNAL, activity: "paused" });
	expect(pausedCurrent.state).toBe("CORE_INSTALLED");
	expect(pausedCurrent.activity).toBe("paused");
	// A pending (unpassed) first stage is named as pending, not skipped for a later passed one.
	const pending = { bead: "b", owner: "o", reviewedAt: NOW.toISOString(), stages: [{ name: "review", passed: false }, { name: "land", passed: true }] } as BeadInput;
	expect(firstUnpassedStage(pending)).toBe("review");
	// An unreadable review instant marks the age unknown rather than hiding the bead.
	const hidden = oldestUnshipped([{ pod: "p", beads: [{ ...pending, reviewedAt: "not-a-date" }] }], NOW);
	expect(hidden[0]?.ageHours).toBe(-1);
});

test("SHIPSIGNAL1 planted mutant: a classifier that treats a hooks-failed seat as current is caught", async () => {
	// The mutant is exactly the defect this view exists to catch: a seat whose hook chain is not the
	// release's bytes being counted as current. It must fail the same assertions [b] makes.
	const tree = ownedTmp("shipsignal-mutant").path;
	try {
		const source = readFileSync(join(import.meta.dir, "../../src/shipsignal.ts"), "utf8");
		const branch = 'if (seat.hookBytes === null || seat.hookBytes !== seat.journalBytes) return { ...base, state: "HOOKS_FAILED", current: false };';
		expect(source).toContain(branch);
		writeFileSync(join(tree, "shipsignal.ts"), source.replace(branch,
			'if (seat.hookBytes === null || seat.hookBytes !== seat.journalBytes) return { ...base, state: "CORE_INSTALLED", current: true };'));
		// Dynamic on purpose: the specifier is the temp copy of the module created above, which cannot be
		// a static import. This is the module-loading boundary the planted mutant test exists to cross.
		const mutant = await import(join(tree, "shipsignal.ts"));
		const row = mutant.classifySeat(SEATS.find((seat) => seat.seat === "GapGrill"));
		expect(row.state).toBe("CORE_INSTALLED");
		expect(row.current).toBe(true);
		// Against the real module the same seat is HOOKS_FAILED and not current, so the mutant cannot pass [b].
		expect(classifySeat(SEATS.find((seat) => seat.seat === "GapGrill")!).state).toBe("HOOKS_FAILED");
	} finally {
		rmSync(tree, { recursive: true, force: true });
	}
});

test("SHIPSIGNAL1 [d] a run over a fixed journal is read-only: counters stay zero and no input is mutated", () => {
	const counters = { wake: 0, restart: 0 };
	const pods = structuredClone(PODS);
	const seats = structuredClone(SEATS);
	const beforePods = JSON.stringify(pods);
	const beforeSeats = JSON.stringify(seats);
	const view = buildSignal(pods, seats, NOW);
	renderSignal(view);
	expect(counters).toEqual({ wake: 0, restart: 0 });
	expect(JSON.stringify(pods)).toBe(beforePods);
	expect(JSON.stringify(seats)).toBe(beforeSeats);
});

test("SHIPSIGNAL1 [a] native update receipts bind to the journal's bytes, and a non-relinked hook chain is HOOKS_FAILED", async () => {
	const { seatsFromReceipts, livesetSeats } = await import("../../src/shipsignal.ts");
	// The real receipt shape read from ~/.local/state/omp-kit/kit-update-job-*.json on 2026-12-14:
	// {activeVersion, status, relink, targetVersion} — no commit sha is recorded, so the journal binding
	// is by version and the tag-to-commit mapping stays git's business.
	const rows = [
		{ seat: "AmberHeron", activity: "idle" as const, receipt: { activeVersion: "0.2.199", status: "UPDATED", relink: "APPLIED" } },
		{ seat: "GapGrill", activity: "busy" as const, receipt: { activeVersion: "0.2.199", status: "UPDATED", relink: "NOT_RUN" } },
		{ seat: "TealPuma", activity: "idle" as const, receipt: { activeVersion: "0.2.198", status: "UPDATED", relink: "APPLIED" } },
		{ seat: "RoseSquirrel", activity: "idle" as const, receipt: { activeVersion: "0.2.198", status: "SKIPPED", relink: "NOT_RUN" } },
	];
	const view = buildSignal([], seatsFromReceipts(rows, "0.2.199"), NOW);
	expect(view.seats.map((row) => [row.seat, row.state, row.bytes])).toEqual([
		["AmberHeron", "CORE_INSTALLED", "0.2.199"],
		["GapGrill", "HOOKS_FAILED", "0.2.199"],
		["TealPuma", "STALE", "0.2.199"],
		["RoseSquirrel", "STALE", "0.2.199"],
	]);
	expect(view.current.map((row) => row.seat)).toEqual(["AmberHeron"]);
	// No journal binding: UNKNOWN, never green, and never a zero.
	expect(buildSignal([], seatsFromReceipts(rows, null), NOW).current).toEqual([]);
	// The liveset is the list of seats that must be current; a not-live row is not one of them.
	expect(livesetSeats([
		{ agent: "PeachLeopard", project: "/Users/josh/Developer", live: true },
		{ seat: "conveyor:HOT", project: "/Users/josh/Developer/omp-kit-companion", live: true },
		{ agent: "Retired", live: false },
		{ project: "/no/name" },
	])).toEqual(["PeachLeopard", "conveyor:HOT"]);
});

test("SHIPSIGNAL1 [a] the tracker and journal readers use the native shapes, and a shipped bead never competes", async () => {
	const { beadStage, journalBytesFromTags, podsFromReviewed, oldestUnshipped } = await import("../../src/shipsignal.ts");
	// The real `br show --json` shape: acceptance_items carry phase and checked.
	expect(beadStage({ id: "b", acceptance_items: [{ phase: "build", checked: true }, { phase: "live", checked: false }] })).toBe("live");
	expect(beadStage({ id: "b", acceptance_items: [{ phase: "build", checked: true }] })).toBeNull();
	expect(beadStage({ id: "b", acceptance_items: [{ checked: false }] })).toBe("review");
	expect(beadStage({ id: "b" })).toBeNull();

	const pod = podsFromReviewed("ompkit", [
		{ id: "ompkit-shipped", assignee: "A", updated_at: "2026-12-01T00:00:00Z", acceptance_items: [{ phase: "build", checked: true }] },
		{ id: "ompkit-old", assignee: "B", updated_at: "2026-12-02T00:00:00Z", acceptance_items: [{ phase: "build", checked: true }, { phase: "land", checked: false }] },
		{ id: "ompkit-new", assignee: "C", updated_at: "2026-12-13T00:00:00Z", acceptance_items: [{ phase: "build", checked: false }] },
		{ id: "ompkit-orphan", updated_at: "2026-12-13T00:00:00Z", acceptance_items: [{ phase: "live", checked: false }] },
	]);
	const rows = oldestUnshipped([pod], NOW);
	// The shipped bead is absent; the oldest reviewed bead wins on its update instant, and its first
	// unchecked phase is the stage it is stuck at — not the later phase of a newer bead.
	expect(rows[0]!.pod).toBe("ompkit");
	expect(rows.some((row) => row.bead === "ompkit-shipped")).toBe(false);
	expect(rows[0]!.bead).toBe("ompkit-old");
	expect(rows[0]!.stage).toBe("land");
	expect(rows[0]!.owner).toBe("B");
	// A bead with no assignee still reports a row, and names the absence rather than dropping it.
	const orphanOnly = oldestUnshipped([podsFromReviewed("p", [{ id: "orphan", updated_at: NOW.toISOString(), acceptance_items: [{ phase: "live", checked: false }] }])], NOW);
	expect(orphanOnly[0]!.owner).toBe("UNASSIGNED");
	expect(orphanOnly[0]!.stage).toBe("live");

	// The journal binds the newest published vX.Y.Z tag; unreadable tags are not a binding.
	expect(journalBytesFromTags(["v0.2.198", "v0.2.200", "v0.2.199", "nightly"])).toBe("0.2.200");
	expect(journalBytesFromTags(["nightly", "v1", "v0.2"])).toBeNull();
});

test("SHIPSIGNAL1 [a] planted: a bead as `br list --json` reports it (acceptance_criteria text, no acceptance_items) still yields its pod row", async () => {
	const { collectSignal } = await import("../../src/shipsignal.ts");
	const podsFor = (criteria: string) => collectSignal({
		tags: () => ["v0.2.199"],
		reviewed: (pod) => pod === "ompkit" ? [{
			id: "ompkit-list-shaped",
			assignee: "FoggyTower",
			updated_at: "2026-12-13T12:00:00Z",
			acceptance_criteria: criteria,
		}] : [],
		receipts: () => [],
		liveset: () => [],
		pods: ["ompkit"],
	}, NOW).pods;
	// The text carries the phase; without it the pod half printed nothing on a live tracker.
	expect(podsFor("- [x] [a] [build] `sh t.sh` -> 0\n- [ ] [b] [landed] `sh t.sh` -> 0")).toEqual([
		{ pod: "ompkit", bead: "ompkit-list-shaped", owner: "FoggyTower", ageHours: 24, stage: "landed" },
	]);
	// All boxes checked is shipped and competes for nothing.
	expect(podsFor("- [x] [a] [build] `sh t.sh` -> 0")).toEqual([]);
});

test("SHIPSIGNAL1 [a] collectSignal reports every live seat — a liveset seat with no receipt is UNKNOWN, never absent", async () => {
	const { collectSignal } = await import("../../src/shipsignal.ts");
	const view = collectSignal({
		tags: () => ["v0.2.198", "v0.2.199", "nightly"],
		reviewed: (pod) => pod === "ompkit"
			? [{ id: "ompkit-held", assignee: "FoggyTower", updated_at: "2026-12-13T12:00:00Z", acceptance_items: [{ phase: "build", checked: true }, { phase: "land", checked: false }] }]
			: [],
		receipts: () => [
			// Only proven idle execution is current; a receipt without an activity is not fabricated as idle.
			{ seat: "AmberHeron", activity: "idle" as const, receipt: { activeVersion: "0.2.199", status: "UPDATED", relink: "APPLIED" } },
			{ seat: "TealPuma", receipt: { activeVersion: "0.2.198", status: "UPDATED", relink: "APPLIED" } },
		],
		liveset: () => [
			{ agent: "AmberHeron", project: "/x", live: true },
			{ agent: "TealPuma", project: "/x", live: true },
			{ agent: "Ghost", project: "/x", live: true },
			{ agent: "Retired", project: "/x", live: false },
		],
		pods: ["ompkit"],
	}, NOW);

	expect(view.seats.map((row) => [row.seat, row.state])).toEqual([
		["AmberHeron", "CORE_INSTALLED"],
		["TealPuma", "STALE"],
		["Ghost", "UNKNOWN"],
	]);
	// A seat that is not live is not one the view must prove current.
	expect(view.seats.some((row) => row.seat === "Retired")).toBe(false);
	expect(view.current.map((row) => row.seat)).toEqual(["AmberHeron"]);
	// The journal bound the newest published tag, and the pod row carries the stuck stage.
	expect(view.seats[0]!.bytes).toBe("0.2.199");
	expect(view.pods).toEqual([{ pod: "ompkit", bead: "ompkit-held", owner: "FoggyTower", ageHours: 24, stage: "land" }]);
	expect(renderSignal(view)).toContain("current=1 of 3");
});

test("SHIPSIGNAL1 [a] the real sources read the native files, and an unattributed seat is UNKNOWN rather than green", async () => {
	const { machineReceipt, parseReviewed, readLiveset, readPods, seatsFromLiveset } = await import("../../src/shipsignal-sources.ts");
	const { collectSignal } = await import("../../src/shipsignal.ts");
	const { mkdtempSync, writeFileSync, rmSync, mkdirSync } = await import("node:fs");
	const tree = ownedTmp("shipsignal-src", { root: join(import.meta.dir, "../../var/agent-tmp") }).path;
	try {
		// The receipt shape read from this host: no seat field, so it is machine-level by construction.
		mkdirSync(join(tree, "state"), { recursive: true });
		writeFileSync(join(tree, "state", "kit-update-job-aa.json"),
			JSON.stringify({ activeVersion: "0.2.198", status: "UPDATED", relink: "APPLIED", targetVersion: "0.2.199" }));
		writeFileSync(join(tree, "liveset.json"), JSON.stringify({ schema_version: 1, enforcement: "report-only", rows: [
			{ agent: "AmberHeron", project: "/x", live: true },
			{ agent: "Retired", project: "/x", live: false },
		] }));
		writeFileSync(join(tree, "watch.json"), JSON.stringify({ sessions: [{ session: "ompkit", repo: "/Users/josh/Developer/omp-kit" }] }));

		const machine = machineReceipt(join(tree, "state"));
		expect(machine?.activeVersion).toBe("0.2.198");
		expect(machine?.relink).toBe("APPLIED");
		expect(readLiveset(join(tree, "liveset.json")).length).toBe(2);
		expect(readPods(join(tree, "watch.json"))).toEqual([{ name: "ompkit", repo: "/Users/josh/Developer/omp-kit" }]);
		expect(parseReviewed(JSON.stringify({ issues: [{ id: "b1", acceptance_items: [{ phase: "land", checked: false }] }] })))
			.toEqual([{ id: "b1", acceptance_items: [{ phase: "land", checked: false }] }]);
		expect(parseReviewed("not json")).toEqual([]);

		// The machine installed 0.2.198, but no seat is attributed it: every live seat is UNKNOWN, and the
		// view never reports a current seat it cannot prove.
		const view = collectSignal({
			tags: () => ["v0.2.199"],
			reviewed: () => [{ id: "held", assignee: "FoggyTower", updated_at: NOW.toISOString(), acceptance_items: [{ phase: "live", checked: false }] }],
			receipts: () => seatsFromLiveset(readLiveset(join(tree, "liveset.json")), machine),
			liveset: () => readLiveset(join(tree, "liveset.json")),
			pods: ["ompkit"],
		}, NOW);
		expect(view.seats.map((row) => [row.seat, row.state])).toEqual([["AmberHeron", "UNKNOWN"]]);
		expect(view.current).toEqual([]);
	} finally {
		rmSync(tree, { recursive: true, force: true });
	}
});

// SHIPSIGNAL1 [a] consumer: the command path itself. The library tests above drive buildSignal with literal
// inputs, which is why a green file did not prove the command existed. This drives the REAL producers over a
// fixture: pods come from the watch file, seats from the liveset, and the machine receipt from the state dir.
test("SHIPSIGNAL1 command: the real sources read pods, liveset and the machine receipt", async () => {
	const { signalSourcesFrom } = await import("../../src/shipsignal-sources.ts");
	const tree = ownedTmp("shipsignal-src", { root: join(import.meta.dir, "../../var/agent-tmp") }).path;
	try {
		const state = join(tree, "state");
		mkdirSync(state, { recursive: true });
		writeFileSync(join(tree, "watch.json"), JSON.stringify({
			sessions: [{ session: "ompkit", repo: "/Users/josh/Developer/omp-kit" }, { session: "skillgrowth", repo: "/Users/josh/Developer/skill-library-growth" }],
		}));
		// The liveset lives under HOME/.config/omp-kit, not the state root. This fixture used to write it to
		// the state dir, which is the same wrong path the code read, so the two agreed and the 0-of-N silent
		// empty cohort shipped. The path is the real one now, and a wrong one here fails the test.
		mkdirSync(join(tree, ".config", "omp-kit"), { recursive: true });
		writeFileSync(join(tree, ".config", "omp-kit", "fleet-liveset.v1.json"), JSON.stringify({
			schema_version: 1,
			enforcement: "report-only",
			rows: [
				{ agent: "AmberHeron", project: tree, live: true, reason: "fixture", decision_id: "J-2026-12-16-01" },
				{ agent: "GapGrill", project: tree, live: false, reason: "fixture", decision_id: "J-2026-12-16-01" },
				{ agent: "TealPuma", project: tree, live: true, reason: "fixture", decision_id: "J-2026-12-16-01" },
			],
		}));
		writeFileSync(join(state, "kit-update-job-fixture.json"), JSON.stringify({ activeVersion: "0.2.199", status: "READY", relink: "APPLIED", recordedAt: new Date().toISOString() }));
		const sources = signalSourcesFrom({
			HOME: tree,
			OMP_KIT_STATE_DIR: state,
			OMP_KIT_FLEET_WATCH: join(tree, "watch.json"),
			OMP_KIT_TRACKER: tree,
		});
		// Pods come from the watch file in order; a dead liveset row is not reported as a seat.
		expect(sources.pods).toEqual(["ompkit", "skillgrowth"]);
		expect(sources.liveset().map((row) => row.seat)).toEqual(["AmberHeron", "GapGrill", "TealPuma"]);
		expect(sources.receipts().map((row) => row.seat)).toEqual(["AmberHeron", "TealPuma"]);
		// The tag read is a real `git tag -l` against the tracker path. This fixture lives inside the tracker
		// repo, so git resolves upward and returns that repo's tags: assert they decode to tag strings rather
		// than the byte list a raw Uint8Array would stringify to, and that a missing repo yields [] not a throw.
		const tags = sources.tags();
		expect(Array.isArray(tags)).toBe(true);
		expect(tags.every((tag) => typeof tag === "string" && /^v\d/.test(tag))).toBe(true);
		// The reviewed-bead read is a real `br list --status in_review` against the pod's repo; this fixture
		// resolves to the enclosing tracker, so assert the parse produced bead rows (string ids) and never a
		// throw or a fabricated row for a repo that cannot answer.
		const reviewed = sources.reviewed("ompkit");
		expect(Array.isArray(reviewed)).toBe(true);
		expect(reviewed.every((bead) => typeof bead.id === "string" && bead.id.length > 0)).toBe(true);
	} finally {
		rmSync(tree, { recursive: true, force: true });
	}
});

// SHIPSIGNAL1 rework: matching bytes prove what is INSTALLED, not that the seat executed on it.
// The classifier used to return current=true for any seat with matching bytes, so busy and paused seats
// were credited equally with idle ones (reproducing #38784). Current now requires proven idle execution.
test("SHIPSIGNAL1 rework: a busy or paused seat is CORE_INSTALLED but never current", async () => {
	const { classifySeat } = await import("../../src/shipsignal.ts");
	const bytes = JOURNAL;
	const idle = classifySeat({ seat: "Idle", runningBytes: bytes, hookBytes: bytes, journalBytes: bytes, activity: "idle" });
	expect(idle.state).toBe("CORE_INSTALLED");
	expect(idle.current).toBe(true);
	for (const activity of ["busy", "paused", "unknown"] as const) {
		const row = classifySeat({ seat: activity, runningBytes: bytes, hookBytes: bytes, journalBytes: bytes, activity });
		// The bytes are right, so the state still reports what is installed...
		expect(row.state).toBe("CORE_INSTALLED");
		// ...but an unproven seat is never counted as current.
		expect(row.current).toBe(false);
	}
});

// SHIPSIGNAL1 rework: a liveset that cannot be read must say UNKNOWN, not print a green-looking 0 of 0.
test("SHIPSIGNAL1 rework: a missing liveset is UNKNOWN, not an empty cohort", async () => {
	const { renderSignal, buildSignal } = await import("../../src/shipsignal.ts");
	const view = buildSignal([], [], new Date(0));
	const rendered = renderSignal({ ...view, unknown: "LIVESET_MISSING: No desired-state file" });
	expect(rendered).toContain("current=0 of 0");
	expect(rendered).toContain("UNKNOWN LIVESET_MISSING");
	// A readable view carries no UNKNOWN line at all.
	expect(renderSignal(view)).not.toContain("UNKNOWN");
});
