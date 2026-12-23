/** LOCKAFTERPUSH1 (ompkit-x9msas.117): fleet + repo-tip locks release only after verified
 * push readback AND a durable exact receipt; crash recovery resumes the real close path once.
 *
 * Ten focused tests, each selected with its literal `-t` anchor from the approved plan.
 */
// Affected-test source dependencies: src/land.ts src/land-close.ts src/land-published-receipt.ts
import { expect, test } from "bun:test";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, rmSync, unlinkSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { PIPELINE_LAND_ENV } from "../../src/land.ts";
import { fleetLandLockScope, readFleetLandHolder } from "../../src/land-fleet-lock.ts";
import { landCommandWithClose } from "../../src/land-close.ts";
import type { ParsedCommand } from "../../src/cli.ts";
import { approveFixture, fakeBr, inReview, installFixtureIdentity, restoreFixtureIdentity } from "./verify-fixture.ts";
import { appendJournalRow, countTelemetryPublished, findBoundAttempts, journalLockPath, journalOwnerPath, readJournal, recordBoundTransportIntent, recordPublishedReceipt, recordTransportIntent, releaseJournalLock, resumePublishedLand, runPreTransportGate, takeJournalLock } from "../../src/land-published-receipt.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";
import { exactParentRun, exactParentSetup, type ExactParentSetup } from "./land-exact-parent.helpers.ts";
import { cliPath, commandEnvironment, git, remoteHead, responseCode, stringEnvironment } from "./private-index-land.helpers.ts";

const PUBLICATION_REF = "refs/heads/main";

function landEnv(setup: ExactParentSetup, sharedState: string, extra?: Record<string, string>): Record<string, string> {
	const env = commandEnvironment(setup.work, setup.hold, { amDir: setup.fakeBin, gitEnv: setup.env });
	env.XDG_STATE_HOME = sharedState;
	if (extra !== undefined) Object.assign(env, extra);
	return stringEnvironment(env);
}

function landArgv(sha: string): string[] {
	return ["bun", cliPath, "land", "--exact-parent", sha, "--apply", "--yes", "--json"];
}

function overallOf(body: Record<string, unknown>): unknown {
	const data = body.data;
	return data !== null && typeof data === "object" ? (data as Record<string, unknown>).overall : undefined;
}

function errorCodes(body: Record<string, unknown>): string[] {
	const errors = (body as { errors?: Array<{ code?: unknown }> }).errors;
	if (!Array.isArray(errors)) return [];
	return errors.map((error) => typeof error.code === "string" ? error.code : "").filter((code) => code !== "");
}

function parseBody(result: { rc: number | null; stdout: Uint8Array; stderr: Uint8Array }): { status: number; body: Record<string, unknown> } {
	const decoder = new TextDecoder();
	const text = decoder.decode(result.stdout);
	try {
		return { status: result.rc === null || result.rc < 0 ? 1 : result.rc, body: JSON.parse(text) as Record<string, unknown> };
	} catch {
		throw new Error(`land emitted invalid JSON (rc=${String(result.rc)}): ${text}\n${decoder.decode(result.stderr)}`);
	}
}

/** True once the bare origin holds the commit. Bounded so a stuck push fails loudly, not silently. */
async function pollPushObserved(bare: string, sha: string, budgetMs: number): Promise<boolean> {
	const start = Date.now();
	for (;;) {
		try {
			git(bare, ["cat-file", "-e", `${sha}^{commit}`]);
			return true;
		} catch { /* the push has not landed yet */ }
		if (Date.now() - start > budgetMs) return false;
		await Bun.sleep(100);
	}
}

function journalPath(work: string): string {
	return join(work, ".git", "omp-kit", "land-tip-events.jsonl");
}

function receiptRows(work: string): Array<Record<string, unknown>> {
	if (!existsSync(journalPath(work))) return [];
	return readFileSync(journalPath(work), "utf8").split("\n")
		.map((line) => line.trim()).filter((line) => line !== "")
		.map((line) => { try { return JSON.parse(line) as Record<string, unknown>; } catch { return null; } })
		.filter((row): row is Record<string, unknown> => row !== null && row.event === "PUBLISHED_RECEIPT");
}

/** Count exactly one push per line of the appended pre-push hook log. */
function pushLines(counter: string): string[] {
	if (!existsSync(counter)) return [];
	return readFileSync(counter, "utf8").split("\n").map((line) => line.trim()).filter((line) => line !== "");
}

/** A hook line appended after the range scan, so only a push the gate admits is counted. */
function installPushCounter(work: string, counter: string, tag: string): void {
	const hook = join(work, ".git", "hooks", "pre-push");
	appendFileSync(hook, `printf '${tag} %s\\n' "$(python3 -c 'import time;print(time.time())')" >> '${counter}'\n`);
}

/** Slow the publisher's post-push tail with the same fixture stand-in shape as fresh-gate.sh:
 * untracked scripts the checkout copy inherits, excluded from cleanliness the same way. */
