/** LANDJOURNALRECOVER1: write-time journal admission, kernel-locked rotation and recovery. */
// Affected-test source dependencies: src/land-published-receipt.ts src/land-close.ts src/commands.ts src/cli.ts
import { afterAll, beforeAll, expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { MAX_JOURNAL_BYTES, MAX_JOURNAL_LINES, MAX_ROW_BYTES, SAFETY_RESERVE_BYTES, SAFETY_RESERVE_LINES, appendJournalRow, journalLockResource, readJournal, recoverLandJournal, runPreTransportGate } from "../../src/land-published-receipt.ts";
import { runSync } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { tryPrivateLock } from "../../src/kitlib/lock.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";
import { exactParentRun, exactParentSetup } from "./land-exact-parent.helpers.ts";
import { cliPath, commandEnvironment, git, remoteHead, responseCode, stringEnvironment } from "./private-index-land.helpers.ts";

const PUBLICATION_REF = "refs/heads/main";
let stateRoot: ReturnType<typeof ownedTmp>;
let savedHome: string | undefined;
let savedXdgStateHome: string | undefined;
beforeAll(() => {
	stateRoot = ownedTmp("land-journal-recovery-state");
	savedHome = process.env.HOME;
	savedXdgStateHome = process.env.XDG_STATE_HOME;
	const home = resolve(stateRoot.path, "home");
	const xdgStateHome = resolve(stateRoot.path, "xdg-state");
	mkdirSync(home, { recursive: true });
	mkdirSync(xdgStateHome, { recursive: true });
	process.env.HOME = home;
	process.env.XDG_STATE_HOME = xdgStateHome;
});
afterAll(() => {
	if (savedHome === undefined) delete process.env.HOME;
	else process.env.HOME = savedHome;
	if (savedXdgStateHome === undefined) delete process.env.XDG_STATE_HOME;
	else process.env.XDG_STATE_HOME = savedXdgStateHome;
	stateRoot.cleanup();
});

function journalRepo(): string {
	const root = ownedTmp("land-journal-recovery").path;
	mkdirSync(root, { recursive: true });
	const init = runSync(["git", "-C", root, "init", "-q"], { deadline_s: fixtureDeadlineS(30), max_output_bytes: 1 << 16 });
	if (init.rc !== 0) throw new Error("git init failed for journal fixture");
	return root;
}

function journalPath(repo: string): string {
	return join(repo, ".git", "omp-kit", "land-tip-events.jsonl");
}

function writeJournal(repo: string, text: string): string {
	const path = journalPath(repo);
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, text);
	return path;
}

function intentRow(i: number): Record<string, unknown> {
	return {
		version: 1,
		event: "TRANSPORT_INTENT",
		at: "2026-12-30T00:00:00.000Z",
		candidate: `candidate-${String(i).padStart(8, "0")}`,
		base: `base-${String(i).padStart(8, "0")}`,
		publication_ref: PUBLICATION_REF,
		mode: "exact-parent",
		elapsed_ms: 0,
	};
}

function receiptRow(i: number): Record<string, unknown> {
	return {
		version: 1,
		event: "PUBLISHED_RECEIPT",
		at: "2026-12-30T00:00:00.000Z",
		candidate: `candidate-${String(i).padStart(8, "0")}`,
		pushed_sha: `sha-${String(i).padStart(8, "0")}`,
		base: `base-${String(i).padStart(8, "0")}`,
		publication_ref: PUBLICATION_REF,
		mode: "exact-parent",
		elapsed_ms: 0,
		beads: [],
	};
}

function telemetryRow(i: number, event: "NOT_TIP" | "PUBLISHED" | "TIP_MOVED_DURING_GATE" = "PUBLISHED"): Record<string, unknown> {
	return {
		version: 1,
		at: "2026-12-30T00:00:00.000Z",
		event,
		candidate: `candidate-${String(i).padStart(8, "0")}`,
		base: `base-${String(i).padStart(8, "0")}`,
		parent: `parent-${String(i).padStart(8, "0")}`,
		mode: "exact-parent",
		elapsed_ms: 100 + i,
		timing_ms: { gate: 20 + i, push: 30 + i },
	};
}

