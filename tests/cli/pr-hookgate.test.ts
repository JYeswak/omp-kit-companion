// PRHOOKGATE1 (ompkit-y6j5k.2.2): `omp-kit pr open --repo <hookless checkout>` must not publish a wip
// branch with no trusted pre-push chain. A checkout that carries kit hook members is judged by its own
// chain; a hookless one is judged by a canonical checkout's chain of the same origin through
// core.hooksPath; with no trusted chain anywhere the verb refuses and nothing is pushed.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { fixture, git, scratch } from "./private-index-land.helpers.ts";
import { hooksDirHasTrustedKitMembers, kitHookMemberFiles, kitManagedDispatcherBody, kitRunnerBody } from "../../src/hook-trust.ts";
import { installedHookRepos } from "../../src/hook-refresh.ts";

// PR_MODULE is a runtime seam (the planted-negative form pr.test.ts uses): a static import cannot be
// pointed at a mutated module, so this file keeps the dynamic form for the same reason.
const { prOpenCommand } = await import(process.env.PR_MODULE ?? "../../src/pr.ts");

setDefaultTimeout(Math.round(fixtureDeadlineS(120) * 1000));

const savedEnv: Record<string, string | undefined> = {
	AGENT_NAME: process.env.AGENT_NAME,
	OMP_KIT_GH: process.env.OMP_KIT_GH,
	OMP_KIT_FLEET_WATCH_CONFIG: process.env.OMP_KIT_FLEET_WATCH_CONFIG,
	PIPELINE_BR: process.env.PIPELINE_BR,
	FAKE_BR_DIR: process.env.FAKE_BR_DIR,
	BR_LOG: process.env.BR_LOG,
};
afterEach(() => {
	for (const [key, value] of Object.entries(savedEnv)) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
});

/** The push's judging chain, read from the response's `data.hooks` without asserting an unchecked shape. */
function hooksOf(data: unknown): { source?: string; dir?: string } {
	if (typeof data !== "object" || data === null || !("hooks" in data)) return {};
	const hooks = data.hooks;
	if (typeof hooks !== "object" || hooks === null) return {};
	const source = "source" in hooks && typeof hooks.source === "string" ? hooks.source : undefined;
	const dir = "dir" in hooks && typeof hooks.dir === "string" ? hooks.dir : undefined;
	return { source, dir };
}

/** A fake `gh` that only needs to answer `pr create` for the success cases. */
function fakeGh(dir: string): void {
	const script = join(dir, "gh");
	writeFileSync(script, `#!/bin/sh
if [ "$1 $2" = "pr create" ]; then printf 'https://github.com/example/repo/pull/116\\n'; exit 0; fi
if [ "$1 $2" = "pr edit" ]; then exit 0; fi
if [ "$1 $2" = "pr list" ]; then printf '[]\\n'; exit 0; fi
if [ "$1 $2" = "pr checks" ]; then printf '[]\\n'; exit 0; fi
if [ "$1 $2" = "pr view" ]; then printf '{}\\n'; exit 0; fi
if [ "$1" = "api" ]; then printf '{"workflow_runs":[],"check_runs":[]}\\n'; exit 0; fi
exit 0
`);
	chmodSync(script, 0o755);
	process.env.OMP_KIT_GH = script;
	process.env.OMP_KIT_PR_CI_SCOPE = "not-applicable";
	const brStub = join(dir, "br");
	writeFileSync(brStub, `#!/bin/sh\necho "$@" >> "$BR_LOG"\nexit 1\n`);
	chmodSync(brStub, 0o755);
	process.env.PIPELINE_BR = brStub;
	process.env.FAKE_BR_DIR = dir;
	process.env.BR_LOG = join(dir, "br.log");
}

function open(repo: string) {
	// P1 (ompkit-o9i8g6.2): the fixture repo carries its own tracker marker, so recordCandidateReview
	// resolves the fixture tracker (the seam's fake br) and never walks up to a real one.
	mkdirSync(join(repo, ".beads"), { recursive: true });
	writeFileSync(join(repo, ".beads", "beads.db"), "");
	const flags = new Map<string, string | true>([["--bead", "ompkit-y6j5k.2.2"], ["--repo", repo]]);
	return prOpenCommand({ command: undefined as never, flags, json: true, robot: false } as never);
}

