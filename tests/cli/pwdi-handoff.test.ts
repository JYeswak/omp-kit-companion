import { afterAll, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { run, runSync, RunResult } from "../../src/kitlib/run.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { verifyBead } from "../../src/verify.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { issueClosePermit } from "./lib/close-permit.ts";
import { nativeBr } from "./lib/native-br.ts";

afterAll(cleanupAllOwnedTmp);
const ROOT = resolve(import.meta.dir, "../..");
const decoder = new TextDecoder();
const AUTHOR = "FixtureBuilder";
const REVIEWER = "FixtureReviewer";
const TEST_TIMEOUT_MS = fixtureDeadlineS(120) * 1000;

async function fixture() {
	const dir = ownedTmp("pwdi-native-handoff").path;
	const repo = join(dir, "repo"), origin = join(dir, "origin.git"), bin = join(dir, "bin");
	mkdirSync(repo); mkdirSync(bin);
	const backend = nativeBr();
	symlinkSync(backend, join(bin, "br"));
	const env: Record<string, string> = {
		HOME: dir, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_COUNT: "0",
		PATH: `${bin}:${process.env.PATH ?? ""}`, AGENT_NAME: AUTHOR, BR_REAL: backend,
		// AMPROBE1: owned scratch would skip shim policy; this workspace keeps the handoff a fleet write.
		OMP_KIT_CASE_CWD: dir,
	};
	for (const [key, value] of Object.entries(process.env)) if (typeof value === "string" && !(key in env)) env[key] = value;
	for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "BEADS_DB", "BD_DB", "BD_DATABASE", "BEADS_JSONL", "GRADE_WAVE_SCRATCH"]) delete env[key];
	const checked = async (argv: string[], cwd = repo) => {
		const result = await run(argv, { cwd, env, deadline_s: 30, max_output_bytes: 4 << 20 });
		if (result.rc !== 0 || result.timed_out || result.truncated) throw new Error(`${argv.join(" ")}: ${result.rc}\n${decoder.decode(result.stdout)}${decoder.decode(result.stderr)}`);
		return decoder.decode(result.stdout).trim();
	};
	const git = (args: string[]) => checked(["git", "-C", repo, ...args]);
	await checked(["git", "init", "--bare", "-q", origin], dir);
	await git(["init", "-q", "-b", "main"]);
	await git(["config", "user.name", "Fixture"]);
	await git(["config", "user.email", "fixture@invalid.example"]);
	mkdirSync(join(repo, "tests"));
	writeFileSync(join(repo, "payload.txt"), "preserved\n");
	writeFileSync(join(repo, "tests/replay.sh"), "#!/bin/sh\n[ -f payload.txt ]\n", { mode: 0o755 });
	await git(["add", "payload.txt", "tests/replay.sh"]);
	await git(["commit", "-q", "-m", "owned native fixture", "-m", "Bead: pw-trailer", "-m", `Agent: ${AUTHOR}`]);
	await git(["remote", "add", "origin", origin]);
	await git(["push", "-q", "--set-upstream", "origin", "main"]);
	const published = await git(["rev-parse", "HEAD"]);
	const db = join(repo, ".beads/beads.db");
	const br = (args: string[]) => checked([backend, "--db", join(repo, ".beads/beads.db"), "--no-auto-import", "--no-auto-flush", ...args]);
	await br(["init", "--prefix", "pw", "--actor", AUTHOR]);
	// Most beads carry an optional lesson; the no-lesson controls must still hand off.
	const assigneeOf = (name: string) => name === "trailer" || name === "other" ? "OtherBuilder" : AUTHOR;
	const records = ["owned", "trailer", "other", "nolesson", "inline", "missing"].map((name, index) => ({
		id: `pw-${name}`, title: "Preserve the actual native fixture transition", issue_type: "task", priority: 2,
		created_at: "2026-11-01T00:00:00Z", updated_at: "2026-11-01T00:00:00Z", created_by: AUTHOR,
		status: "in_progress", assignee: assigneeOf(name), labels: ["fixture"],
		description: "WHAT: (a) preserve native transition state. WHY: ownership must not confuse handoff with close. Planted negative refuses an author close.",
		acceptance_criteria: name === "missing"
			? `- [x] [a] [build] preserve the fixture payload; planted negative rejects a missing payload \`sh tests/missing.sh\` -> rc 0`
			: `- [x] [a] [build] control: preserves the fixture payload \`sh tests/replay.sh\` -> rc 0\n- [x] [b] [build] planted: rejects a missing payload \`sh tests/missing.sh\` -> rc 1`,
		dependencies: [],
		comments: name === "nolesson" || name === "inline" ? [] : [{ id: 100 + index, issue_id: `pw-${name}`, author: assigneeOf(name), text: "Lesson: a handoff must keep the fixture payload", created_at: "2026-11-01T00:00:00Z" }],
	}));
	writeFileSync(join(repo, ".beads/issues.jsonl"), records.map(record => JSON.stringify(record)).join("\n") + "\n");
	await br(["sync", "--import-only", "--actor", AUTHOR]);
	// Only the unrelated optional ownership transport is a fixture adapter. Guard,
	// publication checks, tracker database and the resulting state transition are real.
	writeFileSync(join(bin, "am"), `#!${process.execPath}
const a = process.argv.slice(2);
if (a[0] === "agents" && a[1] === "show") console.log(JSON.stringify({name:process.env.AGENT_NAME}));
else if (a[0] === "file_reservations" && a[1] === "conflicts") console.log("No conflicts detected.");
else process.exit(9);
`, { mode: 0o755 });
	// A valid prior-observation protocol fixture is not a claim that this owned
	// sample repository passed the product's whole suite.
	mkdirSync(join(repo, ".git/omp-kit"), { recursive: true });
	writeFileSync(join(repo, ".git/omp-kit/fresh-gate-runs.jsonl"), JSON.stringify({ version: 2, commit: published, rc: 0, evidence: { complete: true } }) + "\n");
	const state = async (id: string) => {
		const parsed: unknown = JSON.parse(await br(["show", id, "--json"]));
		const row: unknown = Array.isArray(parsed) ? parsed[0] : parsed;
		if (row === null || typeof row !== "object" || !("status" in row) || typeof row.status !== "string") throw new Error("native tracker returned no status");
		return row.status;
	};
	const guard = (id: string, actor: string, sub = "", reason = "") => run(["sh", join(ROOT, "scripts/close-guard.sh"), id, "--db", db,
		...(sub ? ["--sub", sub] : []), ...(reason ? ["--reason", reason] : [])], {
		cwd: repo, env: { ...env, AGENT_NAME: actor }, deadline_s: 30, max_output_bytes: 4 << 20,
	});
	const shim = (args: string[], actor = AUTHOR) => run(["sh", join(ROOT, "scripts/br-shim.sh"), "--db", db, ...args], {
		cwd: repo, env: { ...env, AGENT_NAME: actor }, deadline_s: 30, max_output_bytes: 4 << 20,
	});
	const permit = async (id: string, actor: string): Promise<void> => { await issueClosePermit(env, id, db, actor); };
	return { dir, repo, origin, published, env, git, br, checked, state, guard, shim, permit, reason: `DONE ${repo}@${published}: native fixture qualification` };
}

