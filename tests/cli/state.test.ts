// Affected-test source dependencies: src/state.ts
// `omp-kit state` answers a state question by running its probe. The failure it exists for (2026-12-09):
// a commit was reported unlanded because its subject was not in `git log`, and a hold was reported live
// after it had expired. Each case below fails on the old tree (no command existed) and on a subject-grep.
import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { run } from "../../src/kitlib/run.ts";
import { stateCommand } from "../../src/state.ts";
import type { ParsedCommand } from "../../src/cli.ts";

const DEADLINE_S = 30;

async function git(repo: string, ...argv: string[]): Promise<string> {
	const result = await run(["git", "-C", repo, ...argv], { deadline_s: DEADLINE_S });
	const out = new TextDecoder().decode(result.stdout).trim();
	if (result.rc !== 0) throw new Error(`git ${argv.join(" ")} rc=${String(result.rc)}: ${out}`);
	return out;
}

async function repoWithOrigin(): Promise<{ repo: string; landed: string; absent: string }> {
	const repo = ownedTmp("state-landed").path;
	await git(repo, "init", "-q", "-b", "main");
	await git(repo, "config", "user.email", "t@example.com");
	await git(repo, "config", "user.name", "t");
	// The kit installs global commit hooks; a fixture repo must not inherit them, or every fixture commit
	// fails for a reason that has nothing to do with the probe under test.
	await git(repo, "config", "core.hooksPath", "/dev/null");
	writeFileSync(join(repo, "a.txt"), "a\n");
	await git(repo, "add", "a.txt");
	await git(repo, "commit", "-q", "-m", "root");
	const landed = await git(repo, "rev-parse", "HEAD");
	// A real remote, because `state tip` fetches: a local ref would pass the landed case for the wrong
	// reason (no fetch attempted) and fail the tip case honestly.
	const origin = join(repo, "..", `${repo.split("/").pop() ?? "origin"}-origin.git`);
	const bare = await run(["git", "init", "-q", "--bare", origin], { deadline_s: DEADLINE_S });
	if (bare.rc !== 0) throw new Error(`git init --bare rc=${String(bare.rc)}`);
	await git(repo, "remote", "add", "origin", origin);
	await git(repo, "push", "-q", "origin", "main");
	await git(repo, "fetch", "-q", "origin");
	await git(repo, "commit", "-q", "--allow-empty", "-m", "not on origin");
	return { repo, landed, absent: await git(repo, "rev-parse", "HEAD") };
}

function request(argument: string, name = "state", flags: [string, string][] = []): ParsedCommand {
	return { command: { name }, argument, flags: new Map(flags), json: true, robot: false } as unknown as ParsedCommand;
}

test("state landed reports ancestry for a present sha and absence for one only on the local branch", async () => {
	const { repo, landed, absent } = await repoWithOrigin();
	const present = await stateCommand(request(landed, "landed", [["--repo", repo]]));
	expect(present.code).toBe(0);
	expect(present.data.overall).toBe("LANDED");
	expect(String(present.data.probe)).toContain("merge-base --is-ancestor");

	// The absent sha IS in `git log` — this is the case a subject or log grep gets wrong.
	const missing = await stateCommand(request(absent, "landed", [["--repo", repo]]));
	expect(missing.code).toBe(3);
	expect(missing.data.overall).toBe("UNLANDED");
});

test("state tip prints the remote tip and never reports an unreadable tip as unchanged", async () => {
	const { repo, landed } = await repoWithOrigin();
	const ok = await stateCommand(request("", "tip", [["--repo", repo]]));
	expect(ok.code).toBe(0);
	expect(ok.data.tip).toBe(landed);

	const broken = await stateCommand(request("", "tip", [["--repo", join(repo, "missing")]]));
	expect(broken.code).toBe(3);
	expect(broken.data.overall).toBe("UNKNOWN");
});

test("state hold refuses to call an unanswered Board a free path", () => {
	// A Board that cannot answer is UNKNOWN, not FREE. That difference is the whole reason three seats
	// waited an hour on a hold that had already expired.
	const previous = process.env["BOARD_URL"];
	process.env["BOARD_URL"] = "http://127.0.0.1:1/api/board";
	try {
		const result = stateCommand(request("src/bead-pipeline.ts", "hold", [["--repo", ownedTmp("state-hold").path]]));
		return Promise.resolve(result).then((value) => {
			expect(value.code).toBe(3);
			expect(value.data.overall).toBe("UNKNOWN");
			expect(String(value.data.text)).toContain("not the same as a free path");
		});
	} finally {
		if (previous === undefined) delete process.env["BOARD_URL"];
		else process.env["BOARD_URL"] = previous;
		mkdirSync(ownedTmp("state-hold-unused").path, { recursive: true });
	}
});

test("state landed reports UNKNOWN, not UNLANDED, when the remote cannot be fetched", async () => {
	// The defect this covers was shipped once: an ancestry answer read from a stale local ref said
	// UNLANDED for a commit that was on origin. No remote must mean no answer, never "absent".
	const repo = ownedTmp("state-no-remote").path;
	await git(repo, "init", "-q", "-b", "main");
	await git(repo, "config", "user.email", "t@example.com");
	await git(repo, "config", "user.name", "t");
	await git(repo, "config", "core.hooksPath", "/dev/null");
	writeFileSync(join(repo, "a.txt"), "a\n");
	await git(repo, "add", "a.txt");
	await git(repo, "commit", "-q", "-m", "root");
	const sha = await git(repo, "rev-parse", "HEAD");
	const result = await stateCommand(request(sha, "landed", [["--repo", repo]]));
	expect(result.code).toBe(3);
	expect(result.data.overall).toBe("UNKNOWN");
	expect(String(result.data.text)).toContain("not evidence of absence");
});