function installSlowReleaseQualification(work: string): void {
	mkdirSync(join(work, "scripts"), { recursive: true });
	writeFileSync(join(work, "scripts", "release-verdict.sh"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
	writeFileSync(join(work, "scripts", "release-verdict-start.py"), "import time\ntime.sleep(8)\n");
	appendFileSync(join(work, ".git", "info", "exclude"), "scripts/release-verdict.sh\nscripts/release-verdict-start.py\n");
}

function pinCandidate(work: string, sha: string): void {
	git(work, ["update-ref", `refs/omp-kit/land-candidates/${sha}`, sha]);
}

function pinExists(work: string, sha: string): boolean {
	try {
		git(work, ["rev-parse", "--verify", `refs/omp-kit/land-candidates/${sha}`]);
		return true;
	} catch {
		return false;
	}
}

test("lock after push readback", async () => {
	const scratchDir = ownedTmp("land-lock-after-push").path;
	const sharedState = join(scratchDir, "fleet-state");
	mkdirSync(sharedState, { recursive: true });
	const setupA = exactParentSetup();
	const setupB = exactParentSetup();
	const scopeA = fleetLandLockScope(setupA.work);
	installSlowReleaseQualification(setupA.work);
	const counterA = join(scratchDir, "pushes-a.log");
	const counterB = join(scratchDir, "pushes-b.log");
	installPushCounter(setupA.work, counterA, "A");
	installPushCounter(setupB.work, counterB, "B");
	let aDone = false;
	let aEndMs = 0;
	const flightA = runFixtureAsync(landArgv(setupA.reviewed),
		{ cwd: setupA.work, env: landEnv(setupA, sharedState, { OMP_KIT_RELEASE_VERDICT: "1" }), floor_s: 90 })
		.then((result) => {
			aDone = true;
			aEndMs = Date.now();
			return result;
		});
	// A takes the fleet lock first, so B contends instead of winning the opening race.
	const lockBudgetMs = Math.round(fixtureDeadlineS(60) * 1000);
	const lockStart = Date.now();
	let aHolds = false;
	while (Date.now() - lockStart < lockBudgetMs) {
		if (readFleetLandHolder(join(sharedState, "omp-kit"), scopeA) !== null) {
			aHolds = true;
			break;
		}
		await Bun.sleep(50);
	}
	expect(aHolds).toBe(true);
	const flightB = runFixtureAsync(landArgv(setupB.reviewed),
		{ cwd: setupB.work, env: landEnv(setupB, sharedState), floor_s: 60 });
	expect(await pollPushObserved(setupA.bare, setupA.reviewed, lockBudgetMs)).toBe(true);
	const pushMs = Date.now();
	// The acceptance bound: both locks are gone and the durable row is present within 5 s of the
	// push readback, while A is still inside its 8 s post-push tail.
	let released = false;
	for (;;) {
		const locksGone = readFleetLandHolder(join(sharedState, "omp-kit"), scopeA) === null
			&& !existsSync(join(setupA.work, ".git", "omp-kit", "land-tip.lock"));
		if (locksGone && receiptRows(setupA.work).length === 1) {
			released = !aDone;
			break;
		}
		if (aDone) break;
		if (Date.now() - pushMs > 5_000) break;
		await Bun.sleep(50);
	}
	expect(released).toBe(true);
	const [resultA, resultB] = await Promise.all([flightA, flightB]);
	const parsedA = parseBody(resultA);
	const parsedB = parseBody(resultB);
	expect(parsedA.status).toBe(0);
	expect(parsedB.status).toBe(0);
	expect(overallOf(parsedA.body)).toBe("PUSHED");
	expect(overallOf(parsedB.body)).toBe("PUSHED");
	expect(remoteHead(setupA.work)).toBe(setupA.reviewed);
	expect(remoteHead(setupB.work)).toBe(setupB.reviewed);
	// The durable row names the exact push before the close finished (released was true above
	// while A was still alive), so a crash between push and close replays from it.
	const rows = receiptRows(setupA.work);
	expect(rows.length).toBe(1);
	expect(rows[0]?.candidate).toBe(setupA.reviewed);
	expect(rows[0]?.pushed_sha).toBe(setupA.reviewed);
	expect(rows[0]?.base).toBe(setupA.base);
	expect(rows[0]?.publication_ref).toBe(PUBLICATION_REF);
	expect(rows[0]?.event).toBe("PUBLISHED_RECEIPT");
	expect(rows[0]?.version).toBe(1);
	// Each repo pushed exactly once, and B's push landed while A was still in its tail: B did
	// not wait for A's post-push work.
	const pushesA = pushLines(counterA);
	const pushesB = pushLines(counterB);
	expect(pushesA.length).toBe(1);
	expect(pushesB.length).toBe(1);
	const bPushMs = Number((pushesB[0] ?? "").split(" ")[1]);
	expect(Number.isFinite(bPushMs)).toBe(true);
	expect(bPushMs < aEndMs).toBe(true);
}, Math.round(fixtureDeadlineS(120) * 1000));

test("serialize readback and crash recovery", async () => {
	const scratchDir = ownedTmp("land-lock-after-push-serialize").path;
	const sharedState = join(scratchDir, "fleet-state");
	mkdirSync(sharedState, { recursive: true });
	// Two simultaneous pushes go one after another: both publish, neither is refused, each repo
	// pushes exactly once.
	const setupA = exactParentSetup();
	const setupB = exactParentSetup();
	const counter = join(scratchDir, "pushes.log");
	installPushCounter(setupA.work, counter, "A");
	installPushCounter(setupB.work, counter, "B");
	const [resultA, resultB] = await Promise.all([
		runFixtureAsync(landArgv(setupA.reviewed), { cwd: setupA.work, env: landEnv(setupA, sharedState), floor_s: 60 }),
		runFixtureAsync(landArgv(setupB.reviewed), { cwd: setupB.work, env: landEnv(setupB, sharedState), floor_s: 60 }),
	]);
	const parsedA = parseBody(resultA);
	const parsedB = parseBody(resultB);
	expect(parsedA.status).toBe(0);
	expect(parsedB.status).toBe(0);
	expect(overallOf(parsedA.body)).toBe("PUSHED");
	expect(overallOf(parsedB.body)).toBe("PUSHED");
	expect(responseCode(parsedA.body)).toBeUndefined();
	expect(responseCode(parsedB.body)).toBeUndefined();
	const pushes = pushLines(counter);
	expect(pushes.length).toBe(2);
	const tags = pushes.map((line) => line.split(" ")[0]).sort();
	expect(tags).toEqual(["A", "B"]);
	const stamps = pushes.map((line) => Number(line.split(" ")[1]));
	expect(stamps.every((stamp) => Number.isFinite(stamp))).toBe(true);
	expect(new Set(stamps).size).toBe(2);
	// A rejected readback never publishes: no PUBLISHED telemetry, no durable receipt row.
	const setupC = exactParentSetup();
	writeFileSync(join(setupC.bare, "hooks", "pre-receive"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
	const refused = exactParentRun(setupC, setupC.reviewed);
	expect(refused.status).not.toBe(0);
	expect(overallOf(refused.body)).not.toBe("PUSHED");
	expect(receiptRows(setupC.work).length).toBe(0);
	const journalC = readJournal(setupC.work);
	expect(journalC.ok).toBe(true);
	if (journalC.ok) expect(countTelemetryPublished(journalC.lines)).toBe(0);
}, Math.round(fixtureDeadlineS(180) * 1000));

test("ordinary first land and approved pinned successor", async () => {
	const scratchDir = ownedTmp("land-lock-after-push-ordinary").path;
	const sharedState = join(scratchDir, "fleet-state");
	mkdirSync(sharedState, { recursive: true });
	const setup = exactParentSetup();
	const counter = join(scratchDir, "pushes.log");
	installPushCounter(setup.work, counter, "A");
	// Ordinary first land with no prior attempt or receipt clears the existing publication gates.
	const first = exactParentRun(setup, setup.reviewed);
	expect(overallOf(first.body)).toBe("PUSHED");
	expect(remoteHead(setup.work)).toBe(setup.reviewed);
	let journal = readJournal(setup.work);
	expect(journal.ok).toBe(true);
	if (journal.ok) {
		expect(countTelemetryPublished(journal.lines)).toBe(1);
		expect(receiptRows(setup.work).length).toBe(1);
	}
	// An approved never-pushed pinned successor built on the fresh tip still publishes.
	git(setup.work, ["fetch", "-q", "origin"]);
	git(setup.work, ["switch", "-q", "main"]);
	git(setup.work, ["reset", "-q", "--hard", "origin/main"]);
	writeFileSync(join(setup.work, "successor.txt"), "successor bytes\n");
	git(setup.work, ["add", "--", "successor.txt"]);
	git(setup.work, ["commit", "-m", "feat(land): approved pinned successor [test]"]);
	const successor = git(setup.work, ["rev-parse", "HEAD"]).trim();
	pinCandidate(setup.work, successor);
	const second = exactParentRun(setup, successor);
	expect(overallOf(second.body)).toBe("PUSHED");
	expect(remoteHead(setup.work)).toBe(successor);
	expect(pinExists(setup.work, successor)).toBe(true);
	expect(pushLines(counter).length).toBe(2);
	journal = readJournal(setup.work);
	expect(journal.ok).toBe(true);
	if (journal.ok) {
		// Telemetry counts exactly one PUBLISHED per push; receipt/intent rows are type-separated.
		expect(countTelemetryPublished(journal.lines)).toBe(2);
		expect(receiptRows(setup.work).length).toBe(2);
	}
	// Pipeline-owned close behavior is untouched: a pipeline land publishes with no close key.
	const setupP = exactParentSetup();
	const piped = await runFixtureAsync(landArgv(setupP.reviewed),
		{ cwd: setupP.work, env: landEnv(setupP, sharedState, { [PIPELINE_LAND_ENV]: "1" }), floor_s: 60 });
	const parsedP = parseBody(piped);
	expect(overallOf(parsedP.body)).toBe("PUSHED");
	const dataP = parsedP.body.data as Record<string, unknown>;
	expect("close" in dataP).toBe(false);
	const setupN = exactParentSetup();
	const normal = exactParentRun(setupN, setupN.reviewed);
	expect(overallOf(normal.body)).toBe("PUSHED");
	const dataN = normal.body.data as Record<string, unknown>;
	expect("close" in dataN).toBe(true);
}, Math.round(fixtureDeadlineS(180) * 1000));

test("pinned pre-push refusal retries once", async () => {
	const scratchDir = ownedTmp("land-lock-after-push-refusal").path;
	const sharedState = join(scratchDir, "fleet-state");
	mkdirSync(sharedState, { recursive: true });
	const setup = exactParentSetup();
	const counter = join(scratchDir, "pushes.log");
	installPushCounter(setup.work, counter, "A");
	pinCandidate(setup.work, setup.reviewed);
	// A proven pre-push refusal invokes no push: the gate fails before any transport.
	writeFileSync(join(setup.work, "scripts", "fresh-gate.sh"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
	const refused = exactParentRun(setup, setup.reviewed);
	expect(overallOf(refused.body)).not.toBe("PUSHED");
	expect(pushLines(counter).length).toBe(0);
	// The pin is not unlinked by the refusal, and no receipt authorizes recovery yet.
	expect(pinExists(setup.work, setup.reviewed)).toBe(true);
	expect(receiptRows(setup.work).length).toBe(0);
	const resumed = resumePublishedLand(setup.work, setup.reviewed, setup.base, PUBLICATION_REF);
	expect(resumed.outcome).toBe("unknown");
	// The retry clears the same gates through the one publisher path and pushes exactly once.
	writeFileSync(join(setup.work, "scripts", "fresh-gate.sh"), "#!/bin/sh\nprintf 'FRESH-GATE: GREEN commit=%s\\n' \"$2\"\n", { mode: 0o755 });
	const retried = exactParentRun(setup, setup.reviewed);
	expect(overallOf(retried.body)).toBe("PUSHED");
	expect(remoteHead(setup.work)).toBe(setup.reviewed);
	expect(pushLines(counter).length).toBe(1);
	expect(pinExists(setup.work, setup.reviewed)).toBe(true);
	expect(receiptRows(setup.work).length).toBe(1);
}, Math.round(fixtureDeadlineS(120) * 1000));

test("pinned unbound or ambiguous transport refuses", async () => {
	const scratchDir = ownedTmp("land-lock-after-push-unbound").path;
	mkdirSync(scratchDir, { recursive: true });
	// A pinned candidate with a genuinely unbound actual attempt refuses recovery: the pin alone
	// is never evidence the transport boundary was reached.
	const setupA = exactParentSetup();
	pinCandidate(setupA.work, setupA.reviewed);
	// The journal is readable (an unrelated row exists) but binds nothing for this candidate.
	expect(recordTransportIntent(setupA.work, { candidate: "unrelated", base: setupA.base, publication_ref: PUBLICATION_REF, mode: "exact-parent" })).toBe(true);
	const unbound = resumePublishedLand(setupA.work, setupA.reviewed, setupA.base, PUBLICATION_REF);
	expect(unbound.outcome).toBe("unknown");
	if (unbound.outcome === "unknown") expect(unbound.reason).toBe("no-exact-receipt");
	expect(pinExists(setupA.work, setupA.reviewed)).toBe(true);
	expect(remoteHead(setupA.work)).toBe(setupA.base);
	// A typed transport intent without terminal published proof leaves typed unresolved/in-flight
	// and never converts unknown post-transport into safe-to-push: no publisher call.
	const setupB = exactParentSetup();
	expect(recordTransportIntent(setupB.work, { candidate: setupB.reviewed, base: setupB.base, publication_ref: PUBLICATION_REF, mode: "exact-parent" })).toBe(true);
	const ambiguous = resumePublishedLand(setupB.work, setupB.reviewed, setupB.base, PUBLICATION_REF);
	expect(ambiguous.outcome).toBe("unknown");
	if (ambiguous.outcome === "unknown") expect(ambiguous.reason).toBe("no-exact-receipt");
	expect(remoteHead(setupB.work)).toBe(setupB.base);
}, Math.round(fixtureDeadlineS(60) * 1000));

test("pre-transport intent persistence refusal", async () => {
	const scratchDir = ownedTmp("land-lock-after-push-intent").path;
	const sharedState = join(scratchDir, "fleet-state");
	mkdirSync(sharedState, { recursive: true });
	const setup = exactParentSetup();
	const counter = join(scratchDir, "pushes.log");
	installPushCounter(setup.work, counter, "A");
	// A stale/unwritable journal refuses typed pre-transport with zero publisher/transport calls.
	expect(recordTransportIntent(setup.work, { candidate: "seed", base: setup.base, publication_ref: PUBLICATION_REF, mode: "exact-parent" })).toBe(true);
	chmodSync(journalPath(setup.work), 0o444);
	const refused = exactParentRun(setup, setup.reviewed);
	expect(overallOf(refused.body)).toBe("UNRUN");
	expect(errorCodes(refused.body)).toContain("PRE_TRANSPORT_INTENT_PERSIST_FAILED");
	expect(pushLines(counter).length).toBe(0);
	expect(remoteHead(setup.work)).toBe(setup.base);
	chmodSync(journalPath(setup.work), 0o644);
}, Math.round(fixtureDeadlineS(120) * 1000));

test("accepted push delayed unknown readback", async () => {
	const scratchDir = ownedTmp("land-lock-after-push-delayed").path;
	const sharedState = join(scratchDir, "fleet-state");
	mkdirSync(sharedState, { recursive: true });
	// Setup C accepts the push, then withholds a terminal readback: the post-receive hook parks
	// the ref update for 3 s and then moves the ref away, so the readback never proves the push.
	const setup = exactParentSetup();
	const scope = fleetLandLockScope(setup.work);
	installSlowReleaseQualification(setup.work);
	writeFileSync(join(setup.bare, "hooks", "post-receive"),
		"#!/bin/sh\nread old new ref\nsleep 3\ngit update-ref refs/heads/main \"$old\"\n", { mode: 0o755 });
	const counter = join(scratchDir, "pushes.log");
	installPushCounter(setup.work, counter, "A");
	let done = false;
	const flight = runFixtureAsync(landArgv(setup.reviewed),
		{ cwd: setup.work, env: landEnv(setup, sharedState, { OMP_KIT_RELEASE_VERDICT: "1" }), floor_s: 90 })
		.then((result) => {
			done = true;
			return result;
		});
	// While the readback is unresolved, both locks stay held: the fleet holder is observable.
	// Poll for the condition (holder present while the flight is pending), not a fixed duration:
	// the 3 s post-receive park is another process's clock, so fake timers cannot advance it.
	const lockBudgetMs = Math.round(fixtureDeadlineS(30) * 1000);
	const lockStart = Date.now();
	let heldDuringUnknown = false;
	while (!heldDuringUnknown && Date.now() - lockStart < lockBudgetMs && !done) {
		if (readFleetLandHolder(join(sharedState, "omp-kit"), scope) !== null) {
			heldDuringUnknown = true;
			break;
		}
		await Bun.sleep(50);
	}
	const result = parseBody(await flight);
	expect(overallOf(result.body)).toBe("UNRUN");
	expect(errorCodes(result.body)).toContain("LAND_PUBLICATION_UNVERIFIED");
	// Unknown readback is not a publication: no receipt, no PUBLISHED telemetry, push unproven.
	expect(receiptRows(setup.work).length).toBe(0);
	const journal = readJournal(setup.work);
	expect(journal.ok).toBe(true);
	if (journal.ok) expect(countTelemetryPublished(journal.lines)).toBe(0);
	// The fleet holder was observable while the readback was unresolved (the flight was still
	// pending when the holder was seen); the locks released only with the terminal outcome.
	expect(heldDuringUnknown).toBe(true);
	expect(done).toBe(true);
}, Math.round(fixtureDeadlineS(120) * 1000));

test("receipt write failure keeps locks and pushed", async () => {
	const scratchDir = ownedTmp("land-lock-after-push-receipt-fail").path;
	const sharedState = join(scratchDir, "fleet-state");
	mkdirSync(sharedState, { recursive: true });
	const setup = exactParentSetup();
	const scope = fleetLandLockScope(setup.work);
	installSlowReleaseQualification(setup.work);
	const counter = join(scratchDir, "pushes.log");
	installPushCounter(setup.work, counter, "A");
	// The pre-push hook (copied into the private checkout) swaps the journal file for a directory
	// after the pre-transport intent is already durable, so only the post-push receipt write fails.
	// A directory (EISDIR) refuses appends even as root, where a 0444 mode would not.
	appendFileSync(join(setup.work, ".git", "hooks", "pre-push"), `rm -f '${journalPath(setup.work)}' && mkdir '${journalPath(setup.work)}'\n`);
	let aDone = false;
	const flight = runFixtureAsync(landArgv(setup.reviewed),
		{ cwd: setup.work, env: landEnv(setup, sharedState, { OMP_KIT_RELEASE_VERDICT: "1" }), floor_s: 90 })
		.then((result) => {
			aDone = true;
			return result;
		});
	const lockBudgetMs = Math.round(fixtureDeadlineS(60) * 1000);
	expect(await pollPushObserved(setup.bare, setup.reviewed, lockBudgetMs)).toBe(true);
	// The push is verified on the remote but the receipt is unproven: both locks stay held while
	// the tail runs instead of releasing early.
	let heldThroughTail = false;
	const tailStart = Date.now();
	while (Date.now() - tailStart < 5_000) {
		if (aDone) break;
		if (readFleetLandHolder(join(sharedState, "omp-kit"), scope) !== null) {
			heldThroughTail = true;
			break;
		}
		await Bun.sleep(50);
	}
	const result = parseBody(await flight);
	// PUSHED truth is preserved with the exact-SHA verify route; no early release happened.
	expect(overallOf(result.body)).toBe("PUSHED");
	const data = result.body.data as Record<string, unknown>;
	const receipt = data.receipt as Record<string, unknown> | undefined;
	expect(receipt?.status).toBe("PUBLISHED_WITH_MISSING_RECEIPT");
	expect(String(receipt?.verify ?? "")).toContain(setup.reviewed);
	expect(heldThroughTail).toBe(true);
	expect(pushLines(counter).length).toBe(1);
	rmSync(journalPath(setup.work), { recursive: true, force: true });
}, Math.round(fixtureDeadlineS(120) * 1000));

test("crash cut real close one push", async () => {
	const scratchDir = ownedTmp("land-lock-after-push-crash").path;
	const sharedState = join(scratchDir, "fleet-state");
	mkdirSync(sharedState, { recursive: true });
	const setup = exactParentSetup();
	const counter = join(scratchDir, "pushes.log");
	installPushCounter(setup.work, counter, "A");
	// The reviewed commit carries the replayable box script and the bead trailer, so the real
	// verify can close it on the resume path.
	const ACCEPTANCE = "- [ ] [a] [landed] `sh scripts/t.sh` -> 16 pass 0 fail\n- [ ] [b] [landed] `sh scripts/t.sh` expect: prints 0 fail\n- [ ] [v] [live] Verification: a non-author replays.";
	git(setup.work, ["switch", "-q", "reviewed"]);
	mkdirSync(join(setup.work, "scripts"), { recursive: true });
	writeFileSync(join(setup.work, "scripts", "t.sh"), "#!/bin/sh\necho ' 16 pass'\necho ' 0 fail'\n");
	git(setup.work, ["add", "--", "scripts/t.sh"]);
	git(setup.work, ["commit", "-q", "--amend", "-m", "feat(land): reviewed exact-parent commit [test]\n\nBead: kit-1"]);
	const candidate = git(setup.work, ["rev-parse", "HEAD"]).trim();
	git(setup.work, ["switch", "-q", "main"]);
	// The cut: a pipeline land publishes and writes the durable receipt but never runs the close,
	// exactly the state a crash between durable receipt and close leaves behind.
	const cut = await runFixtureAsync(landArgv(candidate),
		{ cwd: setup.work, env: landEnv(setup, sharedState, { [PIPELINE_LAND_ENV]: "1" }), floor_s: 60 });
	const cutBody = parseBody(cut);
	expect(overallOf(cutBody.body)).toBe("PUSHED");
	expect(pushLines(counter).length).toBe(1);
	expect(remoteHead(setup.work)).toBe(candidate);
	expect(receiptRows(setup.work).length).toBe(1);
	// Cut between durable receipt and close: the exact receipt plus independently proven remote
	// ancestry authorizes the real registered close path. The proof fetches the canonical ref
	// into an isolated proof ref and verifies that ref alone, so a concurrent fetch of another
	// ref cannot swap the observation through the shared FETCH_HEAD: the proof leaves no
	// proof-ref residue and writes no proof-ref observation into FETCH_HEAD.
	const resumed = resumePublishedLand(setup.work, candidate, setup.base, PUBLICATION_REF);
	expect(resumed.outcome).toBe("already-published");
	const proofRefs = git(setup.work, ["for-each-ref", "refs/land-proof"]);
	expect(proofRefs.trim()).toBe("");
	const fetchHead = join(setup.work, ".git", "FETCH_HEAD");
	if (existsSync(fetchHead)) expect(readFileSync(fetchHead, "utf8")).not.toContain("land-proof");
	// A receipt whose subject the remote demonstrably lacks never proves, with no residue either.
	expect(recordPublishedReceipt(setup.work, { candidate: "bogus", pushed_sha: "0000000000000000000000000000000000000000", base: setup.base, publication_ref: PUBLICATION_REF, mode: "exact-parent", beads: [] })).toBe(true);
	const missing = resumePublishedLand(setup.work, "bogus", setup.base, PUBLICATION_REF);
	expect(missing.outcome).toBe("unknown");
	if (missing.outcome === "unknown") expect(missing.reason).toBe("remote-proof-failed");
	expect(git(setup.work, ["for-each-ref", "refs/land-proof"]).trim()).toBe("");
	// The resume invokes the real registered handler with the fixture tracker bound: the publisher
	// is never called, the real close runs the real verify, and the tracker close is observed with
	// exactly one remote push.
	installFixtureIdentity();
	try {
		const br = fakeBr(inReview(ACCEPTANCE), { extraBeads: [{ id: "ompkit-kup44", status: "open", assignee: null, labels: [], acceptance_criteria: "" }] });
		approveFixture("kit-1", ACCEPTANCE, setup.work, candidate);
		process.env.PATH = br.env.PATH;
		process.env.AGENT_NAME = "Peer";
		let landCalled = false;
		const parsed = { command: { name: "land" }, flags: new Map<string, string | true>([["--exact-parent", candidate], ["--apply", true], ["--yes", true]]), json: true, robot: false } as unknown as ParsedCommand;
		const second = await landCommandWithClose(parsed, undefined, {
			cwd: () => setup.work,
			land: async () => { landCalled = true; throw new Error("resume must not call the publisher"); },
		});
		expect(landCalled).toBe(false);
		expect(overallOf(second as unknown as Record<string, unknown>)).toBe("RESUMED");
		const data = second.data as Record<string, unknown>;
		const close = (data.close ?? {}) as Record<string, unknown>;
		expect(close.attempted).toBe(true);
		expect(close.closed).toBe(true);
		expect(close.code).toBe("CLOSED");
		expect(close.bead).toBe("kit-1");
		expect(br.state("kit-1").status).toBe("closed");
		expect(pushLines(counter).length).toBe(1);
		expect(remoteHead(setup.work)).toBe(candidate);
	} finally {
		restoreFixtureIdentity();
	}
}, Math.round(fixtureDeadlineS(180) * 1000));

test("old wrong subject receipt refuses", async () => {
	const scratchDir = ownedTmp("land-lock-after-push-stale").path;
	mkdirSync(scratchDir, { recursive: true });
	// An old/wrong-subject row never authorizes recovery: wrong candidate, wrong base, wrong ref.
	const setup = exactParentSetup();
	expect(recordPublishedReceipt(setup.work, { candidate: "deadbeef", pushed_sha: "deadbeef", base: setup.base, publication_ref: PUBLICATION_REF, mode: "exact-parent", beads: [] })).toBe(true);
	for (const [candidate, base, ref] of [
		[setup.reviewed, setup.base, PUBLICATION_REF],
		["deadbeef", "wrong-base", PUBLICATION_REF],
		["deadbeef", setup.base, "refs/heads/other"],
	] as Array<[string, string, string]>) {
		const refused = resumePublishedLand(setup.work, candidate, base, ref);
		expect(refused.outcome).toBe("unknown");
		if (refused.outcome === "unknown") expect(refused.reason).toBe("no-exact-receipt");
	}
	// A journal with an unknown version row refuses instead of misreading it.
	const setupV = exactParentSetup();
	expect(recordTransportIntent(setupV.work, { candidate: "seed", base: setupV.base, publication_ref: PUBLICATION_REF, mode: "exact-parent" })).toBe(true);
	appendFileSync(journalPath(setupV.work), `${JSON.stringify({ version: 99, kind: "published-receipt" })}\n`);
	const unknownVersion = resumePublishedLand(setupV.work, setupV.reviewed, setupV.base, PUBLICATION_REF);
	expect(unknownVersion.outcome).toBe("unknown");
	if (unknownVersion.outcome === "unknown") expect(unknownVersion.reason).toBe("unknown-version");
	// A torn journal (no trailing newline) fails closed instead of authorizing from a prefix.
	const setupT = exactParentSetup();
	expect(recordPublishedReceipt(setupT.work, { candidate: setupT.reviewed, pushed_sha: setupT.reviewed, base: setupT.base, publication_ref: PUBLICATION_REF, mode: "exact-parent", beads: [] })).toBe(true);
	appendFileSync(journalPath(setupT.work), `{"version": 2, "kind": "published-receipt", "candidate": "torn`);
	const torn = resumePublishedLand(setupT.work, setupT.reviewed, setupT.base, PUBLICATION_REF);
	expect(torn.outcome).toBe("unknown");
	if (torn.outcome === "unknown") expect(torn.reason).toBe("truncated-journal");
	// A complete malformed record fails typed corrupt instead of being skipped as no-prior-intent:
	// the valid intent above it must not authorize transport.
	const setupM = exactParentSetup();
	expect(recordTransportIntent(setupM.work, { candidate: setupM.reviewed, base: setupM.base, publication_ref: PUBLICATION_REF, mode: "exact-parent" })).toBe(true);
	appendFileSync(journalPath(setupM.work), `not json at all\n`);
	const malformed = readJournal(setupM.work);
	expect(malformed.ok).toBe(false);
	if (!malformed.ok) expect(malformed.reason).toBe("corrupt");
	const malformedResume = resumePublishedLand(setupM.work, setupM.reviewed, setupM.base, PUBLICATION_REF);
	expect(malformedResume.outcome).toBe("unknown");
	if (malformedResume.outcome === "unknown") expect(malformedResume.reason).toBe("corrupt-journal");
	const malformedGate = runPreTransportGate(setupM.work, { candidate: setupM.reviewed, base: setupM.base, publication_ref: PUBLICATION_REF, mode: "exact-parent" });
	expect(malformedGate.outcome).toBe("intent-failed");
}, Math.round(fixtureDeadlineS(60) * 1000));

test("journal lock ownership survives delayed holder", async () => {
	const scratchDir = ownedTmp("land-lock-after-push-journal-lock").path;
	mkdirSync(scratchDir, { recursive: true });
	const setup = exactParentSetup();
	const dir = dirname(journalPath(setup.work));
	expect(recordTransportIntent(setup.work, { candidate: "seed", base: setup.base, publication_ref: PUBLICATION_REF, mode: "exact-parent" })).toBe(true);
	// A live holder blocks a second take and a second append fail-closed, and the lock is untouched.
	const tokenA = takeJournalLock(dir);
	if (typeof tokenA !== "string") throw new Error("expected the first lock holder to hold a token");
	expect(takeJournalLock(dir)).toBeNull();
	expect(appendJournalRow(setup.work, { version: 1, event: "TRANSPORT_INTENT", at: new Date(0).toISOString(), elapsed_ms: 0, candidate: "blocked", base: setup.base, publication_ref: PUBLICATION_REF, mode: "exact-parent" })).toBe(false);
	expect(existsSync(journalLockPath(dir))).toBe(true);
	expect(readFileSync(journalOwnerPath(dir), "utf8")).toBe(tokenA);
	// A wrong token never releases: only the owner can release.
	expect(releaseJournalLock(dir, "not-the-owner")).toBe(false);
	expect(existsSync(journalLockPath(dir))).toBe(true);
	// A stale owner is never taken over: age cannot prove the holder is dead, so the lock stays
	// and the aged holder's own release still works.
	const aged = new Date(Date.now() - 120_000);
	utimesSync(journalOwnerPath(dir), aged, aged);
	expect(takeJournalLock(dir)).toBeNull();
	expect(existsSync(journalLockPath(dir))).toBe(true);
	expect(releaseJournalLock(dir, tokenA)).toBe(true);
	expect(existsSync(journalLockPath(dir))).toBe(false);
	// An empty owner and a missing owner are both unknown ownership: fail closed, never resurrect.
	const tokenC = takeJournalLock(dir);
	if (typeof tokenC !== "string") throw new Error("expected a holder after the clean release");
	writeFileSync(journalOwnerPath(dir), "");
	expect(takeJournalLock(dir)).toBeNull();
	expect(existsSync(journalLockPath(dir))).toBe(true);
	expect(releaseJournalLock(dir, tokenC)).toBe(false);
	expect(releaseJournalLock(dir, "")).toBe(true);
	expect(existsSync(journalLockPath(dir))).toBe(false);
	const tokenD = takeJournalLock(dir);
	if (typeof tokenD !== "string") throw new Error("expected a holder for the missing-owner case");
	try {
		unlinkSync(journalOwnerPath(dir));
	} catch {
		throw new Error("expected an owner file to remove");
	}
	expect(takeJournalLock(dir)).toBeNull();
	expect(existsSync(journalLockPath(dir))).toBe(true);
	expect(releaseJournalLock(dir, tokenD)).toBe(false);
	// Releasing a lock that is not held fails; the blocked append wrote nothing, so the journal
	// holds exactly the seed row.
	expect(releaseJournalLock(dir, "no-such-holder")).toBe(false);
	const journal = readJournal(setup.work);
	expect(journal.ok).toBe(true);
	if (journal.ok) {
		const intents = journal.lines.filter((line) => line !== null && typeof line === "object" && (line as Record<string, unknown>).candidate === "blocked");
		expect(intents.length).toBe(0);
	}
}, Math.round(fixtureDeadlineS(60) * 1000));

test("patch bound attempt transport discriminator", async () => {
	const scratchDir = ownedTmp("land-lock-after-push-patch-bound").path;
	mkdirSync(scratchDir, { recursive: true });
	const setup = exactParentSetup();
	const gated = setup.reviewed;
	// A materialized descendant the boundary actually attempted: the transport-boundary row binds
	// these exact bytes to the gated attempt, exactly what beforePush records when converged bytes
	// differ from the gated candidate.
	git(setup.work, ["switch", "-q", "reviewed"]);
	writeFileSync(join(setup.work, "materialized.txt"), "materialized bytes\n");
	git(setup.work, ["add", "--", "materialized.txt"]);
	git(setup.work, ["commit", "-q", "-m", "feat(land): materialized attempt [test]"]);
	const materialized = git(setup.work, ["rev-parse", "HEAD"]).trim();
	git(setup.work, ["switch", "-q", "main"]);
	expect(materialized).not.toBe(gated);
	// Phase 1: the gate clears on a fresh attempt and durably records the originating intent.
	const first = runPreTransportGate(setup.work, { candidate: gated, base: setup.base, publication_ref: PUBLICATION_REF, mode: "patch" });
	expect(first.outcome).toBe("clear");
	// Phase 2: the remote demonstrably lacks the bound bytes and no receipt exists, so the gate
	// still clears: the attempt never transported.
	expect(recordBoundTransportIntent(setup.work, { attempt: gated, candidate: materialized, base: setup.base, publication_ref: PUBLICATION_REF, mode: "patch" })).toBe(true);
	const bound = readJournal(setup.work);
	expect(bound.ok).toBe(true);
	if (bound.ok) expect(findBoundAttempts(bound.lines, gated, PUBLICATION_REF).length).toBe(1);
	const retry = runPreTransportGate(setup.work, { candidate: gated, base: setup.base, publication_ref: PUBLICATION_REF, mode: "patch" });
	expect(retry.outcome).toBe("clear");
	expect(remoteHead(setup.work)).toBe(setup.base);
	// Phase 3: the bound bytes reach the remote with no receipt (crash between push and receipt).
	// The gate refuses: the remote holds the attempted bytes, so absence of the original proves nothing.
	git(setup.work, ["-c", "core.hooksPath=/dev/null", "push", "-q", "origin", `${materialized}:refs/heads/main`]);
	expect(remoteHead(setup.work)).toBe(materialized);
	const ambiguous = runPreTransportGate(setup.work, { candidate: gated, base: setup.base, publication_ref: PUBLICATION_REF, mode: "patch" });
	expect(ambiguous.outcome).toBe("unresolved");
	// Phase 4: the same state with a durable exact receipt for the bound bytes is already-published
	// naming the actual push, and the isolated proof leaves no residue.
	expect(recordPublishedReceipt(setup.work, { candidate: materialized, pushed_sha: materialized, base: setup.base, publication_ref: PUBLICATION_REF, mode: "patch", beads: [] })).toBe(true);
	const published = runPreTransportGate(setup.work, { candidate: gated, base: setup.base, publication_ref: PUBLICATION_REF, mode: "patch" });
	expect(published.outcome).toBe("already-published");
	if (published.outcome === "already-published") expect(published.pushedSha).toBe(materialized);
	expect(git(setup.work, ["for-each-ref", "refs/land-proof"]).trim()).toBe("");
}, Math.round(fixtureDeadlineS(60) * 1000));

test("patch bound attempt without receipt refuses", async () => {
	const scratchDir = ownedTmp("land-lock-after-push-patch-noreceipt").path;
	mkdirSync(scratchDir, { recursive: true });
	const setup = exactParentSetup();
	const gated = setup.reviewed;
	git(setup.work, ["switch", "-q", "reviewed"]);
	writeFileSync(join(setup.work, "materialized.txt"), "materialized bytes\n");
	git(setup.work, ["add", "--", "materialized.txt"]);
	git(setup.work, ["commit", "-q", "-m", "feat(land): materialized attempt [test]"]);
	const materialized = git(setup.work, ["rev-parse", "HEAD"]).trim();
	git(setup.work, ["switch", "-q", "main"]);
	// The bound bytes are on the remote with no durable receipt: the registered handler refuses
	// typed with zero publisher calls instead of landing a second transport.
	git(setup.work, ["-c", "core.hooksPath=/dev/null", "push", "-q", "origin", `${materialized}:refs/heads/main`]);
	expect(recordTransportIntent(setup.work, { candidate: gated, base: setup.base, publication_ref: PUBLICATION_REF, mode: "patch" })).toBe(true);
	expect(recordBoundTransportIntent(setup.work, { attempt: gated, candidate: materialized, base: setup.base, publication_ref: PUBLICATION_REF, mode: "patch" })).toBe(true);
	let landCalled = false;
	const parsed = { command: { name: "land" }, flags: new Map<string, string | true>([["--exact-parent", gated], ["--apply", true], ["--yes", true]]), json: true, robot: false } as unknown as ParsedCommand;
	const refused = await landCommandWithClose(parsed, undefined, {
		cwd: () => setup.work,
		land: async () => { landCalled = true; throw new Error("refusal must not call the publisher"); },
	});
	expect(landCalled).toBe(false);
	expect(overallOf(refused as unknown as Record<string, unknown>)).toBe("UNRUN");
	expect(errorCodes(refused as unknown as Record<string, unknown>)).toContain("UNRESOLVED_PRIOR_PUBLICATION");
	expect(remoteHead(setup.work)).toBe(materialized);
}, Math.round(fixtureDeadlineS(60) * 1000));

test("patch bound attempt resumes materialized close", async () => {
	const scratchDir = ownedTmp("land-lock-after-push-patch-close").path;
	const sharedState = join(scratchDir, "fleet-state");
	mkdirSync(sharedState, { recursive: true });
	const setup = exactParentSetup();
	const counter = join(scratchDir, "pushes.log");
	installPushCounter(setup.work, counter, "A");
	// The reviewed commit carries the replayable box script and the bead trailer, so the real
	// verify can close it on the resume path. The gated attempt is the pre-materialization sha;
	// the cut publishes different bytes, exactly the patch-mode divergence the bound row records.
	const gated = setup.reviewed;
	const ACCEPTANCE = "- [ ] [a] [landed] `sh scripts/t.sh` -> 16 pass 0 fail\n- [ ] [b] [landed] `sh scripts/t.sh` expect: prints 0 fail\n- [ ] [v] [live] Verification: a non-author replays.";
	git(setup.work, ["switch", "-q", "reviewed"]);
	mkdirSync(join(setup.work, "scripts"), { recursive: true });
	writeFileSync(join(setup.work, "scripts", "t.sh"), "#!/bin/sh\necho ' 16 pass'\necho ' 0 fail'\n");
	git(setup.work, ["add", "--", "scripts/t.sh"]);
	git(setup.work, ["commit", "-q", "--amend", "-m", "feat(land): reviewed exact-parent commit [test]\n\nBead: kit-1"]);
	const candidate = git(setup.work, ["rev-parse", "HEAD"]).trim();
	git(setup.work, ["switch", "-q", "main"]);
	expect(candidate).not.toBe(gated);
	const cut = await runFixtureAsync(landArgv(candidate),
		{ cwd: setup.work, env: landEnv(setup, sharedState, { [PIPELINE_LAND_ENV]: "1" }), floor_s: 60 });
	expect(overallOf(parseBody(cut).body)).toBe("PUSHED");
	expect(pushLines(counter).length).toBe(1);
	expect(receiptRows(setup.work).length).toBe(1);
	// The retry names the gated attempt, not the published bytes: the bound row resolves the
	// materialized close, so the real handler resumes without a second push.
	expect(recordBoundTransportIntent(setup.work, { attempt: gated, candidate, base: setup.base, publication_ref: PUBLICATION_REF, mode: "patch" })).toBe(true);
	installFixtureIdentity();
	try {
		const br = fakeBr(inReview(ACCEPTANCE), { extraBeads: [{ id: "ompkit-kup44", status: "open", assignee: null, labels: [], acceptance_criteria: "" }] });
		approveFixture("kit-1", ACCEPTANCE, setup.work, candidate);
		process.env.PATH = br.env.PATH;
		process.env.AGENT_NAME = "Peer";
		let landCalled = false;
		const parsed = { command: { name: "land" }, flags: new Map<string, string | true>([["--exact-parent", gated], ["--apply", true], ["--yes", true]]), json: true, robot: false } as unknown as ParsedCommand;
		const second = await landCommandWithClose(parsed, undefined, {
			cwd: () => setup.work,
			land: async () => { landCalled = true; throw new Error("resume must not call the publisher"); },
		});
		expect(landCalled).toBe(false);
		expect(overallOf(second as unknown as Record<string, unknown>)).toBe("RESUMED");
		const data = second.data as Record<string, unknown>;
		expect((data.pushed_sha as string)).toBe(candidate);
		const close = (data.close ?? {}) as Record<string, unknown>;
		expect(close.attempted).toBe(true);
		expect(close.closed).toBe(true);
		expect(close.code).toBe("CLOSED");
		expect(close.bead).toBe("kit-1");
		expect(br.state("kit-1").status).toBe("closed");
		expect(pushLines(counter).length).toBe(1);
		expect(remoteHead(setup.work)).toBe(candidate);
	} finally {
		restoreFixtureIdentity();
	}
}, Math.round(fixtureDeadlineS(180) * 1000));

test("oversized journal refuses typed", async () => {
	const scratchDir = ownedTmp("land-lock-after-push-oversized").path;
	mkdirSync(scratchDir, { recursive: true });
	// A journal past the total byte bound refuses typed oversized-journal: the gate fails closed
	// and the resume names the bound instead of misreading a prefix.
	const setupJ = exactParentSetup();
	mkdirSync(dirname(journalPath(setupJ.work)), { recursive: true });
	writeFileSync(journalPath(setupJ.work), "a".repeat((1 << 20) + 1));
	const readJ = readJournal(setupJ.work);
	expect(readJ.ok).toBe(false);
	if (!readJ.ok) expect(readJ.reason).toBe("oversized-journal");
	expect(runPreTransportGate(setupJ.work, { candidate: setupJ.reviewed, base: setupJ.base, publication_ref: PUBLICATION_REF, mode: "exact-parent" }).outcome).toBe("intent-failed");
	const resumeJ = resumePublishedLand(setupJ.work, setupJ.reviewed, setupJ.base, PUBLICATION_REF);
	expect(resumeJ.outcome).toBe("unknown");
	if (resumeJ.outcome === "unknown") expect(resumeJ.reason).toBe("oversized-journal");
	// A single row past the row bound refuses typed oversized-row without being parsed, even
	// beside a valid receipt for the same subject.
	const setupR = exactParentSetup();
	expect(recordPublishedReceipt(setupR.work, { candidate: setupR.reviewed, pushed_sha: setupR.reviewed, base: setupR.base, publication_ref: PUBLICATION_REF, mode: "exact-parent", beads: [] })).toBe(true);
	appendFileSync(journalPath(setupR.work), `${"x".repeat(70 * 1024)}\n`);
	const readR = readJournal(setupR.work);
	expect(readR.ok).toBe(false);
	if (!readR.ok) expect(readR.reason).toBe("oversized-row");
	expect(runPreTransportGate(setupR.work, { candidate: setupR.reviewed, base: setupR.base, publication_ref: PUBLICATION_REF, mode: "exact-parent" }).outcome).toBe("intent-failed");
	const resumeR = resumePublishedLand(setupR.work, setupR.reviewed, setupR.base, PUBLICATION_REF);
	expect(resumeR.outcome).toBe("unknown");
	if (resumeR.outcome === "unknown") expect(resumeR.reason).toBe("oversized-row");
}, Math.round(fixtureDeadlineS(60) * 1000));
