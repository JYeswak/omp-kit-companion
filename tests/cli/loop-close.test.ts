import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { run, runSync } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";
import { resolveRealBr } from "../../src/kitlib/readonly-br.ts";
import { RUN_TIME_CAPS_MS } from "../../src/service-run.ts";
import type { LoopCloseBrResult } from "../../src/loop-close.ts";
// Runtime-selected by LOOP_CLOSE_MODULE so scripts/plant-parent.sh can replay the parent module in a planted-negative run.
const { canonicalCode, duplicateMatchIds, isNonRefusalGate, parseGateTs, readLoopCloseConfig, runLoopClose } =
	await import(process.env.LOOP_CLOSE_MODULE ?? "../../src/loop-close.ts");
import { LIFECYCLE_PHASES } from "../../src/lifecycle.ts";
import { jobReceiptPath, plistPath, recordScheduledReceipt, scheduledJobOwner, scheduledReceiptPath } from "../../src/service.ts";
import { installPrefix, serviceLauncherPath } from "../../src/service-launcher.ts";

const NOW = Date.parse("2026-11-12T00:00:00Z");
const DAY_MS = 24 * 60 * 60 * 1000;

function ledgerRow(gate: string, daysAgo: number, kind = "refuse", now = NOW): string {
	return JSON.stringify({ gate, kind, ts: new Date(now - daysAgo * DAY_MS).toISOString(), event_id: `ev-${gate}-${daysAgo}` });
}

function writeOneLifecycleGap(repo: string): void {
	const manifest = "docs/lifecycle.json";
	mkdirSync(join(repo, "docs"));
	writeFileSync(join(repo, manifest), JSON.stringify({
		version: 1,
		rows: LIFECYCLE_PHASES.map(phase => ({
			phase, exit_criterion: "criterion holds", verbs: ["intake"], doc: manifest, test: manifest,
			metric: phase === "discover" ? "UNKNOWN" : "open",
		})),
	}));
}

interface FakeBead { id: string; title: string; labels: string[]; status: string }

function makeTracker(failFirstCreateMatching?: string) {
	const calls: string[][] = [];
	const beads: FakeBead[] = [];
	let seq = 0;
	let failed = false;
	const runBr = async (argv: string[]): Promise<LoopCloseBrResult> => {
		calls.push(argv);
		if (argv[0] === "create") {
			const title = String(argv[1] ?? "");
			if (failFirstCreateMatching !== undefined && !failed && title.includes(failFirstCreateMatching)) {
				failed = true;
				return { rc: 1, stdout: "", stderr: "boom" };
			}
			seq += 1;
			const id = `loop-test.${seq}`;
			const flag = argv.indexOf("-l");
			const labels = flag >= 0 ? String(argv[flag + 1] ?? "").split(",") : [];
			beads.push({ id, title, labels, status: "open" });
			return { rc: 0, stdout: JSON.stringify({ id }), stderr: "" };
		}
		if (argv[0] === "list") return { rc: 0, stdout: JSON.stringify({ issues: beads }), stderr: "" };
		return { rc: 0, stdout: "{}", stderr: "" };
	};
	const created = () => calls.filter(argv => argv[0] === "create");
	const labelOf = (call: string[]) => String(call[call.indexOf("-l") + 1] ?? "");
	return { calls, created, labelOf, runBr, beads };
}

function quietLiveback() {
	let readbacks = 0;
	return {
		readbacks: () => readbacks,
		listLiveReadbacks: async () => ["r1", "r2", "r3"],
		runLiveReadback: async () => {
			readbacks += 1;
			return { ok: true };
		},
	};
}

function readStreaks(statePath: string): Record<string, number> {
	const parsed: unknown = JSON.parse(readFileSync(statePath, "utf8"));
	if (parsed === null || typeof parsed !== "object" || !("redSince" in parsed)) return {};
	const redSince = parsed.redSince;
	if (redSince === null || typeof redSince !== "object" || Array.isArray(redSince)) return {};
	const out: Record<string, number> = {};
	for (const [name, firstSeen] of Object.entries(redSince)) {
		if (typeof firstSeen === "number" && Number.isFinite(firstSeen)) out[name] = firstSeen;
	}
	return out;
}

