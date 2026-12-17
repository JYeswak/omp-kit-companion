// Affected-test source dependencies: src/land.ts
import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";
import { LAND_DEFAULT_TIMEOUT_MS, command, expectLandSchema, git, remoteHead, responseCode, scratch, stringEnvironment } from "./private-index-land.helpers.ts";
import type * as LandParentFixture from "./land-exact-parent.helpers.ts";
// The planted run supplies the parent's fixture so it can reproduce host disk pressure.
const { exactParentRun, exactParentSetup, expectUnpublished, writeExactParentGate } =
	await import(process.env.OMP_KIT_TEST_LAND_HELPER ?? "./land-exact-parent.helpers.ts") as typeof LandParentFixture;

setDefaultTimeout(Math.max(LAND_DEFAULT_TIMEOUT_MS, Math.round(fixtureDeadlineS(90) * 1000)));

test("LANDSIBLING1 exact-parent publishes the reviewed commit while local main keeps two unpushed commits", () => {
	const setup = exactParentSetup();
	const mainBefore = git(setup.work, ["rev-parse", "main"]).trim();
	expect(mainBefore).toBe(setup.held[1]!);
	const run = exactParentRun(setup, setup.reviewed);
	expect(run.status, JSON.stringify(run.body)).toBe(0);
	expectLandSchema(run.body.data);
	const data = run.body.data as {
		overall: string; candidate_sha: string; pushed_sha: string; base: string; paths: string[];
		exact_parent: { candidate: string; base: string; checkout: string; checkout_removed: boolean };
		local_reconcile: { state: string; applied: boolean };
	};
	expect(data.overall).toBe("PUSHED");
	expect(data.pushed_sha).toBe(setup.reviewed);
	expect(data.base).toBe(setup.base);
	expect(data.paths).toEqual(["reviewed.txt"]);
	expect(remoteHead(setup.work)).toBe(setup.reviewed);
	expect(git(setup.bare, ["rev-parse", "refs/heads/main"]).trim()).toBe(setup.reviewed);
	// The held commits never left this machine and stay on local main, unchanged and unpublished.
	for (const held of setup.held) {
		expectUnpublished(setup, held);
		git(setup.work, ["merge-base", "--is-ancestor", held, "main"]);
	}
	// Local main now also holds the published commit, by a merge that leaves the held commits where they were.
	git(setup.work, ["merge-base", "--is-ancestor", setup.reviewed, "main"]);
	expect(data.local_reconcile).toMatchObject({ state: "MERGED", applied: true });
	const unpublished = git(setup.work, ["rev-list", "origin/main..main"]).trim().split("\n");
	expect(unpublished).toEqual(expect.arrayContaining(setup.held));
	// The private checkout was created for exactly this commit and removed afterwards.
	const name = `exact-parent-${setup.reviewed.slice(0, 12)}`;
	expect(data.exact_parent).toEqual({ candidate: setup.reviewed, base: setup.base, checkout: name, checkout_removed: true });
	expect(readFileSync(setup.calls, "utf8").trim().split("\n")).toEqual([`new --name ${name} --rev ${setup.reviewed}`, `rm ${name}`]);
	expect(existsSync(join(setup.copyRoot, name))).toBe(false);
});

test("POSTHOSTEDNOWAIT1 a busy canonical checkout does not hold the verified hosted result", () => {
	const setup = exactParentSetup();
	const originalMain = git(setup.work, ["rev-parse", "main"]).trim();
	const lock = join(setup.work, ".git", "git_converge.lock");
	const holder = String(process.pid);
	// The real bare origin creates this lock only after accepting the private push.
	// The private checkout cannot inherit it or hit it before publishing.
	writeFileSync(join(setup.bare, "hooks", "post-receive"), `#!/bin/sh\nprintf '%s' ${holder} > ${JSON.stringify(lock)}\n`, { mode: 0o755 });
	let result;
	try {
		result = exactParentRun(setup, setup.reviewed);
	} catch (error) {
		if (!(error instanceof Error) || !error.message.startsWith("TIMEOUT_UNDER_LOAD")) throw error;
		expect(remoteHead(setup.work)).toBe(setup.reviewed);
		expect(readFileSync(lock, "utf8")).toBe(holder);
		throw new Error("POSTHOSTEDNOWAIT1_HOSTED_BUT_CANONICAL_LOCK_DELAYED_RESULT", { cause: error });
	}
	expect(result.status, JSON.stringify(result.body)).toBe(0);
	expect(result.body.data).toMatchObject({
		overall: "PUSHED", pushed_sha: setup.reviewed,
		local_reconcile: { state: "REFUSED", applied: false, reason: "CONVERGE_BUSY" },
		exact_parent: { checkout_removed: true },
	});
	expect(remoteHead(setup.work)).toBe(setup.reviewed);
	expect(git(setup.work, ["rev-parse", "main"]).trim()).toBe(originalMain);
	expect(readFileSync(lock, "utf8")).toBe(holder);
	for (const held of setup.held) expectUnpublished(setup, held);
});

