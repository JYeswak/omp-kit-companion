import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type * as VerifyModule from "../../src/verify.ts";
import { run } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { brun, createBead, row, tracker, trackerEnv, verifyFixture } from "./verify-fixture.ts";

const { liveReadback } = (await import(process.env.LIVEREADBACK_VERIFY_MODULE ?? process.env.VERIFY_MODULE ?? "../../src/verify.ts")) as typeof VerifyModule;

const base = ownedTmp("verify-test-livereadbacknotrun", process.env.GRADE_WAVE_SCRATCH ? { root: process.env.GRADE_WAVE_SCRATCH } : {}).path;

async function sh(cmd: string[], cwd: string): Promise<string> {
	const r = await run(cmd, { cwd, deadline_s: fixtureDeadlineS(60), env: { ...process.env } as Record<string, string> });
	if (r.rc !== 0) throw new Error(`${cmd.join(" ")} -> ${r.rc}: ${new TextDecoder().decode(r.stderr)}`);
	return new TextDecoder().decode(r.stdout);
}

async function createRepo(name: string, extraScripts: Record<string, string>): Promise<{ dir: string; sha: string }> {
	const dir = join(base, name);
	mkdirSync(join(dir, "scripts"), { recursive: true });
	writeFileSync(join(dir, "scripts", "t.sh"), "#!/bin/sh\necho ' 16 pass'\necho ' 0 fail'\n");
	for (const [file, contents] of Object.entries(extraScripts)) writeFileSync(join(dir, "scripts", file), contents);
	await sh(["git", "init", "-q"], dir);
	await sh(["git", "-c", "user.name=t", "-c", "user.email=t@x", "add", "-A"], dir);
	await sh(["git", "-c", "user.name=t", "-c", "user.email=t@x", "commit", "-q", "-m", "fixture [test]"], dir);
	const origin = join(base, `${name}.origin.git`);
	await sh(["git", "init", "--bare", "-q", origin], base);
	await sh(["git", "remote", "add", "origin", origin], dir);
	await sh(["git", "push", "-q", "origin", "HEAD:main"], dir);
	return { dir, sha: (await sh(["git", "rev-parse", "HEAD"], dir)).trim() };
}

const CLOSE_POLICY = [
	"workflow:", "  strict: true", "  statuses: [open, in_progress, in_review, rework, blocked, deferred, closed]", "  transitions:",
	"    initial: [open]", "    open: [in_progress, blocked, deferred, closed]", "    in_progress: [in_review, open, blocked, deferred]",
	"    in_review: [closed, rework]", "    rework: [in_progress, in_review, open]", "    blocked: [open, in_progress]", "    deferred: [open]", "    closed: [open]",
	"  required_fields:", "    \"open -> in_progress\": [acceptance_criteria_present]",
	"    in_review: [acceptance_criteria_present, transition_comment]",
	"    closed: [acceptance_criteria, transition_comment]", "  gates:", "    \"in_review -> closed\":", "      require_all:",
	"        - min_reviewers: 1", "    \"open -> closed\":", "      require_all:", "        - min_reviewers: 1", "",
].join("\n");

async function policyTracker(name: string): Promise<{ dir: string; db: string }> {
	const t = await tracker(base, name);
	writeFileSync(join(t.dir, ".beads", "policy.yaml"), CLOSE_POLICY);
	return t;
}

async function reviewBead(t: { dir: string; db: string }, title: string, ac: string): Promise<string> {
	const env = trackerEnv(t);
	const id = await createBead(t, title, ["--description", "WHAT: livereadback fixture.\n\nWHY: proves deferred live readback leaves the verified bead closed.", "--acceptance-criteria", ac, "--assignee", "Author"]);
	for (const args of [
		["update", id, "--status", "in_progress", "--actor", "Author"],
		["update", id, "--status", "in_review", "--transition-comment", "fixture ready", "--actor", "Author"],
	]) {
		const r = await brun(args, t.dir, env);
		if (r.rc !== 0) throw new Error(`${args.slice(0, 3).join(" ")} -> ${r.rc}: ${r.out}`);
	}
	return id;
}

const BUILD_BOXES = "- [ ] [a] [build] `sh scripts/t.sh` -> 16 pass 0 fail\n- [ ] [b] [build] `sh scripts/t.sh` -> prints 0 fail";