function jsonLine(row: Record<string, unknown>): string {
	return `${JSON.stringify(row)}\n`;
}

/** One valid telemetry line of exactly `length` bytes (newline included). */
function telemetryLineOfLength(length: number, i: number, event: "NOT_TIP" | "PUBLISHED" | "TIP_MOVED_DURING_GATE" = "PUBLISHED"): string {
	const base: Record<string, unknown> = {
		version: 1,
		event,
		at: "2026-12-30T00:00:00.000Z",
		candidate: `candidate-${String(i).padStart(8, "0")}`,
		base: `base-${String(i).padStart(8, "0")}`,
		publication_ref: PUBLICATION_REF,
		mode: "exact-parent",
		elapsed_ms: 1,
		pad: "",
	};
	const overhead = Buffer.byteLength(`${JSON.stringify(base)}\n`, "utf8");
	const padLength = length - overhead;
	if (padLength < 0) throw new Error(`telemetry row cannot be ${length} bytes`);
	const line = `${JSON.stringify({ ...base, pad: "x".repeat(padLength) })}\n`;
	if (Buffer.byteLength(line, "utf8") !== length) throw new Error(`telemetry row length drift: ${length}`);
	return line;
}

function telemetryFileOfLength(targetBytes: number): string {
	const lines: string[] = [];
	let remaining = targetBytes;
	let index = 0;
	while (remaining > 0) {
		let length = remaining > 4096 ? 4096 : remaining;
		if (remaining - length > 0 && remaining - length < 400) length = remaining;
		lines.push(telemetryLineOfLength(length, index));
		remaining -= length;
		index += 1;
	}
	return lines.join("");
}

function isSafetyLine(line: string): boolean {
	try {
		const row = JSON.parse(line) as Record<string, unknown>;
		return row.event === "TRANSPORT_INTENT" || row.event === "PUBLISHED_RECEIPT";
	} catch {
		return false;
	}
}

function lineRecords(text: string): string[] {
	return text.split("\n").filter((line) => line.trim() !== "");
}

function archiveNames(repo: string): string[] {
	const dir = dirname(journalPath(repo));
	if (!existsSync(dir)) return [];
	return readdirSync(dir).filter((name) => name.startsWith("land-tip-events.jsonl.archive-")).sort();
}

test("append refuses at the reader cap and oversized rows with zero write", () => {
	const repo = journalRepo();
	const path = writeJournal(repo, telemetryFileOfLength(MAX_JOURNAL_BYTES));
	expect(readJournal(repo).ok).toBe(true);
	const before = readFileSync(path);
	expect(appendJournalRow(repo, intentRow(1))).toBe(false);
	expect(readFileSync(path).equals(before)).toBe(true);
	expect(appendJournalRow(repo, { version: 1, event: "TRANSPORT_INTENT", pad: "x".repeat(MAX_ROW_BYTES) })).toBe(false);
	expect(readFileSync(path).equals(before)).toBe(true);
}, Math.round(fixtureDeadlineS(60) * 1000));