test("LANDREBASE1 exact-parent rebases the identical reviewed diff onto a moved tip and lands it", () => {
	const setup = exactParentSetup();
	// The reviewed commit belongs to someone else and was committed long ago, so the published commit shows
	// whose work it is, which process re-parented it, and when: a preserved GIT_COMMITTER_DATE would claim a
	// 2020 commitment for bytes that are minutes old.
	const reviewedCommittedAt = "2020-01-02T03:04:05+0000";
	git(setup.work, ["switch", "-q", "reviewed"]);
	const amend = runFixture(["git", "-C", setup.work, "commit", "--amend", "--no-edit", "--author", "Reviewed Author <reviewed@example.invalid>", "--date", reviewedCommittedAt], {
		cwd: setup.work, floor_s: 20, env: { ...stringEnvironment(process.env), GIT_COMMITTER_DATE: reviewedCommittedAt },
	});
	if (amend.rc !== 0) throw new Error(new TextDecoder().decode(amend.stderr));
	setup.reviewed = git(setup.work, ["rev-parse", "HEAD"]).trim();
	git(setup.work, ["switch", "-q", "main"]);
	// A peer advances origin after the reviewed commit was built, so its parent is no longer the tip.
	const peer = join(scratch, `exact-parent-peer-${globalThis.fixtureNumber++}`);
	git(scratch, ["clone", "--no-hardlinks", "--branch", "main", setup.bare, peer]);
	git(peer, ["config", "user.name", "peer"]);
	git(peer, ["config", "user.email", "peer@example.invalid"]);
	writeFileSync(join(peer, "peer-advance.txt"), "peer advance\n");
	git(peer, ["add", "--", "peer-advance.txt"]);
	git(peer, ["commit", "-m", "peer advance [test]"]);
	git(peer, ["push", "origin", "HEAD:refs/heads/main"]);
	const tip = remoteHead(setup.work);
	expect(tip).not.toBe(setup.base);
	// The land's own start: a published commit committed "now" is later than this, the reviewed commit's 2020
	// date is not, and a `>=` between two timestamps inside the window would admit the bug this guards.
	const startedAt = Math.floor(Date.now() / 1000);
	const run = exactParentRun(setup, setup.reviewed);
	expect(run.status, JSON.stringify(run.body)).toBe(0);
	expectLandSchema(run.body.data);
	const data = run.body.data as { overall: string; pushed_sha: string; base: string; local_reconcile: { state: string; applied: boolean }; exact_parent: { candidate: string; base: string }; exact_parent_rebase: { attempts: number; root_candidate: string; candidate: string; base: string; range_diff: string; commits: number; reviewed_diff_sha256: string; published_diff_sha256: string } };
	expect(data.overall).toBe("PUSHED");
	// The published commit is the reviewed patch re-parented onto the tip that moved under it.
	const published = data.pushed_sha;
	expect(published).not.toBe(setup.reviewed);
	expect(git(setup.work, ["show", "-s", "--format=%P", published]).trim()).toBe(tip);
	expect(remoteHead(setup.work)).toBe(published);
	expect(data.exact_parent).toMatchObject({ candidate: published, base: tip });
	expect(data.exact_parent_rebase).toMatchObject({ attempts: 1, root_candidate: setup.reviewed, candidate: published, base: tip, range_diff: "IDENTICAL", commits: 1 });
	// The record carries both full-index diff hashes, so an audit sees which bytes the oracle compared.
	expect(data.exact_parent_rebase.reviewed_diff_sha256).toMatch(/^[0-9a-f]{64}$/);
	expect(data.exact_parent_rebase.published_diff_sha256).toBe(data.exact_parent_rebase.reviewed_diff_sha256);
	const field = (sha: string, format: string): string => git(setup.work, ["show", "-s", `--format=${format}`, sha]).trim();
	// Author identity and date survive; the committer is the process that ran the rebase, not its author.
	expect(field(published, "%an <%ae>")).toBe("Reviewed Author <reviewed@example.invalid>");
	expect(field(published, "%aI")).toBe(field(setup.reviewed, "%aI"));
	expect(field(published, "%cn <%ce>")).not.toBe("Reviewed Author <reviewed@example.invalid>");
	// The author's date is the reviewed one; the committer's is the land itself, inside the test window.
	expect(Number(field(published, "%at"))).toBe(Number(field(setup.reviewed, "%at")));
	expect(Number(field(setup.reviewed, "%ct"))).toBeLessThan(startedAt);
	expect(Number(field(published, "%ct"))).toBeGreaterThanOrEqual(startedAt);
	// The reviewed bytes are the contract: the published patch and the reviewed patch are the same change.
	expect(git(setup.work, ["range-diff", "--no-color", `${setup.base}..${setup.reviewed}`, `${tip}..${published}`]).trim().split("\n")[0]).toContain(" = 1: ");
	expect(field(published, "%B")).toBe(field(setup.reviewed, "%B"));
	// Only the rebased commit reached origin; the reviewed one it came from was never pushed.
	expectUnpublished(setup, setup.reviewed);
	// The private checkout was created for the re-parented commit, never for the stale one.
	const name = `exact-parent-${published.slice(0, 12)}`;
	expect(readFileSync(setup.calls, "utf8").trim().split("\n")).toEqual([`new --name ${name} --rev ${published}`, `rm ${name}`]);
	// The canonical main took the published commit, and the held commits still never left this machine.
	expect(data.local_reconcile).toMatchObject({ state: "MERGED", applied: true });
	expect(git(setup.work, ["rev-list", "origin/main..main"]).trim().split("\n")).toEqual(expect.arrayContaining(setup.held));
});