test("LOOPCLOSE1: quiet codes never create or refresh retirement tickets; red filing, new-code receipts and live readback still work", async () => {
	const root = ownedTmp("loop-close-test").path;
	const ledgerPath = join(root, "gate-events.jsonl");
	writeFileSync(ledgerPath, [
		ledgerRow("SILENT-OLD", 45),
		ledgerRow("SILENT-OLD", 31),
		ledgerRow("NEW-HOT", 1),
		ledgerRow("STEADY", 60),
		ledgerRow("STEADY", 29),
		ledgerRow("tool-error:unclassified", 40),
		"not-json",
		"",
	].join("\n"));
	const redSince = NOW - 25 * 60 * 60 * 1000;
	const tracker = makeTracker();
	const live = quietLiveback();
	const statePath = join(root, "kit-state", "loop-close.json");
	mkdirSync(dirname(statePath), { recursive: true });
	const legacyId = "loop-test.legacy";
	writeFileSync(statePath, JSON.stringify({ version: 1, filed: { "retire-code:SILENT-OLD": legacyId }, redSince: {} }));
	tracker.beads.push({ id: legacyId, title: "RETIRE: SILENT-OLD", labels: ["loop-close", "loop-close:retire-code:SILENT-OLD"], status: "open" });
	const deps = {
		ledgerPath, statePath, home: root, repo: root, actor: "loop-close-test",
		nowMs: NOW, runBr: tracker.runBr,
		readServiceStatus: async () => [
			{ name: "cc", red: true, redSinceMs: redSince },
			{ name: "omp-watch", red: false, redSinceMs: null },
		],
		listLiveReadbacks: live.listLiveReadbacks,
		runLiveReadback: live.runLiveReadback,
	};

	const first = await runLoopClose(deps);
	expect(first.ok).toBe(true);
	expect(tracker.calls.some(argv => argv[0] === "update" && argv[1] === legacyId)).toBe(false);
	expect(first.quietCodes).toEqual(["SILENT-OLD"]);
	expect(first.redFiled).toHaveLength(1);
	expect(first.newCodes).toEqual(["NEW-HOT"]);
	expect(first.liveReadback).toEqual({ ok: true, visited: 3, skipped: 0 });
	const titles = tracker.created().map(argv => argv[1]);
	expect(titles.some(title => title !== undefined && title.includes("SILENT-OLD"))).toBe(false);
	expect(titles.some(title => title !== undefined && title.includes("cc"))).toBe(true);
	expect(titles.some(title => title !== undefined && title.includes("STEADY"))).toBe(false);
	// Every filing carries its stable backstop label; the red key carries the incident date.
	const labels = tracker.created().map(call => tracker.labelOf(call));
	expect(labels.some(label => label === `loop-close,loop-close:red-service:cc:${new Date(redSince).toISOString().slice(0, 10)}`)).toBe(true);
	expect(first.findings).toEqual([]);
	expect(first.deadlineMs).toBeNull();

	// Losing state must not refile the red incident or adopt the legacy retirement ticket.
	rmSync(statePath);
	const second = await runLoopClose(deps);
	expect(tracker.created()).toHaveLength(1);
	expect(second.quietCodes).toEqual(["SILENT-OLD"]);
	expect(second.redFiled).toEqual([]);
	expect(tracker.calls.some(argv => argv[0] === "update" && argv[1] === legacyId)).toBe(false);
	expect(second.redUpdated).toHaveLength(1);

	const runs = readFileSync(join(root, "kit-state", "loop-close-runs.jsonl"), "utf8").trim().split("\n");
	expect(runs).toHaveLength(2);
	expect(JSON.parse(runs[0]!)).toMatchObject({ newCodes: ["NEW-HOT"] });
});

test("LOOPCLOSE1: a br failure on the 2nd create persists the 1st and never refiles it", async () => {
	const root = ownedTmp("loop-close-test").path;
	const ledgerPath = join(root, "gate-events.jsonl");
	writeFileSync(ledgerPath, "");
	const tracker = makeTracker("svc-b");
	const live = quietLiveback();
	const redSinceMs = NOW - 2 * DAY_MS;
	const deps = {
		ledgerPath, statePath: join(root, "kit-state", "loop-close.json"), home: root, repo: root, actor: "loop-close-test",
		nowMs: NOW, runBr: tracker.runBr,
		readServiceStatus: async () => [
			{ name: "svc-a", red: true, redSinceMs },
			{ name: "svc-b", red: true, redSinceMs },
		],
		listLiveReadbacks: live.listLiveReadbacks,
		runLiveReadback: live.runLiveReadback,
	};
	const first = await runLoopClose(deps);
	expect(first.redFiled).toHaveLength(1);
	expect(first.findings.some(finding => finding.startsWith("TRACKER_FILE_FAILED"))).toBe(true);
	const persisted = JSON.parse(readFileSync(deps.statePath, "utf8"));
	expect(persisted.filed).toEqual({ [`red-service:svc-a:${new Date(redSinceMs).toISOString().slice(0, 10)}`]: first.redFiled[0] });

	const second = await runLoopClose(deps);
	expect(second.redUpdated).toEqual(first.redFiled);
	expect(second.redFiled).toHaveLength(1);
	const aCreates = tracker.created().filter(argv => String(argv[1] ?? "").includes("svc-a"));
	expect(aCreates).toHaveLength(1);
});

test("LOOPCLOSE1: a truncated ledger reports observed quiet codes without filing and flags the incomplete input", async () => {
	const root = ownedTmp("loop-close-test").path;
	const ledgerPath = join(root, "gate-events.jsonl");
	const junk = "{}\n".repeat(3_000_000);
	writeFileSync(ledgerPath, `${junk}${ledgerRow("SILENT-OLD", 45)}\n${ledgerRow("NEW-HOT", 1)}\n`);
	const tracker = makeTracker();
	const live = quietLiveback();
	const result = await runLoopClose({
		ledgerPath, statePath: join(root, "kit-state", "loop-close.json"), home: root, repo: root, actor: "loop-close-test",
		nowMs: NOW, ledgerMaxBytes: 8 * 1024 * 1024, runBr: tracker.runBr,
		readServiceStatus: async () => [],
		listLiveReadbacks: live.listLiveReadbacks,
		runLiveReadback: live.runLiveReadback,
	});
	expect(result.ok).toBe(true);
	expect(tracker.created()).toEqual([]);
	expect(result.quietCodes).toEqual(["SILENT-OLD"]);
	expect(result.newCodes).toEqual(["NEW-HOT"]);
	expect(result.findings.some(finding => finding.startsWith("LEDGER_TRUNCATED"))).toBe(true);
});

test("LOOPCLOSE1: a ledger past the old 8 MiB tail cap is read whole by default for quiet-code diagnostics", async () => {
	const root = ownedTmp("loop-close-test").path;
	const ledgerPath = join(root, "gate-events.jsonl");
	// The old silent code sits at the head, 9 MB before the tail a tail-only read would keep.
	writeFileSync(ledgerPath, `${ledgerRow("SILENT-HEAD", 45)}\n${"{}\n".repeat(3_000_000)}${ledgerRow("NEW-HOT", 1)}\n`);
	const tracker = makeTracker();
	const live = quietLiveback();
	const result = await runLoopClose({
		ledgerPath, statePath: join(root, "kit-state", "loop-close.json"), home: root, repo: root, actor: "loop-close-test",
		nowMs: NOW, runBr: tracker.runBr,
		readServiceStatus: async () => [],
		listLiveReadbacks: live.listLiveReadbacks,
		runLiveReadback: live.runLiveReadback,
	});
	expect(result.findings.some(finding => finding.startsWith("LEDGER_TRUNCATED"))).toBe(false);
	expect(tracker.created()).toEqual([]);
	expect(result.quietCodes).toEqual(["SILENT-HEAD"]);
	expect(result.newCodes).toEqual(["NEW-HOT"]);
});

