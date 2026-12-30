import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";

const storeModule = (await import(process.env.APPROVAL_STORE_MODULE ?? "../../src/approval-store.ts")) as typeof import("../../src/approval-store.ts");

const REPO_ROOT = resolve(import.meta.dir, "../..");
const MODULE_PATH = process.env.APPROVAL_STORE_MODULE
	? resolve(REPO_ROOT, process.env.APPROVAL_STORE_MODULE)
	: join(REPO_ROOT, "src/approval-store.ts");

function withStore<T>(label: string, fn: (store: InstanceType<typeof storeModule.ApprovalStore>, dbPath: string, tmpPath: string) => T): T {
	const tmp = ownedTmp(label);
	try {
		const dbPath = join(tmp.path, "approvals.sqlite");
		const store = new storeModule.ApprovalStore(dbPath);
		try {
			return fn(store, dbPath, tmp.path);
		} finally {
			store.close();
		}
	} finally {
		tmp.cleanup();
	}
}

function grantedApproval(
	store: InstanceType<typeof storeModule.ApprovalStore>,
	id: string,
): void {
	store.createApproval({ id, label: "test grant" });
	store.challenge(id);
	store.grant(id);
}

test("APPROVALSTORE1: one-way state machine refuses skipped and reversed transitions", () => {
	withStore("approval-store-machine", store => {
		const created = store.createApproval({ id: "grant-1", label: "deploy" });
		expect(created.state).toBe("proposed");
		expect(() => store.grant("grant-1")).toThrow(storeModule.ApprovalTransitionError);
		expect(() => store.claim("grant-1")).toThrow(storeModule.ApprovalTransitionError);
		expect(() => store.complete("grant-1", "done")).toThrow(storeModule.ApprovalTransitionError);

		const challenged = store.challenge("grant-1");
		expect(challenged.state).toBe("challenged");
		expect(challenged.challengeExpiresAt).toBe(challenged.challengedAt! + storeModule.CHALLENGE_TTL_MS);
		expect(() => store.challenge("grant-1")).toThrow(storeModule.ApprovalTransitionError);
		expect(() => store.claim("grant-1")).toThrow(storeModule.ApprovalTransitionError);

		const granted = store.grant("grant-1");
		expect(granted.state).toBe("granted");
		expect(granted.claimExpiresAt).toBe(granted.grantedAt! + storeModule.CLAIM_TTL_MS);
		expect(() => store.complete("grant-1", "done")).toThrow(storeModule.ApprovalTransitionError);

		const claimed = store.claim("grant-1", { claimant: "worker-a" });
		expect(claimed.state).toBe("claimed");
		expect(claimed.claimedBy).toBe("worker-a");
		expect(() => store.claim("grant-1")).toThrow(storeModule.ApprovalUsedError);

		const done = store.complete("grant-1", "done", { result: "deployed" });
		expect(done.state).toBe("done");
		expect(done.outcome).toBe("done");
		expect(done.result).toBe("deployed");
		expect(() => store.complete("grant-1", "done")).toThrow(storeModule.ApprovalTransitionError);
		expect(() => store.claim("grant-1")).toThrow(storeModule.ApprovalUsedError);

		// A second approval takes the execution_unknown terminal branch.
		grantedApproval(store, "grant-2");
		store.claim("grant-2");
		const unknown = store.markExecutionUnknown("grant-2", "worker died after send");
		expect(unknown.state).toBe("execution_unknown");
		expect(unknown.outcome).toBe("execution_unknown");
		expect(() => store.markDone("grant-2")).toThrow(storeModule.ApprovalTransitionError);
		expect(() => store.claim("grant-2")).toThrow(storeModule.ApprovalUsedError);

		expect(() => store.getApproval("missing")).not.toThrow();
		expect(store.getApproval("missing")).toBeNull();
		expect(() => store.challenge("missing")).toThrow(storeModule.ApprovalNotFoundError);
	});
});