test("LANDREBASE1 exact-parent re-parents a tip that advances during the gate and lands it", () => {
	const setup = exactParentSetup();
	// Give both repositories a disjoint peer object, without moving either main.
	git(setup.work, ["switch", "-q", "-c", "peer", setup.base]);
	writeFileSync(join(setup.work, "peer.txt"), "peer work\n");
	git(setup.work, ["add", "peer.txt"]);
	git(setup.work, ["commit", "-m", "independent peer commit [test]"]);
	const peer = git(setup.work, ["rev-parse", "HEAD"]).trim();
	git(setup.work, ["switch", "-q", "main"]);
	git(setup.bare, ["fetch", "--no-tags", setup.work, "refs/heads/peer"]);
	const draft = join(setup.work, "draft.txt");
	writeFileSync(draft, "unsaved local work\n");
	// Advance only the disposable origin, during the gate, once: the retry's own gate must see a quiet tip.
	const advanced = join(scratch, `exact-parent-advanced-${globalThis.fixtureNumber++}`);
	writeExactParentGate(setup.work, [
		`if [ ! -e ${JSON.stringify(advanced)} ]; then : > ${JSON.stringify(advanced)}; git -C ${JSON.stringify(setup.bare)} update-ref refs/heads/main ${peer} ${setup.base} || exit 1; fi`,
		`printf 'FRESH-GATE: GREEN commit=%s\\n' "$2"`,
	].join("\n"));
	const run = exactParentRun(setup, setup.reviewed);
	expect(run.status, JSON.stringify(run.body)).toBe(0);
	expectLandSchema(run.body.data);
	const data = run.body.data as { overall: string; pushed_sha: string; exact_parent_rebase: { attempts: number; root_candidate: string; candidate: string; base: string; range_diff: string } };
	expect(data.overall).toBe("PUSHED");
	const published = data.pushed_sha;
	expect(published).not.toBe(setup.reviewed);
	// The tip that moved under the gate is the published commit's parent, not the one the gate started on.
	expect(git(setup.work, ["show", "-s", "--format=%P", published]).trim()).toBe(peer);
	expect(remoteHead(setup.work)).toBe(published);
	expect(data.exact_parent_rebase).toMatchObject({ attempts: 1, root_candidate: setup.reviewed, candidate: published, base: peer, range_diff: "IDENTICAL" });
	expectUnpublished(setup, setup.reviewed);
	for (const held of setup.held) expectUnpublished(setup, held);
	// Both sides of the re-parent left their pins behind once it published: the re-parented commit and the
	// reviewed candidate the first attempt pinned.
	expect(git(setup.work, ["for-each-ref", "--format=%(refname)", "refs/omp-kit/land-candidates"]).trim()).toBe("");
	// Nothing in the canonical checkout moved: the draft and the held commits are where they were.
	expect(readFileSync(draft, "utf8")).toBe("unsaved local work\n");
	expect(git(setup.work, ["merge-base", "--is-ancestor", setup.held[1]!, "main"]).trim()).toBe("");
});