/** A fleet-watch config naming the canonical checkout whose hooks carry the chain. */
function fleetWatch(path: string, repos: string[]): void {
	writeFileSync(path, JSON.stringify({ sessions: repos.map((repo, index) => ({ session: `s${String(index)}`, repo })) }));
	process.env.OMP_KIT_FLEET_WATCH_CONFIG = path;
}

function hookless(work: string): void {
	rmSync(join(work, ".git", "hooks", "pre-push"), { force: true });
	rmSync(join(work, ".git", "hooks", "hooks.d"), { recursive: true, force: true });
	rmSync(join(work, ".git", "hooks", "40-omp-kit-fixture"), { force: true });
}

function installLegacyKitChain(work: string): void {
	const runner = kitRunnerBody();
	const members = kitHookMemberFiles("pre-push");
	if (runner === null || members === null) throw new Error("kit pre-push hooks are unavailable");
	mkdirSync(join(work, ".git", "hooks", "hooks.d", "pre-push"), { recursive: true });
	mkdirSync(join(work, ".git", "hooks", "hooks.d", "commit-msg"), { recursive: true });
	writeFileSync(join(work, ".git", "hooks", "pre-push"), runner, { mode: 0o755 });
	chmodSync(join(work, ".git", "hooks", "pre-push"), 0o755);
	const commitMsgMembers = kitHookMemberFiles("commit-msg");
	if (commitMsgMembers === null) throw new Error("kit commit-msg member set is unavailable");
	for (const member of commitMsgMembers) {
		const dest = join(work, ".git", "hooks", "hooks.d", "commit-msg", member.name);
		mkdirSync(dirname(dest), { recursive: true });
		writeFileSync(dest, member.bytes, { mode: member.executable ? 0o755 : 0o644 });
		chmodSync(dest, member.executable ? 0o755 : 0o644);
	}
	for (const member of members) {
		const dest = join(work, ".git", "hooks", "hooks.d", "pre-push", member.name);
		writeFileSync(dest, member.bytes, { mode: member.executable ? 0o755 : 0o644 });
		chmodSync(dest, member.executable ? 0o755 : 0o644);
	}
}

/** The KITHOOKDIRT1 layout: tracked .githooks chain with the managed dispatcher, members in .git/omp-kit-hooks. */
function managedChain(work: string, options: { mirror?: boolean; dispatcher?: string; installCommitMsg?: boolean } = {}): string {
	hookless(work);
	git(work, ["config", "core.hooksPath", ".githooks"]);
	const kindDir = join(work, ".githooks", "hooks.d", "pre-push");
	mkdirSync(kindDir, { recursive: true });
	// The canonical tracked CFS pre-push chain runner; the trust check pins this exact body hash.
	const runner = `#!/usr/bin/env bash
# CFS pre-push chain-runner.
# Execute tracked hooks.d/pre-push plugins before any machine-local legacy hook.
set -uo pipefail

HOOK_DIR="$(cd "$(dirname "\${BASH_SOURCE[0]}")" && pwd)"
RUN_DIR="$HOOK_DIR/hooks.d/pre-push"
INPUT_FILE="$(mktemp "\${TMPDIR:-/tmp}/cfs-pre-push.XXXXXX")"
trap 'rm -f "$INPUT_FILE"' EXIT
cat >"$INPUT_FILE"

if [ -d "$RUN_DIR" ]; then
  for plugin in "$RUN_DIR"/*; do
    [ -f "$plugin" ] || continue
    [ -n "$(find "$plugin" -prune -perm -u+x)" ] || continue
    "$plugin" <"$INPUT_FILE" || exit $?
  done
fi

# Preserve a machine-local pre-push hook if one exists outside this tracked chain.
GIT_DIR="$(git rev-parse --git-dir)"
LEGACY_HOOK="$GIT_DIR/hooks/pre-push"
if [ -x "$LEGACY_HOOK" ] && [ "$LEGACY_HOOK" != "$HOOK_DIR/pre-push" ]; then
  "$LEGACY_HOOK" "$@" <"$INPUT_FILE"
fi
`;
	writeFileSync(join(work, ".githooks", "pre-push"), runner, { mode: 0o755 });
	chmodSync(join(work, ".githooks", "pre-push"), 0o755);
	const dispatcher = options.dispatcher ?? kitManagedDispatcherBody();
	if (dispatcher === null) throw new Error("kit managed dispatcher body is unavailable");
	writeFileSync(join(kindDir, "99-omp-kit-managed"), dispatcher, { mode: 0o755 });
	chmodSync(join(kindDir, "99-omp-kit-managed"), 0o755);
	const mirror = join(work, ".git", "omp-kit-hooks", "hooks.d", "pre-push");
	if (options.mirror === true) {
		const members = kitHookMemberFiles("pre-push");
		if (members === null) throw new Error("kit pre-push member set is unavailable");
		mkdirSync(mirror, { recursive: true });
		for (const member of members) {
			const dest = join(mirror, member.name);
			writeFileSync(dest, member.bytes, { mode: member.executable ? 0o755 : 0o644 });
			chmodSync(dest, member.executable ? 0o755 : 0o644);
		}
		if (options.installCommitMsg !== false) {
			const commitMsgMembers = kitHookMemberFiles("commit-msg");
			if (commitMsgMembers === null) throw new Error("kit commit-msg member set is unavailable");
			const commitMirror = join(work, ".git", "omp-kit-hooks", "hooks.d", "commit-msg");
			for (const member of commitMsgMembers) {
				const dest = join(commitMirror, member.name);
				mkdirSync(dirname(dest), { recursive: true });
				writeFileSync(dest, member.bytes, { mode: member.executable ? 0o755 : 0o644 });
				chmodSync(dest, member.executable ? 0o755 : 0o644);
			}
		}
	}
	return mirror;
}