function output(result: RunResult): string {
	return decoder.decode(result.stdout) + decoder.decode(result.stderr);
}

test("PWDI author handoff reaches real in_review while the claimant and Agent author cannot close", async () => {
	const f = await fixture();
	const handed = await f.shim(["update", "pw-owned", "--status", "in_review", "--transition-comment", f.reason]);
	expect(handed.rc, output(handed)).toBe(0);
	expect(await f.state("pw-owned")).toBe("in_review");
	for (const args of [
		["close", "pw-owned", "--reason", `Lesson: none\nexport ${f.published}`],
		["update", "pw-owned", "--status", "closed", "--transition-comment", `Lesson: none\nexport ${f.published}`],
	]) {
		const refused = await f.shim(args);
		expect(refused.rc, output(refused)).toBe(4);
		expect(await f.state("pw-owned")).toBe("in_review");
	}
	const trailerHandoff = await f.shim(["update", "pw-trailer", "--status", "in_review", "--transition-comment", f.reason]);
	expect(trailerHandoff.rc, output(trailerHandoff)).toBe(0);
	const trailerClose = await f.shim(["close", "pw-trailer", "--reason", `Lesson: none\nexport ${f.published}`]);
	expect(trailerClose.rc, output(trailerClose)).toBe(4);
	expect(await f.state("pw-trailer")).toBe("in_review");
	await f.permit("pw-owned", REVIEWER);
	const reviewerClose = await f.shim(["close", "pw-owned", "--reason", `Lesson: none\nexport ${f.published}`], REVIEWER);
	expect(reviewerClose.rc, output(reviewerClose)).toBe(0);
	expect(await f.state("pw-owned")).toBe("closed");
}, 120_000);

