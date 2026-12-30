/**
 * STREAKSOURCE1 (ompkit-n8l2t): the clean-close streak is derived from the TRACKER, ordered by
 * `closed_at`: a close counts when its close reason names a verifier and an export sha that is an
 * ancestor of origin/main, and all acceptance boxes are ticked. The pipeline-ledger series stays
 * beside it and both print when they disagree.
 */
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture, runFixtureAsync } from "../cli/fixture-process.ts";
import { nativeBr } from "../cli/lib/native-br.ts";

afterAll(cleanupAllOwnedTmp);
const ROOT = resolve(import.meta.dir, "../..");
const STAMP = "2026-12-17T00:00:00Z";
const FIXTURE_LEDGER = join(import.meta.dir, "fixtures", "fixture-closed.json");
const TICKED = "- [x] [a] [build] control: the verifier's box passes: `true` -> rc 0\n- [x] [b] [build] planted: the parent fails: `true` -> rc 0";

const POLICY = [
	"workflow:",
	"  strict: true",
	"  statuses: [open, in_progress, in_review, rework, blocked, deferred, closed]",
	"  transitions:",
	"    initial: [open]",
	"    open: [in_progress, in_review, blocked, deferred, closed]",
	"    in_progress: [in_review, open, blocked, deferred]",
	"    in_review: [closed, rework, blocked]",
	"    rework: [in_progress, in_review, open]",
	"    blocked: [open, in_progress]",
	"    deferred: [open]",
	"    closed: [open]",
	"",
].join("\n");

interface Fixture {
	project: string;
	resultDir: string;
	env: Record<string, string | undefined>;
	landed: string;
	unlanded: string;
	close: (id: string, reason: string) => Promise<void>;
}

const textOf = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

function gitFixture(project: string, env: Record<string, string | undefined>, args: string[]): string {
	const done = runFixture(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: project, env, floor_s: 30 });
	if (done.rc !== 0) throw new Error(`git ${args.join(" ")}: ${textOf(done.stderr)}`);
	return textOf(done.stdout).trim();
}

async function makeFixture(): Promise<Fixture> {
	const root = ownedTmp("streak-source").path;
	const project = join(root, "project");
	const bin = join(root, "bin");
	const resultDir = join(root, "results");
	mkdirSync(project, { recursive: true });
	mkdirSync(bin, { recursive: true });
	mkdirSync(resultDir, { recursive: true });
	symlinkSync(nativeBr(), join(bin, "br"));
	const env: Record<string, string | undefined> = {
		...process.env,
		PATH: `${bin}:${process.env.PATH ?? ""}`,
		HOME: root,
		GIT_CEILING_DIRECTORIES: root,
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_CONFIG_GLOBAL: "/dev/null",
	};
	gitFixture(project, env, ["init", "-q"]);
	writeFileSync(join(project, "work.txt"), "landed\n");
	gitFixture(project, env, ["add", "work.txt"]);
	gitFixture(project, env, ["commit", "-q", "-m", "landed"]);
	const landed = gitFixture(project, env, ["rev-parse", "HEAD"]);
	gitFixture(project, env, ["update-ref", "refs/remotes/origin/main", landed]);
	writeFileSync(join(project, "unlanded.txt"), "unlanded\n");
	gitFixture(project, env, ["add", "unlanded.txt"]);
	gitFixture(project, env, ["commit", "-q", "-m", "unlanded"]);
	const unlanded = gitFixture(project, env, ["rev-parse", "HEAD"]);

	mkdirSync(join(project, ".beads"), { recursive: true });
	writeFileSync(join(project, ".beads/policy.yaml"), POLICY);
	const db = join(project, ".beads/beads.db");
	const br = async (args: string[]): Promise<string> => {
		const done = await runFixtureAsync([join(bin, "br"), "--db", db, "--no-auto-import", "--no-auto-flush", ...args], {
			cwd: project, env, floor_s: 30,
		});
		if (done.rc !== 0) throw new Error(`br ${args.join(" ")}: ${textOf(done.stderr)}`);
		return textOf(done.stdout);
	};
	await br(["init", "--prefix", "ss", "--actor", "FixtureAuthor"]);
	const ids = ["ss-verify", "ss-unlanded", "ss-pipe", "ss-a", "ss-b"];
	const records = ids.map((id) => ({
		id,
		title: `fixture ${id}`,
		description: "WHAT: fixture.\nWHY: fixture.",
		acceptance_criteria: TICKED,
		status: "open",
		priority: 2,
		issue_type: "task",
		created_at: STAMP,
		updated_at: STAMP,
		created_by: "FixtureAuthor",
		labels: ["fixture"],
		dependencies: [],
		comments: [],
	}));
	writeFileSync(join(project, ".beads/issues.jsonl"), records.map((row) => JSON.stringify(row)).join("\n") + "\n");
	await br(["sync", "--import-only", "--actor", "FixtureAuthor"]);
	return {
		project,
		resultDir,
		env,
		landed,
		unlanded,
		close: async (id, reason) => { await br(["close", id, "--reason", reason, "--actor", "FixtureAuthor", "--json"]); },
	};
}

