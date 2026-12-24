// One registry of every fleet integration point that leaves state behind a process (ompkit-774u.12 OWNERREG1,
// J-2026-10-18-08): what keys the state, what survives a respawn, how it is cancelled, how it ends after a crash,
// and which producer proves the terminal outcome. `omp-kit doctor --scope ownership` reads it; the lint in
// src/ownership-lint.ts refuses a persisted pid-keyed record whose writer is not registered here.
//
// The rows come from the 2026-10-18 pid-keyed state inventory: every row that is not class NONE has an entry.

export type OwnershipClass = "REHOME" | "REAP" | "RELEASE";
export type OwnerKey = "agent+session" | "agent+project" | "pid+start" | "pid+start+session" | "pid+token" | "pid" | "wrapper-pid+birth" | "pid+ref-token" | "process-group" | "ppid";
/** What the keyed process is: a seat survives a respawn as the same agent, the others do not outlive their run. */
export type OwnerScope = "seat" | "service" | "cli-run" | "child-process" | "external-tool";
export type TerminalOutcome = "handed-over" | "released" | "reaped" | "self-heals";
export type CensusId =
	| "scratch-dirs" | "scratch-quarantine" | "harness-orphans" | "service-claims" | "heavy-queue" | "send-locks"
	| "converge-locks" | "rch-leases" | "ntm-watcher-locks";

export interface OwnershipEntry {
	id: string;
	title: string;
	/** Rows of docs/evidence/pid-keyed-state-inventory-20261018.md (omp-kit private repo) this entry accounts for. */
	rows: readonly number[];
	class: OwnershipClass;
	ownerKey: OwnerKey;
	scope: OwnerScope;
	/** True when the key still names the owner after the seat is respawned under a new pid. */
	survivesRespawn: boolean;
	/** Source files that persist the record (repo-relative), or an `external:` note for tools outside this repo. */
	writers: readonly string[];
	cancel: string;
	crash: string;
	respawn: string;
	terminal: { outcome: TerminalOutcome; producer: string };
	/** The census the doctor runs for this entry; null when no durable record can be counted from here. */
	census: CensusId | null;
	/** Why there is no census, when census is null. */
	noCensus?: string;
	/** Bead that owns repairing untracked records of this class; null until one exists. */
	ownerBead: string | null;
}

