// PUSHCHECK1 (ompkit-huwrf): `omp-kit pr open` publishes a seat's own wip branch with hooks bypassed
// after the changed-blob credential-shape and foreign Board reservation checks. A wip branch is a
// review candidate, not a landing; a failed/missing fast gate, a missing hook chain or Mac-only
// selection is a PR note and hosted CI decides. Only secrets, foreign reservations, a dirty tree or
// an unreadable/wrong commit refuse.
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { fixture, git, landBoardEnv, landBoardUrl, seedBoardHolds } from "./private-index-land.helpers.ts";
import { prOpenCommand } from "../../src/pr.ts";

setDefaultTimeout(Math.round(fixtureDeadlineS(120) * 1000));

const SEAM_KEYS = ["AGENT_NAME", "OMP_KIT_GH", "GH_LOG", "GH_SEARCH", "GH_HEAD", "GH_REFHEAD", "GH_SEARCH_RC", "GH_VIEW", "GH_CHECKS", "GH_CREATE_RC", "GH_RUNS", "GH_CHECKRUNS", "BOARD_URL", "XDG_CONFIG_HOME", "FLEET_BOARD_RES_STATE"] as const;
const saved = new Map(SEAM_KEYS.map((key) => [key, process.env[key]]));
beforeEach(() => {
	const env = landBoardEnv("pr-publish-checks");
	process.env.BOARD_URL = landBoardUrl;
	process.env.XDG_CONFIG_HOME = env.XDG_CONFIG_HOME;
	process.env.FLEET_BOARD_RES_STATE = env.FLEET_BOARD_RES_STATE;
});
afterEach(() => {
	for (const key of SEAM_KEYS) {
		const value = saved.get(key);
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
});

function fakeGh(fakeBin: string): { log: string; set: (mode: { head?: string }) => void } {
	const log = join(fakeBin, "gh.log");
	const script = join(fakeBin, "gh");
	writeFileSync(script, `#!/bin/sh
{ echo "BEGIN"; for a in "$@"; do echo "$a"; done; echo "END"; } >> "$GH_LOG"
if [ "$1 $2" = "pr create" ]; then printf 'https://github.com/example/repo/pull/116\\n'; exit 0; fi
if [ "$1 $2" = "pr edit" ]; then exit 0; fi
if [ "$1 $2" = "pr list" ]; then cat "$GH_HEAD"; exit 0; fi
if [ "$1 $2" = "pr checks" ]; then printf '[]\\n'; exit 0; fi
if [ "$1 $2" = "pr view" ]; then printf '{}\\n'; exit 0; fi
if [ "$1" = "api" ]; then printf '{"workflow_runs":[],"check_runs":[]}\\n'; exit 0; fi
exit 0
`);
	chmodSync(script, 0o755);
	return {
		log,
		set: (mode) => {
			const head = join(fakeBin, "head.json");
			writeFileSync(head, mode.head ?? "[]");
			process.env.OMP_KIT_GH = script;
			process.env.OMP_KIT_PR_CI_SCOPE = "not-applicable";
			process.env.GH_LOG = log;
			process.env.GH_HEAD = head;
			process.env.GH_REFHEAD = head;
			process.env.GH_SEARCH = head;
			process.env.GH_VIEW = head;
		},
	};
}

function open(repo: string, extra: Record<string, string> = {}) {
	mkdirSync(join(repo, ".beads"), { recursive: true });
	writeFileSync(join(repo, ".beads", "beads.db"), "");
	const flags = new Map<string, string | true>([["--bead", "ompkit-huwrf"], ["--reviewer", "ReviewP1"], ["--repo", repo], ...Object.entries(extra)]);
	return prOpenCommand({ command: undefined as never, flags, json: true, robot: false } as never);
}

function wipRefs(work: string): string {
	return git(work, ["for-each-ref", "--format=%(refname)", "refs/heads/wip/"]).trim();
}

test("PUSHCHECK1: a hookless checkout publishes to its wip branch without a trusted hook chain", async () => {
	const { work, fakeBin } = fixture();
	chmodSync(join(work, ".git", "hooks", "40-omp-kit-fixture"), 0o644);
	process.env.AGENT_NAME = "DarkFern";
	const gh = fakeGh(fakeBin);
	gh.set({ head: "[]" });
	const result = await open(work);
	expect(result.code, JSON.stringify(result)).toBe(0);
	expect(git(work, ["ls-remote", "--heads", "origin", "refs/heads/wip/*"])).toContain("refs/heads/wip/darkfern/ompkit-huwrf");
});

test("PUSHCHECK1: a refusing pre-push hook does not block a wip publication", async () => {
	const { work, fakeBin } = fixture();
	process.env.AGENT_NAME = "DarkFern";
	const gh = fakeGh(fakeBin);
	gh.set({ head: "[]" });
	const hook = join(work, ".git", "hooks", "pre-push");
	writeFileSync(hook, "#!/bin/sh\necho MEMBER_REFUSED >&2\nexit 1\n", { mode: 0o755 });
	chmodSync(hook, 0o755);
	const result = await open(work);
	expect(result.code, JSON.stringify(result)).toBe(0);
	expect(git(work, ["ls-remote", "--heads", "origin", "refs/heads/wip/*"])).toContain("refs/heads/wip/darkfern/ompkit-huwrf");
});

test("PUSHCHECK1: pr open refuses a changed blob matching a credential shape, naming path and rule but never the value", async () => {
	const { work, fakeBin } = fixture();
	process.env.AGENT_NAME = "FoggyValley";
	const gh = fakeGh(fakeBin);
	gh.set({ head: "[]" });
	const secret = "ghp_" + "A".repeat(20);
	writeFileSync(join(work, "feature.txt"), `token ${secret}\n`);
	git(work, ["add", "feature.txt"]);
	git(work, ["commit", "-m", "feat: leaked shape [test]"]);
	const result = await open(work);
	expect(result.code, JSON.stringify(result)).toBe(2);
	expect(result.errors?.[0]?.code).toBe("PR_SECRET_SHAPE");
	const message = String(result.errors?.[0]?.message ?? "");
	expect(message).toContain("feature.txt");
	expect(message).toContain("github-token");
	expect(message).not.toContain(secret);
	expect(wipRefs(work)).toBe("");
});

test("PUSHCHECK1 history: a credential shape added in an earlier published commit and removed later still refuses, naming commit and path", async () => {
	const { work, fakeBin } = fixture();
	process.env.AGENT_NAME = "FoggyValley";
	const gh = fakeGh(fakeBin);
	gh.set({ head: "[]" });
	const secret = "ghp_" + "B".repeat(20);
	writeFileSync(join(work, "history.txt"), `token ${secret}\n`);
	git(work, ["add", "history.txt"]);
	git(work, ["commit", "-m", "feat: add token then remove it [test]"]);
	const planted = git(work, ["rev-parse", "HEAD"]).trim();
	writeFileSync(join(work, "history.txt"), "clean now\n");
	git(work, ["add", "history.txt"]);
	git(work, ["commit", "-m", "fix: remove the token [test]"]);
	const result = await open(work);
	expect(result.code, JSON.stringify(result)).toBe(2);
	expect(result.errors?.[0]?.code).toBe("PR_SECRET_SHAPE");
	const message = String(result.errors?.[0]?.message ?? "");
	expect(message).toContain("history.txt");
	expect(message).toContain(planted);
	expect(message).toContain("github-token");
	expect(message).not.toContain(secret);
	expect(wipRefs(work)).toBe("");
});

test("PUSHCHECK1 history control: commits that never held a credential shape pass", async () => {
	const { work, fakeBin } = fixture();
	process.env.AGENT_NAME = "FoggyValley";
	const gh = fakeGh(fakeBin);
	gh.set({ head: "[]" });
	writeFileSync(join(work, "history.txt"), "benign = 1\n");
	git(work, ["add", "history.txt"]);
	git(work, ["commit", "-m", "feat: add benign line [test]"]);
	writeFileSync(join(work, "history.txt"), "benign = 2\n");
	git(work, ["add", "history.txt"]);
	git(work, ["commit", "-m", "chore: change benign line [test]"]);
	const result = await open(work);
	expect(result.code, JSON.stringify(result)).toBe(0);
	expect(git(work, ["ls-remote", "--heads", "origin", "refs/heads/wip/*"])).toContain("refs/heads/wip/foggyvalley/ompkit-huwrf");
});

test("PUSHCHECK1: pr open refuses a published blob over the 1 MiB scan cap, naming the file", async () => {
	const { work, fakeBin } = fixture();
	process.env.AGENT_NAME = "FoggyValley";
	const gh = fakeGh(fakeBin);
	gh.set({ head: "[]" });
	writeFileSync(join(work, "huge.txt"), "x".repeat(1_048_577));
	git(work, ["add", "huge.txt"]);
	git(work, ["commit", "-m", "feat: oversized blob [test]"]);
	const result = await open(work);
	expect(result.code, JSON.stringify(result)).toBe(2);
	expect(result.errors?.[0]?.code).toBe("PR_SECRET_SCAN_UNAVAILABLE");
	expect(String(result.errors?.[0]?.message ?? "")).toContain("huge.txt");
	expect(wipRefs(work)).toBe("");
});

test("PUSHCHECK1: pr open refuses when the published scan total exceeds 8 MiB, naming the file", async () => {
	const { work, fakeBin } = fixture();
	process.env.AGENT_NAME = "FoggyValley";
	const gh = fakeGh(fakeBin);
	gh.set({ head: "[]" });
	for (let index = 0; index < 9; index += 1) {
		writeFileSync(join(work, `bulk-${String(index)}.txt`), `${String(index)}\n`.padEnd(1_000_000, "y"));
	}
	git(work, ["add", "-A"]);
	git(work, ["commit", "-m", "feat: bulk files over scan total [test]"]);
	const result = await open(work);
	expect(result.code, JSON.stringify(result)).toBe(2);
	expect(result.errors?.[0]?.code).toBe("PR_SECRET_SCAN_UNAVAILABLE");
	const message = String(result.errors?.[0]?.message ?? "");
	expect([...Array(9).keys()].some((index) => message.includes(`bulk-${String(index)}.txt`))).toBe(true);
	expect(wipRefs(work)).toBe("");
});

test("PUSHCHECK1: pr open refuses an unreadable published blob, naming the file", async () => {
	const { work, fakeBin } = fixture();
	process.env.AGENT_NAME = "FoggyValley";
	const gh = fakeGh(fakeBin);
	gh.set({ head: "[]" });
	writeFileSync(join(work, "unreadable.txt"), "hello\n");
	git(work, ["add", "unreadable.txt"]);
	git(work, ["commit", "-m", "feat: unreadable blob [test]"]);
	const oid = git(work, ["rev-parse", "HEAD:unreadable.txt"]).trim();
	unlinkSync(join(work, ".git", "objects", oid.slice(0, 2), oid.slice(2)));
	const result = await open(work);
	expect(result.code, JSON.stringify(result)).toBe(2);
	expect(result.errors?.[0]?.code).toBe("PR_SECRET_SCAN_UNAVAILABLE");
	expect(String(result.errors?.[0]?.message ?? "")).toContain("unreadable.txt");
	expect(wipRefs(work)).toBe("");
});

test("PUSHCHECK1: a binary published blob is named in the pull request body notes", async () => {
	const { work, fakeBin } = fixture();
	process.env.AGENT_NAME = "FoggyValley";
	const gh = fakeGh(fakeBin);
	gh.set({ head: "[]" });
	writeFileSync(join(work, "image.bin"), new Uint8Array([0, 1, 2, 3, 255, 10]));
	git(work, ["add", "image.bin"]);
	git(work, ["commit", "-m", "feat: binary blob [test]"]);
	const result = await open(work);
	expect(result.code, JSON.stringify(result)).toBe(0);
	const log = readFileSync(gh.log, "utf8");
	expect(log).toContain("image.bin");
	expect(log.toLowerCase()).toContain("binary");
});

test("PUSHCHECK1: pr open refuses a foreign reservation on a changed path, naming path, holder and hold id", async () => {
	const { work, fakeBin } = fixture();
	process.env.AGENT_NAME = "FoggyValley";
	const gh = fakeGh(fakeBin);
	gh.set({ head: "[]" });
	writeFileSync(join(work, "feature.txt"), "candidate\n");
	git(work, ["add", "feature.txt"]);
	git(work, ["commit", "-m", "feat: reserved path [test]"]);
	seedBoardHolds(work, [{ agent: "OtherSeat", path: "feature.txt", exclusive: true, remaining_seconds: 3600 }]);
	const result = await open(work);
	expect(result.code, JSON.stringify(result)).toBe(2);
	expect(result.errors?.[0]?.code).toBe("PR_FOREIGN_RESERVATION");
	const message = String(result.errors?.[0]?.message ?? "");
	const data = (result.data ?? {}) as Record<string, unknown>;
	expect(message).toContain("feature.txt");
	expect(message).toContain("OtherSeat");
	expect(String(data.hold_id)).toMatch(/^\d+$/);
	expect(message).toContain(String(data.hold_id));
	expect(wipRefs(work)).toBe("");
});

test("PUSHCHECK1: pr open opens with a note when the reservations Board is unreachable", async () => {
	const { work, fakeBin } = fixture();
	process.env.AGENT_NAME = "FoggyValley";
	const gh = fakeGh(fakeBin);
	gh.set({ head: "[]" });
	writeFileSync(join(work, "feature.txt"), "candidate\n");
	git(work, ["add", "feature.txt"]);
	git(work, ["commit", "-m", "feat: outage note [test]"]);
	const savedBoard = ["BOARD_URL", "XDG_CONFIG_HOME", "FLEET_BOARD_RES_STATE"].map((key) => [key, process.env[key]] as const);
	try {
		process.env.BOARD_URL = "http://127.0.0.1:1/api/board";
		process.env.XDG_CONFIG_HOME = join(work, "..", "no-board-config");
		process.env.FLEET_BOARD_RES_STATE = join(work, "..", "no-board-state");
		const result = await open(work);
		expect(result.code, JSON.stringify(result)).toBe(0);
		const notes = (result.data as Record<string, unknown>).notes as string[];
		expect(notes.some((note) => note.includes("reservation check unavailable"))).toBe(true);
		expect(readFileSync(gh.log, "utf8")).toContain("reservation check unavailable");
	} finally {
		for (const [key, value] of savedBoard) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
});

test("PUSHCHECK1: pr open still opens the pull request when the local fast gate exits without a verdict, and records the note", async () => {
	const { work, fakeBin } = fixture();
	process.env.AGENT_NAME = "FoggyValley";
	const gh = fakeGh(fakeBin);
	gh.set({ head: "[]" });
	for (const path of ["scripts/build-manifest.sh", "scripts/ttsr-harness.ts", "scripts/affected-tests.ts", "scripts/check-staged-module-size.sh", "scripts/module-size-check.ts"]) {
		writeFileSync(join(work, path), "");
	}
	writeFileSync(join(work, "scripts/fresh-gate.sh"), "#!/bin/sh\nexit 2\n");
	chmodSync(join(work, "scripts/fresh-gate.sh"), 0o755);
	writeFileSync(join(work, "feature.txt"), "candidate\n");
	git(work, ["add", "-A"]);
	git(work, ["commit", "-m", "feat: broken fast gate [test]"]);
	const result = await open(work);
	expect(result.code, JSON.stringify(result)).toBe(0);
	expect(git(work, ["ls-remote", "--heads", "origin", "refs/heads/wip/*"])).toContain("refs/heads/wip/");
	const log = readFileSync(gh.log, "utf8");
	expect(log).toContain("Notes:");
	expect(log).toContain("fast gate");
	expect(log).toContain("GitHub CI");
});

test("PUSHCHECK1: pr open still refuses a dirty tree before pushing", async () => {
	const { work, fakeBin } = fixture();
	process.env.AGENT_NAME = "FoggyValley";
	const gh = fakeGh(fakeBin);
	gh.set({ head: "[]" });
	writeFileSync(join(work, "owned.txt"), "dirty change\n");
	const result = await open(work);
	expect(result.code).toBe(2);
	expect(result.errors?.[0]?.code).toBe("PR_DIRTY_TREE");
	expect(wipRefs(work)).toBe("");
});

test("PUSHCHECK1: ten consecutive pr open runs on a local bare repo with a fake gh each create a pull request under 20 s", async () => {
	const { work, fakeBin } = fixture();
	process.env.AGENT_NAME = "FoggyValley";
	const gh = fakeGh(fakeBin);
	const times: number[] = [];
	for (let index = 0; index < 10; index += 1) {
		gh.set({ head: "[]" });
		writeFileSync(join(work, `run-${String(index)}.txt`), `run ${String(index)}\n`);
		git(work, ["add", `run-${String(index)}.txt`]);
		git(work, ["commit", "-m", `feat: ten-run candidate ${String(index)} [test]`]);
		const started = Date.now();
		const result = await open(work, { "--slug": `ten-${String(index)}` });
		const elapsed = Date.now() - started;
		expect(result.code, `run ${String(index)}: ${JSON.stringify(result)}`).toBe(0);
		expect(elapsed, `run ${String(index)}: ${elapsed} ms`).toBeLessThan(20_000); // wallclock: p99=8.1s headroom=2.4x
		times.push(elapsed);
	}
	const creates = readFileSync(gh.log, "utf8").split("BEGIN").slice(1).filter((block: string) => block.includes("\ncreate\n")).length;
	expect(creates).toBe(10);
	expect(times).toHaveLength(10);
}, fixtureDeadlineS(240) * 1000);