/** The verbatim shape omp-kit verify writes as `br close --reason`. */
function verifyReason(sha: string, verifier = "VerifyX"): string {
	return `verified by ${verifier} (family: unknown (set --family)) on export ${sha} (attempt 00000000-0000-4000-8000-000000000000, acceptance ${"0".repeat(64)}): [a] true -> rc 0, expected 0; [b] true -> rc 0, expected 0`;
}

function pipelineStats(f: Fixture) {
	return runFixture([process.execPath, join(ROOT, "src/cli.ts"), "pipeline", "stats", "--result-root", f.resultDir, "--json"], {
		cwd: f.project, env: f.env, floor_s: 60,
	});
}

function writeLedger(f: Fixture, bead: string): void {
	const ledger = JSON.parse(readFileSync(FIXTURE_LEDGER, "utf8")) as Record<string, unknown>;
	ledger.bead = bead;
	ledger.updatedAt = "2026-12-09T01:00:00.000Z";
	writeFileSync(join(f.resultDir, `${bead}.json`), JSON.stringify(ledger));
}

test("STREAKSOURCE1 verify-close: a bead closed by omp-kit verify appears in the tracker streak", async () => {
	const f = await makeFixture();
	await f.close("ss-verify", verifyReason(f.landed));
	const out = pipelineStats(f);
	expect(out.rc, textOf(out.stdout) + textOf(out.stderr)).toBe(0);
	const data = JSON.parse(textOf(out.stdout)).data as Record<string, any>;
	expect(data.trackerStreak.current).toBe(1);
	expect(data.streak.current).toBe(1);
	expect(data.pipelineStreak.current).toBe(0);
	expect(data.text).toContain("streak: current=1");
	expect(data.text).toContain("pipeline-streak: current=0");
}, fixtureDeadlineS(120) * 1000);

test("STREAKSOURCE1 unlanded: a close naming a sha not on origin/main does not count", async () => {
	const f = await makeFixture();
	await f.close("ss-unlanded", verifyReason(f.unlanded));
	const out = pipelineStats(f);
	expect(out.rc, textOf(out.stdout) + textOf(out.stderr)).toBe(0);
	const data = JSON.parse(textOf(out.stdout)).data as Record<string, any>;
	expect(data.trackerStreak.current).toBe(0);
	expect(data.trackerStreak.best).toBe(0);
	expect(data.streak.current).toBe(0);
	expect(data.text).toContain("streak: current=0");
}, fixtureDeadlineS(120) * 1000);

test("STREAKSOURCE1 pipeline-close: a pipeline-serve close still counts in the ledger series", async () => {
	const f = await makeFixture();
	writeLedger(f, "ss-pipe");
	await f.close("ss-pipe", verifyReason(f.landed));
	const out = pipelineStats(f);
	expect(out.rc, textOf(out.stdout) + textOf(out.stderr)).toBe(0);
	const data = JSON.parse(textOf(out.stdout)).data as Record<string, any>;
	expect(data.pipelineStreak.current).toBe(1);
	expect(data.trackerStreak.current).toBe(1);
	expect(data.streak.current).toBe(1);
	expect(data.streakDisagree).toBe(false);
	expect(data.text).toContain("streak: current=1");
	expect(data.text).toContain("pipeline-streak: current=1");
	expect(data.text).not.toContain("streak-disagree");
}, fixtureDeadlineS(120) * 1000);

test("STREAKSOURCE1 both: tracker and pipeline series print and visibly disagree", async () => {
	const f = await makeFixture();
	writeLedger(f, "ss-a");
	await f.close("ss-a", verifyReason(f.landed));
	await f.close("ss-b", verifyReason(f.landed));
	const out = pipelineStats(f);
	expect(out.rc, textOf(out.stdout) + textOf(out.stderr)).toBe(0);
	const data = JSON.parse(textOf(out.stdout)).data as Record<string, any>;
	expect(data.trackerStreak.current).toBe(2);
	expect(data.pipelineStreak.current).toBe(1);
	expect(data.streak.current).toBe(2);
	expect(data.streakDisagree).toBe(true);
	expect(data.text).toContain("streak: current=2");
	expect(data.text).toContain("pipeline-streak: current=1");
	expect(data.text).toContain("streak-disagree:");
}, fixtureDeadlineS(120) * 1000);