test("LANDREBASE1 exact-parent lands on the second re-parent when the tip advances before and during the gate", () => {
	const setup = exactParentSetup();
	// First advance, before the land starts: a peer commits to origin.
	const peer = join(scratch, `exact-parent-peer-${globalThis.fixtureNumber++}`);
	git(scratch, ["clone", "--no-hardlinks", "--branch", "main", setup.bare, peer]);
	git(peer, ["config", "user.name", "peer"]);
	git(peer, ["config", "user.email", "peer@example.invalid"]);
	writeFileSync(join(peer, "first-advance.txt"), "first\n");
	git(peer, ["add", "--", "first-advance.txt"]);
	git(peer, ["commit", "-m", "first advance [test]"]);
	git(peer, ["push", "origin", "HEAD:refs/heads/main"]);
	const firstTip = remoteHead(setup.work);
	expect(firstTip).not.toBe(setup.base);
	// Second advance, during the gate: one commit deeper on the same chain, disjoint from the reviewed file.
	git(peer, ["fetch", "--no-tags", "origin", "refs/heads/main"]);
	writeFileSync(join(peer, "second-advance.txt"), "second\n");
	git(peer, ["add", "--", "second-advance.txt"]);
	git(peer, ["commit", "-m", "second advance [test]"]);
	const secondTip = git(peer, ["rev-parse", "HEAD"]).trim();
	git(setup.bare, ["fetch", "--no-tags", peer, "refs/heads/main:refs/heads/second"]);
	const advanced = join(scratch, `exact-parent-advanced-${globalThis.fixtureNumber++}`);
	writeExactParentGate(setup.work, [
		`if [ ! -e ${JSON.stringify(advanced)} ]; then : > ${JSON.stringify(advanced)}; git -C ${JSON.stringify(setup.bare)} update-ref refs/heads/main ${secondTip} ${firstTip} || exit 1; fi`,
		`printf 'FRESH-GATE: GREEN commit=%s\\n' "$2"`,
	].join("\n"));
	const run = exactParentRun(setup, setup.reviewed);
	expect(run.status, JSON.stringify(run.body)).toBe(0);
	const data = run.body.data as { overall: string; pushed_sha: string; exact_parent_rebase: { attempts: number; root_candidate: string; candidate: string; base: string } };
	expect(data.overall).toBe("PUSHED");
	expect(data.exact_parent_rebase).toMatchObject({ attempts: 2, root_candidate: setup.reviewed, candidate: data.pushed_sha, base: secondTip });
	expect(git(setup.work, ["show", "-s", "--format=%P", data.pushed_sha]).trim()).toBe(secondTip);
	expect(remoteHead(setup.work)).toBe(data.pushed_sha);
	expectUnpublished(setup, setup.reviewed);
});

test("LANDREBASE1 exact-parent refuses the retry when the re-parented commit cannot be pinned", () => {
	const setup = exactParentSetup();
	const peer = join(scratch, `exact-parent-peer-${globalThis.fixtureNumber++}`);
	git(scratch, ["clone", "--no-hardlinks", "--branch", "main", setup.bare, peer]);
	git(peer, ["config", "user.name", "peer"]);
	git(peer, ["config", "user.email", "peer@example.invalid"]);
	writeFileSync(join(peer, "peer-advance.txt"), "peer advance\n");
	git(peer, ["add", "--", "peer-advance.txt"]);
	git(peer, ["commit", "-m", "peer advance [test]"]);
	git(peer, ["push", "origin", "HEAD:refs/heads/main"]);
	const tip = remoteHead(setup.work);
	// The first attempt to pin a re-parented commit fails, and land must not treat that as pinned.
	const counter = join(scratch, `exact-parent-pin-${globalThis.fixtureNumber++}`);
	writeFileSync(counter, "0\n");
	const realGit = Bun.which("git");
	if (realGit === null) throw new Error("git is not on PATH");
	writeFileSync(join(setup.fakeBin, "git"), [
		"#!/bin/sh",
		'if [ "$1" = "update-ref" ] && [ "$2" != "-d" ]; then',
		"  case \"$2\" in refs/omp-kit/land-candidates/*)",
		`    n=$(cat ${JSON.stringify(counter)} 2>/dev/null || echo 0)`,
		"    n=$((n+1))",
		`    printf '%s\\n' "$n" > ${JSON.stringify(counter)}`,
		'    if [ "$n" = "1" ]; then printf "pin refused by fixture\\n" >&2; exit 1; fi',
		"  ;; esac",
		"fi",
		`exec ${JSON.stringify(realGit)} "$@"`,
		"",
	].join("\n"), { mode: 0o755 });
	const run = exactParentRun(setup, setup.reviewed);
	expect(run.status, JSON.stringify(run.body)).not.toBe(0);
	expect(responseCode(run.body)).toBe("LAND_EXACT_PARENT_REBASE_REFUSED");
	expect((run.body.errors as { message?: string }[] | undefined)?.[0]?.message).toContain("could not be pinned");
	expect(remoteHead(setup.work)).toBe(tip);
	expectUnpublished(setup, setup.reviewed);
});