test("LESSONOPTIONAL1 actual guard preserves grading ownership and warns without refusing a missing lesson", async () => {
	const f = await fixture();
	for (const id of ["pw-owned", "pw-trailer"]) {
		const legacy = await f.guard(id, AUTHOR);
		expect(legacy.rc, output(legacy)).toBe(4);
		expect(await f.state(id)).toBe("in_progress");
	}
	const eligible = await f.guard("pw-owned", REVIEWER);
	expect(eligible.rc, output(eligible)).toBe(0);
	await f.permit("pw-owned", REVIEWER);
	const missingLesson = await f.guard("pw-owned", REVIEWER, "close", `export ${f.published}`);
	expect(missingLesson.rc, output(missingLesson)).toBe(0);
	expect(output(missingLesson)).toContain("WARNING no Lesson:");
	expect(await f.state("pw-owned")).toBe("in_progress");
	await f.permit("pw-owned", REVIEWER);
	const withLesson = await f.guard("pw-owned", REVIEWER, "close", `Lesson: none\nexport ${f.published}`);
	expect(withLesson.rc, output(withLesson)).toBe(0);
}, 120_000);

test("PWDI handoff admits locally present commits on update while close still demands publication", async () => {
	const f = await fixture();
	await f.git(["commit", "--allow-empty", "-q", "-m", "unpublished fixture source"]);
	const unpublished = await f.git(["rev-parse", "HEAD"]);
	// HANDOFFUNPUB1 (ompkit-1ra0d.157): update is a builder-to-director
	// handoff and admits a commit that exists locally; only close demands
	// the commit be published on freshly fetched origin/main.
	const handoff = await f.guard("pw-owned", AUTHOR, "update", `DONE ${f.repo}@${unpublished}: evidence`);
	expect(handoff.rc, output(handoff)).toBe(0);
	expect(await f.state("pw-owned")).toBe("in_progress");
	// Fail-closed on both paths: a citation that resolves nowhere is refused.
	const bogus = await f.guard("pw-owned", AUTHOR, "update", `DONE ${f.repo}@${"0".repeat(40)}: evidence`);
	expect(bogus.rc, output(bogus)).toBe(4);
	expect(output(bogus)).toContain("NOT_PUBLISHED");
	// Close with the same unpublished citation is still refused.
	const closeUnpub = await f.guard("pw-owned", REVIEWER, "close", `Lesson: none\nexport ${unpublished}`);
	expect(closeUnpub.rc, output(closeUnpub)).toBe(4);
	expect(output(closeUnpub)).toContain("NOT_PUBLISHED");
	await f.git(["push", "-q", "origin", "main"]);
	const nowPublished = await f.guard("pw-owned", AUTHOR, "update", `DONE ${f.repo}@${unpublished}: evidence`);
	expect(nowPublished.rc, output(nowPublished)).toBe(0);
	await f.permit("pw-owned", REVIEWER);
	const closePub = await f.guard("pw-owned", REVIEWER, "close", `Lesson: none\nexport ${unpublished}`);
	expect(closePub.rc, output(closePub)).toBe(0);
	await f.git(["remote", "set-url", "origin", join(f.dir, "absent.git")]);
	// Offline: the handoff still admits the local commit; close fails closed.
	const offlineUpdate = await f.guard("pw-owned", AUTHOR, "update", `DONE ${f.repo}@${unpublished}: evidence`);
	expect(offlineUpdate.rc, output(offlineUpdate)).toBe(0);
	const offlineClose = await f.guard("pw-owned", REVIEWER, "close", `Lesson: none\nexport ${unpublished}`);
	expect(offlineClose.rc, output(offlineClose)).toBe(4);
	expect(output(offlineClose)).toContain("NOT_PUBLISHED");
	expect(await f.state("pw-owned")).toBe("in_progress");
}, 120_000);