test("PRHOOKGATE1: a checkout with kit members is judged by its own pre-push chain", async () => {
	const { work, fakeBin } = fixture();
	process.env.AGENT_NAME = "DarkFern";
	fakeGh(fakeBin);
	const result = await open(work);
	expect(result.code).toBe(0);
	expect(hooksOf(result.data).source).toBe("own");
	const tracker = ((result.data ?? {}) as Record<string, unknown>).tracker as Record<string, unknown> | undefined;
	expect(tracker?.outcome).toBe("unrecorded");
});

test("PRHOOKGATE1: a hookless checkout is judged by the canonical chain through core.hooksPath", async () => {
	const { work, fakeBin } = fixture();
	const bare = git(work, ["remote", "get-url", "origin"]).trim();
	process.env.AGENT_NAME = "DarkFern";
	fakeGh(fakeBin);
	hookless(work);
	// The canonical checkout: a second clone of the same origin whose hooks carry the chain.
	const canonical = join(scratch, "hookgate-canonical");
	git(scratch, ["clone", bare, canonical]);
	installLegacyKitChain(canonical);
	fleetWatch(join(scratch, "hookgate-fleet-watch.json"), [canonical]);
	const result = await open(work);
	expect(result.code).toBe(0);
	const hooks = hooksOf(result.data);
	expect(hooks.source).toBe("canonical");
	expect(hooks.dir).toContain(canonical);
});

test("PRHOOKGATE1: the canonical chain's real member refusal stops the push", async () => {
	const { work, fakeBin } = fixture();
	const bare = git(work, ["remote", "get-url", "origin"]).trim();
	process.env.AGENT_NAME = "DarkFern";
	fakeGh(fakeBin);
	hookless(work);
	const canonical = join(scratch, "hookgate-refusing");
	git(scratch, ["clone", bare, canonical]);
	// Trusted tracked canonical chain, but its paired commit-msg mirror is absent: the real 41 member
	// refuses before any branch is published, proving the canonical chain's member bytes are load-bearing.
	managedChain(canonical, { mirror: true, installCommitMsg: false });
	git(work, ["config", "--local", "ovnfs.source", canonical]);
	fleetWatch(join(scratch, "hookgate-fleet-watch-refuse.json"), [canonical]);
	const result = await open(work);
	expect(result.code).toBe(2);
	const errors = result.errors ?? [];
	expect(errors[0]?.code).toBe("PR_PUSH_REFUSED");
	expect(String(errors[0]?.message)).toContain("MISSING paired commit-msg member");
	expect(git(bare, ["for-each-ref", "--format=%(refname)", "refs/heads/wip/"]).trim()).toBe("");
});