test("append reserves byte and line room so safety rows are never starved", () => {
	const repo = journalRepo();
	const reserveLimit = MAX_JOURNAL_BYTES - SAFETY_RESERVE_BYTES;
	const path = writeJournal(repo, telemetryFileOfLength(reserveLimit));
	expect(readJournal(repo).ok).toBe(true);
	const before = readFileSync(path);
	expect(appendJournalRow(repo, telemetryRow(900))).toBe(false);
	expect(readFileSync(path).equals(before)).toBe(true);
	expect(appendJournalRow(repo, intentRow(901))).toBe(true);
	const grown = statSync(path).size;
	expect(grown).toBeGreaterThan(reserveLimit);
	expect(grown).toBeLessThanOrEqual(MAX_JOURNAL_BYTES);
	expect(readJournal(repo).ok).toBe(true);

	const lineRepo = journalRepo();
	const linePath = writeJournal(lineRepo, `${'{"version":1}\n'.repeat(MAX_JOURNAL_LINES - SAFETY_RESERVE_LINES)}`);
	expect(readJournal(lineRepo).ok).toBe(true);
	const lineBefore = readFileSync(linePath);
	expect(appendJournalRow(lineRepo, telemetryRow(902))).toBe(false);
	expect(readFileSync(linePath).equals(lineBefore)).toBe(true);
	expect(appendJournalRow(lineRepo, intentRow(903))).toBe(true);
	expect(readJournal(lineRepo).ok).toBe(true);

	const fullLineRepo = journalRepo();
	const fullLinePath = writeJournal(fullLineRepo, `${'{"version":1}\n'.repeat(MAX_JOURNAL_LINES)}`);
	expect(readJournal(fullLineRepo).ok).toBe(true);
	const fullLineBefore = readFileSync(fullLinePath);
	expect(appendJournalRow(fullLineRepo, intentRow(904))).toBe(false);
	expect(readFileSync(fullLinePath).equals(fullLineBefore)).toBe(true);
}, Math.round(fixtureDeadlineS(60) * 1000));

test("recovery refuses corrupt, truncated, unknown and held-lock states with zero write", async () => {
	const cases: Array<{ name: string; text: string | null; reason: string }> = [
		{ name: "missing", text: null, reason: "missing" },
		{ name: "truncated", text: `${jsonLine(intentRow(1))}${jsonLine(telemetryRow(2)).slice(0, -1)}`, reason: "truncated" },
		{ name: "corrupt", text: `${jsonLine(intentRow(1))}not json at all\n`, reason: "corrupt" },
		{ name: "unknown-version", text: `${jsonLine({ version: 2, event: "TRANSPORT_INTENT" })}\n`, reason: "unknown-version" },
		{ name: "unknown-event", text: `${jsonLine(intentRow(1))}${jsonLine({ version: 1, event: "MYSTERY" })}\n`, reason: "unknown-event" },
		{ name: "oversized-row", text: `${jsonLine(intentRow(1))}${"x".repeat(MAX_ROW_BYTES + 10)}\n`, reason: "oversized-row" },
	];
	for (const entry of cases) {
		const repo = journalRepo();
		const path = journalPath(repo);
		if (entry.text !== null) writeJournal(repo, entry.text);
		const before = entry.text === null ? null : readFileSync(path);
		const archivesBefore = archiveNames(repo);
		const result = await recoverLandJournal(repo);
		expect(result.ok).toBe(false);
		if (!result.ok) expect(result.reason).toBe(entry.reason);
		if (before !== null) expect(readFileSync(path).equals(before)).toBe(true);
		else expect(existsSync(path)).toBe(false);
		expect(archiveNames(repo)).toEqual(archivesBefore);
	}

	const heldRepo = journalRepo();
	const heldPath = writeJournal(heldRepo, jsonLine(intentRow(10)) + jsonLine(telemetryRow(11)));
	const heldBefore = readFileSync(heldPath);
	const held = tryPrivateLock(journalLockResource(heldPath));
	if (held === null) throw new Error("expected to hold the journal kernel lock");
	try {
		const refused = await recoverLandJournal(heldRepo);
		expect(refused.ok).toBe(false);
		if (!refused.ok) expect(refused.reason).toBe("lock-held");
		expect(readFileSync(heldPath).equals(heldBefore)).toBe(true);
		expect(archiveNames(heldRepo)).toEqual([]);
	} finally {
		held.release();
	}
}, Math.round(fixtureDeadlineS(60) * 1000));