/** The prior GREEN observation the handoff gate reads, for a commit the fixture made after its first one. */
function greenRow(repo: string, commit: string): void {
	appendFileSync(join(repo, ".git/omp-kit/fresh-gate-runs.jsonl"), JSON.stringify({ version: 2, commit, rc: 0, evidence: { complete: true } }) + "\n");
}

test("LANDPIPE1 handoff unpublished: a locally GREEN source is refused with verify's NOT_PUBLISHED and admitted once it is on origin/main", async () => {
	const f = await fixture();
	await f.git(["commit", "--allow-empty", "-q", "-m", "unpublished fixture source", "-m", "Bead: pw-owned", "-m", `Agent: ${AUTHOR}`]);
	const local = await f.git(["rev-parse", "HEAD"]);
	greenRow(f.repo, local);
	const handoff = () => f.shim(["update", "pw-owned", "--status", "in_review", "--transition-comment", `DONE ${f.repo}@${local}: unpublished source`]);
	const refused = await handoff();
	expect(refused.rc, output(refused)).toBe(4);
	expect(output(refused)).toContain("HANDOFF_UNGATED NOT_PUBLISHED");
	expect(await f.state("pw-owned")).toBe("in_progress");
	// The verifier gives the same reason for the same source: the handoff is refused for what verify refuses.
	const verifierSays = await f.guard("pw-owned", REVIEWER, "close", `Lesson: none\nexport ${local}`);
	expect(output(verifierSays)).toContain("NOT_PUBLISHED");
	// Planted negative: the very same source and bead are admitted once the source is on origin/main.
	await f.git(["push", "-q", "origin", "main"]);
	const admitted = await handoff();
	expect(admitted.rc, output(admitted)).toBe(0);
	expect(await f.state("pw-owned")).toBe("in_review");
}, 120_000);