test("PRHOOKGATE1: KITHOOKDIRT1 tracked hooks with the exact dispatcher and mirror are trusted", async () => {
	const { work, fakeBin } = fixture();
	const bare = git(work, ["remote", "get-url", "origin"]).trim();
	process.env.AGENT_NAME = "DarkFern";
	fakeGh(fakeBin);
	managedChain(work, { mirror: true });
	fleetWatch(join(scratch, "hookgate-fleet-watch-cfs.json"), []);
	const result = await open(work);
	expect(result.code).toBe(0);
	expect(hooksOf(result.data).source).toBe("own");
	expect(git(bare, ["for-each-ref", "--format=%(refname)", "refs/heads/wip/"])).toContain("refs/heads/wip/");
});

test("PRHOOKGATE1: a real kit member runs at the tracked push and refuses before publication", async () => {
	const { work, fakeBin } = fixture();
	const bare = git(work, ["remote", "get-url", "origin"]).trim();
	process.env.AGENT_NAME = "DarkFern";
	fakeGh(fakeBin);
	managedChain(work, { mirror: true, installCommitMsg: false });
	fleetWatch(join(scratch, "hookgate-fleet-watch-real-member.json"), []);
	const result = await open(work);
	expect(result.code).toBe(2);
	expect(result.errors?.[0]?.code).toBe("PR_PUSH_REFUSED");
	expect(String(result.errors?.[0]?.message)).toContain("MISSING paired commit-msg member");
	expect(git(bare, ["for-each-ref", "--format=%(refname)", "refs/heads/wip/"]).trim()).toBe("");
});

test("PRHOOKGATE1: managed dispatcher without its resolved mirror is refused", async () => {
	for (const emptyMirror of [false, true]) {
		const { work, fakeBin } = fixture();
		const bare = git(work, ["remote", "get-url", "origin"]).trim();
		process.env.AGENT_NAME = "DarkFern";
		fakeGh(fakeBin);
		const mirror = managedChain(work);
		if (emptyMirror) mkdirSync(mirror, { recursive: true });
		fleetWatch(join(scratch, `hookgate-fleet-watch-nomirror-${String(emptyMirror)}.json`), []);
		const result = await open(work);
		expect(result.code).toBe(2);
		expect(result.errors?.[0]?.code).toBe("PR_HOOKS_UNAVAILABLE");
		expect(git(bare, ["for-each-ref", "--format=%(refname)", "refs/heads/wip/"]).trim()).toBe("");
	}
});

test("PRHOOKGATE1: hook refresh recognizes the tracked mirror layout even with a stale dispatcher", () => {
	const { work } = fixture();
	managedChain(work, {
		dispatcher: "#!/bin/sh\n# stale managed dispatcher from an older release\nexit 0\n",
		mirror: true,
	});
	fleetWatch(join(scratch, "hookgate-fleet-watch-stale.json"), [work]);
	expect(installedHookRepos(scratch).some((entry) => entry.repo === work)).toBe(true);
});

test("PRHOOKGATE1: a changed or foreign managed dispatcher is refused", async () => {
	const canonical = kitManagedDispatcherBody();
	if (canonical === null) throw new Error("kit managed dispatcher body is unavailable");
	const cases: [string, string][] = [
		["changed", `${canonical}\n# changed dispatcher\n`],
		["foreign", "#!/bin/sh\n# foreign dispatcher\nexit 0\n"],
	];
	for (const [label, dispatcher] of cases) {
		const { work, fakeBin } = fixture();
		process.env.AGENT_NAME = "DarkFern";
		fakeGh(fakeBin);
		managedChain(work, { dispatcher, mirror: true });
		fleetWatch(join(scratch, `hookgate-fleet-watch-dispatcher-${label}.json`), []);
		const result = await open(work);
		expect(result.code).toBe(2);
		expect(result.errors?.[0]?.code).toBe("PR_HOOKS_UNAVAILABLE");
	}
});