test("recovery compacts 401 safety rows byte-for-byte and unblocks the pre-transport gate", async () => {
	const repo = journalRepo();
	const safetyLines: string[] = [];
	for (let i = 0; i < 269; i += 1) safetyLines.push(jsonLine(intentRow(i)));
	for (let i = 0; i < 132; i += 1) safetyLines.push(jsonLine(receiptRow(1000 + i)));
	expect(safetyLines.length).toBe(401);

	const lines: string[] = [];
	let telemetryCount = 0;
	for (let index = 0; index < safetyLines.length; index += 1) {
		lines.push(safetyLines[index]!);
		if (index % 2 === 1) {
			const event = (["NOT_TIP", "PUBLISHED", "TIP_MOVED_DURING_GATE"] as const)[telemetryCount % 3]!;
			lines.push(jsonLine(telemetryRow(5000 + telemetryCount, event)));
			telemetryCount += 1;
		}
	}
	let totalBytes = Buffer.byteLength(lines.join(""));
	while (totalBytes <= MAX_JOURNAL_BYTES) {
		const event = (["NOT_TIP", "PUBLISHED", "TIP_MOVED_DURING_GATE"] as const)[telemetryCount % 3]!;
		const line = jsonLine(telemetryRow(6000 + telemetryCount, event));
		lines.push(line);
		totalBytes += Buffer.byteLength(line);
		telemetryCount += 1;
	}
	const originalText = lines.join("");
	expect(Buffer.byteLength(originalText)).toBeGreaterThan(MAX_JOURNAL_BYTES);
	const path = writeJournal(repo, originalText);
	expect(readJournal(repo).ok).toBe(false);
	const blocked = runPreTransportGate(repo, { candidate: "fresh-candidate", base: "base", publication_ref: PUBLICATION_REF, mode: "exact-parent" });
	expect(blocked.outcome).toBe("intent-failed");

	const recovered = await recoverLandJournal(repo);
	expect(recovered.ok).toBe(true);
	if (!recovered.ok) return;
	expect(recovered.preserved_rows).toBe(401);
	expect(recovered.archived_rows).toBe(telemetryCount);
	expect(recovered.archived_bytes).toBe(Buffer.byteLength(originalText));
	expect(recovered.preserved_bytes).toBe(Buffer.byteLength(safetyLines.join("")));
	expect(readFileSync(recovered.archive_path).equals(Buffer.from(originalText))).toBe(true);
	expect(archiveNames(repo).length).toBe(1);
	const compacted = readFileSync(path, "utf8");
	expect(lineRecords(compacted)).toEqual(safetyLines.map((line) => line.slice(0, -1)));
	const read = readJournal(repo);
	expect(read.ok).toBe(true);
	if (read.ok) expect(read.lines.length).toBe(401);
	const cleared = runPreTransportGate(repo, { candidate: "fresh-candidate", base: "base", publication_ref: PUBLICATION_REF, mode: "exact-parent" });
	expect(cleared.outcome).toBe("clear");
}, Math.round(fixtureDeadlineS(60) * 1000));

function parseBody(result: { rc: number | null; stdout: Uint8Array; stderr: Uint8Array }): { status: number; body: Record<string, unknown> } {
	const decoder = new TextDecoder();
	const text = decoder.decode(result.stdout);
	try {
		return { status: result.rc === null || result.rc < 0 ? 1 : result.rc, body: JSON.parse(text) as Record<string, unknown> };
	} catch {
		throw new Error(`cli emitted invalid JSON (rc=${String(result.rc)}): ${text}\n${decoder.decode(result.stderr)}`);
	}
}

function overallOf(body: Record<string, unknown>): unknown {
	const data = body.data;
	return data !== null && typeof data === "object" ? (data as Record<string, unknown>).overall : undefined;
}

function pushLines(counter: string): string[] {
	if (!existsSync(counter)) return [];
	return readFileSync(counter, "utf8").split("\n").map((line) => line.trim()).filter((line) => line !== "");
}

