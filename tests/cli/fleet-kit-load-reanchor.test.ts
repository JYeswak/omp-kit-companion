// KITLOADANCHOR1 (ompkit-dvbqad): a journal rewrite to a new inode re-anchors its one moved activation record.
import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import type * as KitLoadReceiptModule from "../../src/kit-load-receipt.ts";
import { isRecord } from "../../src/type-guards.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";
afterAll(cleanupAllOwnedTmp);

const repoRoot = resolve(import.meta.dir, "../..");
// Runtime-selected on purpose: scripts/plant-parent.sh swaps in the parent's copy to prove the planted negative.
const { publishKitLoad, readKitLoad }: typeof KitLoadReceiptModule =
	await import(process.env.KIT_LOAD_RECEIPT_UNDER_TEST ?? "../../src/kit-load-receipt.ts");
const decoder = new TextDecoder();
const VERSION = "0.2.50";
const ENTRY = "extensions/kit-upgrade-notice.ts";
const ENTRY_BYTES = "export default function fixture() {}\n";
const ACTIVATION_ID = "fixture";
const ACTIVATION_TIMESTAMP = "2026-12-12T16:02:22.355Z";
const ACTIVATION_LINE = JSON.stringify({
	type: "custom", customType: "session_activation", id: ACTIVATION_ID, timestamp: ACTIVATION_TIMESTAMP,
});
const sha256 = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");

function installedBundle(home: string): { bundleSha256: string; manifestSha256: string } {
	const digest = sha256(ENTRY_BYTES);
	const release = join(home, ".local", "opt", "omp-kit", "releases", VERSION);
	mkdirSync(join(release, "extensions"), { recursive: true });
	writeFileSync(join(release, ENTRY), ENTRY_BYTES);
	const manifest = JSON.stringify({
		schema_version: 1, version: VERSION, source_tag: `v${VERSION}`,
		files: [{ path: "bin/omp-kit", sha256: "a".repeat(64) }, { path: ENTRY, sha256: digest }],
	});
	writeFileSync(join(release, "release-manifest.json"), manifest);
	const manifestSha256 = sha256(manifest);
	const proof = join(home, ".local", "opt", "omp-kit", "verified-releases");
	mkdirSync(proof, { mode: 0o700 });
	writeFileSync(join(proof, `${VERSION}.json`), JSON.stringify({
		schema_version: 1, version: VERSION, archive_sha256: "a".repeat(64), manifest_sha256: manifestSha256,
	}), { mode: 0o600 });
	return { bundleSha256: digest, manifestSha256 };
}

function fixture() {
	const work = ownedTmp("fleet-kit-load-reanchor");
	const home = work.path;
	const bundle = installedBundle(home);
	const session = join(home, "seat.jsonl");
	const lines = [JSON.stringify({ type: "session", id: "session-1" }), ACTIVATION_LINE, JSON.stringify({ type: "message", data: "hello" })];
	writeFileSync(session, `${lines.join("\n")}\n`);
	const published = publishKitLoad(home, session,
		{ activationId: ACTIVATION_ID, activatedAtMs: Date.parse(ACTIVATION_TIMESTAMP) },
		{ version: VERSION, ...bundle });
	expect(published).toBe(true);
	const receipt = join(home, ".local", "state", "omp-kit", "composer", `kit-load.${process.pid}.json`);
	return { work, home, session, receipt, ...bundle };
}

function rewriteJournal(path: string, lines: readonly string[]): void {
	const next = `${path}.next`;
	writeFileSync(next, `${lines.join("\n")}\n`);
	renameSync(next, path);
}

async function inspect(home: string, journal: string) {
	const result = await runFixtureAsync([
		process.execPath, "--no-env-file", "-e",
		'import { runCli } from "./src/cli.ts"; process.exit(await runCli(Bun.argv.slice(1)));',
		"--", "fleet", "kit-load", String(process.pid), "--session-file", journal,
		"--version", VERSION, "--activation", ACTIVATION_ID, "--json",
	], { cwd: repoRoot, env: { ...process.env, HOME: home } });
	const stdout = decoder.decode(result.stdout);
	const parsed: unknown = result.rc === 0 || result.rc === 1 || result.rc === 3 ? JSON.parse(stdout) : null;
	const data = isRecord(parsed) && isRecord(parsed.data) ? parsed.data : null;
	return { result, data, stderr: decoder.decode(result.stderr) };
}

