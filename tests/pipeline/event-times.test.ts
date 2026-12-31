/**
 * FLOORMETRICS1 (ompkit-pb8jl): every pipeline ledger event carries two parallel arrays aligned
 * with `events`: `eventWallTimes` is the raw ISO-8601 UTC wall observation captured at append
 * (backward or forward), and `eventTimes` is a nondecreasing ISO-8601 UTC ordering stamp
 * `max(raw wall, prior high-water)`, never elapsed time. Neither field establishes duration;
 * actual elapsed time belongs to FLOORMETRICS2 from captured monotonic endpoints in one
 * established comparable clock domain, else UNKNOWN.
 *
 * The module under test is loaded through PIPELINE_MODULE, so a planted box runs this same file
 * against the parent commit's src/bead-pipeline.ts, where eventTimes does not exist and the
 * optional-chained length and equality assertions fail.
 */
import { expect, test } from "bun:test";
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { digestFrontendBuild, frontendAdmissionGate, frontendCriteriaDigest, frontendVerifyGate, type FrontendGateLedger } from "../../src/frontend-gate.ts";
import { INTERRUPTED, markInterrupted, type InterruptibleLedger } from "../../src/pipeline-interrupted.ts";
import { probeIncarnation, safePid, type Incarnation, type Probe } from "../../src/kitlib/proc.ts";
import { run as kitRun, type RunResult } from "../../src/kitlib/run.ts";
import { makeHarness } from "./harness.ts";
import type { Harness } from "./harness.ts";

const moduleSpec = process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts";
const mod = (await import(moduleSpec)) as typeof import("../../src/bead-pipeline.ts");
const moduleUrl = new URL(moduleSpec, import.meta.url).href;
const procUrl = new URL("../../src/kitlib/proc.ts", import.meta.url).href;