test("LOOPCLOSE1: live readback stops at the cap and red services without an age are findings", async () => {
	const root = ownedTmp("loop-close-test").path;
	const ledgerPath = join(root, "gate-events.jsonl");
	writeFileSync(ledgerPath, [ledgerRow("tool-error:unclassified", 40)].join("\n"));
	const tracker = makeTracker();
	let now = NOW;
	let visits = 0;
	const result = await runLoopClose({
		ledgerPath, statePath: join(root, "kit-state", "loop-close.json"), home: root, repo: root, actor: "loop-close-test",
		nowMs: NOW, capMs: 1500, clockMs: () => now,
		runBr: tracker.runBr,
		readServiceStatus: async () => [{ name: "cc", red: true, redSinceMs: null }],
		listLiveReadbacks: async () => ["r1", "r2", "r3"],
		runLiveReadback: async () => {
			visits += 1;
			now += 1000;
			return { ok: true };
		},
	});
	expect(visits).toBe(2);
	expect(result.liveReadback).toEqual({ ok: true, visited: 2, skipped: 1 });
	expect(result.deadlineMs).toBe(NOW + 1500);
	expect(result.summary).toContain("visited=2 skipped=1");
	expect(result.redFiled).toEqual([]);
	expect(result.findings.some(finding => finding.startsWith("STATUS_AGE_UNKNOWN"))).toBe(true);
});

test("LOOPCLOSE1: a red streak files once it is 24 h old, updates while red, clears on green, and rekeys on a new incident", async () => {
	const root = ownedTmp("loop-close-test").path;
	const ledgerPath = join(root, "gate-events.jsonl");
	writeFileSync(ledgerPath, [ledgerRow("tool-error:unclassified", 40)].join("\n"));
	const tracker = makeTracker();
	const live = quietLiveback();
	const statePath = join(root, "kit-state", "loop-close.json");
	let now = NOW;
	let green = false;
	const status = async () => green
		? [{ name: "cc", red: false, redSinceMs: null, succeededAtMs: now }]
		: [{ name: "cc", red: true, redSinceMs: now - 60 * 60 * 1000 }];
	const base = {
		ledgerPath, statePath, home: root, repo: root, actor: "loop-close-test",
		runBr: tracker.runBr,
		listLiveReadbacks: live.listLiveReadbacks,
		runLiveReadback: live.runLiveReadback,
		readServiceStatus: status,
	};

	// Day 1, red for an hour: the streak is recorded, nothing is filed yet.
	const day1 = await runLoopClose({ ...base, nowMs: now });
	expect(day1.redFiled).toEqual([]);
	expect(readStreaks(statePath)).toEqual({ cc: NOW - 60 * 60 * 1000 });

	// Day 2, still red: the streak is 25 h old, so one bead files under the day-1 date.
	now = NOW + DAY_MS;
	const day2 = await runLoopClose({ ...base, nowMs: now });
	expect(day2.redFiled).toHaveLength(1);
	const firstId = day2.redFiled[0]!;

	// Day 3, still red: the same incident updates, never refiles.
	now = NOW + 25 * 60 * 60 * 1000;
	const day3 = await runLoopClose({ ...base, nowMs: now });
	expect(day3.redFiled).toEqual([]);
	expect(day3.redUpdated).toEqual([firstId]);

	// Green clears the streak.
	now = NOW + 26 * 60 * 60 * 1000;
	green = true;
	const cleared = await runLoopClose({ ...base, nowMs: now });
	expect(cleared.redFiled).toEqual([]);
	expect(readStreaks(statePath)).toEqual({});

	// Red again is a new incident: a new bead once it ages past 24 h.
	green = false;
	now = NOW + 50 * 60 * 60 * 1000;
	const reRed = await runLoopClose({ ...base, nowMs: now });
	expect(reRed.redFiled).toEqual([]);
	now = NOW + 75 * 60 * 60 * 1000;
	const reAged = await runLoopClose({ ...base, nowMs: now });
	expect(reAged.redFiled).toHaveLength(1);
	expect(reAged.redFiled[0]).not.toBe(firstId);
	expect(tracker.created()).toHaveLength(2);

	// Losing state with the incident bead closed adopts the mapping without refiling.
	tracker.beads[1]!.status = "closed";
	rmSync(statePath);
	const adopted = await runLoopClose({ ...base, nowMs: now });
	expect(tracker.created()).toHaveLength(2);
	expect(adopted.redFiled).toEqual([]);
	expect(adopted.redUpdated).toEqual([]);
});