function commentTexts(listed: unknown): string[] {
	const rows = Array.isArray(listed)
		? listed
		: listed !== null && typeof listed === "object" && Array.isArray((listed as { comments?: unknown }).comments)
			? (listed as { comments: unknown[] }).comments
			: [];
	return rows.map(item => {
		if (typeof item === "string") return item;
		if (item === null || typeof item !== "object") return "";
		const record = item as Record<string, unknown>;
		for (const key of ["text", "body", "message", "content"]) if (typeof record[key] === "string") return record[key];
		return JSON.stringify(record);
	});
}

test("LIVEREADBACKNOTRUN1: a live box exiting 77 with NOT_RUN leaves the verified bead closed and records one deferred comment on the child, while exit 1 still reopens the verified bead with REWORK", async () => {
	const code = await createRepo("livereadback-notrun", {
		"notrun.sh": "#!/bin/sh\necho 'FIXTUREOVNFS1 NOT_RUN: authorized release executor must supply approved scope, exact published source and owned TMPDIR' >&2\nexit 77\n",
		"fail.sh": "#!/bin/sh\necho 'live failure'\nexit 1\n",
	});
	const live = "- [ ] [c] [live] on the installed kit `sh scripts/notrun.sh` -> prints DONE";
	const t = await policyTracker("livereadback-notrun-deferred-t");
	const env = trackerEnv(t);
	const parent = await reviewBead(t, "livereadback notrun parent", `${BUILD_BOXES}\n${live}`);
	const closed = await verifyFixture({ bead: parent, exportSha: code.sha, repo: code.dir, actor: "Peer", env, family: "same (bun)", lesson: "live readback not-run fixture" });
	expect(closed.code, closed.log).toBe("CLOSED");
	const child = closed.child!;
	expect((await row(t, parent)).status).toBe("closed");
	const res = await liveReadback({ bead: child, repo: code.dir, trackerRepo: t.dir, actor: "Peer", dryRun: false, env });
	expect(res.code, res.log).toBe("NOT_RUN");
	expect(res.replays.map(r => [r.letter, r.rc, r.deferred, r.pass])).toEqual([["c", 77, true, null]]);
	const parentAfter = await row(t, parent);
	expect(parentAfter.status).toBe("closed");
	expect(JSON.stringify(parentAfter)).not.toContain("REWORK");
	const childAfter = await row(t, child);
	expect(childAfter.status).toBe("open");
	expect(childAfter.acceptance_criteria).toBe(live);
	const comments = commentTexts(JSON.parse((await brun(["comments", "list", child, "--json"], t.dir, env)).out));
	expect(comments).toHaveLength(1);
	expect(comments[0]).toContain("DEFERRED");
	expect(comments[0]).toContain("FIXTUREOVNFS1 NOT_RUN: authorized release executor must supply approved scope, exact published source and owned TMPDIR");
	expect(comments[0]).toContain("sh scripts/notrun.sh");

	// Planted negative: an ordinary live failure (rc 1) keeps the existing reopen-REWORK behaviour.
	const failLive = "- [ ] [c] [live] on the installed kit `sh scripts/fail.sh` -> prints DONE";
	const failTracker = await policyTracker("livereadback-notrun-fail-t");
	const failEnv = trackerEnv(failTracker);
	const failParent = await reviewBead(failTracker, "livereadback fail parent", `${BUILD_BOXES}\n${failLive}`);
	const closedFail = await verifyFixture({ bead: failParent, exportSha: code.sha, repo: code.dir, actor: "Peer", env: failEnv, family: "same (bun)", lesson: "live readback fail fixture" });
	expect(closedFail.code, closedFail.log).toBe("CLOSED");
	const failChild = closedFail.child!;
	const failed = await liveReadback({ bead: failChild, repo: code.dir, trackerRepo: failTracker.dir, actor: "Peer", dryRun: false, env: failEnv });
	expect(failed.code, failed.log).toBe("REWORK");
	const reopened = await row(failTracker, failParent);
	expect(reopened.status).not.toBe("closed");
	expect(JSON.stringify(reopened)).toContain("REWORK");
	expect((await row(failTracker, failChild)).status).toBe("open");
}, fixtureDeadlineS(120) * 1000);