test("PRHOOKGATE1: an ovnfs checkout resolves the trusted mirror through the dispatcher's own source rules", async () => {
	for (const mode of ["ovnfs.source", "alternates"] as const) {
		const { work, fakeBin } = fixture();
		const bare = git(work, ["remote", "get-url", "origin"]).trim();
		const canonical = join(scratch, `hookgate-ovnfs-canonical-${mode.replaceAll(".", "-")}`);
		git(scratch, ["clone", bare, canonical]);
		managedChain(canonical, { mirror: true });
		process.env.AGENT_NAME = "DarkFern";
		fakeGh(fakeBin);
		hookless(work);
		if (mode === "ovnfs.source") git(work, ["config", "--local", "ovnfs.source", canonical]);
		else {
			mkdirSync(join(work, ".git", "objects", "info"), { recursive: true });
			writeFileSync(join(work, ".git", "objects", "info", "alternates"), `${join(canonical, ".git", "objects")}\n`);
		}
		fleetWatch(join(scratch, `hookgate-fleet-watch-ovnfs-${mode.replaceAll(".", "-")}.json`), [canonical]);
		const result = await open(work);
		expect(result.code).toBe(0);
		const hooks = hooksOf(result.data);
		expect(hooks.source).toBe("canonical");
		expect(hooks.dir).toContain(canonical);
		expect(git(bare, ["for-each-ref", "--format=%(refname)", "refs/heads/wip/"])).toContain("refs/heads/wip/");
	}
});