test("LANDPIPE1 handoff stale tracking ref: a pushed source reads NOT_PUBLISHED until origin/main is fetched", async () => {
	const f = await fixture();
	await f.git(["commit", "--allow-empty", "-q", "-m", "stale-ref fixture source", "-m", "Bead: pw-owned", "-m", `Agent: ${AUTHOR}`]);
	const first = await f.git(["rev-parse", "HEAD"]);
	greenRow(f.repo, first);
	const handoffOwned = () => f.shim(["update", "pw-owned", "--status", "in_review", "--transition-comment", `DONE ${f.repo}@${first}: stale-ref source`]);
	const firstRefused = await handoffOwned();
	expect(firstRefused.rc, output(firstRefused)).toBe(4);
	expect(output(firstRefused)).toContain("HANDOFF_UNGATED NOT_PUBLISHED");
	await f.git(["push", "-q", "origin", "main"]);
	expect((await handoffOwned()).rc).toBe(0);
	expect(await f.state("pw-owned")).toBe("in_review");
	// A second source pushed to origin reads unpublished while the local
	// tracking ref is stale (no network in the handoff read); the refusal
	// names the fetch remedy, and the fetch admits the same source.
	await f.git(["commit", "--allow-empty", "-q", "-m", "second stale-ref fixture source", "-m", "Bead: pw-nolesson", "-m", `Agent: ${AUTHOR}`]);
	const second = await f.git(["rev-parse", "HEAD"]);
	greenRow(f.repo, second);
	await f.git(["push", "-q", "origin", "main"]);
	await f.git(["update-ref", "refs/remotes/origin/main", first]);
	const handoffSecond = () => f.shim(["update", "pw-nolesson", "--status", "in_review", "--transition-comment", `DONE ${f.repo}@${second}: stale-ref second source`]);
	const stale = await handoffSecond();
	expect(stale.rc, output(stale)).toBe(4);
	expect(output(stale)).toContain("HANDOFF_UNGATED NOT_PUBLISHED");
	expect(output(stale)).toContain("git fetch origin main");
	expect(await f.state("pw-nolesson")).toBe("in_progress");
	await f.git(["fetch", "-q", "origin"]);
	const admitted = await handoffSecond();
	expect(admitted.rc, output(admitted)).toBe(0);
	expect(await f.state("pw-nolesson")).toBe("in_review");
}, TEST_TIMEOUT_MS);

test("LESSONOPTIONAL1 real shim handoff needs no Lesson line and retains a supplied one", async () => {
	const f = await fixture();
	const absent = await f.shim(["update", "pw-nolesson", "--status", "in_review", "--transition-comment", f.reason]);
	expect(absent.rc, output(absent)).toBe(0);
	expect(output(absent)).not.toContain("LESSON_MISSING");
	expect(await f.state("pw-nolesson")).toBe("in_review");
	const inline = await f.shim(["update", "pw-inline", "--status", "in_review", "--transition-comment", `${f.reason}\nLesson: the handoff comment carries it`]);
	expect(inline.rc, output(inline)).toBe(0);
	expect(await f.state("pw-inline")).toBe("in_review");
	expect(await f.br(["comments", "list", "pw-inline", "--json"])).toContain("Lesson: the handoff comment carries it");
}, TEST_TIMEOUT_MS);