test("KITLOADANCHOR1 moved activation record re-anchors to CURRENT after a new-inode rewrite", async () => {
	const f = fixture();
	try {
		expect(readKitLoad(f.home, process.pid, f.session)).toMatchObject({
			pid: process.pid, activationId: ACTIVATION_ID, version: VERSION,
		});
		const before = statSync(f.session).ino;
		const originalReceipt = readFileSync(f.receipt);
		const prefix = [
			JSON.stringify({ type: "compaction", summary: "rewritten" }),
			JSON.stringify({ type: "session", id: "session-1" }),
		];
		rewriteJournal(f.session, [...prefix, ACTIVATION_LINE, JSON.stringify({ type: "message", data: "after rewrite" })]);
		const movedInode = statSync(f.session).ino;
		expect(movedInode).not.toBe(before);
		const movedOffset = Buffer.byteLength(`${prefix.join("\n")}\n`);
		const movedBytes = Buffer.byteLength(ACTIVATION_LINE);
		expect(readKitLoad(f.home, process.pid, f.session)).toMatchObject({
			pid: process.pid, activationId: ACTIVATION_ID, version: VERSION,
			sessionFile: realpathSync(f.session), sessionInode: String(movedInode),
			journalOffset: movedOffset, journalBytes: movedBytes, journalSha256: sha256(ACTIVATION_LINE),
			bundleSha256: f.bundleSha256, manifestSha256: f.manifestSha256,
		});
		expect(readFileSync(f.receipt)).toEqual(originalReceipt);
		const query = await inspect(f.home, f.session);
		expect(query.result.rc, query.stderr).toBe(0);
		expect(query.data).toMatchObject({
			overall: "CURRENT", expected_version: VERSION,
			loaded: {
				pid: process.pid, activationId: ACTIVATION_ID, version: VERSION,
				sessionFile: realpathSync(f.session), sessionInode: String(movedInode),
				journalOffset: movedOffset, journalBytes: movedBytes, journalSha256: sha256(ACTIVATION_LINE),
			},
		});
		expect(readFileSync(f.receipt)).toEqual(originalReceipt);
	} finally { f.work.cleanup(); }
}, fixtureDeadlineS() * 1000);

test("KITLOADANCHOR1 duplicate, altered and foreign activation records stay UNKNOWN", async () => {
	const f = fixture();
	try {
		const before = statSync(f.session).ino;
		rewriteJournal(f.session, [
			JSON.stringify({ type: "prefix", id: "duplicate" }), ACTIVATION_LINE,
			JSON.stringify({ type: "message", data: "middle" }), ACTIVATION_LINE,
		]);
		expect(statSync(f.session).ino).not.toBe(before);
		expect(readKitLoad(f.home, process.pid, f.session)).toBeNull();
		const duplicate = await inspect(f.home, f.session);
		expect(duplicate.result.rc, duplicate.stderr).toBe(3);
		expect(duplicate.data).toMatchObject({ overall: "UNKNOWN", loaded: null });

		const altered = JSON.stringify({
			type: "custom", customType: "session_activation", id: ACTIVATION_ID, timestamp: "2026-12-12T16:02:23.000Z",
		});
		rewriteJournal(f.session, [
			JSON.stringify({ type: "prefix", id: "bytes" }), altered, JSON.stringify({ type: "message", data: "middle" }),
		]);
		expect(readKitLoad(f.home, process.pid, f.session)).toBeNull();
		const alteredQuery = await inspect(f.home, f.session);
		expect(alteredQuery.result.rc, alteredQuery.stderr).toBe(3);
		expect(alteredQuery.data).toMatchObject({ overall: "UNKNOWN", loaded: null });

		const other = join(f.home, "other.jsonl");
		writeFileSync(other, `${JSON.stringify({ type: "session", id: "other" })}\n${ACTIVATION_LINE}\n`);
		expect(readKitLoad(f.home, process.pid, other)).toBeNull();
		const foreign = await inspect(f.home, other);
		expect(foreign.result.rc, foreign.stderr).toBe(3);
		expect(foreign.data).toMatchObject({ overall: "UNKNOWN", loaded: null });
	} finally { f.work.cleanup(); }
}, fixtureDeadlineS() * 1000);

test("KITLOADANCHOR1 same-inode CURRENT and UNKNOWN behavior is preserved", async () => {
	const f = fixture();
	try {
		expect(readKitLoad(f.home, process.pid, f.session)).not.toBeNull();
		const current = await inspect(f.home, f.session);
		expect(current.result.rc, current.stderr).toBe(0);
		expect(current.data).toMatchObject({
			overall: "CURRENT", loaded: { pid: process.pid, activationId: ACTIVATION_ID, version: VERSION },
		});
		appendFileSync(f.session, `${JSON.stringify({
			type: "custom", customType: "session_activation", id: "later", timestamp: "2026-12-12T16:02:23.000Z",
		})}\n`);
		expect(readKitLoad(f.home, process.pid, f.session)).toBeNull();
		const later = await inspect(f.home, f.session);
		expect(later.result.rc, later.stderr).toBe(3);
		expect(later.data).toMatchObject({ overall: "UNKNOWN", loaded: null });
	} finally { f.work.cleanup(); }
}, fixtureDeadlineS() * 1000);