test("LANDREBASE1 exact-parent retries the land unchanged when origin/main lands back on the candidate's parent", () => {
	const setup = exactParentSetup();
	// A peer advances origin after the reviewed commit was built.
	const peer = join(scratch, `exact-parent-peer-${globalThis.fixtureNumber++}`);
	git(scratch, ["clone", "--no-hardlinks", "--branch", "main", setup.bare, peer]);
	git(peer, ["config", "user.name", "peer"]);
	git(peer, ["config", "user.email", "peer@example.invalid"]);
	writeFileSync(join(peer, "peer-advance.txt"), "peer advance\n");
	git(peer, ["add", "--", "peer-advance.txt"]);
	git(peer, ["commit", "-m", "peer advance [test]"]);
	git(peer, ["push", "origin", "HEAD:refs/heads/main"]);
	const advanced = remoteHead(setup.work);
	expect(advanced).not.toBe(setup.base);
	// The re-parent's own read of origin/main finds it back on the candidate's parent: there is nothing to
	// re-parent, so the land must be retried as it stands and publish the reviewed commit itself.
	const counter = join(scratch, `exact-parent-current-${globalThis.fixtureNumber++}`);
	writeFileSync(counter, "0\n");
	const realGit = Bun.which("git");
	if (realGit === null) throw new Error("git is not on PATH");
	writeFileSync(join(setup.fakeBin, "git"), [
		"#!/bin/sh",
		`if [ "$1" = "fetch" ] && [ "$2" = "origin" ] && [ "$3" = "refs/heads/main" ]; then`,
		`  n=$(cat ${JSON.stringify(counter)} 2>/dev/null || echo 0)`,
		"  n=$((n+1))",
		`  printf '%s\\n' "$n" > ${JSON.stringify(counter)}`,
		`  if [ "$n" = "2" ]; then ${JSON.stringify(realGit)} -C ${JSON.stringify(setup.bare)} update-ref refs/heads/main ${setup.base} ${advanced} || exit 1; fi`,
		"fi",
		`exec ${JSON.stringify(realGit)} "$@"`,
		"",
	].join("\n"), { mode: 0o755 });
	const run = exactParentRun(setup, setup.reviewed);
	expect(run.status, JSON.stringify(run.body)).toBe(0);
	expectLandSchema(run.body.data);
	const data = run.body.data as { overall: string; pushed_sha: string; exact_parent_rebase?: unknown };
	expect(data.overall).toBe("PUSHED");
	expect(data.pushed_sha).toBe(setup.reviewed);
	// No re-parent happened, so the result claims none.
	expect(data.exact_parent_rebase).toBeUndefined();
	expect(remoteHead(setup.work)).toBe(setup.reviewed);
	expect(readFileSync(counter, "utf8").trim()).toBe("3");
});