test("APPROVALSTORE1: schema triggers refuse re-arming a used grant through direct SQL", () => {
	withStore("approval-store-trigger", (store, dbPath) => {
		grantedApproval(store, "grant-sql");
		store.claim("grant-sql");
		store.complete("grant-sql", "done");

		const raw = new Database(dbPath);
		try {
			expect(() => raw.query("UPDATE approvals SET state = 'granted' WHERE id = ?").run("grant-sql")).toThrow();
			expect(() => raw.query("UPDATE approvals SET state = 'claimed' WHERE id = ?").run("grant-sql")).toThrow();
			expect(() => raw.query("DELETE FROM approvals WHERE id = ?").run("grant-sql")).toThrow();
			expect(() => raw.query("DELETE FROM approval_events WHERE approval_id = ?").run("grant-sql")).toThrow();
			const row = raw.query<{ state: string }, [string]>("SELECT state FROM approvals WHERE id = ?").get("grant-sql");
			expect(row?.state).toBe("done");
		} finally {
			raw.close();
		}
	});
});

test(
	"APPROVALSTORE1: two concurrent claims across processes yield exactly one winner",
	{ timeout: fixtureDeadlineS(60) * 1000 },
	async () => {
		const tmp = ownedTmp("approval-store-concurrent");
		try {
			const dbPath = join(tmp.path, "approvals.sqlite");
			const seed = new storeModule.ApprovalStore(dbPath, { clock: () => 10_000 });
			grantedApproval(seed, "grant-race");
			seed.close();

			const claimScript = `
const mod = await import(process.env.APPROVAL_STORE_MODULE);
const store = new mod.ApprovalStore(process.env.APPROVAL_DB, { clock: () => Number(process.env.APPROVAL_NOW) });
try {
	const record = store.claim(process.env.APPROVAL_ID, { claimant: process.env.APPROVAL_CLAIMANT });
	process.stdout.write(JSON.stringify({ ok: true, state: record.state, claimant: record.claimedBy }));
} catch (error) {
	process.stdout.write(JSON.stringify({ ok: false, name: error.name, code: error.code }));
} finally {
	store.close();
}
`;
			const spawnClaim = (claimant: string) =>
				runFixtureAsync(["bun", "-e", claimScript], {
					cwd: REPO_ROOT,
					env: {
						...process.env,
						APPROVAL_STORE_MODULE: MODULE_PATH,
						APPROVAL_DB: dbPath,
						APPROVAL_ID: "grant-race",
						APPROVAL_NOW: "10000",
						APPROVAL_CLAIMANT: claimant,
					},
					floor_s: 30,
				});

			const [first, second] = await Promise.all([spawnClaim("worker-a"), spawnClaim("worker-b")]);
			expect(first.rc).toBe(0);
			expect(second.rc).toBe(0);
			const results = [first, second].map(run => JSON.parse(run.stdout.toString()) as {
				ok: boolean;
				state?: string;
				claimant?: string;
				name?: string;
				code?: string;
			});
			const winners = results.filter(result => result.ok);
			const losers = results.filter(result => !result.ok);
			expect(winners).toHaveLength(1);
			expect(winners[0].state).toBe("claimed");
			expect(["worker-a", "worker-b"]).toContain(winners[0].claimant);
			expect(losers).toHaveLength(1);
			expect(losers[0].code).toBe("already_claimed");
			expect(losers[0].name).toBe("ApprovalUsedError");

			const check = new storeModule.ApprovalStore(dbPath, { clock: () => 10_000 });
			try {
				const stored = check.getApproval("grant-race");
				expect(stored?.state).toBe("claimed");
				expect(stored?.claimedBy).toBe(winners[0].claimant);
				expect(() => check.claim("grant-race")).toThrow(storeModule.ApprovalUsedError);
			} finally {
				check.close();
			}
		} finally {
			tmp.cleanup();
		}
	},
);