test("PRHOOKGATE1: a direct legacy 40 member with its own exit-0 pre-push entry is refused", async () => {
	const { work, fakeBin } = fixture();
	const bare = git(work, ["remote", "get-url", "origin"]).trim();
	process.env.AGENT_NAME = "DarkFern";
	fakeGh(fakeBin);
	hookless(work);
	writeFileSync(join(work, ".git", "hooks", "40-omp-kit-empty"), "", { mode: 0o755 });
	chmodSync(join(work, ".git", "hooks", "40-omp-kit-empty"), 0o755);
	writeFileSync(join(work, ".git", "hooks", "pre-push"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
	chmodSync(join(work, ".git", "hooks", "pre-push"), 0o755);
	fleetWatch(join(scratch, "hookgate-fleet-watch-legacy-direct.json"), []);
	const result = await open(work);
	expect(result.code).toBe(2);
	expect(result.errors?.[0]?.code).toBe("PR_HOOKS_UNAVAILABLE");
	expect(git(bare, ["for-each-ref", "--format=%(refname)", "refs/heads/wip/"]).trim()).toBe("");
});

test("PRHOOKGATE1: a symlinked mirror directory is refused", async () => {
	const { work, fakeBin } = fixture();
	const bare = git(work, ["remote", "get-url", "origin"]).trim();
	process.env.AGENT_NAME = "DarkFern";
	fakeGh(fakeBin);
	const mirror = managedChain(work, { mirror: true });
	const outside = join(scratch, "hookgate-symlink-outside-mirror");
	renameSync(mirror, outside);
	symlinkSync(outside, mirror, "dir");
	fleetWatch(join(scratch, "hookgate-fleet-watch-symlink.json"), []);
	const result = await open(work);
	expect(result.code).toBe(2);
	expect(result.errors?.[0]?.code).toBe("PR_HOOKS_UNAVAILABLE");
	expect(git(bare, ["for-each-ref", "--format=%(refname)", "refs/heads/wip/"]).trim()).toBe("");
});

test("PRHOOKGATE1: an edited, empty or exit-0 kit member is refused by its content hash", async () => {
	for (const [label, body] of [["empty", ""], ["exit-zero", "#!/bin/sh\nexit 0\n"]] as const) {
		const { work, fakeBin } = fixture();
		process.env.AGENT_NAME = "DarkFern";
		fakeGh(fakeBin);
		const mirror = managedChain(work, { mirror: true });
		const member = join(mirror, "40-omp-kit-pushed-beads");
		writeFileSync(member, body, { mode: 0o755 });
		chmodSync(member, 0o755);
		fleetWatch(join(scratch, `hookgate-fleet-watch-hash-${label}.json`), []);
		const result = await open(work);
		expect(result.code).toBe(2);
		expect(result.errors?.[0]?.code).toBe("PR_HOOKS_UNAVAILABLE");
	}
});

test("PRHOOKGATE1: a valid dispatcher and mirror with an exit-0 pre-push entry is refused", async () => {
	const { work, fakeBin } = fixture();
	process.env.AGENT_NAME = "DarkFern";
	fakeGh(fakeBin);
	managedChain(work, { mirror: true });
	const entry = join(work, ".githooks", "pre-push");
	writeFileSync(entry, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
	chmodSync(entry, 0o755);
	fleetWatch(join(scratch, "hookgate-fleet-watch-entry-exit0.json"), []);
	const result = await open(work);
	expect(result.code).toBe(2);
	expect(result.errors?.[0]?.code).toBe("PR_HOOKS_UNAVAILABLE");
});

test("PRHOOKGATE1: an echo-only pre-push loop is refused as a custom entry", async () => {
	const { work, fakeBin } = fixture();
	process.env.AGENT_NAME = "DarkFern";
	fakeGh(fakeBin);
	managedChain(work, { mirror: true });
	const entry = join(work, ".githooks", "pre-push");
	writeFileSync(entry, "#!/bin/sh\nfor f in hooks.d/pre-push/*; do\n  printf '%s -x || exit 1\\n' \"$f\"\ndone\n", { mode: 0o755 });
	chmodSync(entry, 0o755);
	fleetWatch(join(scratch, "hookgate-fleet-watch-entry-echo.json"), []);
	const result = await open(work);
	expect(result.code).toBe(2);
	expect(result.errors?.[0]?.code).toBe("PR_HOOKS_UNAVAILABLE");
});

test("PRHOOKGATE1: an extra executable file in the mirror is refused", async () => {
	const { work, fakeBin } = fixture();
	process.env.AGENT_NAME = "DarkFern";
	fakeGh(fakeBin);
	const mirror = managedChain(work, { mirror: true });
	const extra = join(mirror, "50-extra");
	writeFileSync(extra, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
	chmodSync(extra, 0o755);
	fleetWatch(join(scratch, "hookgate-fleet-watch-extra.json"), []);
	const result = await open(work);
	expect(result.code).toBe(2);
	expect(result.errors?.[0]?.code).toBe("PR_HOOKS_UNAVAILABLE");
});

test("PRHOOKGATE1: an extra executable beside the tracked dispatcher is refused", async () => {
	const { work, fakeBin } = fixture();
	process.env.AGENT_NAME = "DarkFern";
	fakeGh(fakeBin);
	managedChain(work, { mirror: true });
	const extra = join(work, ".githooks", "hooks.d", "pre-push", "00-evil");
	writeFileSync(extra, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
	chmodSync(extra, 0o755);
	fleetWatch(join(scratch, "hookgate-fleet-watch-kind-extra.json"), []);
	const result = await open(work);
	expect(result.code).toBe(2);
	expect(result.errors?.[0]?.code).toBe("PR_HOOKS_UNAVAILABLE");
});

test("PRHOOKGATE1: a committed clean tracked plugin beside the dispatcher is allowed", () => {
	const { work } = fixture();
	managedChain(work, { mirror: true });
	const extra = join(work, ".githooks", "hooks.d", "pre-push", "10-site-plugin");
	writeFileSync(extra, "#!/bin/sh\nexit 0\n", { mode: 0o755 });
	chmodSync(extra, 0o755);
	expect(hooksDirHasTrustedKitMembers(join(work, ".githooks"), work)).toBe(false);
	git(work, ["add", ".githooks"]);
	git(work, ["commit", "-q", "-m", "site hook [test]"]);
	expect(hooksDirHasTrustedKitMembers(join(work, ".githooks"), work)).toBe(true);
});

test("PRHOOKGATE1: with no trusted chain anywhere the verb refuses and nothing is pushed", async () => {
	const { work, fakeBin } = fixture();
	const bare = git(work, ["remote", "get-url", "origin"]).trim();
	process.env.AGENT_NAME = "DarkFern";
	fakeGh(fakeBin);
	hookless(work);
	fleetWatch(join(scratch, "hookgate-fleet-watch-empty.json"), []);
	const result = await open(work);
	expect(result.code).toBe(2);
	const errors = result.errors ?? [];
	expect(errors[0]?.code).toBe("PR_HOOKS_UNAVAILABLE");
	// The refusal happens before the push: the remote carries no wip branch for this seat.
	const branches = git(bare, ["for-each-ref", "--format=%(refname)", "refs/heads/wip/"]);
	expect(branches.trim()).toBe("");
});