export const OWNERSHIP_REGISTRY: readonly OwnershipEntry[] = [
	{
		id: "scratch-seat-dir", title: "Seat and agent scratch dirs var/agent-tmp/<label>.<pid>/.owner",
		rows: [1, 2, 3], class: "REHOME", ownerKey: "agent+session", scope: "seat", survivesRespawn: true,
		writers: ["src/fleet-guard/scratch.ts", "extensions/fleet-guard.ts", "src/fleet-guard/seat-end.ts", "src/scratch.ts"],
		cancel: "omp-kit scratch release DIR by the same agent holding the owner's omp session (any pid)",
		crash: "reaper: dead pid, no live seat for the named session and no open file descriptors is REAP; an unprovable seat is never reaped",
		respawn: "the successor holds the same session lease, so the dir stays LIVE and releasable; legacy pid-only records are handed over by respawn_seat.py until their seats restart on the guard that writes agent+session",
		terminal: { outcome: "reaped", producer: "omp-kit scratch apply (scratch-reaper job): quarantine, TTL, delete, with a JSONL receipt" },
		census: "scratch-dirs", ownerBead: "ompkit-774u.9.3",
	},
	{
		id: "scratch-quarantine", title: "Scratch quarantine ~/.local/state/omp-kit/scratch-quarantine",
		rows: [1, 2], class: "REAP", ownerKey: "agent+session", scope: "service", survivesRespawn: true,
		writers: ["src/scratch.ts"],
		cancel: "none: entries are already released or reaped dirs awaiting their TTL",
		crash: "the next scratch-reaper run deletes entries past the configured TTL (default 24 h) after owner and lsof rechecks",
		respawn: "not applicable: the entry no longer has a live owner by construction",
		terminal: { outcome: "reaped", producer: "omp-kit scratch apply (applyQuarantineExpiry) with a JSONL receipt" },
		census: "scratch-quarantine", ownerBead: "ompkit-7e9g.1",
	},
	{
		id: "scratch-work-dir", title: "omp-kit-work and fresh-gate dirs (.owner with the run pid, process_start and argv0)",
		rows: [4], class: "REAP", ownerKey: "pid+start", scope: "cli-run", survivesRespawn: false,
		writers: ["scripts/runtime-adapter.sh", "scripts/fresh-gate.sh", "src/scratch.ts"],
		cancel: "the run ends and its dir is released or reaped",
		crash: "reaper: dead or reused owner and no open file descriptors is REAP; gate work dirs are found under the canonical $XDG_STATE_HOME/omp-kit/gate-work fallback",
		respawn: "the owner is the run pid that asked (runtime-adapter --workdir RUN_PID, else the invoking shell), not the seat; a respawn makes a finished run reapable, which is correct",
		terminal: { outcome: "reaped", producer: "omp-kit scratch apply" },
		census: null, noCensus: "its dirs sit in the same scratch roots and are counted once, by scratch-seat-dir", ownerBead: "ompkit-774u.9.3",
	},
	{
		id: "service-job-claim", title: "Service job claim ~/.local/state/omp-kit/jobs/<job>.lock/pid",
		rows: [6], class: "RELEASE", ownerKey: "pid+token", scope: "service", survivesRespawn: false,
		writers: ["src/service-run.ts", "src/cli.ts"],
		cancel: "the keeper releases the claim when the job returns",
		crash: "a dead pid is reclaimed by the next run of the job",
		respawn: "the keeper is a service process, not a seat",
		terminal: { outcome: "self-heals", producer: "src/service-run.ts acquireRunLock reclaim" },
		census: "service-claims", ownerBead: "ompkit-774u.12.6",
	},
	{
		id: "heavy-queue", title: "Heavy queue lock owner.json and job records ~/.local/state/omp-kit/load",
		rows: [7], class: "REAP", ownerKey: "pid+start", scope: "cli-run", survivesRespawn: false,
		writers: ["src/heavy.ts"],
		cancel: "omp-kit heavy removes its job row when the child exits",
		crash: "the load doctor drops a job whose pid is dead or whose start time changed",
		respawn: "the job dies with its process tree",
		terminal: { outcome: "self-heals", producer: "src/heavy.ts and src/load-doctor.ts job pruning" },
		census: "heavy-queue", ownerBead: null,
	},
	{
		id: "pane-send-lock", title: "Pane send lock ~/.local/state/omp-kit/send-locks/<session>-<pane>.lock (holder pid)",
		rows: [8], class: "RELEASE", ownerKey: "pid", scope: "cli-run", survivesRespawn: false,
		writers: ["src/send.ts"],
		cancel: "the sender removes the lock when the send ends",
		crash: "a holder that is gone (ESRCH) is taken over and the lock removed",
		respawn: "a short-lived CLI lock, not a seat",
		terminal: { outcome: "self-heals", producer: "src/send.ts acquirePaneLock takeover" },
		census: "send-locks", ownerBead: "ompkit-774u.12.6",
	},
	{
		id: "converge-lock", title: "Converge lock <git dir>/git_converge.lock plus refs/omp-kit/converge-lock",
		rows: [9], class: "RELEASE", ownerKey: "pid+ref-token", scope: "cli-run", survivesRespawn: false,
		writers: ["src/converge.ts"],
		cancel: "the converge run releases the PID file and deletes the ref token",
		crash: "a stale holder is taken over by compare-and-swap on the ref token",
		respawn: "a short-lived CLI lock, not a seat",
		terminal: { outcome: "self-heals", producer: "src/converge.ts takeLock stale takeover" },
		census: "converge-locks", ownerBead: "ompkit-774u.12.5",
	},
	{
		id: "land-gate-verdict", title: "Land gate verdict <git dir>/omp-kit/gate-verdicts/<key>.json plus its .tmp",
		rows: [], class: "REAP", ownerKey: "pid+start", scope: "cli-run", survivesRespawn: false,
		writers: ["src/land-gate-verdict.ts"],
		cancel: "the rename publishes the record; a temp is unlinked by the writer that owns it",
		crash: "the next write of the same key removes a stale .tmp whose pid is gone; a live pid's temp is left alone",
		respawn: "a short-lived CLI writer, not a seat; the durable record is content-addressed and survives",
		terminal: { outcome: "self-heals", producer: "src/land-gate-verdict.ts pruneStaleTemps" },
		census: null, noCensus: "records live under each repository's git dir and are bounded by pruneGateVerdicts; no global census path", ownerBead: "ompkit-spegq",
	},
	{
		id: "land-tip-lock", title: "Land tip lock <git dir>/omp-kit/land-tip.lock (pid, owner, since)",
		rows: [], class: "RELEASE", ownerKey: "pid", scope: "cli-run", survivesRespawn: false,
		writers: ["src/land.ts"],
		cancel: "the land releases the lock in a finally after publication or refusal, and only when the file still names its pid",
		crash: "a dead holder pid is reclaimed by the next land; the file carries pid, owner and start time for the refusal text",
		respawn: "a short-lived CLI lock, not a seat",
		terminal: { outcome: "released", producer: "src/land.ts acquireLandTipLock release" },
		census: null, noCensus: "one file per repository git dir; a stale one is reclaimed on the next land", ownerBead: "ompkit-r8opa",
	},
	{
		id: "land-fleet-lock", title: "Repository/branch land slot <state>/land-fleet/land-<sha256>.lock and holder keyed by normalized push address plus target branch, with an old machine-wide compatibility check",
		rows: [], class: "RELEASE", ownerKey: "pid+token", scope: "cli-run", survivesRespawn: false,
		writers: ["src/land-fleet-lock.ts"],
		cancel: "the land releases the flock and removes its holder record in underFleetLandLock's finally",
		crash: "the kernel releases the flock when the holder dies; the next land overwrites the stale holder record",
		respawn: "a short-lived CLI lock, not a seat",
		terminal: { outcome: "released", producer: "src/land-fleet-lock.ts underFleetLandLock release" },
		census: null, noCensus: "one lock and holder record per repository/branch slot under <state>/land-fleet/, plus the old machine-wide lock probed without keeping it; the next holder overwrites a stale record", ownerBead: "ompkit-auqbu",
	},
	{
		id: "kit-execution-receipt", title: "Native Kit activation evidence in the composer state directory",
		rows: [], class: "RELEASE", ownerKey: "pid+start+session", scope: "child-process", survivesRespawn: false,
		writers: ["src/kit-load-receipt.ts"],
		cancel: "The extension retires its own activation receipt at session switch or orderly shutdown.",
		crash: "A dead or reused PID invalidates the receipt. The next activation with that PID atomically replaces it.",
		respawn: "A new process must publish its own receipt from its own current native activation.",
		terminal: { outcome: "released", producer: "src/kit-load-receipt.ts retireKitLoad on OMP shutdown or session switch" },
		census: null, noCensus: "Diagnostic evidence only; reader checks the exact live process incarnation and journal before using it.",
		ownerBead: "ompkit-2pkp1.1",
	},
	{
		id: "browser-orphan-chrome", title: "Headless Chrome under a dead broker session",
		rows: [10], class: "REAP", ownerKey: "ppid", scope: "child-process", survivesRespawn: false,
		writers: ["src/browser-doctor.ts"],
		cancel: "the broker closes its browsers at teardown",
		crash: "the browser doctor classes Chrome under a dead session ORPHAN and kills only the recorded pid",
		respawn: "not applicable: a browser belongs to its broker session",
		terminal: { outcome: "reaped", producer: "omp-kit browser doctor" },
		census: null, noCensus: "no persisted record: orphans are found from the process table by omp-kit doctor --scope browsers", ownerBead: null,
	},
	{
		id: "harness-orphan-server", title: "Kit harness servers left at ppid 1 (mock-model.mjs, external-live.mjs)",
		rows: [11], class: "REAP", ownerKey: "ppid", scope: "child-process", survivesRespawn: false,
		writers: ["src/scratch.ts"],
		cancel: "the test that started the server stops it",
		crash: "the scratch reaper kills a harness server at ppid 1 older than one hour",
		respawn: "not applicable",
		terminal: { outcome: "reaped", producer: "omp-kit scratch apply (killOrphan)" },
		census: "harness-orphans", ownerBead: "ompkit-7e9g.1",
	},
	{
		id: "e2e-pgid-file", title: "e2e process-group file (LIMIT_PGID_FILE)",
		rows: [12], class: "REAP", ownerKey: "process-group", scope: "child-process", survivesRespawn: false,
		writers: ["external: scripts/limit-process-tree.sh, scripts/e2e-live.sh"],
		cancel: "e2e-live.sh kills the recorded group when the run ends",
		crash: "the file lives in the run's scratch dir and goes with it",
		respawn: "not applicable: a test harness",
		terminal: { outcome: "reaped", producer: "omp-kit scratch apply (the owning scratch dir)" },
		census: null, noCensus: "lives inside a scratch dir; counted by scratch-seat-dir", ownerBead: null,
	},
	{
		id: "kit-temp-names", title: "Kit temp files and harness .owner files named with process.pid",
		rows: [13], class: "REAP", ownerKey: "pid", scope: "cli-run", survivesRespawn: false,
		writers: [
			"src/cli.ts", "src/diagnostics.ts", "src/disk-stage.ts", "src/fleet-guard/board-reservations.ts", "src/fleet-lessons.ts", "src/fleet-watch.ts", "src/full-test-runner.ts", "src/integrations.ts",
			"src/mechanical-admission.ts", "src/mutations.ts", "src/omp-recert.ts", "src/omp-source-cache.ts", "src/omp-watch.ts", "src/service-launcher.ts", "src/service.ts",
		],
		cancel: "each writer renames or removes its temp file in the same call",
		crash: "a leftover temp file sits in repo scratch or the state root and is reaped with it; src/service-launcher.ts's sits in <prefix>/service and the next ensureServiceLauncher removes one whose pid is gone",
		respawn: "the pid is only part of a unique name; no owner is inferred from it",
		terminal: { outcome: "reaped", producer: "omp-kit scratch apply, or the writer's own rename" },
		census: null, noCensus: "a name, not an ownership record: nothing reads the pid back", ownerBead: null,
	},
	{
		id: "history-remove-owner", title: "history_remove_apply.py recovery owner (pid, process_start, nonce)",
		rows: [15], class: "RELEASE", ownerKey: "pid+start", scope: "cli-run", survivesRespawn: false,
		writers: ["external: omp-kit-orchestration skill scripts/history_remove_apply.py"],
		cancel: "the operator run clears its owner record when it finishes",
		crash: "a dead owner falls through to recovery",
		respawn: "operator-invoked, not a seat",
		terminal: { outcome: "self-heals", producer: "history_remove_apply.py recovery path" },
		census: null, noCensus: "the writer lives in the chief skill, outside this repository", ownerBead: null,
	},
	{
		id: "ternwatch-state-temp", title: "ternwatch_lite.py state temp file named with the pid",
		rows: [17], class: "REAP", ownerKey: "pid", scope: "cli-run", survivesRespawn: false,
		writers: ["external: omp-kit-orchestration skill scripts/ternwatch_lite.py"],
		cancel: "the script renames the temp file over its state file",
		crash: "a leftover temp file is reaped with its scratch dir",
		respawn: "a one-shot script",
		terminal: { outcome: "reaped", producer: "omp-kit scratch apply" },
		census: null, noCensus: "the writer lives in the chief skill, outside this repository", ownerBead: null,
	},
	{
		id: "selftest-pid-state", title: "git_converge, sitrep, idle_wait, afw-index and cc self-test pid files and $$ temp names",
		rows: [18], class: "REAP", ownerKey: "pid", scope: "cli-run", survivesRespawn: false,
		writers: ["external: omp-kit scripts/git_converge.py, scripts/sitrep.sh, scripts/idle_wait_selftest.py, scripts/afw-index.sh, scripts/cc"],
		cancel: "each one-shot script removes its file when it exits",
		crash: "leftovers sit in scratch or the git dir and are reaped or taken over like the converge lock",
		respawn: "one-shot processes",
		terminal: { outcome: "reaped", producer: "omp-kit scratch apply; git_converge.py stale-lock path" },
		census: null, noCensus: "writers live in the private tracker repo's scripts", ownerBead: null,
	},
	{
		id: "rch-job-lease", title: "rch job leases job-leases/rchw-*.json and the rchw-*.recovery.lock pile",
		rows: [20], class: "RELEASE", ownerKey: "wrapper-pid+birth", scope: "external-tool", survivesRespawn: false,
		writers: ["external: rch binary (~/.local/state/rch/job-leases); read by src/rch-cycle.ts"],
		cancel: "the wrapper marks its lease terminal_acknowledged when the build ends",
		crash: "a lease whose wrapper is dead and that is not terminal is recovered by rch from its recovery record",
		respawn: "the wrapper is a child of the seat's shell and dies with it",
		terminal: { outcome: "released", producer: "rch: terminal_acknowledged lease or a recover-consumed marker" },
		census: "rch-leases", ownerBead: "ompkit-774u.12.3",
	},
	{
		id: "ntm-watcher-lock", title: "ntm watcher locks ~/.local/state/ntm/watcher-<session>.lock (plain pid)",
		rows: [21], class: "RELEASE", ownerKey: "pid", scope: "external-tool", survivesRespawn: false,
		writers: ["external: ntm binary"],
		cancel: "ntm removes the lock when its watcher stops",
		crash: "unknown: no source on disk; a lock whose pid is gone is stale",
		respawn: "a watcher process, not a seat",
		terminal: { outcome: "released", producer: "ntm" },
		census: "ntm-watcher-locks", ownerBead: "ompkit-774u.12.4",
	},
	{
		id: "detached-process-groups", title: "omp eval kernels and DAP adapters started as detached process groups",
		rows: [24], class: "REAP", ownerKey: "process-group", scope: "child-process", survivesRespawn: false,
		writers: ["external: omp src/eval/kernel-base.ts, src/dap/client.ts"],
		cancel: "omp kills each group at session teardown",
		crash: "[INFERENCE] a seat that dies without teardown leaves its groups running",
		respawn: "the groups belong to the dead process, not the successor",
		terminal: { outcome: "reaped", producer: "none observed" },
		census: null, noCensus: "no recorded identity: groups cannot be attributed to a seat from the process table", ownerBead: null,
	},
	{
		id: "omp-temp-names", title: "omp internal temp names with process.pid (settings, gc, update, skill descriptions, blob broker)",
		rows: [25], class: "REAP", ownerKey: "pid", scope: "external-tool", survivesRespawn: false,
		writers: ["external: omp settings.ts, gc-cli.ts, update-cli.ts, skill-descriptions.ts, blob-broker"],
		cancel: "omp renames or removes each temp file in the same call",
		crash: "a leftover temp file is reaped with the system temp dir",
		respawn: "the pid is only part of a unique name",
		terminal: { outcome: "reaped", producer: "omp (temp-name hygiene)" },
		census: null, noCensus: "a name, not an ownership record, in a tool outside this repository", ownerBead: null,
	},
	{
		id: "rch-baseline-atomic-tmp", title: "rch socket baseline atomic-write temp rch-socket-ino.json.<pid>.tmp",
		rows: [], class: "REAP", ownerKey: "pid", scope: "cli-run", survivesRespawn: false,
		writers: ["src/diagnostics.ts"],
		cancel: "the write renames the temp onto the baseline in the same call, or removes it on failure",
		crash: "a crash between write and rename leaves a <pid>.tmp orphan; the next successful write sweeps stale tmps first",
		respawn: "the pid names only a unique temp file, never the owner",
		terminal: { outcome: "reaped", producer: "writeRchSocketBaseline stale-tmp sweep" },
		census: null, noCensus: "transient temp name: gone after rename except for crash orphans the sweep reaps", ownerBead: "ompkit-774u.12",
	},
	{
		id: "report-atomic-tmp", title: "report inject atomic-write temp <report>.<pid>.<rand>.tmp",
		rows: [], class: "REAP", ownerKey: "pid", scope: "cli-run", survivesRespawn: false,
		writers: ["src/report-inject-job.ts"],
		cancel: "atomicReplace renames the temp onto the report in the same call, or unlinks it on failure",
		crash: "a crash between write and rename leaves a <pid>.<rand>.tmp orphan; the next run sweeps stale tmps first",
		respawn: "the pid names only a unique temp file, never the owner",
		terminal: { outcome: "reaped", producer: "atomicReplace stale-tmp sweep" },
		census: null, noCensus: "transient temp name: gone after rename except for crash orphans the sweep reaps", ownerBead: "ompkit-774u.12",
	},
	{
		id: "composer-state", title: "Seat composer state ~/.local/state/omp-kit/composer/<sha1(session file)>.json (writer pid, empty, idle) and its <record>.<pid>.tmp",
		rows: [], class: "REHOME", ownerKey: "agent+session", scope: "seat", survivesRespawn: true,
		writers: ["extensions/kit-composer-state.ts", "extensions/kit-composer-state.session-start-only.ts"],
		cancel: "the extension clears its timer and removes its record at session_shutdown",
		crash: "a crash can leave a record or temp file; startup reaps files older than 15 s from dead writers. The reader falls back to the fail-closed screen check if the record is stale or its writer is dead",
		respawn: "keyed by the seat's session file, so the successor that resumes the session rewrites the same record with its own pid at session start",
		terminal: { outcome: "self-heals", producer: "extensions/kit-composer-state.ts startup reap and clean shutdown removal" },
		census: null, noCensus: "one small record per seat session; samples every 5 s and at turn boundaries, writes on change or every 10 s as a heartbeat", ownerBead: "ompkit-hznvg",
	},
	{
		id: "native-seat-state", title: "Native seat records and agent identity sidecars under the kit-seat state directory",
		rows: [], class: "REHOME", ownerKey: "agent+session", scope: "seat", survivesRespawn: true,
		writers: ["extensions/kit-seat.ts"],
		cancel: "session_shutdown clears the poll timer and removes the seat record and its identity sidecar; a session switch removes the old pair when the new record is published",
		crash: "a crash can leave a record, sidecar, or temporary file. Readers reject stale records and ignore temporary files; agent admission refuses an identity that does not match the record. Inbox claims reconcile without replay",
		respawn: "the record path follows the session file realpath (pane ID only as fallback), not the writer PID; a successor publishes a new sidecar and record for its own incarnation",
		terminal: { outcome: "self-heals", producer: "extensions/kit-seat.ts publishes at session_start, reconciles inbox claims on drain, and retires its record at session_shutdown" },
		census: null, noCensus: "the ownership doctor has no native seat-state collector; the sender checks record freshness and the identity binding before admission", ownerBead: "ompkit-5197gm.20",
	},
	{
		id: "goal-state", title: "Seat goal state ~/.local/state/omp-kit/goal-state/<sha1(session file)[:16]>.json (schema, mode, goal id, status, writer pid, written_at) and its <record>.<pid>.tmp",
		rows: [], class: "REHOME", ownerKey: "agent+session", scope: "seat", survivesRespawn: true,
		writers: ["extensions/kit-goal-state.ts"],
		cancel: "the extension removes every record it wrote at session_shutdown",
		crash: "a crashed seat leaves its record and possibly a <record>.<pid>.tmp; self_restart trusts a record only when it names the same goal and is strictly newer than the journal's pause, so a stale record falls back to the journal",
		respawn: "keyed by the seat's session file, so the successor that resumes the session rewrites the same record on its next goal_updated",
		terminal: { outcome: "self-heals", producer: "extensions/kit-goal-state.ts rewrite on goal_updated, removal at shutdown" },
		census: null, noCensus: "one small record per live seat session, rewritten in place on goal changes; nothing accumulates to count", ownerBead: "ompkit-2un74",
	},
	{
		id: "inbox-wake-cursor", title: "Seat mail-wake cursor ~/.local/state/omp-kit/inbox-wake/<agent>.<sha1(project)[:12]>.json (schema, agent, project, delivery-event cursor, at) and its <record>.<pid>.tmp, plus WOKEN_INPROCESS appends to ~/.local/state/omp-kit/mail-wake.jsonl",
		rows: [], class: "REHOME", ownerKey: "agent+project", scope: "seat", survivesRespawn: true,
		writers: ["extensions/kit-inbox-wake.ts"],
		cancel: "session_shutdown clears the future poll timer only; it does not delete the durable cursor and does not cancel an in-flight poll or clean its temp file",
		crash: "a crash between writeFileSync and renameSync leaves <record>.<pid>.tmp in HOME state; nothing reaps it, and the durable cursor keeps its last renamed value",
		respawn: "the cursor is keyed by agent and project digest, not pid or session, so a successor resumes from it; the poll advances the cursor after enqueueing a followUp, before the seat consumes it, so a wake lost to an Esc or a crash before consumption is not resent (MAILWAKE1.2 Esc limit)",
		terminal: { outcome: "self-heals", producer: "extensions/kit-inbox-wake.ts renames a fresh cursor on each poll that sees new delivery events" },
		census: null, noCensus: "one small cursor per agent and project, rewritten in place; a ledger row records an enqueue (WOKEN_INPROCESS), not a delivery or consumption", ownerBead: "ompkit-uk9wn.2",	},
	{
		id: "kitlib-tmp", title: "kitlib owned temp dirs <root>/<label>.<pid>.<rand> with a key=value .owner (pid, label, repo, created, bead)",
		rows: [], class: "REAP", ownerKey: "pid", scope: "cli-run", survivesRespawn: false,
		writers: ["src/kitlib/tmp.ts"],
		cancel: "the creator calls cleanup(); a per-process registry removes every live dir at exit and on SIGHUP, SIGINT and SIGTERM",
		crash: "only SIGKILL or power loss leaves the dir; the scratch reaper reaps a kitlib-shaped dir in system temp whose pid is dead (or reused after created) with no open file descriptors",
		respawn: "the pid names the creating process, never a seat; a finished run is reapable",
		terminal: { outcome: "reaped", producer: "kitlib cleanup at exit/signal, else the scratch reaper's kitlib branch (ompkit-army3)" },
		census: null, noCensus: "one dir per live creator, removed by its creator; only SIGKILL leftovers persist and the reaper's plan lists them", ownerBead: "ompkit-41l85",
	},
	{
		id: "kitlib-io-temp", title: "kitlib atomic replace temp files .<name>.<pid>.<12 hex>.tmp beside the target",
		rows: [], class: "REAP", ownerKey: "pid", scope: "cli-run", survivesRespawn: false,
		writers: ["src/kitlib/io.ts"],
		cancel: "atomicReplaceBytes renames the temp onto the target in the same call, or removes it (only while its name still names that file) on any failure before the rename",
		crash: "a crash between create and rename leaves a .<name>.<pid>.<hex>.tmp orphan beside the target; owners that sweep stale tmps (report-inject-job) remove it, others leave it to the repo's scratch hygiene",
		respawn: "the pid names only a unique temp file, never the owner",
		terminal: { outcome: "reaped", producer: "atomicReplaceBytes rename or failure cleanup" },
		census: null, noCensus: "transient temp name: gone after rename except for crash orphans", ownerBead: "ompkit-67i70",
	},
	{
		id: "loop-close-state", title: "Loop-close dedup state <state root>/loop-close.json (filed and updated gap-bead ids) and loop-close-runs.jsonl, written through <record>.tmp-<pid>",
		rows: [], class: "REHOME", ownerKey: "pid", scope: "service", survivesRespawn: true,
		writers: ["src/loop-close.ts"],
		cancel: "no cancel: the daily run rewrites loop-close.json in place; deleting it only loses dedup and may refile gaps",
		crash: "a crash between writeFileSync and renameSync leaves loop-close.json.tmp-<pid>; the durable file keeps its last renamed value and the next run writes its own tmp name",
		respawn: "the state is keyed by the state-root path, not pid or session, so the next daily run resumes the same dedup map; the pid names only the atomic-write temp",
		terminal: { outcome: "self-heals", producer: "src/loop-close.ts saveState on every run, plus loop-close-runs.jsonl appends" },
		census: null, noCensus: "one small dedup map plus one appended run row per state root, rewritten in place; nothing accumulates to count", ownerBead: "ompkit-1ra0d.211",
	},
	{
		id: "land-lease", title: "Conveyor land lease <git-common-dir>/omp-kit/land-lease.json (pid, process start, bead, acquired at)",
		rows: [], class: "RELEASE", ownerKey: "pid+start", scope: "cli-run", survivesRespawn: false,
		writers: ["src/bead-pipeline.ts"],
		cancel: "the land station unlinks the file when the qualify-to-push window ends, including when land refuses",
		crash: "the next acquire takes a hold whose pid is dead, reused or zombie (probeIncarnation); an unreadable record is removed and the acquire retries",
		respawn: "the holder is the pipeline process, not a seat; a new process finds the old pid dead and takes the lease",
		terminal: { outcome: "released", producer: "src/bead-pipeline.ts releaseLandLease at the end of the land station" },
		census: null, noCensus: "one lock file per repository git common dir, removed when the land window ends; a leftover is a dead holder's file and the next acquire reclaims it", ownerBead: "ompkit-odae1",
	},
	{
		id: "release-lease", title: "Release lease <git dir>/omp-kit/release-lease-<prefix>.json (pid, process start, issuer, expiry)",
		rows: [], class: "RELEASE", ownerKey: "pid+start", scope: "service", survivesRespawn: false,
		writers: ["src/release-lease.ts"],
		cancel: "the holder's release() renames the record aside and restores any foreign record, reporting RELEASED or RELEASE_LEASE_LOST and never deleting a foreign record",
		crash: "an expired record whose owner is provably dead is claimed once by an atomic rename, so exactly one winner proceeds; an unreadable expiry, an unanswerable probe or a digest mismatch is RELEASE_LEASE_INVALID and the lease stays held",
		respawn: "the record names a pid and its start time, so a respawned issuer is a different owner and must wait, or claim only when the old owner is provably dead",
		terminal: { outcome: "released", producer: "src/release-lease.ts release() on the controller exit path in src/release-controller.ts" },
		census: null, noCensus: "one lease per release prefix, not a population to count; a leftover is a dead holder's file and the next acquire reclaims it", ownerBead: null,
	},
	{
		id: "runtime-sandbox", title: "Isolated runtime sandboxes omp-kit-runtime.<pid>.<6> with a .owner marker under the runtime temp root",
		rows: [], class: "REAP", ownerKey: "pid", scope: "cli-run", survivesRespawn: false,
		writers: ["src/runtime.ts"],
		cancel: "runIsolated removes the private root in its finally once the child exit is observed; an interrupt with an unconfirmed exit retains the dir and its .owner",
		crash: "a crashed run leaves the sandbox dir and its .owner; the next runIsolated's reapRuntimeSandboxes removes entries past the ten-minute grace whose creating pid is gone (ESRCH; EPERM counts as alive), and the scratch reaper can reap the leftover .owner dir",
		respawn: "the pid names the creating run process, never a seat; a finished run is reapable",
		terminal: { outcome: "reaped", producer: "reapRuntimeSandboxes on the next runIsolated, else the scratch reaper" },
		census: null, noCensus: "one dir per live run, removed by its creator; only crash leftovers persist until the next run or the reaper", ownerBead: "ompkit-grska",
	},
	{
		id: "brief-cache-refresh", title: "Brief contract cache latest-<hash>.json and transient temp files in ~/.local/state/omp-kit/brief-cache",
		rows: [], class: "RELEASE", ownerKey: "pid", scope: "cli-run", survivesRespawn: false,
		writers: ["src/brief.ts"],
		cancel: "writeBriefCache renames its unique <target>.<pid>.<time>.<random>.tmp into latest-<hash>.json; a completed CLI run leaves no process-owned record",
		crash: "a crash before rename leaves an orphan .tmp file in the cache dir; nothing cleans those temp files today and cache readers ignore them (removeDeadBriefCaches removes only dead-repo latest-*.json)",
		respawn: "each CLI run uses its current process.pid for the temp filename; the cache itself is content-addressed by repo/rev/kit and is re-read by a successor",
		terminal: { outcome: "self-heals", producer: "src/brief.ts writeBriefCache renameSync; no terminal record is written" },
		census: null, noCensus: "cache files are an optional read-through optimization under the per-user state dir; no doctor census reads them",
		ownerBead: "ompkit-lanespawn1-y96sp8",
	},
	{
		id: "ovnfs-reap-state", title: "OVNFS reaper state $XDG_STATE_HOME/omp-kit/ovnfs-reap.json (order, completed cursor, receipt) and its .ovnfs-reap.json.<pid>.<rand>.tmp",
		rows: [], class: "REHOME", ownerKey: "pid", scope: "service", survivesRespawn: true,
		writers: ["src/checkout-reap-service.ts"],
		cancel: "no cancel: every run rewrites the durable cursor in place; a completed checkout is removed from order and appended to completed",
		crash: "a crash between writeSync and renameSync leaves a .ovnfs-reap.json.<pid>.<rand>.tmp beside the target; the durable cursor keeps its last renamed value and the next run writes its own temp name",
		respawn: "keyed by the state-root path, not pid or session; the next reaper run resumes the same order and completed cursor, and the pid names only the atomic-write temp",
		terminal: { outcome: "self-heals", producer: "src/checkout-reap-service.ts writeReapState after each completed row" },
		census: null, noCensus: "one cursor per state root, rewritten in place; each run's receipt is a separate record", ownerBead: "ompkit-4ssfue.3",
	},
];

/** Entries that account for an inventory row, for the coverage test and the doctor's row lookup. */
export function entriesForRow(row: number): OwnershipEntry[] {
	return OWNERSHIP_REGISTRY.filter(entry => entry.rows.includes(row));
}