test("LANDPIPE1 handoff trailer: a published GREEN source with no Bead trailer is not read as unpublished, and a failing original command keeps its own exit code", async () => {
	const f = await fixture();
	mkdirSync(join(f.repo, "scripts"));
	writeFileSync(join(f.repo, "scripts/noop.sh"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
	await f.git(["add", "payload.txt", "tests/replay.sh", "scripts/noop.sh"]);
	await f.git(["commit", "-q", "-m", "published source without any bead trailer (pw-missing)"]);
	await f.git(["push", "-q", "origin", "main"]);
	const source = await f.git(["rev-parse", "HEAD"]);
	greenRow(f.repo, source);
	const handed = await f.shim(["update", "pw-missing", "--status", "in_review", "--transition-comment", `DONE ${f.repo}@${source}: no trailer on this commit`]);
	expect(handed.rc, output(handed)).toBe(0);
	expect(output(handed)).not.toContain("NOT_PUBLISHED");
	expect(await f.state("pw-missing")).toBe("in_review");
	// The acceptance command (`sh tests/missing.sh`) cannot run in the export. Verify reports that command's own exit code,
	// never a review-admission relabel: the Lesson exists, so nothing here is a handoff refusal. A missing script file exits 127
	// under macOS sh and 2 under dash (Ubuntu CI), so the expectation is what this platform's own sh gives for it.
	const own = runSync(["sh", "tests/missing.sh"], { cwd: f.repo, deadline_s: fixtureDeadlineS(10) }).rc;
	expect(own).not.toBe(0);
	const verdict = await verifyBead({ bead: "pw-missing", exportSha: source, repo: f.repo, actor: REVIEWER, env: { ...f.env, BEADS_DB: join(f.repo, ".beads/beads.db"), AGENT_NAME: REVIEWER }, dryRun: true });
	expect(verdict.code, String(verdict.log)).not.toBe("LESSON_MISSING");
	expect(verdict.code).not.toBe("NOT_PUBLISHED");
	expect(verdict.code).not.toBe("ACCEPTANCE_NOT_REPLAYABLE");
	expect(verdict.replays.map(replay => replay.rc)).toEqual([own]);
}, TEST_TIMEOUT_MS);

test("PWDI original sync controls preserve three-behind, fast-forward, dirty and post-push outcomes", async () => {
	const f = await fixture();
	const peer = join(f.dir, "peer");
	await f.checked(["git", "clone", "-q", "--branch", "main", f.origin, peer], f.dir);
	const seed = (args: string[]) => f.checked(["git", "-C", peer, "-c", "user.name=Fixture", "-c", "user.email=fixture@invalid.example", ...args], peer);
	for (const n of [1, 2, 3]) {
		writeFileSync(join(peer, "tracked.txt"), `${n}\n`);
		await seed(["add", "tracked.txt"]); await seed(["commit", "-q", "-m", `advance ${n}`]);
	}
	await seed(["push", "-q", "origin", "main"]);
	const check = (flags: string[]) => run(["sh", join(ROOT, "scripts/sync-check.sh"), "--repo", f.repo, ...flags], { cwd: f.repo, env: f.env, deadline_s: 30, max_output_bytes: 4 << 20 });
	const refused = await check([]);
	expect(refused.rc, output(refused)).toBe(4);
	expect(output(refused)).toContain("3 commit(s) behind");
	const postPush = await check(["--assert-synced"]);
	expect(postPush.rc, output(postPush)).toBe(4);
	expect(output(postPush)).toContain("POST-PUSH-GAP");
	writeFileSync(join(f.repo, "unrelated.txt"), "keep these uncommitted bytes\n");
	const forwarded = await check(["--fast-forward"]);
	expect(forwarded.rc, output(forwarded)).toBe(0);
	expect(await f.git(["rev-parse", "HEAD"])).toBe(await f.git(["rev-parse", "origin/main"]));
	expect(readFileSync(join(f.repo, "unrelated.txt"), "utf8")).toBe("keep these uncommitted bytes\n");
	expect((await check(["--assert-synced"])).rc).toBe(0);
	writeFileSync(join(f.repo, "tracked.txt"), "precious local edit\n");
	writeFileSync(join(peer, "tracked.txt"), "new remote value\n");
	await seed(["add", "tracked.txt"]); await seed(["commit", "-q", "-m", "overlapping upstream"]); await seed(["push", "-q", "origin", "main"]);
	const before = await f.git(["rev-parse", "HEAD"]);
	const dirty = await check(["--fast-forward"]);
	expect(dirty.rc, output(dirty)).toBe(4);
	expect(await f.git(["rev-parse", "HEAD"])).toBe(before);
	expect(readFileSync(join(f.repo, "tracked.txt"), "utf8")).toBe("precious local edit\n");
	writeFileSync(join(f.repo, "tracked.txt"), "3\n");
	await f.git(["commit", "--allow-empty", "-q", "-m", "local divergence"]);
	const divergentHead = await f.git(["rev-parse", "HEAD"]);
	const diverged = await check(["--fast-forward"]);
	expect(diverged.rc, output(diverged)).toBe(4);
	expect(output(diverged)).toContain("DIVERGED");
	expect(await f.git(["rev-parse", "HEAD"])).toBe(divergentHead);
}, TEST_TIMEOUT_MS);