test("APPROVALSTORE1: a reopened database refuses a used grant forever", () => {
	const tmp = ownedTmp("approval-store-reopen");
	try {
		const dbPath = join(tmp.path, "approvals.sqlite");
		let now = 5_000;
		const first = new storeModule.ApprovalStore(dbPath, { clock: () => now });
		grantedApproval(first, "grant-used");
		const claimed = first.claim("grant-used", { claimant: "worker-a" });
		expect(claimed.state).toBe("claimed");
		first.complete("grant-used", "done");
		first.close();

		// Reopen long after the original claim window and try to replay the grant.
		now = 5_000 + storeModule.CLAIM_TTL_MS + storeModule.CHALLENGE_TTL_MS + 60_000;
		const reopened = new storeModule.ApprovalStore(dbPath, { clock: () => now });
		try {
			const record = reopened.getApproval("grant-used");
			expect(record?.state).toBe("done");
			expect(record?.claimedBy).toBe("worker-a");
			expect(() => reopened.claim("grant-used")).toThrow(storeModule.ApprovalUsedError);
			expect(() => reopened.complete("grant-used", "execution_unknown")).toThrow(storeModule.ApprovalTransitionError);
		} finally {
			reopened.close();
		}

		// A grant claimed but not yet completed also refuses replay after reopen.
		const firstTwo = new storeModule.ApprovalStore(dbPath, { clock: () => 6_000 });
		grantedApproval(firstTwo, "grant-claimed");
		firstTwo.claim("grant-claimed");
		firstTwo.close();
		const reopenedTwo = new storeModule.ApprovalStore(dbPath, { clock: () => 6_000 + 10_000_000 });
		try {
			expect(() => reopenedTwo.claim("grant-claimed")).toThrow(storeModule.ApprovalUsedError);
		} finally {
			reopenedTwo.close();
		}
	} finally {
		tmp.cleanup();
	}
});

test("APPROVALSTORE1: 90s challenge and 120s claim expiry are enforced by the injected clock", () => {
	withStore("approval-store-expiry", store => {
		expect(storeModule.CHALLENGE_TTL_MS).toBe(90_000);
		expect(storeModule.CLAIM_TTL_MS).toBe(120_000);
	});

	const tmp = ownedTmp("approval-store-expiry-clock");
	try {
		const dbPath = join(tmp.path, "approvals.sqlite");
		let now = 1_000_000;
		const store = new storeModule.ApprovalStore(dbPath, { clock: () => now });
		try {
			store.createApproval({ id: "grant-challenge-expired" });
			store.challenge("grant-challenge-expired");
			expect(store.getApproval("grant-challenge-expired")?.challengeExpiresAt).toBe(1_090_000);
			now = 1_000_000 + 90_000;
			expect(() => store.grant("grant-challenge-expired")).toThrow(storeModule.ApprovalExpiredError);
			expect(store.getApproval("grant-challenge-expired")?.state).toBe("challenged");

			// Same approval still cannot be granted after the expired window passes.
			now = 1_200_000;
			expect(() => store.grant("grant-challenge-expired")).toThrow(storeModule.ApprovalExpiredError);

			// One millisecond before the deadline the challenge is still valid.
			now = 2_000_000;
			store.createApproval({ id: "grant-challenge-edge" });
			store.challenge("grant-challenge-edge");
			now = 2_000_000 + 90_000 - 1;
			const granted = store.grant("grant-challenge-edge");
			expect(granted.state).toBe("granted");
			expect(granted.claimExpiresAt).toBe(now + 120_000);

			// At exactly 120s after grant, the claim window has expired.
			const grantTime = now;
			now = grantTime + 120_000;
			expect(() => store.claim("grant-challenge-edge")).toThrow(storeModule.ApprovalExpiredError);
			expect(store.getApproval("grant-challenge-edge")?.state).toBe("granted");

			// One millisecond before the claim deadline still claims successfully.
			now = grantTime + 120_000 - 1;
			const claimed = store.claim("grant-challenge-edge", { claimant: "worker-c" });
			expect(claimed.state).toBe("claimed");
			expect(claimed.claimedBy).toBe("worker-c");

			// Claiming after expiry did not re-arm anything or let a later caller in.
			now = grantTime + 500_000;
			expect(() => store.claim("grant-challenge-edge")).toThrow(storeModule.ApprovalUsedError);
		} finally {
			store.close();
		}
	} finally {
		tmp.cleanup();
	}
});
