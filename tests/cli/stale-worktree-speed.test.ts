// Affected-test source dependencies: scripts/check-stale-worktree.sh scripts/stale_worktree_hunks.py scripts/kitlib-tmp.sh
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";

const member = resolve(import.meta.dir, "../../scripts/check-stale-worktree.sh");
const scratch = ownedTmp("stale-worktree-speed");
const text = new TextDecoder();
afterAll(() => scratch.cleanup());
let sequence = 0;

async function fixture(label: string) {
	const cwd = join(scratch.path, `${label}-${++sequence}`);
	mkdirSync(cwd);
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (value !== undefined && !key.startsWith("GIT_")) env[key] = value;
	}
	Object.assign(env, {
		GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CEILING_DIRECTORIES: scratch.path,
		GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@invalid.example",
		GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@invalid.example",
		TMPDIR: scratch.path, KITLIB_TMP_ROOT: scratch.path,
	});
	async function git(args: string[], stdin?: string) {
		const result = await runFixtureAsync(["git", ...args], { cwd, env, stdin });
		expect(result.rc, text.decode(result.stderr)).toBe(0);
		return text.decode(result.stdout).trim();
	}
	await git(["init", "-q", "--template=", "--initial-branch=main"]);
	const file = join(cwd, "README.md");
	const msg = join(cwd, "message");
	async function stage(content: string) {
		writeFileSync(file, content);
		await git(["add", "--", "README.md"]);
	}
	async function judge(bead: string, base: string) {
		writeFileSync(msg, `candidate [test]\n\nBead: ${bead}\nAuthored-On: ${base}\n`);
		const result = await runFixtureAsync(["sh", member, msg], { cwd, env, floor_s: 35, label: "stale-worktree judgement" });
		return { rc: result.rc, stderr: text.decode(result.stderr), seconds: result.elapsed_s };
	}
	return { file, git, stage, judge };
}

const rewrite = (version: string) => Array.from({ length: 220 }, (_, i) =>
	`section ${i}\n${version} text ${i}\nretained detail ${i}\n`).join("");

test("large historical rewrite fits the stale-worktree member budget", async () => {
	const f = await fixture("long-history");
	const history: string[] = [];
	for (let i = 0; i < 1_200; i++) {
		const msg = `landed ${i}\n\nBead: peer\n`;
		history.push(`commit refs/heads/main\ncommitter Test <test@invalid.example> ${1_600_000_000 + i} +0000\ndata ${msg.length}\n${msg}`);
		if (i < 3) {
			const content = rewrite(`landed-${i}`);
			history.push(`M 100644 inline README.md\ndata ${content.length}\n${content}`);
		}
		history.push("\n");
	}
	await f.git(["fast-import", "--quiet"], history.join(""));
	await f.stage(rewrite("fresh"));
	const result = await f.judge("candidate", await f.git(["rev-parse", "HEAD"]));
	console.log(`stale-worktree 1200-commit/220-hunk judgement: ${result.seconds.toFixed(3)}s`);
	expect(result.rc, result.stderr).toBe(0);
	// 1200-commit/220-hunk judgement on Studio, 20 runs, load1 initially 62.53:
	// wallclock: p99=4.458s headroom=3.36x (nearest rank; threshold is half the 30s hook deadline).
	expect(result.seconds).toBeLessThan(15);
}, fixtureDeadlineS(45) * 1000);

test("planted stale revert, foreign deletion, and R1 restoration still refuse", async () => {
	const f = await fixture("planted");
	await f.stage("before wording\n");
	await f.git(["commit", "-qm", "base", "-m", "Bead: base"]);
	const base = await f.git(["rev-parse", "HEAD"]);
	await f.stage("peer wording\n");
	await f.git(["commit", "-qm", "peer change", "-m", "Bead: peer"]);
	const peer = await f.git(["rev-parse", "HEAD"]);

	async function refuses(label: string, bead: string, authoredOn: string) {
		const result = await f.judge(bead, authoredOn);
		const finding = result.stderr.split("\n").find(line => line.startsWith("STALE_WORKTREE "));
		console.log(`${label}: rc=${result.rc} ${finding}`);
		expect(result.rc, result.stderr).toBe(1);
		expect(finding, result.stderr).toBe(`STALE_WORKTREE README.md reverts ${peer} (peer change)${label === "stale revert" ? "" : " from bead peer"}`);
	}
	await f.stage("before wording\n");
	utimesSync(f.file, 1_500_000_000, 1_500_000_000);
	await refuses("stale revert", "peer", peer);
	await f.stage("");
	await refuses("foreign deletion", "candidate", base);
	await f.stage("before wording\nother new words\n");
	await refuses("R1 restoration", "candidate", peer);
	await f.stage("a genuinely new paragraph\n");
	const control = await f.judge("candidate", peer);
	expect(control.rc, control.stderr).toBe(0);
}, fixtureDeadlineS(30) * 1000);