test("blocked land recovers through the CLI verb without losing a receipt or repeating a push", async () => {
	const scratch = ownedTmp("land-journal-recovery-land").path;
	mkdirSync(scratch, { recursive: true });
	const counter = join(scratch, "pushes.log");
	const setup = exactParentSetup();
	const path = journalPath(setup.work);
	appendFileSync(join(setup.work, ".git", "hooks", "pre-push"), `printf 'push\\n' >> '${counter}'\n`);

	const first = exactParentRun(setup, setup.reviewed);
	expect(overallOf(first.body)).toBe("PUSHED");
	expect(remoteHead(setup.work)).toBe(setup.reviewed);
	expect(pushLines(counter).length).toBe(1);

	git(setup.work, ["fetch", "-q", "origin"]);
	git(setup.work, ["switch", "-q", "main"]);
	git(setup.work, ["reset", "-q", "--hard", "origin/main"]);
	writeFileSync(join(setup.work, "successor.txt"), "successor bytes\n");
	git(setup.work, ["add", "--", "successor.txt"]);
	git(setup.work, ["commit", "-m", "feat(land): successor after journal recovery [test]"]);
	const successor = git(setup.work, ["rev-parse", "HEAD"]).trim();
	git(setup.work, ["update-ref", `refs/omp-kit/land-candidates/${successor}`, successor]);

	const originalText = readFileSync(path, "utf8");
	const originalRecords = lineRecords(originalText);
	const existingSafety = originalRecords.filter(isSafetyLine);
	const receiptLine = existingSafety.find((line) => {
		const row = JSON.parse(line) as Record<string, unknown>;
		return row.event === "PUBLISHED_RECEIPT" && row.candidate === setup.reviewed;
	});
	if (receiptLine === undefined) throw new Error("expected the first land receipt in the journal");
	const syntheticSafety: string[] = [];
	for (let i = existingSafety.length; i < 401; i += 1) {
		syntheticSafety.push(i % 3 === 0 ? jsonLine(receiptRow(2000 + i)) : jsonLine(intentRow(2000 + i)));
	}
	let bloated = originalText + syntheticSafety.join("");
	let archivedAdded = 0;
	while (Buffer.byteLength(bloated) <= MAX_JOURNAL_BYTES + 512) {
		const event = (["NOT_TIP", "PUBLISHED", "TIP_MOVED_DURING_GATE"] as const)[archivedAdded % 3]!;
		bloated += jsonLine(telemetryRow(7000 + archivedAdded, event));
		archivedAdded += 1;
	}
	writeFileSync(path, bloated);
	const bloatedLines = lineRecords(bloated);
	const bloatedSafety = bloatedLines.filter(isSafetyLine);
	const expectedArchived = bloatedLines.length - bloatedSafety.length;
	expect(bloatedSafety.length).toBe(401);
	expect(Buffer.byteLength(bloated)).toBeGreaterThan(MAX_JOURNAL_BYTES);

	const blocked = exactParentRun(setup, successor);
	expect(responseCode(blocked.body)).toBe("PRE_TRANSPORT_INTENT_PERSIST_FAILED");
	expect(pushLines(counter).length).toBe(1);
	expect(remoteHead(setup.work)).toBe(setup.reviewed);

	const cliEnv = commandEnvironment(setup.work, setup.hold, { amDir: setup.fakeBin, gitEnv: setup.env });
	const recovered = parseBody(await runFixtureAsync(
		["bun", cliPath, "land", "journal", "recover", "--repo", setup.work, "--json"],
		{ cwd: setup.work, env: stringEnvironment(cliEnv), floor_s: 60 },
	));
	expect(recovered.status).toBe(0);
	expect(overallOf(recovered.body)).toBe("RECOVERED");
	expect((recovered.body.data as Record<string, unknown>).preserved_rows).toBe(401);
	expect((recovered.body.data as Record<string, unknown>).archived_rows).toBe(expectedArchived);
	expect(existsSync(String((recovered.body.data as Record<string, unknown>).archive_path))).toBe(true);
	expect(readFileSync(String((recovered.body.data as Record<string, unknown>).archive_path)).equals(Buffer.from(bloated))).toBe(true);
	expect(lineRecords(readFileSync(path, "utf8"))).toEqual(bloatedSafety);
	expect(lineRecords(readFileSync(path, "utf8")).includes(receiptLine)).toBe(true);
	expect(readJournal(setup.work).ok).toBe(true);

	const retried = exactParentRun(setup, successor);
	expect(overallOf(retried.body)).toBe("PUSHED");
	expect(remoteHead(setup.work)).toBe(successor);
	expect(pushLines(counter).length).toBe(2);
	expect(lineRecords(readFileSync(path, "utf8")).includes(receiptLine)).toBe(true);
}, Math.round(fixtureDeadlineS(180) * 1000));
