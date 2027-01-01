import { afterAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp";
import { runSync } from "../../src/kitlib/run";
import { fixtureDeadlineS } from "./fixture-process.ts";

afterAll(cleanupAllOwnedTmp);

const ROOT = resolve(import.meta.dir, "..", "..");
const AUTOCUT = join(ROOT, "scripts", "autocut.sh");

// AUTOCUTDRAFT1 (ompkit-w3mzs). autocut selects a kept draft to resume, and release-local refuses that resume when the
// draft's source is not the TIP of origin/main (STALE_DRAFT_SOURCE). The selection used to accept any draft whose tag
// was an ANCESTOR of main, so an ancestor-but-stale draft was selected every hour and refused every hour, and the cut
// never fell through to a fresh version. These two cases pin both directions of the predicate the two layers now share.
interface DraftFixture {
	scratch: { path: string; cleanup: () => void };
	repo: string;
	env: Record<string, string>;
	old: string;
	now: string;
}

function fixture(label: string, draftSource: "stale" | "current"): DraftFixture {
	const scratch = ownedTmp(label, { root: join(ROOT, "var", "agent-tmp") });
	const repo = scratch.path;
	mkdirSync(join(repo, "changelog.d"), { recursive: true });
	const env: Record<string, string> = {};
	for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
	Object.assign(env, {
		HOME: repo, TMPDIR: repo, AUTOCUT_NO_FETCH: "1", OMP_KIT_AUTOCUT_DEV: "1", AUTOCUT_RELEASES_JSON: join(repo, "releases.json"),
		GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(repo, ".gitconfig"),
		GIT_AUTHOR_NAME: "F", GIT_AUTHOR_EMAIL: "f@x.invalid",
		GIT_COMMITTER_NAME: "F", GIT_COMMITTER_EMAIL: "f@x.invalid",
	});
	writeFileSync(join(repo, ".gitconfig"), "");
	const git = (...args: string[]): string => {
		const r = runSync(["git", "-C", repo, ...args], { cwd: repo, env, deadline_s: fixtureDeadlineS(15) });
		if (r.rc !== 0) throw new Error(`git ${args.join(" ")}: ${new TextDecoder().decode(r.stderr)}`);
		return new TextDecoder().decode(r.stdout).trim();
	};
	git("init", "-q", "-b", "main");
	git("commit", "-q", "--allow-empty", "-m", "one");
	const old = git("rev-parse", "HEAD");
	git("commit", "-q", "--allow-empty", "-m", "two");
	const now = git("rev-parse", "HEAD");
	// The draft tag points at the first commit; fixture main is the second, so "stale" means exactly what the cut
	// means by it: an ancestor that is no longer the tip.
	git("tag", "v0.2.2", draftSource === "stale" ? old : now);
	git("update-ref", "refs/remotes/origin/main", now);
	writeFileSync(join(repo, "releases.json"),
		'[[{"tag_name":"v0.0.1","draft":false,"prerelease":false,"published_at":"2026-01-01T00:00:00Z"},'
		+ '{"tag_name":"v0.2.2","draft":true,"prerelease":false,"published_at":null}]]\n');
	return { scratch, repo, env, old, now };
}

function plan(f: DraftFixture): { out: string; action: string } {
	const r = runSync(["sh", AUTOCUT, "plan", "--repo", f.repo], { cwd: f.repo, env: f.env, deadline_s: fixtureDeadlineS(30) });
	const out = new TextDecoder().decode(r.stdout) + new TextDecoder().decode(r.stderr);
	const last = out.split("\n").filter((line) => line.trim().startsWith("{")).pop() ?? "";
	let action = "";
	try { action = JSON.parse(last).action ?? ""; } catch { action = ""; }
	return { out, action };
}

test("AUTOCUTDRAFT1 replaces: a draft whose source is not current origin/main is abandoned, not retried", () => {
	const f = fixture("autocut-stale-draft", "stale");
	try {
		const { out } = plan(f);
		expect(f.old).not.toBe(f.now);
		expect(out, out).toContain("abandoning it and planning the next version");
		expect(out, out).toContain(f.old);
		expect(out, out).toContain(f.now);
		// The wedge was specifically a WAIT pinned to the stale draft, or a CUT that claims to resume it. Either of
		// those is the bug; a WAIT for an unrelated reason (no eligible candidate in this fixture) is not, and this
		// assertion must not confuse the two - which is exactly how the old behaviour hid.
		expect(out, out).not.toContain("kept draft v0.2.2 was last resumed");
		expect(out, out).not.toContain("planned: resume draft");
	} finally { f.scratch.cleanup(); }
}, fixtureDeadlineS(40) * 1000);

test("AUTOCUTDRAFT1 no-second-wait: two consecutive ticks never repeat the stranded-draft WAIT", () => {
	const f = fixture("autocut-no-second-wait", "stale");
	try {
		// Plant the row the OLD selection reads BEFORE any tick. Without it the old code plans a resume, never the
		// WAIT, and the negative assertion below would pass on the broken code too. With it, the old code emits
		// "kept draft v0.2.2 was last resumed at ..." on EVERY tick - the exact hourly wedge this fixes.
		const logDir = join(f.repo, ".git", "omp-kit");
		mkdirSync(logDir, { recursive: true });
		const stamp = new Date().toISOString().replace(/\.\d+Z$/, "Z");
		writeFileSync(join(logDir, "autocut.log"), JSON.stringify({ at: stamp, action: "RESUMING", version: "0.2.2" }) + "\n");
		const first = plan(f);
		const second = plan(f);
		const third = plan(f);
		for (const [label, r] of [["first", first], ["second", second], ["third", third]] as const) {
			expect(r.out, `${label} tick: ${r.out}`).not.toContain("kept draft v0.2.2 was last resumed");
			expect(r.out, `${label} tick: ${r.out}`).toContain("abandoning the draft and planning the next version");
		}
		// [c]: the branch taken is RECORDED with a reason, not only printed.
		expect(third.out, third.out).toContain('"action":"ABANDON"');
		expect(third.out, third.out).toContain("not current origin/main");
		// Both ticks must reach the same conclusion, not drift into a resume on the second pass.
		expect(second.action, second.out).toBe(first.action);
	} finally { f.scratch.cleanup(); }
}, fixtureDeadlineS(60) * 1000);

test("AUTOCUTDRAFT1 resumes: a draft whose source IS current origin/main still resumes and is never replaced", () => {
	const f = fixture("autocut-current-draft", "current");
	try {
		const { out, action } = plan(f);
		expect(out, out).not.toContain("abandoning it and planning the next version");
		expect(action, out).toBe("CUT");
		expect(out, out).toContain("planned: resume draft");
	} finally { f.scratch.cleanup(); }
}, fixtureDeadlineS(40) * 1000);