test("LANDREBASE1 exact-parent leaves no candidate pin when the checkout cannot be created", () => {
	const setup = exactParentSetup();
	// The gate goes GREEN, so the attempt pins the reviewed commit and only then asks ovnfs for a checkout.
	writeFileSync(join(setup.fakeBin, "ovnfs"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
	const run = exactParentRun(setup, setup.reviewed);
	expect(run.status, JSON.stringify(run.body)).not.toBe(0);
	expect(responseCode(run.body)).toBe("LAND_EXACT_PARENT_CHECKOUT_UNAVAILABLE");
	// The pin had nothing to contain: no checkout was ever made from it.
	expect(git(setup.work, ["for-each-ref", "--format=%(refname)", "refs/omp-kit/land-candidates"]).trim()).toBe("");
	expectUnpublished(setup, setup.reviewed);
});

test("LANDREBASE1 exact-parent leaves a candidate pin another land made when its own tip moves under the gate", () => {
	const setup = exactParentSetup();
	// A pin an earlier land left for this candidate: it is that land's bookkeeping, and a kept checkout may
	// still rest on it.
	const foreign = `refs/omp-kit/land-candidates/${setup.reviewed}`;
	expect(git(setup.work, ["update-ref", foreign, setup.reviewed]).trim()).toBe("");
	// Give both repositories a disjoint peer object, without moving either main.
	git(setup.work, ["switch", "-q", "-c", "peer", setup.base]);
	writeFileSync(join(setup.work, "peer.txt"), "peer work\n");
	git(setup.work, ["add", "peer.txt"]);
	git(setup.work, ["commit", "-m", "independent peer commit [test]"]);
	const peer = git(setup.work, ["rev-parse", "HEAD"]).trim();
	git(setup.work, ["switch", "-q", "main"]);
	git(setup.bare, ["fetch", "--no-tags", setup.work, "refs/heads/peer"]);
	const advanced = join(scratch, `exact-parent-advanced-${globalThis.fixtureNumber++}`);
	writeExactParentGate(setup.work, [
		`if [ ! -e ${JSON.stringify(advanced)} ]; then : > ${JSON.stringify(advanced)}; git -C ${JSON.stringify(setup.bare)} update-ref refs/heads/main ${peer} ${setup.base} || exit 1; fi`,
		`printf 'FRESH-GATE: GREEN commit=%s\\n' "$2"`,
	].join("\n"));
	const run = exactParentRun(setup, setup.reviewed);
	expect(run.status, JSON.stringify(run.body)).toBe(0);
	expect(responseCode(run.body)).toBeUndefined();
	// The re-parent published, and the earlier land's pin is still the only entry in the namespace.
	expect(git(setup.work, ["for-each-ref", "--format=%(refname)", "refs/omp-kit/land-candidates"]).trim()).toBe(foreign);
});

test("LANDREBASE1 exact-parent carries the GREEN verdict across a re-parent and does not rerun the gate", () => {
	const setup = exactParentSetup();
	// Give both repositories a disjoint peer object, without moving either main.
	git(setup.work, ["switch", "-q", "-c", "peer", setup.base]);
	mkdirSync(join(setup.work, "scripts"), { recursive: true });
	mkdirSync(join(setup.work, "tests"), { recursive: true });
	writeFileSync(join(setup.work, "peer.txt"), "peer work\n");
	writeFileSync(join(setup.work, "scripts", "affected-tests.ts"), `if (process.argv.includes("--root")) console.log("tests/reparent-selected.test.ts");\n`);
	writeFileSync(join(setup.work, "tests", "reparent-selected.test.ts"), [
		`import { expect, test } from "bun:test";`,
		`import { readFileSync } from "node:fs";`,
		`test("merged tree keeps the reviewed bytes", () => { expect(readFileSync("reviewed.txt", "utf8")).toBe("reviewed bytes\\n"); });`,
		"",
	].join("\n"));
	git(setup.work, ["add", "--", "peer.txt", "scripts/affected-tests.ts", "tests/reparent-selected.test.ts"]);
	git(setup.work, ["commit", "-m", "independent peer commit with selected test [test]"]);
	const peer = git(setup.work, ["rev-parse", "HEAD"]).trim();
	git(setup.work, ["switch", "-q", "main"]);
	git(setup.bare, ["fetch", "--no-tags", setup.work, "refs/heads/peer"]);
	// The first gate run (on the reviewed commit) advances origin and goes GREEN; a second run on the
	// re-parented commit would be RED. The verbatim patch-id carried the verdict, so the second never ran.
	const advanced = join(scratch, `exact-parent-advanced-${globalThis.fixtureNumber++}`);
	const gateLog = join(scratch, `exact-parent-gate-${globalThis.fixtureNumber++}.log`);
	writeExactParentGate(setup.work, [
		`if [ ! -e ${JSON.stringify(advanced)} ]; then`,
		`  : > ${JSON.stringify(advanced)}`,
		`  git -C ${JSON.stringify(setup.bare)} update-ref refs/heads/main ${peer} ${setup.base} || exit 1`,
		`  printf 'FRESH-GATE: GREEN commit=%s\\n' "$2"`,
		"  exit 0",
		"fi",
		`printf 'FRESH-GATE: RED commit=%s file=scripts/fresh-gate.sh\\n' "$2"`,
		"exit 1",
	].join("\n"), gateLog);
	const run = exactParentRun(setup, setup.reviewed);
	expect(run.status, JSON.stringify(run.body)).toBe(0);
	const data = run.body.data as { overall?: string; pushed_sha?: string; exact_parent_receipt?: { gate_verdict?: string; gate_reused?: boolean; old_sha?: string; new_sha?: string } };
	expect(data.overall).toBe("PUSHED");
	expect(data.pushed_sha).not.toBe(setup.reviewed);
	expect(data.exact_parent_receipt).toMatchObject({ gate_verdict: "PASS", gate_reused: true, old_sha: setup.reviewed, new_sha: data.pushed_sha });
	expect(readFileSync(gateLog, "utf8").trim().split("\n").filter(Boolean)).toHaveLength(1);
	expect(remoteHead(setup.work)).toBe(data.pushed_sha);
});

test("LANDSIBLING1 exact-parent refuses flags that would change the published commit and an unknown commit", () => {
	const setup = exactParentSetup();
	const withMessage = command(setup.work, ["--exact-parent", setup.reviewed, "--message", "feat(land): other [test]", "--apply", "--yes"], setup.hold, { amDir: setup.fakeBin, gitEnv: setup.env });
	expect(responseCode(withMessage.body)).toBe("LAND_EXACT_PARENT_EXCLUSIVE");
	const unknown = exactParentRun(setup, "0".repeat(40));
	expect(responseCode(unknown.body)).toBe("LAND_EXACT_PARENT_UNKNOWN");
	expect(remoteHead(setup.work)).toBe(setup.base);
	expect(readFileSync(setup.calls, "utf8")).toBe("");
});

test("LANDSIBLING1 exact-parent runs scripts/fresh-gate.sh on the exact candidate first: RED refuses and creates nothing, GREEN publishes", () => {
	const setup = exactParentSetup();
	const gateLog = join(scratch, `exact-parent-gate-${globalThis.fixtureNumber++}.log`);
	const writeGate = (body: string) => writeExactParentGate(setup.work, body, gateLog);
	// Planted negative: the repository's gate is RED for the candidate (exit 1), so nothing is created or published.
	writeGate(`printf 'FRESH-GATE: RED: affected tests did not pass (exit 1); the push is refused\\n'\nexit 1`);
	const red = exactParentRun(setup, setup.reviewed);
	expect(red.status, JSON.stringify(red.body)).not.toBe(0);
	expect(responseCode(red.body)).toBe("LAND_PUBLICATION_REFUSED");
	expect(JSON.stringify(red.body)).toContain("did not pass scripts/fresh-gate.sh: FRESH-GATE: RED: affected tests did not pass");
	expect((red.body.data as { overall: string }).overall).toBe("REFUSED");
	expect(remoteHead(setup.work)).toBe(setup.base);
	expectUnpublished(setup, setup.reviewed);
	expect(readFileSync(setup.calls, "utf8")).toBe("");
	expect(git(setup.work, ["rev-parse", "main"]).trim()).toBe(setup.held[1]!);
	// A GREEN line for another commit, or GREEN text with a non-zero exit, is not a pass either.
	writeGate(`printf 'FRESH-GATE: GREEN commit=%s\\n' "${"0".repeat(40)}"`);
	expect(responseCode(exactParentRun(setup, setup.reviewed).body)).toBe("LAND_PUBLICATION_REFUSED");
	writeGate(`printf 'FRESH-GATE: GREEN commit=%s\\n' "$2"\nexit 1`);
	expect(responseCode(exactParentRun(setup, setup.reviewed).body)).toBe("LAND_PUBLICATION_REFUSED");
	expect(remoteHead(setup.work)).toBe(setup.base);
	// Control: the gate reads GREEN for exactly the candidate, so land publishes it.
	writeGate(`printf 'FRESH-GATE: GREEN commit=%s\\n' "$2"`);
	const green = exactParentRun(setup, setup.reviewed);
	expect(green.status, JSON.stringify(green.body)).toBe(0);
	expect((green.body.data as { overall: string }).overall).toBe("PUSHED");
	expect(remoteHead(setup.work)).toBe(setup.reviewed);
	// The gate ran on the exact sha with the verified parent as its base (arguments: --commit SHA --base PARENT) every time.
	for (const line of readFileSync(gateLog, "utf8").trim().split("\n")) expect(line).toBe(`--commit ${setup.reviewed} --base ${setup.base}`);
});

test("LANDSIBLING1 exact-parent refuses a candidate whose gate outlives its deadline before creating the checkout or pushing", () => {
	const setup = exactParentSetup();
	// The stand-in gate sleeps far past the 2 s deadline; the push never starts because the gate never answered GREEN.
	writeExactParentGate(setup.work, `sleep 60\nprintf 'FRESH-GATE: GREEN commit=%s\\n' "$2"`);
	const hung = command(setup.work, ["--exact-parent", setup.reviewed, "--apply", "--yes"], setup.hold, { amDir: setup.fakeBin, gitEnv: { ...setup.env, OMP_KIT_LAND_EXACT_GATE_DEADLINE_S: "2" } });
	expect(hung.status, JSON.stringify(hung.body)).not.toBe(0);
	expect(responseCode(hung.body)).toBe("LAND_PUBLICATION_REFUSED");
	expect(JSON.stringify(hung.body)).toContain("timed out after 2 s");
	expect(remoteHead(setup.work)).toBe(setup.base);
	expectUnpublished(setup, setup.reviewed);
	expect(readFileSync(setup.calls, "utf8")).toBe("");
});

test("LANDSIBLING1 exact-parent gives the gate its quiet-window budget and refuses an UNQUALIFIED verdict by its own retryable code", () => {
	const setup = exactParentSetup();
	const waitFile = join(scratch, `exact-parent-quiet-${globalThis.fixtureNumber++}.txt`);
	// The stand-in gate reports the budget it was given and ends UNQUALIFIED (exit 76): nothing was judged, so land
	// refuses under its own retryable code (LOADGATE1, ompkit-pux2z) and the caller defers without charging rework.
	// What this test must keep catching is a land that publishes on a non-GREEN or hides the refusal behind RED.
	writeExactParentGate(setup.work, `printf '%s' "\${FRESH_GATE_QUIET_WAIT_S:-unset}" >'${waitFile}'\nprintf 'FRESH-GATE: UNQUALIFIED: still outside the qualification envelope\\n' >&2\nexit 76`);
	const held = exactParentRun(setup, setup.reviewed);
	expect(held.status, JSON.stringify(held.body)).not.toBe(0);
	expect(responseCode(held.body)).toBe("LAND_FRESH_GATE_UNQUALIFIED");
	expect(JSON.stringify(held.body)).toContain("FRESH-GATE: UNQUALIFIED");
	expect(readFileSync(waitFile, "utf8")).toBe("300"); // the 300 s quiet-window cap inside the 2400 s default deadline less 600 s for the runs themselves
	expect(remoteHead(setup.work)).toBe(setup.base);
	expectUnpublished(setup, setup.reviewed);
	// A deadline too short to leave room for a rerun turns the wait off instead of going negative.
	const short = command(setup.work, ["--exact-parent", setup.reviewed, "--apply", "--yes"], setup.hold, { amDir: setup.fakeBin, gitEnv: { ...setup.env, OMP_KIT_LAND_EXACT_GATE_DEADLINE_S: "300" } });
	expect(responseCode(short.body)).toBe("LAND_FRESH_GATE_UNQUALIFIED");
	expect(readFileSync(waitFile, "utf8")).toBe("0");
});

test("LANDSIBLING1 pushed-range secret scan refuses a planted secret in the published commit and publishes nothing", () => {
	const setup = exactParentSetup("reviewed");
	const run = exactParentRun(setup, setup.reviewed);
	expect(run.status, JSON.stringify(run.body)).not.toBe(0);
	expect((run.body.data as { overall: string }).overall).not.toBe("PUSHED");
	expect(remoteHead(setup.work)).toBe(setup.base);
	expectUnpublished(setup, setup.reviewed);
	// Refused publication leaves local main exactly as it was and removes the private checkout it made.
	expect(git(setup.work, ["rev-parse", "main"]).trim()).toBe(setup.held[1]!);
	const name = `exact-parent-${setup.reviewed.slice(0, 12)}`;
	expect(existsSync(join(setup.copyRoot, name))).toBe(false);
	expect(readFileSync(setup.calls, "utf8").trim().split("\n")).toEqual([`new --name ${name} --rev ${setup.reviewed}`, `rm ${name}`]);
});

test("LANDSIBLING1 pushed-range secret scan judges exactly the published commit, not a secret held in an unpushed commit", () => {
	const setup = exactParentSetup("held");
	// Control: pushing local main itself would carry the held secret and the scan refuses it.
	expect(() => git(setup.work, ["push", "origin", "main"])).toThrow(/planted secret/);
	expect(remoteHead(setup.work)).toBe(setup.base);
	const run = exactParentRun(setup, setup.reviewed);
	expect(run.status, JSON.stringify(run.body)).toBe(0);
	expect(remoteHead(setup.work)).toBe(setup.reviewed);
	expectUnpublished(setup, setup.held[0]!);
	git(setup.work, ["merge-base", "--is-ancestor", setup.held[0]!, "main"]);
});