const DISK_WAIT = { PIPELINE_DISK_NEED_BYTES: "1024", PIPELINE_FAKE_FREE_BYTES: "0" };
const RED_MAIN = { KIT_LAND_RC: "1", KIT_LAND_TEXT: "RED MAIN andon: main-role FAIL" };
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function flags(h: Harness, bead: string): Record<string, string | true> {
	return { "--bead": bead, "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, "--board-channel": "testchan" };
}

function ledgerOf(h: Harness, bead: string): PipelineLedger {
	return JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineLedger;
}

const FG_IDS = Array.from({ length: 30 }, (_, index) => `F${String(index)}`);

function frontendParentFiles(): Record<string, string> {
	const html = "<!doctype html><title>control</title>\n";
	const beat = (finding: string) => ({ finding, evidence: "ledger row + sha", turningPoint: "owner decided", cost: "one day", visual: "before/after panel" });
	const doc = {
		version: 1,
		buildDir: "dist",
		story: { thesis: "A thin front end earns trust before it ships.", beats: [beat("one"), beat("two"), beat("three")] },
		questionsNotAsked: [{ question: "who signs in first?", answer: "not relevant: single-owner tool" }],
		foundations: Object.fromEntries(FG_IDS.map((id) => [id, { choice: "default", verifier: { argv: ["true"], timeoutMs: Math.ceil(fixtureDeadlineS(2) * 1000) } }])),
	};
	const criteriaDigest = frontendCriteriaDigest(Buffer.from(JSON.stringify(doc, null, 2)));
	const results = Object.fromEntries(FG_IDS.map((id) => [id, { kind: "verifier", argv: ["true"], exit: 0, outputSha256: "sha256:0" }]));
	const sealed = {
		version: 1, check: "frontend-foundations check.mjs", buildDir: "dist",
		buildDigest: digestFrontendBuild([{ path: "index.html", bytes: Buffer.from(html) }]),
		criteriaDigest, buildFiles: 1, results,
	};
	return { "dist/index.html": html, "frontend.foundations.json": JSON.stringify(doc, null, 2), "frontend.evidence.json": JSON.stringify(sealed, null, 2) };
}

function installInterruptFakes(h: Harness): void {
	renameSync(join(h.bin, "omp-kit"), join(h.bin, "omp-kit.base"));
	writeFileSync(join(h.bin, "omp-kit"), `#!/bin/sh
D="${h.dir}"
case "$1" in
	release)
		if [ -f "$D/block-release" ]; then touch "$D/release-started"; while [ ! -f "$D/release-go" ]; do sleep 0.02; done; fi
		exit 0;;
	land)
		echo "land $*" >> "$D/land.log"
		if [ -f "$D/block-land" ]; then touch "$D/land-blocked"; exec python3 -c 'import os, sys, time
while not os.path.exists(sys.argv[1]): time.sleep(0.02)
sys.exit(143)' "$D/land-go"; fi;;
esac
exec "$D/bin/omp-kit.base" "$@"
`);
	chmodSync(join(h.bin, "omp-kit"), 0o755);
}

async function waitUntil(what: string, check: () => boolean, seconds = fixtureDeadlineS(30)): Promise<void> {
	const deadline = Date.now() + seconds * 1000;
	while (!check()) {
		if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
		await Bun.sleep(25);
	}
}

async function startDriver(h: Harness, bead: string): Promise<{ recorded: Incarnation; exited: Promise<RunResult> }> {
	const pidFile = join(h.dir, "run.pid");
	const code = `import { writeFileSync } from "node:fs";
const { incarnationSync } = await import(${JSON.stringify(procUrl)});
const seen = incarnationSync(process.pid);
if (seen === null) throw new Error("driver incarnation unavailable");
writeFileSync(${JSON.stringify(pidFile)}, JSON.stringify(seen));
const m = await import(${JSON.stringify(moduleUrl)});
const r = await m.runBeadPipeline({ bead: ${JSON.stringify(bead)}, repo: ${JSON.stringify(h.repo)}, parent: ${JSON.stringify(h.parent)}, resultDir: ${JSON.stringify(h.resultDir)}, boardChannel: "testchan" });
console.log(JSON.stringify(r));`;
	const exited = kitRun(["bun", "-e", code], { env: h.env, deadline_s: fixtureDeadlineS(90) });
	await waitUntil("driver pid", () => existsSync(pidFile));
	return { recorded: JSON.parse(readFileSync(pidFile, "utf8")) as Incarnation, exited };
}

async function stopDriver(recorded: Incarnation): Promise<void> {
	const probe = await probeIncarnation(recorded);
	if (probe.state !== "live") throw new Error(`refusing driver SIGTERM: incarnation is ${probe.state} (${probe.evidence.reason})`);
	process.kill(safePid(recorded.pid), "SIGTERM");
}

type IncarnationProbe = (recorded: Incarnation) => Promise<Probe>;

async function waitDriverStopped(recorded: Incarnation, seconds = fixtureDeadlineS(30), probe: IncarnationProbe = (value) => probeIncarnation(value)): Promise<void> {
	const deadline = performance.now() + seconds * 1000;
	for (;;) {
		const current = await probe(recorded);
		if (current.state === "dead" || current.state === "zombie" || current.state === "reused") return;
		if (performance.now() > deadline) throw new Error(`timed out waiting for the signalled driver to stop: state=${current.state} (${current.evidence.reason})`);
		await Bun.sleep(25);
	}
}

async function finishInterruptionCleanup(
	h: Harness,
	driver: { recorded: Incarnation; exited: Promise<RunResult> },
	signalled: boolean,
	waitStopped: (recorded: Incarnation) => Promise<void> = waitDriverStopped,
): Promise<{ result: RunResult | null; error: unknown }> {
	writeFileSync(join(h.dir, "block-release"), "");
	writeFileSync(join(h.dir, "release-go"), "");
	let error: unknown = null;
	let result: RunResult | null = null;
	try {
		if (signalled) await waitStopped(driver.recorded);
	} catch (caught) {
		error = caught;
	} finally {
		writeFileSync(join(h.dir, "land-go"), "");
		result = await driver.exited;
	}
	return { result, error };
}

/** Assert events/eventTimes are lockstep with ISO-8601 UTC nondecreasing times, and eventWallTimes mirrors legacy nulls plus raw ISO wall time. */
function expectTimed(ledger: PipelineLedger, legacy = 0): void {
	expect(ledger.eventTimes?.length).toBe(ledger.events.length);
	expect(ledger.eventWallTimes?.length).toBe(ledger.events.length);
	const times = ledger.eventTimes ?? [];
	const walls = ledger.eventWallTimes ?? [];
	for (let i = 0; i < legacy; i++) {
		expect(times[i]).toBeNull();
		expect(walls[i]).toBeNull();
	}
	for (let i = legacy; i < times.length; i++) {
		const time = times[i] as string;
		expect(typeof time).toBe("string");
		expect(ISO_UTC.test(time)).toBe(true);
		expect(new Date(time).toISOString()).toBe(time);
		if (i > legacy) expect(time >= (times[i - 1] as string)).toBe(true);
		const wall = walls[i] as string;
		expect(typeof wall).toBe("string");
		expect(ISO_UTC.test(wall)).toBe(true);
		expect(new Date(wall).toISOString()).toBe(wall);
	}
}

test("a run keeps events and eventTimes aligned and nondecreasing across a same-reason deferral truncation and a resume", async () => {
	const h = await makeHarness();
	h.mkBead("kit-et1");

	const first = await h.run("run", flags(h, "kit-et1"), RED_MAIN);
	expect(first.data["state"]).toBe("DEFERRED:land-red-main");
	const deferred = ledgerOf(h, "kit-et1");
	expectTimed(deferred);
	const mark = deferred.events.length;

	// Same-reason re-defer: the tick appends an acceptance event and the deferral truncates events back to the
	// mark; eventTimes must truncate with it or the two arrays drift apart on disk.
	const second = await h.run("run", flags(h, "kit-et1"), RED_MAIN);
	expect(second.data["state"]).toBe("DEFERRED:land-red-main");
	const again = ledgerOf(h, "kit-et1");
	expect(again.events.length).toBe(mark);
	expectTimed(again);

	// Resume from the deferral: only land runs again and the bead closes with aligned times.
	const done = await h.run("run", flags(h, "kit-et1"));
	expect(done.data["state"]).toBe("CLOSED");
	const closed = ledgerOf(h, "kit-et1");
	expect(closed.events.length).toBeGreaterThan(mark);
	expectTimed(closed);
}, fixtureDeadlineS(240) * 1000);

test("a legacy ledger with events but no eventTimes loads nulls up to its length then appends aligned times", async () => {
	const h = await makeHarness();
	h.mkBead("kit-et2");

	const park = await h.run("run", flags(h, "kit-et2"), DISK_WAIT);
	expect(park.data["state"]).toBe("DEFERRED:admit:disk");
	const legacy = ledgerOf(h, "kit-et2");
	legacy.events = ["hand-built legacy event one", "hand-built legacy event two"];
	delete legacy.eventTimes;
	delete legacy.eventWallTimes;
	writeFileSync(join(h.resultDir, "kit-et2.json"), JSON.stringify(legacy));

	const done = await h.run("run", flags(h, "kit-et2"));
	expect(done.data["state"]).toBe("CLOSED");
	const closed = ledgerOf(h, "kit-et2");
	expect(closed.events.slice(0, 2)).toEqual(["hand-built legacy event one", "hand-built legacy event two"]);
	expect(closed.events.length).toBeGreaterThan(2);
	expect(closed.eventTimes?.length).toBe(closed.events.length);
	expect(closed.eventTimes?.slice(0, 2)).toEqual([null, null]);
	expect(closed.eventWallTimes?.slice(0, 2)).toEqual([null, null]);
	expectTimed(closed, 2);
}, fixtureDeadlineS(240) * 1000);

test("a backward wall clock across resume keeps eventTimes nondecreasing while eventWallTimes preserves the raw earlier observation", async () => {
	const h = await makeHarness();
	h.mkBead("kit-et3");

	const park = await h.run("run", flags(h, "kit-et3"), DISK_WAIT);
	expect(park.data["state"]).toBe("DEFERRED:admit:disk");
	const persisted = "2999-01-01T00:00:00.000Z";
	const legacy = ledgerOf(h, "kit-et3");
	legacy.events = ["legacy event one", "legacy event two"];
	legacy.eventTimes = [persisted, persisted];
	legacy.eventWallTimes = [persisted, persisted];
	writeFileSync(join(h.resultDir, "kit-et3.json"), JSON.stringify(legacy));

	const before = new Date().toISOString();
	const done = await h.run("run", flags(h, "kit-et3"));
	const after = new Date().toISOString();
	expect(done.data["state"]).toBe("CLOSED");
	const closed = ledgerOf(h, "kit-et3");
	expect(closed.events.slice(0, 2)).toEqual(["legacy event one", "legacy event two"]);
	expect(closed.events.length).toBeGreaterThan(2);
	expectTimed(closed, 0);
	const ordering = closed.eventTimes ?? [];
	const walls = closed.eventWallTimes ?? [];
	for (let i = 2; i < ordering.length; i++) expect(ordering[i]).toBe(persisted);
	for (let i = 2; i < walls.length; i++) {
		const wall = walls[i] as string;
		expect(wall >= before).toBe(true);
		expect(wall <= after).toBe(true);
		expect(wall < persisted).toBe(true);
	}
}, fixtureDeadlineS(240) * 1000);

test("a forward wall-clock jump across resume preserves raw observations and advances ordering stamps without claiming elapsed time", async () => {
	const h = await makeHarness();
	h.mkBead("kit-et4");

	const park = await h.run("run", flags(h, "kit-et4"), DISK_WAIT);
	expect(park.data["state"]).toBe("DEFERRED:admit:disk");
	const persisted = "2000-01-01T00:00:00.000Z";
	const legacy = ledgerOf(h, "kit-et4");
	legacy.events = ["legacy event one", "legacy event two"];
	legacy.eventTimes = [persisted, persisted];
	legacy.eventWallTimes = [persisted, persisted];
	writeFileSync(join(h.resultDir, "kit-et4.json"), JSON.stringify(legacy));

	const before = new Date().toISOString();
	const done = await h.run("run", flags(h, "kit-et4"));
	const after = new Date().toISOString();
	expect(done.data["state"]).toBe("CLOSED");
	const closed = ledgerOf(h, "kit-et4");
	expect(closed.events.slice(0, 2)).toEqual(["legacy event one", "legacy event two"]);
	expect(closed.events.length).toBeGreaterThan(2);
	expectTimed(closed, 0);
	const ordering = closed.eventTimes ?? [];
	const walls = closed.eventWallTimes ?? [];
	for (let i = 2; i < walls.length; i++) {
		const wall = walls[i] as string;
		expect(wall >= before).toBe(true);
		expect(wall <= after).toBe(true);
		expect(wall > persisted).toBe(true);
		expect(ordering[i]).toBe(wall);
		if (i > 2) expect((ordering[i] as string) >= (ordering[i - 1] as string)).toBe(true);
	}
}, fixtureDeadlineS(240) * 1000);

test("normalizeLedger pads missing and short eventTimes with nulls and truncates a longer array", () => {
	const base = (): Record<string, unknown> => ({
		boxes: [],
		evidence: [],
		reservation: { paths: [], released: true, holder: "seat" },
		snapshots: [],
		reparents: [],
		budgets: { builder: null, reviewer: null, verifier: null },
		roles: {
			builder: { workspace: null, sawBuilderResult: false, maxTokens: null, ttsrMode: null },
			reviewer: { workspace: null, sawBuilderResult: false, maxTokens: null, ttsrMode: null },
			verifier: { workspace: null, sawBuilderResult: false, maxTokens: null, ttsrMode: null },
		},
		extensionRequested: [],
		priorBuilders: [],
		events: ["one", "two"],
	});

	const missing = mod.normalizeLedger(base() as unknown as PipelineLedger);
	expect(missing.eventTimes).toEqual([null, null]);
	expect(missing.eventWallTimes).toEqual([null, null]);

	const short = mod.normalizeLedger({ ...base(), eventTimes: [null] } as unknown as PipelineLedger);
	expect(short.eventTimes).toEqual([null, null]);
	expect(short.eventWallTimes).toEqual([null, null]);

	const longer = mod.normalizeLedger({ ...base(), eventTimes: ["2026-01-01T00:00:00.000Z", "2026-01-01T00:00:01.000Z", "2026-01-01T00:00:02.000Z"] } as unknown as PipelineLedger);
	expect(longer.eventTimes).toEqual(["2026-01-01T00:00:00.000Z", "2026-01-01T00:00:01.000Z"]);
	expect(longer.eventWallTimes).toEqual([null, null]);
});

test("markInterrupted appends aligned non-null observations to an already-timed ledger and survives normalize", () => {
	const prior = "2000-01-01T00:00:00.000Z";
	const ledger: InterruptibleLedger = { state: "BUILDING", events: ["seed"], eventTimes: [prior], eventWallTimes: [prior] };
	markInterrupted(ledger, INTERRUPTED.building, "SIGTERM");
	expect(ledger.state).toBe("DEFERRED:build-interrupted");
	expect(ledger.events.length).toBe(2);
	expect(ledger.eventTimes?.length).toBe(2);
	expect(ledger.eventWallTimes?.length).toBe(2);
	expect(ledger.eventTimes?.[1]).not.toBeNull();
	expect(ledger.eventWallTimes?.[1]).not.toBeNull();
	expect(ISO_UTC.test(ledger.eventTimes?.[1] as string)).toBe(true);
	expect(ISO_UTC.test(ledger.eventWallTimes?.[1] as string)).toBe(true);
	expect((ledger.eventTimes?.[1] as string) >= prior).toBe(true);
	const persisted = mod.normalizeLedger({
		boxes: [], evidence: [], reservation: { paths: [], released: true, holder: "seat" }, snapshots: [], reparents: [],
		budgets: { builder: null, reviewer: null, verifier: null },
		roles: {
			builder: { workspace: null, sawBuilderResult: false, maxTokens: null, ttsrMode: null },
			reviewer: { workspace: null, sawBuilderResult: false, maxTokens: null, ttsrMode: null },
			verifier: { workspace: null, sawBuilderResult: false, maxTokens: null, ttsrMode: null },
		},
		extensionRequested: [], priorBuilders: [],
		...JSON.parse(JSON.stringify(ledger)),
	} as unknown as PipelineLedger);
	expect(persisted.eventTimes?.length).toBe(2);
	expect(persisted.eventWallTimes?.length).toBe(2);
	expect(persisted.eventTimes?.[1]).toBe(ledger.eventTimes?.[1]);
	expect(persisted.eventWallTimes?.[1]).toBe(ledger.eventWallTimes?.[1]);
});

test("an actual SIGTERM interruption persists aligned non-null event wall and ordering times", async () => {
	const h = await makeHarness();
	installInterruptFakes(h);
	h.mkBead("kit-et5");
	writeFileSync(join(h.dir, "block-land"), "");
	const driver = await startDriver(h, "kit-et5");
	let signalled = false;
	let cleanup: Awaited<ReturnType<typeof finishInterruptionCleanup>> | null = null;
	try {
		await waitUntil("land child", () => existsSync(join(h.dir, "land-blocked")));
		writeFileSync(join(h.dir, "block-release"), "");
		await stopDriver(driver.recorded);
		signalled = true;
		await waitUntil("termination release", () => existsSync(join(h.dir, "release-started")));
		await waitUntil("deferred ledger", () => {
			try {
				const state = ledgerOf(h, "kit-et5").state;
				return state.startsWith("DEFERRED:") || state.startsWith("BLOCKED:");
			} catch {
				return false;
			}
		});
	} finally {
		cleanup = await finishInterruptionCleanup(h, driver, signalled);
	}
	if (cleanup?.error !== null && cleanup?.error !== undefined) throw cleanup.error;
	expect(cleanup?.result?.rc).toBe(143);
	const held = ledgerOf(h, "kit-et5");
	expect(held.state).toBe("DEFERRED:land-interrupted");
	const interruptedAt = held.events.findIndex((line) => line.includes("interrupted by SIGTERM during land"));
	expect(interruptedAt).toBeGreaterThanOrEqual(0);
	expect(held.eventTimes?.[interruptedAt]).not.toBeNull();
	expect(held.eventWallTimes?.[interruptedAt]).not.toBeNull();
	expectTimed(held, 0);
	const reloaded = mod.normalizeLedger(JSON.parse(JSON.stringify(held)) as PipelineLedger);
	expect(reloaded.eventTimes?.length).toBe(reloaded.events.length);
	expect(reloaded.eventWallTimes?.length).toBe(reloaded.events.length);
	expect(reloaded.eventTimes?.at(-1)).toBe(held.eventTimes?.at(-1));
	expect(reloaded.eventWallTimes?.at(-1)).toBe(held.eventWallTimes?.at(-1));
	expect(reloaded.eventTimes?.at(-1)).not.toBeNull();
}, fixtureDeadlineS(300) * 1000);

test("waitDriverStopped treats only dead/zombie/reused as stopped and fails explicitly on unknown or live timeout", async () => {
	const recorded: Incarnation = { pid: 2, start: "planted start" };
	const planted = (state: Probe["state"]): Probe => ({
		state,
		evidence: { pid: 2, recorded_start: "planted start", observed_start: null, stat: null, signal0: null, reason: `planted ${state}` },
	});
	for (const state of ["dead", "zombie", "reused"] as const) {
		await expect(waitDriverStopped(recorded, fixtureDeadlineS(0.05), async () => planted(state))).resolves.toBeUndefined();
	}
	for (const state of ["unknown", "live"] as const) {
		await expect(waitDriverStopped(recorded, fixtureDeadlineS(0.05), async () => planted(state))).rejects.toThrow(`state=${state}`);
	}
});

test("controlled failing cleanup still writes land-go and awaits the owned driver handle", async () => {
	const h = await makeHarness();
	let reaped = false;
	const exited = (async (): Promise<RunResult> => {
		await Promise.resolve();
		reaped = true;
		return { rc: 143 } as RunResult;
	})();
	const cleanup = await finishInterruptionCleanup(
		h,
		{ recorded: { pid: 2, start: "planted start" }, exited },
		true,
		async () => { throw new Error("planted unknown incarnation"); },
	);
	expect(String(cleanup.error)).toContain("planted unknown incarnation");
	expect(cleanup.result?.rc).toBe(143);
	expect(reaped).toBe(true);
	expect(existsSync(join(h.dir, "block-release"))).toBe(true);
	expect(existsSync(join(h.dir, "release-go"))).toBe(true);
	expect(existsSync(join(h.dir, "land-go"))).toBe(true);
});

test("successful frontend gate admission and verify append aligned raw and ordering times, not legacy nulls", async () => {
	const h = await makeHarness({ files: frontendParentFiles() });
	h.mkBead("kit-et6");
	const prior = "2000-01-01T00:00:00.000Z";
	const check = (ledger: FrontendGateLedger, before: string, after: string): void => {
		expect(ledger.events.length).toBe(2);
		expect(ledger.eventTimes?.length).toBe(2);
		expect(ledger.eventWallTimes?.length).toBe(2);
		expect(ledger.eventTimes?.[0]).toBe(prior);
		const stamp = ledger.eventTimes?.[1] as string;
		const wall = ledger.eventWallTimes?.[1] as string;
		expect(ISO_UTC.test(stamp)).toBe(true);
		expect(stamp >= prior).toBe(true);
		expect(ISO_UTC.test(wall)).toBe(true);
		expect(wall >= before && wall <= after).toBe(true);
		expect(wall).toBe(ledger.frontendGate?.at);
		expect(stamp).toBe(wall);
	};
	const admitLedger: FrontendGateLedger = { bead: "kit-et6", repo: h.repo, parent: h.parent, paths: ["site/index.html"], events: ["seed"], eventTimes: [prior], eventWallTimes: [prior] };
	const beforeAdmit = new Date().toISOString();
	const admitted = await frontendAdmissionGate(admitLedger, h.env, fixtureDeadlineS(60));
	const afterAdmit = new Date().toISOString();
	expect(admitted.ok).toBe(true);
	check(admitLedger, beforeAdmit, afterAdmit);

	const verifyLedger: FrontendGateLedger = { bead: "kit-et6", repo: h.repo, parent: h.parent, paths: ["site/index.html"], events: ["seed"], eventTimes: [prior], eventWallTimes: [prior] };
	const beforeVerify = new Date().toISOString();
	const verified = await frontendVerifyGate(verifyLedger, h.env, h.repo, h.parent, fixtureDeadlineS(60));
	const afterVerify = new Date().toISOString();
	expect(verified).toBeNull();
	check(verifyLedger, beforeVerify, afterVerify);
}, fixtureDeadlineS(300) * 1000);
