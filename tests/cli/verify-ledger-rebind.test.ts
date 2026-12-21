import { expect, test } from "bun:test";
import { chmodSync, copyFileSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import type * as VerifyLedger from "../../src/verify-ledger.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

const repo = resolve(import.meta.dir, "../..");
const now = Date.UTC(2026, 10, 22);
const DAY = 86_400_000;
const unknown = { status: "UNKNOWN", reason: "fixture" } as const;
const context: VerifyLedger.VerifyAttemptContext = {
	tracker: "/tracker/fixture.db", bead: "ompkit-fixture", export_requested: "a".repeat(40), export_commit: "a".repeat(40),
	bead_created_at: new Date(now).toISOString(), verifier: { actor: "reviewer", attribution: unknown },
	author: { ...unknown, operation_id: null, actor: null, incarnation: null, captured_at: null, intent_sha256: null, attribution: unknown },
};
// The planted box imports the parent's recorder implementation from a runtime-selected path.
const production = "../../src/verify-ledger.ts";
const ledger: typeof VerifyLedger = await import(process.env.OMP_KIT_VERIFY_LEDGER_MODULE ?? production);
const options = { reason: "volume-migration" } as const;
const originalSource = "time-machine:2026-12-20-152450";

async function seed(root: string, at = now, beforeFinalize?: () => void): Promise<void> {
	const result = await ledger.beginVerifyAttempt(root, context, at);
	if (result.status !== "RECORDED") throw new Error(result.reason);
	beforeFinalize?.();
	expect((await ledger.finalizeVerifyAttempt(result.attempt, {
		outcome: "FAIL", reason: "fixture-fail", result_code: "REWORK", replayed: true, export_commit: "a".repeat(40),
	}, at + 1)).status).toBe("FINALIZED");
}
function page(root: string, at = now): string {
	return join(root, "verify-evidence", `${new Date(at).toISOString().slice(0, 10)}.jsonl`);
}
function identity(path: string) {
	const { dev, ino, size } = statSync(path);
	return { dev, ino, size };
}
function copyToNewInode(root: string, at = now, backup?: string) {
	const originalDir = join(root, "originals"), live = page(root, at);
	mkdirSync(originalDir, { mode: 0o700, recursive: true });
	const original = join(originalDir, `${new Date(at).toISOString().slice(0, 10)}.jsonl`);
	const old = identity(live), moved = join(root, "originals", "pre-move-inode");
	renameSync(live, moved);
	copyFileSync(moved, live);
	copyFileSync(backup ?? moved, original);
	unlinkSync(moved);
	expect(identity(live).ino).not.toBe(old.ino);
	expect(identity(original).ino).not.toBe(old.ino);
	return { live, original, originalDir };
}
function controlBytes(root: string): Buffer {
	return readFileSync(join(root, "verify-ledger-control", "control.json"));
}

test("control: CLI refuses missing proof, then accepts a restored prefix plus valid tail", async () => {
	const f = ownedTmp("verify-ledger-rebind");
	try {
		const root = join(f.path, "omp-kit");
		const backup = join(f.path, "backup.jsonl");
		await seed(root, now, () => copyFileSync(page(root), backup));
		const { originalDir, original } = copyToNewInode(root, now, backup);
		const before = controlBytes(root);
		const cli = (...args: string[]) => {
			const result = runFixture([process.execPath, "src/cli.ts", "verify", "ledger", "rebind", "--reason", "volume-migration", "--json", ...args], {
				cwd: repo, env: { ...process.env, XDG_STATE_HOME: f.path, HOME: f.path },
			});
			return { rc: result.rc, body: JSON.parse(new TextDecoder().decode(result.stdout)) };
		};
		const proof = ["--original-dir", originalDir, "--original-source", originalSource];
		unlinkSync(original);
		expect(cli(...proof)).toMatchObject({ rc: 2, body: { errors: [{ code: "EVIDENCE_UNVERIFIED" }] } });
		expect(controlBytes(root)).toEqual(before);
		copyFileSync(backup, original);
		const applied = cli(...proof);
		expect(applied).toMatchObject({ rc: 0, body: { data: { status: "REBOUND", receipt: { original_source: originalSource,
			pages: [{ day: "2026-11-22", evidence: "prefix+tail" }] } } } });
		const change = applied.body.data.receipt.pages[0];
		expect(change.original_sha256).toBe(new Bun.CryptoHasher("sha256").update(readFileSync(backup)).digest("hex"));
		expect(change.live_sha256).toBe(new Bun.CryptoHasher("sha256").update(readFileSync(page(root))).digest("hex"));
	} finally { f.cleanup(); }
}, fixtureDeadlineS(40) * 1000);

test.each([
	["size change", (tail: string) => `${tail}\n`, "PAGE_SIZE_CHANGED"],
	["malformed JSONL", (tail: string) => `x${tail.slice(1)}`, "PAGE_PARSE_ERROR"],
	["sequence outside control", (tail: string) => tail.replace('"sequence":1', '"sequence":2'), "PAGE_SEQUENCE_DISCONTINUOUS"],
] as const)("control: a proven prefix does not excuse %s in the live tail", async (_name, mutate, code) => {
	const f = ownedTmp("verify-ledger-rebind");
	try {
		const backup = join(f.path, "backup.jsonl");
		await seed(f.path, now, () => copyFileSync(page(f.path), backup));
		const { live, original, originalDir } = copyToNewInode(f.path, now, backup);
		const before = controlBytes(f.path), prefix = readFileSync(original, "utf8"), bytes = readFileSync(live, "utf8");
		writeFileSync(live, prefix + mutate(bytes.slice(prefix.length)));
		expect(await ledger.rebindVerifyLedger?.(f.path, { ...options, originalDir, originalSource }))
			.toMatchObject({ status: "REFUSED", code, day: "2026-11-22" });
		expect(controlBytes(f.path)).toEqual(before);
	} finally { f.cleanup(); }
});

test("control: new epoch archives the old ledger, exposes unknown coverage, and verifies again", async () => {
	const f = ownedTmp("verify-ledger-epoch");
	let archivePath: string | undefined;
	try {
		const current = Date.now(), oldAt = current - 29 * DAY;
		const oldContext = { ...context, bead_created_at: new Date(oldAt).toISOString() };
		const old = await ledger.beginVerifyAttempt(f.path, oldContext, oldAt);
		if (old.status !== "RECORDED") throw new Error(old.reason);
		const evidence = { outcome: "PASS", reason: "before-move", result_code: "CLOSED", replayed: true, export_commit: "a".repeat(40) } as const;
		expect((await ledger.finalizeVerifyAttempt(old.attempt, evidence, oldAt + 1)).status).toBe("FINALIZED");
		expect(ledger.inspectVerifyLedger(f.path, oldAt + 2).counts.pass).toBe(1);
		const { live } = copyToNewInode(f.path, oldAt), before = controlBytes(f.path), oldBytes = readFileSync(live);
		expect(await ledger.beginVerifyAttempt(f.path, context, current)).toEqual({ status: "UNAVAILABLE", reason: "PAGE_REPLACED" });
		const issued = await ledger.rebindVerifyLedger?.(f.path, { ...options, newEpoch: true });
		if (issued?.status === "NEW_EPOCH") archivePath = issued.archive_path;
		const first = await ledger.beginVerifyAttempt(f.path, context, Date.now());
		expect(first).toMatchObject({ status: "RECORDED" });
		expect(issued).toMatchObject({ status: "NEW_EPOCH", receipt: { pre_epoch_coverage: "UNKNOWN" } });
		if (issued?.status !== "NEW_EPOCH" || first.status !== "RECORDED") throw new Error("new epoch unavailable");
		const { archive_path, receipt_path, receipt } = issued;
		expect(JSON.parse(readFileSync(receipt_path, "utf8"))).toEqual(receipt);
		expect(readFileSync(join(archive_path, "control.json"))).toEqual(before);
		const archived = page(archive_path, oldAt);
		expect(readFileSync(archived)).toEqual(oldBytes);
		expect(statSync(archived).mode & 0o777).toBe(0o400);
		expect(statSync(archive_path).mode & 0o777).toBe(0o500);
		expect(receipt.control_sha256).toBe(new Bun.CryptoHasher("sha256").update(before).digest("hex"));
		expect(receipt.pages[0]?.sha256).toBe(new Bun.CryptoHasher("sha256").update(oldBytes).digest("hex"));
		expect(ledger.inspectVerifyLedger(f.path, Date.now())).toMatchObject({
			status: "UNKNOWN", problems: expect.arrayContaining(["PRE_EPOCH_HISTORY_UNKNOWN"]), counts: { pass: 0, unknown: 1 },
		});
		expect(await ledger.finalizeVerifyAttempt(old.attempt, evidence, Date.now())).toMatchObject({
			status: "CONFLICT", reason: "PRE_EPOCH_HISTORY_UNKNOWN",
		});
		// Keep the original guard on the new page, too.
		const observed = ledger.inspectVerifyLedger(f.path).attempts.find(attempt => attempt.id === first.attempt.id);
		if (!observed) throw new Error("new attempt was not readable before the inode change");
		copyToNewInode(f.path, Date.parse(observed.began_at));
		expect(ledger.inspectVerifyLedger(f.path).problems).toContain("PAGE_UNREGISTERED_REPLACED_OR_TRUNCATED");
		expect(await ledger.beginVerifyAttempt(f.path, context, Date.now() + 29 * DAY))
			.toEqual({ status: "UNAVAILABLE", reason: "PAGE_REPLACED" });
	} finally {
		if (archivePath !== undefined) {
			// Restore write permission only to remove this isolated fixture.
			chmodSync(archivePath, 0o700);
			chmodSync(join(archivePath, "verify-evidence"), 0o700);
		}
		f.cleanup();
	}
});

test("control: CLI previews a new epoch and an interrupted cutover resumes from the same archive", async () => {
	const f = ownedTmp("verify-ledger-resume");
	const root = join(f.path, "omp-kit");
	let archivePath: string | undefined;
	try {
		const at = Date.now() - 29 * DAY;
		await seed(root, at);
		copyToNewInode(root, at);
		const before = controlBytes(root);
		const cli = (...flags: string[]) => {
			const result = runFixture([process.execPath, "src/cli.ts", "verify", "ledger", "rebind", "--reason", "volume-migration", "--new-epoch", "--json", ...flags], {
				cwd: repo, env: { ...process.env, XDG_STATE_HOME: f.path, HOME: f.path },
			});
			return { rc: result.rc, body: JSON.parse(new TextDecoder().decode(result.stdout)) };
		};
		expect(cli("--dry-run")).toMatchObject({ rc: 0, body: { data: { status: "DRY_RUN", receipt_path: null } } });
		expect(controlBytes(root)).toEqual(before);
		const issued = cli();
		expect(issued).toMatchObject({ rc: 0, body: { data: { status: "NEW_EPOCH" } } });
		const { archive_path, receipt } = issued.body.data;
		archivePath = archive_path;
		// Restore only this test's old control to model interruption after the durable archive move.
		writeFileSync(join(root, "verify-ledger-control", "control.json"), before);
		expect(await ledger.rebindVerifyLedger?.(root, { ...options, newEpoch: true })).toMatchObject({
			status: "NEW_EPOCH", archive_path, receipt,
		});
		expect(await ledger.rebindVerifyLedger?.(root, { ...options, newEpoch: true })).toMatchObject({
			status: "REFUSED", code: "EPOCH_RESET_NOT_NEEDED",
		});
		const atNew = Date.now(), newContext = { ...context, bead_created_at: new Date(atNew).toISOString() };
		const result = await ledger.beginVerifyAttempt(root, newContext, atNew);
		expect(result).toMatchObject({ status: "RECORDED" });
		expect(ledger.inspectVerifyLedger(root, atNew).first_attempts[0]).toMatchObject({ coverage: "KNOWN" });
	} finally {
		if (archivePath !== undefined) {
			chmodSync(archivePath, 0o700);
			chmodSync(join(archivePath, "verify-evidence"), 0o700);
		}
		f.cleanup();
	}
}, fixtureDeadlineS(25) * 1000);