test("BEADGEN1: a red streak survives lost and unproved receipts; only a later real completion clears it", async () => {
	const scratch = ownedTmp("loop-close-receipt");
	try {
		const root = scratch.path;
		const stateHome = join(root, "state");
		const job = "skill-mine";
		const target = scheduledReceiptPath(root, job, stateHome);
		const manual = jobReceiptPath(root, job, stateHome);
		const launcher = (pid: number, path = plistPath(root, "com.omp-kit.skill-mine")) => () => ({
			code: 0, stdout: `\tpath = ${path}\n\tpid = ${pid}\n\tprogram = ${serviceLauncherPath(installPrefix(root))}\n`, stderr: "",
		});
		const owner = () => scheduledJobOwner(root, job, launcher(24), "darwin", 25, job, 24);
		const foreign = () => scheduledJobOwner(root, job, launcher(24), "darwin", 26, job, 23);
		const wrongLabel = () => scheduledJobOwner(root, job, launcher(24, plistPath(root, "com.omp-kit.cc")), "darwin", 25, job, 24);
		const ledgerPath = join(root, "gate-events.jsonl");
		const statePath = join(stateHome, "omp-kit", "loop-close.json");
		const first = NOW - 2 * DAY_MS;
		const latest = NOW - 60 * 60 * 1000;
		const tracker = makeTracker();
		const env = { ...process.env, HOME: root, XDG_STATE_HOME: stateHome };
		const close = () => runLoopClose({ home: root, repo: root, statePath, ledgerPath, actor: "fixture",
			nowMs: NOW, env, runBr: tracker.runBr, listLiveReadbacks: async () => [] });
		const receipt = (status: string, exit: number, finished: number) =>
			({ job, scheduler: "launchd", status, exit, finished_at: new Date(finished).toISOString() });
		const writeReceipt = (status: string, exit: number, finished: number) =>
			writeFileSync(target, JSON.stringify(receipt(status, exit, finished)));
		mkdirSync(dirname(target), { recursive: true });
		writeFileSync(ledgerPath, "");
		writeFileSync(statePath, JSON.stringify({ version: 1, filed: {}, redSince: { "skill-mine": first } }));
		const preservesWithoutMutation = async () => {
			const before = tracker.calls.length;
			const result = await close();
			expect(result.redFiled).toEqual([]);
			expect(result.redUpdated).toEqual([]);
			expect(tracker.calls).toHaveLength(before);
			expect(readStreaks(statePath)).toEqual({ "skill-mine": first });
		};

		await preservesWithoutMutation(); // missing receipt, including legacy state without lastFailed
		writeFileSync(target, "{broken");
		await preservesWithoutMutation();
		recordScheduledReceipt(root, job, receipt("FAILED", 1, latest), owner, stateHome);
		const filed = await close();
		expect(filed.redFiled).toHaveLength(1);
		const create = tracker.created()[0]!;
		const box = create[create.indexOf("--acceptance-criteria") + 1]!;
		const command = box.match(/replay `([^`]+)`/)?.[1];
		if (!command) throw new Error("Generated bead has no executable recovery check");
		const replay = () => run([process.execPath, ...command.split(" ").slice(1)], {
			cwd: resolve(import.meta.dir, "../.."), env, deadline_s: fixtureDeadlineS(),
		});
		expect((await replay()).rc).toBe(1);
		recordScheduledReceipt(root, job, receipt("SKIPPED-LOAD", 4, NOW), owner, stateHome);
		await preservesWithoutMutation();
		expect((await replay()).rc).toBe(1);
		recordScheduledReceipt(root, job, receipt("LOOKUP_UNAVAILABLE", 0, NOW), owner, stateHome);
		await preservesWithoutMutation();
		expect((await replay()).rc).toBe(1);
		for (const [status, code, finished] of [
			["OK", 0, latest - 1], ["OK", 0, latest],
			["FAILED", 1, latest - 1],
		] as const) {
			writeReceipt(status, code, finished);
			await preservesWithoutMutation();
			expect((await replay()).rc).toBe(1);
		}
		const beforeManual = readFileSync(target, "utf8");
		const manualSuccess = receipt("COMPLETE", 0, NOW);
		writeFileSync(manual, JSON.stringify(manualSuccess));
		recordScheduledReceipt(root, job, manualSuccess, foreign, stateHome);
		recordScheduledReceipt(root, job, manualSuccess, wrongLabel, stateHome);
		recordScheduledReceipt(root, job, manualSuccess,
			() => scheduledJobOwner(root, job, launcher(24), "darwin", 24, job, 24), stateHome);
		expect(readFileSync(target, "utf8")).toBe(beforeManual);
		expect((await replay()).rc).toBe(1);
		recordScheduledReceipt(root, job, receipt("FAILED", 1, latest + 2), owner, stateHome);
		expect((await close()).redUpdated).toEqual(filed.redFiled);
		writeReceipt("OK", 0, latest + 1); // newer than the generated command, older than the saved failure
		await preservesWithoutMutation();
		expect((await replay()).rc).toBe(1);
		const linuxOwner = () => scheduledJobOwner(root, job, () => ({
			code: 0, stdout: `MainPID=25\nFragmentPath=${join(root, ".config", "systemd", "user", `omp-kit-${job}.service`)}\n`, stderr: "",
		}), "linux", 25, job);
		recordScheduledReceipt(root, job, receipt("COMPLETE", 0, latest + 3), linuxOwner, stateHome);
		expect(JSON.parse(readFileSync(target, "utf8")).scheduler).toBe("systemd");
		expect((await replay()).rc).toBe(0);
		expect((await close()).redFiled).toEqual([]);
		expect(readStreaks(statePath)).toEqual({});
		expect(tracker.created()).toHaveLength(1);
	} finally {
		scratch.cleanup();
	}
});

test("LOOPCLOSE1: service run loop-close passes a non-null deadline and files lifecycle gaps through the fixture tracker", async () => {
	expect(RUN_TIME_CAPS_MS["loop-close"]).toBe(1_800_000);
	const root = ownedTmp("loop-close-test").path;
	const repo = join(root, "repo");
	mkdirSync(repo, { recursive: true });
	const real = resolveRealBr(process.env.PATH);
	if (!real.ok) throw new Error(real.reason);
	const bin = join(root, "bin");
	mkdirSync(bin, { recursive: true });
	symlinkSync(real.path, join(bin, "br"));
	const db = join(repo, ".beads", "beads.db");
	const childEnv: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (typeof value === "string") childEnv[key] = value;
	}
	for (const key of ["BEADS_DIR", "BEADS_JSONL", "BEADS_CACHE_DIR", "BD_DB", "BD_DATABASE", "BR_REAL", "BR_BIN", "BR_ACTOR", "BR_AGENT_NAME", "BR_OUTPUT_FORMAT"]) delete childEnv[key];
	const ledgerPath = join(root, "gate-events.jsonl");
	writeFileSync(ledgerPath, ledgerRow("SILENT-SVC", 45, "refuse", Date.now()));
	writeOneLifecycleGap(repo);
	childEnv.HOME = root;
	childEnv.XDG_STATE_HOME = join(root, ".local", "state");
	childEnv.TMPDIR = join(root, "tmp");
	mkdirSync(childEnv.TMPDIR, { recursive: true });
	childEnv.PATH = `${bin}:${childEnv.PATH ?? ""}`;
	childEnv.AGENT_NAME = "LoopCloseFixture";
	childEnv.BEADS_DB = db;
	childEnv.LOOP_CLOSE_LEDGER = ledgerPath;
	childEnv.LOOP_CLOSE_REPO = repo;
	childEnv.OMP_KIT_LOAD_OVERRIDE = "0/8";
	childEnv.OMP_KIT_TEST_LABEL_NAMESPACE = `com.omp-kit.test.loopclose${Math.random().toString(36).slice(2, 8)}`;
	const init = await run(["br", "init", "--db", join(repo, ".beads", "beads.db")], { cwd: repo, deadline_s: fixtureDeadlineS(60), env: childEnv });
	expect(init.rc).toBe(0);
	const child = await runFixtureAsync([process.execPath, resolve(import.meta.dir, "..", "..", "src", "cli.ts"), "service", "run", "loop-close", "--json"], {
		cwd: root, env: childEnv, floor_s: 60, label: "service run loop-close",
	});
	const envelope = JSON.parse(new TextDecoder().decode(child.stdout));
	expect(child.rc).toBe(0);
	expect(typeof envelope.data.deadlineMs).toBe("number");
	expect(envelope.data.deadlineMs).toBeGreaterThan(Date.now());
	expect(envelope.data.quietCodes).toEqual(["SILENT-SVC"]);
	expect(envelope.data.lifecycleFiled).toHaveLength(1);
});

test("LOOPCLOSE1 planted negative: a code that fired 29 d ago is not reported as quiet and files nothing", async () => {
	const root = ownedTmp("loop-close-test").path;
	const ledgerPath = join(root, "gate-events.jsonl");
	writeFileSync(ledgerPath, [ledgerRow("ALMOST-DUE", 29)].join("\n"));
	const tracker = makeTracker();
	const live = quietLiveback();
	const result = await runLoopClose({
		ledgerPath, statePath: join(root, "kit-state", "loop-close.json"), home: root, repo: root, actor: "loop-close-test",
		nowMs: NOW, runBr: tracker.runBr,
		readServiceStatus: async () => [],
		listLiveReadbacks: live.listLiveReadbacks,
		runLiveReadback: live.runLiveReadback,
	});
	expect(result.ok).toBe(true);
	expect(result.quietCodes).toEqual([]);
	expect(result.newCodes).toEqual([]);
	expect(tracker.created()).toEqual([]);
});

test("LOOPCLOSE1: refusal-code canonicalisation matches turnline", () => {
	expect(isNonRefusalGate("tool-error:unclassified")).toBe(true);
	expect(isNonRefusalGate("validation:phase-name-required")).toBe(true);
	expect(isNonRefusalGate("kit-flywheel-guard")).toBe(true);
	expect(isNonRefusalGate("kit-flywheel-guard:")).toBe(true);
	expect(isNonRefusalGate("RESERVATION_REQUIRED")).toBe(false);
	expect(isNonRefusalGate("dcg-denied")).toBe(false);
	expect(canonicalCode("guard-friction:WRITE_OWN_LOOKUP_UNAVAILABLE")).toBe("WRITE_OWN_LOOKUP_UNAVAILABLE");
	expect(canonicalCode("commit-refusal:RESERVATION_REQUIRED")).toBe("RESERVATION_REQUIRED");
	expect(canonicalCode("dcg-denied")).toBe("dcg");
	expect(canonicalCode("core.filesystem.rm-rf-general")).toBe("dcg");
	expect(canonicalCode("slb-caution")).toBe("slb");
	expect(canonicalCode("slb-dangerous")).toBe("slb");
	expect(canonicalCode("SOME_CODE")).toBe("SOME_CODE");
	expect(parseGateTs("2026-11-12T00:00:00Z")).toBe(NOW);
	expect(parseGateTs("2026-11-12T00:00:00")).toBe(NOW);
	expect(parseGateTs("2026-11-12T05:00:00+05:00")).toBe(NOW);
	expect(parseGateTs("not-a-date")).toBeNull();
	expect(parseGateTs("")).toBeNull();
	expect(parseGateTs(null)).toBeNull();
});

// LOOPCLOSEWIRE1 (ompkit-1ra0d.224): fleet-watch.json configures loopClose.repo
// with env override; an absent repo is UNCONFIGURED instead of a run against $HOME.
test("LOOPCLOSEWIRE1: readLoopCloseConfig reads the loopClose key with env override; absent is UNCONFIGURED", () => {
	const root = ownedTmp("loop-close-wire").path;
	const configPath = join(root, ".config", "omp-kit", "fleet-watch.json");
	mkdirSync(dirname(configPath), { recursive: true });
	const read = (config: unknown, env: Record<string, string> = {}) => {
		if (config !== null) writeFileSync(configPath, typeof config === "string" ? config : JSON.stringify(config));
		return readLoopCloseConfig(root, { OMP_KIT_FLEET_WATCH_CONFIG: configPath, ...env });
	};
	const configured = read({ loopClose: { repo: "/repo", mailTo: "lead", mailProject: "proj" } });
	expect(configured.ok).toBe(true);
	if (configured.ok) expect(configured.config).toEqual({ repo: "/repo", configPath });
	const overridden = read({ loopClose: { repo: "/repo" } }, { LOOP_CLOSE_REPO: "/env/repo" });
	expect(overridden.ok).toBe(true);
	if (overridden.ok) expect(overridden.config).toEqual({ repo: "/env/repo", configPath });
	const envOnly = read({ sessions: [] }, { LOOP_CLOSE_REPO: "/env/repo" });
	expect(envOnly.ok).toBe(true);
	if (envOnly.ok) expect(envOnly.config.repo).toBe("/env/repo");
	expect(read({ sessions: [] })).toMatchObject({ ok: false, code: "LOOP_CLOSE_UNCONFIGURED" });
	expect(read(null)).toMatchObject({ ok: false, code: "LOOP_CLOSE_UNCONFIGURED" });
	rmSync(configPath);
	expect(read(null)).toMatchObject({ ok: false, code: "LOOP_CLOSE_UNCONFIGURED" });
	for (const bad of ["{not json", "[1]", `"str"`, { loopClose: "/repo" }, { loopClose: { repo: "relative" } },
		{ loopClose: { repo: "/repo\nmore" } }]) {
		expect(read(bad)).toMatchObject({ ok: false, code: "LOOP_CLOSE_CONFIG_INVALID" });
	}
});

function wireServiceEnv(home: string, configPath: string, extra: Record<string, string> = {}): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (typeof value === "string") env[key] = value;
	}
	for (const key of ["BEADS_DIR", "BEADS_JSONL", "BEADS_CACHE_DIR", "BD_DB", "BD_DATABASE", "BR_REAL", "BR_BIN", "BR_ACTOR", "BR_AGENT_NAME", "BR_OUTPUT_FORMAT",
		"LOOP_CLOSE_REPO", "LOOP_CLOSE_LEDGER"]) delete env[key];
	return { ...env, HOME: home, XDG_STATE_HOME: join(home, ".local", "state"), TMPDIR: join(home, "tmp"),
		OMP_KIT_FLEET_WATCH_CONFIG: configPath, OMP_KIT_LOAD_OVERRIDE: "0/8",
		OMP_KIT_TEST_LABEL_NAMESPACE: `com.omp-kit.test.loopwire${Math.random().toString(36).slice(2, 8)}`, ...extra };
}

function wireServiceHome(): { home: string; bin: string } {
	const home = ownedTmp("loop-close-wire", { root: join(import.meta.dir, "../../var/agent-tmp") }).path;
	const bin = join(home, ".local", "bin");
	mkdirSync(bin, { recursive: true });
	mkdirSync(join(home, "tmp"), { recursive: true });
	writeFileSync(join(bin, "omp-kit"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
	return { home, bin };
}

// Planted negative: today's code defaults the repo to $HOME, so a keyless run files
// into the seat instead of refusing. The run/status/doctor/install assertions below
// all fail on that code (no LOOP_CLOSE_UNCONFIGURED, no UNCONFIGURED row).
test("LOOPCLOSEWIRE1: keyless service run refuses UNCONFIGURED and files nothing; status and doctor show it", () => {
	const { home } = wireServiceHome();
	const configPath = join(home, ".config", "omp-kit", "fleet-watch.json");
	mkdirSync(dirname(configPath), { recursive: true });
	writeFileSync(configPath, JSON.stringify({ sessions: [] }));
	const env = wireServiceEnv(home, configPath);
	const cli = [process.execPath, resolve(import.meta.dir, "..", "..", "src", "cli.ts")];
	const runKeyless = runSync([...cli, "service", "run", "loop-close", "--json"], { deadline_s: fixtureDeadlineS(30), cwd: home, env });
	expect(runKeyless.rc).toBe(2);
	const runEnvelope = JSON.parse(new TextDecoder().decode(runKeyless.stdout));
	expect(runEnvelope.errors[0].code).toBe("LOOP_CLOSE_UNCONFIGURED");
	expect(runEnvelope.errors[0].remediation).toContain('"loopClose"');
	expect(existsSync(join(home, ".beads"))).toBe(false);
	const status = runSync([...cli, "service", "status", "loop-close", "--json"], { deadline_s: fixtureDeadlineS(30), cwd: home, env });
	expect(status.rc).toBe(0);
	const statusRow = JSON.parse(new TextDecoder().decode(status.stdout)).data.status[0];
	expect(statusRow).toMatchObject({ name: "loop-close", state: "UNCONFIGURED", configured: "UNCONFIGURED" });
	const doctor = runSync([...cli, "service", "doctor", "loop-close", "--json"], { deadline_s: fixtureDeadlineS(30), cwd: home, env });
	const doctorEnvelope = JSON.parse(new TextDecoder().decode(doctor.stdout));
	expect(doctor.rc).toBe(1);
	expect(doctorEnvelope.data.checks.some((check: { id: string; status: string }) => check.id === "configured" && check.status === "WARN")).toBe(true);
	const install = runSync([...cli, "service", "install", "loop-close", "--plan", "--json"], { deadline_s: fixtureDeadlineS(30), cwd: home, env });
	expect(install.rc).toBe(2);
	expect(JSON.parse(new TextDecoder().decode(install.stdout)).errors[0].code).toBe("LOOP_CLOSE_UNCONFIGURED");
});

test("LOOPCLOSEWIRE1: configured service run files into its repo and never invokes retired Agent Mail", async () => {
	expect(RUN_TIME_CAPS_MS["loop-close"]).toBe(1_800_000);
	const root = ownedTmp("loop-close-wire").path;
	const repo = join(root, "repo");
	mkdirSync(repo, { recursive: true });
	writeOneLifecycleGap(repo);
	const real = resolveRealBr(process.env.PATH);
	if (!real.ok) throw new Error(real.reason);
	const bin = join(root, "bin");
	mkdirSync(bin, { recursive: true });
	symlinkSync(real.path, join(bin, "br"));
	const argvLog = join(root, "am-argv.txt");
	writeFileSync(join(bin, "am"), '#!/bin/sh\nprintf "%s\\n" "$@" > "$LOOP_CLOSE_MAIL_TRACE"\nexit 42\n', { mode: 0o755 });
	const configPath = join(root, ".config", "omp-kit", "fleet-watch.json");
	mkdirSync(dirname(configPath), { recursive: true });
	writeFileSync(configPath, JSON.stringify({ loopClose: { repo, mailTo: "lead-test", mailProject: "proj-test" } }));
	const ledgerPath = join(root, "gate-events.jsonl");
	const childEnv = wireServiceEnv(root, configPath, {
		PATH: `${bin}:${process.env.PATH ?? ""}`, AGENT_NAME: "LoopCloseWireFixture",
		BEADS_DB: join(repo, ".beads", "beads.db"), LOOP_CLOSE_LEDGER: ledgerPath,
		LOOP_CLOSE_MAIL_TRACE: argvLog,
	});
	mkdirSync(childEnv.TMPDIR, { recursive: true });
	const init = await run(["br", "init", "--db", join(repo, ".beads", "beads.db")], { cwd: repo, deadline_s: fixtureDeadlineS(60), env: childEnv });
	expect(init.rc).toBe(0);
	// The spawned CLI uses the wall clock; the fixed NOW only belongs to unit tests.
	const now = Date.now();
	writeFileSync(ledgerPath, [ledgerRow("SILENT-SVC", 45, "refuse", now), ledgerRow("NEW-HOT", 1, "refuse", now)].join("\n"));
	const child = await runFixtureAsync([process.execPath, resolve(import.meta.dir, "..", "..", "src", "cli.ts"), "service", "run", "loop-close", "--json"], {
		cwd: root, env: childEnv, floor_s: 60, label: "service run loop-close wire",
	});
	const envelope = JSON.parse(new TextDecoder().decode(child.stdout));
	expect(child.rc).toBe(0);
	expect(envelope.data.quietCodes).toEqual(["SILENT-SVC"]);
	expect(envelope.data.lifecycleFiled).toHaveLength(1);
	expect(envelope.data.newCodes).toEqual(["NEW-HOT"]);
	expect(envelope.data.findings).toEqual([]);
	expect(existsSync(argvLog)).toBe(false);
	expect(existsSync(join(repo, ".beads", "beads.db"))).toBe(true);
	expect(existsSync(join(root, ".beads"))).toBe(false);
}, fixtureDeadlineS(120) * 1_000);
// LOOPCLOSEFIX1 (ompkit-1ra0d.224 follow-up): the first live run's generated
// beads were refused by the tracker's create lint. The bodies below go through
// the real scripts/br-create-lint.py; the planted negatives are
// today's refused bodies verbatim.
test("LOOPCLOSEFIX1: generated creates pass the real br-create-lint; today's bodies are refused", async () => {
	const root = ownedTmp("loop-close-fix").path;
	const ledgerPath = join(root, "gate-events.jsonl");
	writeFileSync(ledgerPath, [
		ledgerRow("SILENT-OLD", 45),
		ledgerRow("SILENT-OLD", 31),
		ledgerRow("NEW-HOT", 1),
	].join("\n"));
	const redSince = NOW - 25 * 60 * 60 * 1000;
	const tracker = makeTracker();
	const docsDir = join(root, "docs");
	mkdirSync(docsDir, { recursive: true });
	writeFileSync(join(docsDir, "lifecycle.json"), JSON.stringify({
		version: 1,
		rows: LIFECYCLE_PHASES.map(phase => ({ phase, exit_criterion: "criterion holds", metric: "open" })),
	}));
	const statePath = join(root, "kit-state", "loop-close.json");
	const result = await runLoopClose({
		ledgerPath, statePath, home: root, repo: root, actor: "loop-close-fix",
		nowMs: NOW, runBr: tracker.runBr,
		readServiceStatus: async () => [{ name: "cc", red: true, redSinceMs: redSince }],
		listLiveReadbacks: async () => [],
	});
	expect(result.quietCodes).toEqual(["SILENT-OLD"]);
	expect(result.redFiled).toHaveLength(1);
	expect(result.lifecycleFiled.length).toBeGreaterThan(0);
	const creates = tracker.created();
	expect(creates.length).toBe(result.redFiled.length + result.lifecycleFiled.length);

	const real = resolveRealBr(process.env.PATH);
	if (!real.ok) throw new Error(real.reason);
	const bin = join(root, "bin");
	mkdirSync(bin, { recursive: true });
	symlinkSync(real.path, join(bin, "br"));
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (typeof value === "string") env[key] = value;
	}
	env.PATH = `${bin}:${env.PATH ?? ""}`;
	const trackerDir = join(root, "lint-tracker");
	mkdirSync(trackerDir, { recursive: true });
	const db = join(trackerDir, ".beads", "beads.db");
	const init = await runFixtureAsync(["br", "init", "--db", db], {
		cwd: trackerDir, floor_s: 60, label: "lint tracker init", env,
	});
	expect(init.rc).toBe(0);
	const lint = resolve(import.meta.dir, "..", "..", "scripts", "br-create-lint.py");
	const lintEnv = { ...env, BR_CREATE_REAL: real.path, BR_CREATE_PROJECT: trackerDir, BR_CREATE_DB: db };
	for (const create of creates) {
		const checked = await runFixtureAsync(["python3", lint, ...create], {
			cwd: trackerDir, floor_s: 60, label: "br-create-lint generated", env: lintEnv,
		});
		expect(checked.rc).toBe(0);
	}
	const refusedBodies = [
		'- [ ] Fill the doc for phase `discover` in docs/lifecycle.json\n- [ ] Run `bun scripts/lifecycle-check.ts --check` green\n- [ ] Close this bead when the gap row is complete',
		'- [ ] Retire the rule or hook behind `SILENT-OLD`, or record why it stays\n- [ ] Close this bead when the retirement lands',
		'- [ ] Repair or reinstall `cc` and confirm a green receipt\n- [ ] Close this bead when the service holds green',
	];
	for (const acceptance of refusedBodies) {
		const refused = await runFixtureAsync(["python3", lint, "create", "TODAY BODY", "-t", "task",
			"--description", "WHAT: today\n\nWHY: today",
			"--acceptance-criteria", acceptance, "--json", "--actor", "loop-close-fix"], {
			cwd: trackerDir, floor_s: 60, label: "br-create-lint planted negative", env: lintEnv,
		});
		expect(refused.rc).toBe(4);
		const stderr = new TextDecoder().decode(refused.stderr);
		expect(stderr).toContain("d-negative-specimen");
		expect(stderr).toContain("l-ac-phase");
	}
}, fixtureDeadlineS(120) * 1_000);

test("LOOPCLOSEDESC1: a completed gap appends one closure note without rewriting tracker context", async () => {
	const root = ownedTmp("loop-close-description").path;
	const real = resolveRealBr(process.env.PATH);
	if (!real.ok) throw new Error(real.reason);
	const env = wireServiceEnv(root, join(root, "unused-config.json"));
	mkdirSync(env.TMPDIR, { recursive: true });
	const db = join(root, ".beads", "beads.db");
	const runBr = async (argv: string[]): Promise<LoopCloseBrResult> => {
		const result = await runFixtureAsync([real.path, ...argv, "--db", db], { cwd: root, env });
		const text = new TextDecoder();
		return { rc: result.rc, stdout: text.decode(result.stdout), stderr: text.decode(result.stderr) };
	};
	const br = async (argv: string[]): Promise<string> => {
		const { rc, stdout, stderr } = await runBr(argv);
		if (rc !== 0) throw new Error(`br ${argv[0]} rc ${rc}: ${stderr}`);
		return stdout;
	};
	await br(["init"]);
	const description = "Original context: what changed, why it matters, and how to verify it.\n".repeat(6);
	const priorNotes = "Prior human note: preserve this context as well.";
	const bead = JSON.parse(await br(["create", "Launch doc gap", "--description", description, "--json"])).id;
	await br(["update", bead, "--append-notes", priorNotes]);
	const show = async () => JSON.parse(await br(["show", bead, "--json"]))[0];
	const before = await show();
	expect(before.description).toBe(description);
	expect(before.notes).toBe(priorNotes);

	const ledgerPath = join(root, "gate-events.jsonl");
	const statePath = join(root, "loop-close.json");
	const manifestPath = join(root, "lifecycle.json");
	const key = "lifecycle:launch:doc";
	writeFileSync(ledgerPath, "");
	writeFileSync(statePath, JSON.stringify({ version: 1, filed: { [key]: bead }, redSince: {} }));
	writeFileSync(manifestPath, JSON.stringify({ version: 1, rows: LIFECYCLE_PHASES.map(phase => ({
		phase, exit_criterion: "criterion holds", verbs: ["land"], doc: "doc.md", test: "test.ts", metric: "closes_7d",
	})) }));
	writeFileSync(join(root, "doc.md"), "launch doc is restored");
	writeFileSync(join(root, "test.ts"), "launch test");
	const deps = {
		ledgerPath, statePath, home: root, repo: root, actor: "loop-close-test", nowMs: NOW,
		lifecycleManifestPath: manifestPath, runBr,
		readServiceStatus: async () => [], listLiveReadbacks: async () => [],
	};

	const completed = await runLoopClose(deps);
	const after = await show();
	expect(after.description).toBe(before.description);
	expect(completed.findings).toEqual([]);
	expect(completed.lifecycleClosed).toEqual([bead]);
	expect(completed.lifecycleFiled).toEqual([]);
	const closure = after.notes.slice(priorNotes.length + 1);
	expect(after.notes).toBe(`${priorNotes}\n${closure}`);
	expect(closure).toStartWith(`The lifecycle gap \`${key}\` is closed:`);

	await runLoopClose(deps);
	const repeated = await show();
	expect(repeated.description).toBe(before.description);
	expect(repeated.notes).toBe(after.notes);
}, fixtureDeadlineS(60) * 1_000);

test("LOOPCLOSE1: a duplicate refusal naming only this job's own beads is retried as distinct; anyone else's match is not", () => {
	const stderr = "br-shim: BR_CREATE_POSSIBLE_DUPLICATE; review the open matches:\n  ompkit-k6m3b (0.60): LIFECYCLE: discover doc\n  ompkit-ksfc0 (0.55): LIFECYCLE: validate verbs\nUse --not-duplicate <id> to confirm distinct work, or --comment-target <id> to add context.\n";
	expect(duplicateMatchIds(stderr)).toEqual(["ompkit-k6m3b", "ompkit-ksfc0"]);
	// Planted negative: the trailing usage line and the header are not ids.
	expect(duplicateMatchIds("br-shim: BR_CREATE_POSSIBLE_DUPLICATE; review the open matches:\nUse --not-duplicate <id> to confirm\n")).toEqual([]);
});
