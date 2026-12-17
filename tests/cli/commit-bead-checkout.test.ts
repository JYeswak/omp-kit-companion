// CHECKOUTBEADSNAP1 (ompkit-mibnx, 2026-12-16): the commit-msg bead check resolves every message token against
// the checkout's own tracker (`$ROOT/.beads/beads.db`). When that file is a snapshot cut at checkout time, a bead
// created in the source repo afterwards does not resolve and a legitimate commit naming it is refused. Measured
// on the current ovnfs: the checkout shares the tracker inode, so the live case does not reproduce today — the
// fix is the defensive one the bead specifies, and these fixtures are the only place the two trackers differ.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { run as kitRun } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";

const repoRoot = join(import.meta.dir, "..", "..");
const script = join(repoRoot, process.env["COMMIT_BEAD_SCRIPT"] ?? "scripts/commit-msg-bead.sh");
const fixture = ownedTmp("commit-bead-checkout");
const base = fixture.path;
afterAll(() => fixture.cleanup());

const env = (): Record<string, string> => {
	const out: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (value !== undefined) out[key] = value;
	// The fixture's trackers are explicit; never inherit the seat's own tracker or a hook's verdict store.
	delete out["BEADS_DB"];
	delete out["COMMIT_BEAD_SOURCE_DB"];
	delete out["BEAD_VERDICT_DIR"];
	return out;
};

const BR = Bun.which("br") ?? "br";

/** Create one bead in `db` and return its id, so a message can name a bead that exists there. */
async function createBead(db: string, label: string): Promise<string> {
	const dir = join(base, `seed-${label}-${Math.random().toString(36).slice(2, 8)}`);
	mkdirSync(dir, { recursive: true });
	const description = join(dir, "desc.txt");
	writeFileSync(description, `WHAT: fixture bead ${label}\nWHY: the commit-msg bead check needs a real id to resolve\npaths: none\n`);
	const done = await kitRun([BR, "--db", db, "create", `fixture ${label}`, "-t", "task", "-l", "fixture", "--description-file", description, "--acceptance", "- [ ] [a] [build] fixture only. `true` -> rc 0"], {
		cwd: repoRoot,
		env: env(),
		deadline_s: fixtureDeadlineS(120),
	});
	if (done.rc !== 0) throw new Error(`br create failed rc ${String(done.rc)}: ${new TextDecoder().decode(done.stderr).slice(0, 300)}`);
	const out = new TextDecoder().decode(done.stdout) + new TextDecoder().decode(done.stderr);
	const match = /Created\s+(\S+?):/.exec(out);
	if (match === null) throw new Error(`br create printed no bead id: ${out.slice(0, 300)}`);
	return match[1]!;
}

/** Run the bead check over `message` with the checkout tracker and, when given, the source tracker. */
async function check(message: string, checkoutDb: string, sourceDb?: string): Promise<{ rc: number; err: string }> {
	const dir = join(base, `msg-${Math.random().toString(36).slice(2, 8)}`);
	mkdirSync(dir, { recursive: true });
	const file = join(dir, "COMMIT_EDITMSG");
	writeFileSync(file, message);
	const merged: Record<string, string> = { ...env(), BEADS_DB: checkoutDb, BR_BIN: BR };
	if (sourceDb !== undefined) merged["COMMIT_BEAD_SOURCE_DB"] = sourceDb;
	const done = await kitRun(["sh", script, file, "message"], { cwd: repoRoot, env: merged, deadline_s: fixtureDeadlineS(120) });
	return { rc: done.rc ?? 1, err: new TextDecoder().decode(done.stderr) };
}

/** Two trackers that genuinely differ: the checkout's snapshot lacks the bead the source has. */
async function trackers(): Promise<{ checkoutDb: string; sourceDb: string; newerBead: string }> {
	const dir = join(base, `pair-${Math.random().toString(36).slice(2, 8)}`);
	const checkoutDb = join(dir, "checkout", ".beads", "beads.db");
	const sourceDb = join(dir, "source", ".beads", "beads.db");
	mkdirSync(join(dir, "checkout", ".beads"), { recursive: true });
	mkdirSync(join(dir, "source", ".beads"), { recursive: true });
	await createBead(checkoutDb, "snapshot");
	// The source tracker already holds the checkout's bead (it is the ancestor), then gains one the snapshot lacks.
	const newerBead = await createBead(sourceDb, "newer");
	return { checkoutDb, sourceDb, newerBead };
}

test("control: a bead the snapshot lacks resolves through the source tracker", async () => {
	const { checkoutDb, sourceDb, newerBead } = await trackers();
	const hit = await check(`fixture commit\n\nBead: ${newerBead}\n`, checkoutDb, sourceDb);
	expect(hit.rc).toBe(0);
	// Without the fallback the same message is refused — the defect this bead names.
	const refused = await check(`fixture commit\n\nBead: ${newerBead}\n`, checkoutDb);
	expect(refused.rc).toBe(4);
	expect(refused.err).toContain("none of the named tokens exists");
});

test("control: a bead the snapshot already holds still resolves without the fallback", async () => {
	const dir = join(base, `plain-${Math.random().toString(36).slice(2, 8)}`);
	mkdirSync(join(dir, ".beads"), { recursive: true });
	const db = join(dir, ".beads", "beads.db");
	const own = await createBead(db, "own");
	const hit = await check(`fixture commit\n\nBead: ${own}\n`, db);
	expect(hit.rc).toBe(0);
});

test("control: a message naming no real bead is still refused, and says both trackers", async () => {
	const { checkoutDb, sourceDb } = await trackers();
	const refused = await check("fixture commit\n\nBead: ompkit-nonexistent0\n", checkoutDb, sourceDb);
	expect(refused.rc).toBe(4);
	expect(refused.err).toContain("or its source");
});
