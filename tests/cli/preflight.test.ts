import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { envelope, parseFindingLines, renderEnvelope } from "../../src/kitlib/findings.ts";
import { checkPublishedCommits, preflightBead, preflightCommit } from "../../src/preflight.ts";
import { run } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { callerSeat, defaultRunner } from "../../src/scratch.ts";
import { nativeBr } from "./lib/native-br.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { makeWorldRepo, worldBase } from "./scratch-world.ts";

const base = ownedTmp("preflight-test").path;

async function sh(cmd: string[], cwd: string, env?: Record<string, string>): Promise<string> {
	const r = await run(cmd, { cwd, deadline_s: 60, env: { ...process.env, ...env } });
	const out = new TextDecoder().decode(r.stdout);
	if (r.rc !== 0) throw new Error(`${cmd.join(" ")} -> ${r.rc}: ${new TextDecoder().decode(r.stderr)}`);
	return out;
}

async function repoWithChain(name: string): Promise<string> {
	const repo = join(base, name);
	mkdirSync(repo, { recursive: true });
	await sh(["git", "init", "-q"], repo);
	await sh(["git", "-c", "user.name=t", "-c", "user.email=t@x", "commit", "-q", "--allow-empty", "-m", "root [test]"], repo);
	const dir = join(repo, ".git", "hooks", "hooks.d");
	for (const kind of ["pre-commit", "commit-msg"]) mkdirSync(join(dir, kind), { recursive: true });
	// two members: one converted (FINDING lines, exit 0), one legacy (refuses with stderr, exit 1)
	writeFileSync(join(dir, "commit-msg", "40-converted"), "#!/bin/sh\nprintf 'FINDING\\tbead\\tBEAD_TRAILER\\tno Bead: trailer\\tadd it\\tgit commit --amend --trailer Bead=x\\n'\nprintf 'FINDING\\tnotes\\tFRAGMENT\\tno fragment\\twrite changelog.d/x.md\\t-\\n'\nexit 0\n");
	writeFileSync(join(dir, "commit-msg", "10-legacy"), "#!/bin/sh\ngrep -q '\\[test\\]' \"$1\" && exit 0\necho 'verification-level REFUSE reason=no-level' >&2\nexit 1\n");
	chmodSync(join(dir, "commit-msg", "40-converted"), 0o755);
	chmodSync(join(dir, "commit-msg", "10-legacy"), 0o755);
	return repo;
}

test("preflight commit: four defects produce ONE envelope naming all four, each with a remedy; the staged --selftest runs", async () => {
	const repo = await repoWithChain("four");
	mkdirSync(join(repo, "scripts"));
	writeFileSync(join(repo, "scripts", "broken.py"), "import sys\nif '--selftest' in sys.argv:\n    print('selftest: FAIL planted'); sys.exit(1)\n");
	writeFileSync(join(repo, "f.txt"), "x\n");
	await sh(["git", "add", "scripts/broken.py", "f.txt"], repo);
	const msg = join(repo, "msg.txt");
	writeFileSync(msg, "feat: no level\n");
	const env = await preflightCommit(repo, { message: msg });
	expect(env.ok).toBe(false);
	expect(env.snapshot).toMatch(/^tree:[0-9a-f]{40}$/);
	expect(env.findings.map(f => f.code).sort()).toEqual(["BEAD_TRAILER", "FRAGMENT", "MEMBER_REFUSED", "SELFTEST_FAILED"]);
	expect(env.findings.every(f => f.remedy.length > 0)).toBe(true);
	expect(env.findings.find(f => f.code === "BEAD_TRAILER")?.fix).toEqual(["git", "commit", "--amend", "--trailer", "Bead=x"]);
	expect(env.findings.find(f => f.code === "SELFTEST_FAILED")?.detail).toContain("scripts/broken.py: selftest: FAIL planted");
	expect(renderEnvelope(env)).toContain("commit REFUSED: 4 finding(s)");
	// planted: the same change with the legacy defect fixed and the selftest passing prints exactly the converted member's two
	writeFileSync(join(repo, "scripts", "broken.py"), "import sys\nif '--selftest' in sys.argv:\n    sys.exit(0)\n");
	await sh(["git", "add", "scripts/broken.py"], repo);
	writeFileSync(msg, "feat: one [test]\n");
	const again = await preflightCommit(repo, { message: msg });
	expect(again.findings.map(f => f.code).sort()).toEqual(["BEAD_TRAILER", "FRAGMENT"]);
	// nothing changed: the index and the message files are as we left them (no side effect)
	expect(await sh(["git", "status", "--porcelain"], repo)).toContain("A  f.txt");
});

test("preflight honors bash members and staged selftests, retaining real refusals and no-shebang scripts", async () => {
	const repo = await repoWithChain("interpreters");
	const member = join(repo, ".git", "hooks", "hooks.d", "pre-commit", "20-bash");
	writeFileSync(member, "#!/bin/bash\nread -r value < <(printf 'ready\\n')\n[ \"$value\" = ready ] || exit 7\nprintf 'FINDING\\tbash\\tREAL_REFUSAL\\tpolicy violation\\tfix policy\\t-\\n'\nexit 3\n");
	chmodSync(member, 0o755);
	writeFileSync(join(repo, "bash.sh"), "#!/bin/bash\n# --selftest\nread -r value < <(printf 'ready\\n')\n[ \"$value\" = ready ]\n");
	writeFileSync(join(repo, "plain.sh"), "# --selftest\nexit 0\n");
	writeFileSync(join(repo, "quoted.py"), "#!/usr/bin/env -S python3 -c 'import sys; sys.exit(0)'\n# --selftest\n");
	await sh(["git", "add", "bash.sh", "plain.sh", "quoted.py"], repo);
	const msg = join(repo, "msg.txt");
	writeFileSync(msg, "feat: interpreter regression [test]\n");
	const result = await preflightCommit(repo, { message: msg });
	expect(result.findings.map(f => f.code).sort()).toEqual(["BEAD_TRAILER", "FRAGMENT", "REAL_REFUSAL"]);
	expect(result.ok).toBe(false);
});

test("preflight commit: an empty index is a finding; with no prepared message that is a finding too, never a pass", async () => {
	const repo = await repoWithChain("empty");
	const prepared = await preflightCommit(repo);
	expect(prepared.findings.map(f => f.code)).toContain("NOTHING_STAGED");
	await sh(["rm", "-f", join(repo, ".git", "COMMIT_EDITMSG")], repo);
	const bare = await preflightCommit(repo);
	expect(bare.findings.map(f => f.code)).toEqual(expect.arrayContaining(["NOTHING_STAGED", "NO_MESSAGE"]));
	expect(bare.ok).toBe(false);
});

test("preflight close|in-review|claim: every tracker predicate in one envelope, bound to updated_at; a fake br answers", async () => {
	const bin = join(base, "bin");
	mkdirSync(bin, { recursive: true });
	const bead = { id: "kit-1", status: "in_review", assignee: "Author", updated_at: "2026-10-25T00:00:00Z", labels: ["human-gate"],
		acceptance_criteria: "- [x] [a] [landed] one\n- [ ] [b] [landed] two\n- [ ] three untagged\n" };
	// WIPLIMIT1 (ompkit-5kon1) raised the per-seat limit from 1 to 5 (J-2026-12-04-10): the fake
	// list holds five beads so the sixth claim is still refused with SEAT_BUSY naming all five.
	// The old assertion (SEAT_BUSY with three held) pinned the retired limit of 1; the defect this
	// guards is a sixth distinct claim admitted, so the boundary is pinned from both sides below.
	writeFileSync(join(bin, "br"), `#!/bin/sh\ncase "$1" in show) printf '%s' '${JSON.stringify([bead])}' ;; list) printf '[{"id":"kit-7"},{"id":"kit-8"},{"id":"kit-9"},{"id":"kit-10"},{"id":"kit-11"}]' ;; esac\n`);
	chmodSync(join(bin, "br"), 0o755);
	const config = join(base, "empty-fleet-watch.json");
	writeFileSync(config, JSON.stringify({ sessions: [] }));
	const env = { PATH: `${bin}:${process.env.PATH ?? ""}`, BEADS_DB: "", BEADS_DIR: "", OMP_KIT_FLEET_WATCH_CONFIG: config };
	const close = await preflightBead("close", base, "kit-1", { actor: "Author", env });
	expect(close.snapshot).toBe("bead:2026-10-25T00:00:00Z");
	expect(close.findings.filter(f => f.blocking).map(f => f.code).sort()).toEqual(["AC_UNTICKED", "SELF_CLOSE"]);
	expect(close.findings.find(f => f.code === "AC_UNTICKED")?.fix).toEqual(["br", "update", "kit-1", "--check-acceptance", "2,3"]);
	expect(close.findings.map(f => f.code)).toEqual(expect.arrayContaining(["REVIEWER_GATE", "TRANSITION_COMMENT"]));
	const peer = await preflightBead("close", base, "kit-1", { actor: "Peer", env });
	expect(peer.findings.map(f => f.code)).not.toContain("SELF_CLOSE");
	const review = await preflightBead("in-review", base, "kit-1", { env });
	expect(review.findings.map(f => f.code)).toEqual(expect.arrayContaining(["NOT_IN_PROGRESS", "AC_PHASE_UNTAGGED"]));
	const claim = await preflightBead("claim", base, "kit-1", { actor: "Peer", env });
	expect(claim.findings.filter(f => f.blocking).map(f => f.code).sort()).toEqual(["ASSIGNED", "GATED_LABEL", "NOT_OPEN", "SEAT_BUSY"]);
	expect(claim.findings.find(f => f.code === "SEAT_BUSY")?.detail).toContain("kit-7");
	expect(claim.findings.find(f => f.code === "SEAT_BUSY")?.detail).toContain("kit-11");
	// Boundary control: four held beads admit the fifth claim (no SEAT_BUSY; the other findings stay).
	writeFileSync(join(bin, "br"), `#!/bin/sh\ncase "$1" in show) printf '%s' '${JSON.stringify([bead])}' ;; list) printf '[{"id":"kit-7"},{"id":"kit-8"},{"id":"kit-9"},{"id":"kit-10"}]' ;; esac\n`);
	const fifth = await preflightBead("claim", base, "kit-1", { actor: "Peer", env });
	expect(fifth.findings.filter(f => f.blocking).map(f => f.code).sort()).toEqual(["ASSIGNED", "GATED_LABEL", "NOT_OPEN"]);
	// planted: a br that cannot answer is UNJUDGED, never ok
	writeFileSync(join(bin, "br"), "#!/bin/sh\necho 'Error: Issue not found' >&2\nexit 3\n");
	const gone = await preflightBead("claim", base, "kit-404", { env });
	expect(gone.ok).toBe(false);
	expect(gone.findings[0]?.code).toBe("UNJUDGED");
});

test("publication gate: only commits reachable from a freshly fetched origin/main pass", async () => {
	const repo = await repoWithChain("published-commits");
	const origin = join(base, "published-origin.git");
	await sh(["git", "init", "--bare", "-q", origin], base);
	await sh(["git", "remote", "add", "origin", origin], repo);
	await sh(["git", "push", "-q", "origin", "HEAD:main"], repo);
	const published = (await sh(["git", "rev-parse", "HEAD"], repo)).trim();
	expect((await checkPublishedCommits(repo, [published]))[0]?.status).toBe("PUBLISHED");

	await sh(["git", "-c", "user.name=t", "-c", "user.email=t@x", "commit", "--no-verify", "-q", "--allow-empty", "-m", "unpublished [test]"], repo);
	const unpublished = (await sh(["git", "rev-parse", "HEAD"], repo)).trim();
	expect((await checkPublishedCommits(repo, [unpublished]))[0]?.status).toBe("NOT_PUBLISHED");
	expect((await checkPublishedCommits(repo, [published, unpublished])).map(result => result.status)).toEqual(["PUBLISHED", "NOT_PUBLISHED"]);
	expect((await checkPublishedCommits(repo, ["not-a-commit"]))[0]?.status).toBe("UNKNOWN");

	await sh(["git", "remote", "set-url", "origin", join(base, "missing-origin.git")], repo);
	expect((await checkPublishedCommits(repo, [published]))[0]?.status).toBe("UNKNOWN");
	expect((await checkPublishedCommits(repo, [published], async () => { throw new Error("git unavailable"); }))[0]?.status).toBe("UNKNOWN");
});
test("PRIORART blocks queued fix transitions without a valid code-cited comment", async () => {
	const bead = {
		id: "kit-fix", status: "in_progress", assignee: "Author", updated_at: "2026-10-31T02:00:00Z",
		labels: ["grader-next-step-3"], acceptance_criteria: "- [x] [a] [build] tested\n",
	};
	let comments: unknown[] = [];
	const read = async (args: string[]): Promise<unknown> => {
		if (args[0] === "show") return [{ ...bead, status: args[1] === "kit-fix" ? bead.status : "in_progress" }];
		if (args[0] === "comments") return comments;
		throw new Error(`unexpected tracker read: ${args.join(" ")}`);
	};
	const valid = "prior=https://github.com/acme/tool/blob/main/src/queue.ts#L12-L18 did=Sort eligible queue candidates applied=Reuse stable ordering quoted=const rows = [...candidates].sort(compare);";
	for (const marker of ["grader-next-step-3", "grader-next-step-4"]) {
		for (const act of ["in-review", "close"] as const) {
			bead.status = act === "close" ? "in_review" : "in_progress";
			bead.labels = [marker];
			comments = [];
			const refused = await preflightBead(act, base, bead.id, { actor: "Peer", env: {}, read });
			expect(refused.findings.filter(finding => finding.blocking).map(finding => finding.code)).toContain("PRIORART_REQUIRED");
			comments = [{ id: 1, text: valid }];
			const admitted = await preflightBead(act, base, bead.id, { actor: "Peer", env: {}, read });
			expect(admitted.findings.map(finding => finding.code)).not.toContain("PRIORART_REQUIRED");
		}
	}
});

test("CLAIMSELF1: claim by the current assignee is admitted; claim by another actor is refused ASSIGNED", async () => {
	const bead = {
		id: "kit-self", status: "open", assignee: "FoggyValley", updated_at: "2026-11-11T00:00:00Z", labels: [],
		acceptance_criteria: "- [x] [a] [build] done\n",
	};
	const read = async (args: string[]): Promise<unknown> => {
		if (args[0] === "show") return [bead];
		if (args[0] === "list") return [];
		throw new Error(`unexpected tracker read: ${args.join(" ")}`);
	};
	const self = await preflightBead("claim", base, bead.id, { actor: "FoggyValley", env: {}, read });
	expect(self.findings.filter(finding => finding.blocking).map(finding => finding.code)).toEqual([]);
	expect(self.ok, renderEnvelope(self)).toBe(true);
	const other = await preflightBead("claim", base, bead.id, { actor: "Peer", env: {}, read });
	expect(other.findings.filter(finding => finding.blocking).map(finding => finding.code)).toContain("ASSIGNED");
	expect(other.ok).toBe(false);
});

test("REWORKCLAIM1: released feedback reaches the claim caller; custody and terminal states still refuse", async () => {
	const feedback = "REWORK kit-released: preserve the original failed acceptance and repair it.";
	const bead = {
		id: "kit-released", status: "rework", assignee: "", updated_at: "2026-11-14T00:00:00Z",
		labels: [] as string[], acceptance_criteria: "- [ ] [build] original obligation",
		comments: [
			{ text: feedback, created_at: "2026-11-14T00:00:00Z" },
			{ text: "REWORK kit-released: older feedback", created_at: "2026-11-13T00:00:00Z" },
			{ text: "Later discussion does not replace review feedback.", created_at: "2026-11-14T01:00:00Z" },
		],
	};
	const read = async (args: string[]): Promise<unknown> => args[0] === "show" ? [bead] : [];
	const admitted = await preflightBead("claim", base, bead.id, { actor: "Peer", env: {}, read });
	expect(admitted.ok, renderEnvelope(admitted)).toBe(true);
	expect(admitted.findings[0]?.detail).toBe(feedback);
	const decoded = await run(["python3", "scripts/claim_verdict.py", bead.id, "0"], {
		cwd: kitRoot, deadline_s: fixtureDeadlineS(10), stdin: JSON.stringify(admitted),
	});
	expect(decoded.rc).toBe(0);
	expect(new TextDecoder().decode(decoded.stdout)).toBe("PASS\n");
	expect(new TextDecoder().decode(decoded.stderr)).toBe(`${feedback}\n`);
	for (const [status, assignee, labels, code] of [
		["rework", "Implementer", [], "ASSIGNED"],
		["rework", "", ["human-gate"], "GATED_LABEL"],
		["rework", "", ["needs-director"], "NEEDS_DIRECTOR"],
		["closed", "", [], "NOT_OPEN"],
		["deferred", "", [], "NOT_OPEN"],
	] as const) {
		Object.assign(bead, { status, assignee, labels: [...labels] });
		const refused = await preflightBead("claim", base, bead.id, { actor: "Peer", env: {}, read });
		expect(refused.ok).toBe(false);
		expect(refused.findings.some(f => f.blocking && f.code === code)).toBe(true);
	}
});

test("non-claim preflight honors the PATH tracker even when BR_REAL names a different tracker", async () => {
	const dir = join(base, "non-claim-namespace");
	const bin = join(dir, "bin");
	mkdirSync(bin, { recursive: true });
	const data = join(dir, "bead.json");
	writeFileSync(join(bin, "br"), `#!/bin/sh\ncat ${JSON.stringify(data)}\n`, { mode: 0o755 });
	const other = join(dir, "other-br");
	writeFileSync(other, '#!/bin/sh\nprintf \'{"id":"kit-1","status":"open","labels":[]}\'\n', { mode: 0o755 });
	const env = { PATH: `${bin}:${process.env.PATH ?? ""}`, BR_REAL: other };
	for (const act of ["close", "in-review"] as const) {
		writeFileSync(data, JSON.stringify({
			id: "kit-1", status: act === "close" ? "in_review" : "in_progress", assignee: "Author",
			updated_at: "2026-10-31T02:00:00Z", labels: [],
			acceptance_criteria: "- [x] [a] [build] `true` -> rc 0",
		}));
		const result = await preflightBead(act, dir, "kit-1", { actor: "Peer", env });
		expect(result.ok, renderEnvelope(result)).toBe(true);
		expect(result.snapshot).toBe("bead:2026-10-31T02:00:00Z");
	}
});

test("close preflight retains its non-claim budget for a tracker response beyond three seconds", async () => {
	const dir = join(base, "non-claim-budget");
	const bin = join(dir, "bin");
	mkdirSync(bin, { recursive: true });
	const bead = {
		id: "kit-1", status: "in_review", assignee: "Author", updated_at: "2026-10-31T02:00:00Z", labels: [],
		acceptance_criteria: "- [x] [a] [build] `true` -> rc 0",
	};
	// This child must cross the real OS subprocess deadline; parent fake timers cannot drive its clock.
	writeFileSync(join(bin, "br"), `#!${process.execPath}
if (process.argv[2] === "show") {
	await Bun.sleep(3100);
	console.log(${JSON.stringify(JSON.stringify(bead))});
} else {
	console.log("database: fixture");
}
`, { mode: 0o755 });
	const result = await preflightBead("close", dir, "kit-1", {
		actor: "Peer", env: { PATH: `${bin}:${process.env.PATH ?? ""}`, BR_REAL: "", BEADS_DB: "", BEADS_DIR: "" },
	});
	expect(result.ok, renderEnvelope(result)).toBe(true);
	expect(result.snapshot).toBe("bead:2026-10-31T02:00:00Z");
}, 10000);

const hasBr = Bun.which("br") !== null;
const hasOmpKit = Bun.which("omp-kit") !== null;
const kitRoot = new URL("../../", import.meta.url).pathname;

const FIXTURE_AGENT = "PreflightFixture";
// ompkit-ysf2y SCRATCHTESTMOUNT1: the fixture is an isolated world repo on the fleet test base, never the enclosing
// (possibly ovnfs) checkout: the child runs there, declares only that world's root, and keeps its ledger, root
// registry and quarantine in a state dir inside the world instead of the host's ~/.local/state. HOME stays the
// host's (a world HOME gives every child a cold bun cache); the lease directory is the host's, read-only, so the
// child names the same seat the test process does.
function fixtureStateEnv(world: string): Record<string, string> {
	return {
		XDG_STATE_HOME: join(world, "state"), XDG_CONFIG_HOME: join(world, "config"),
		OMP_KIT_SESSION_OWNERS_DIR: process.env.OMP_KIT_SESSION_OWNERS_DIR ?? join(homedir(), ".omp", "run", "session-owners"),
	};
}
async function nativeFixtureRoot(label: string, exe = Bun.which("omp-kit") ?? "omp-kit"): Promise<{ dir: string; capability: string }> {
	const world = makeWorldRepo("preflight-fixture");
	const repo = world.repo;
	for (const sub of ["state", "config"]) mkdirSync(join(repo, sub), { recursive: true });
	await sh(["git", "init", "-q"], repo);
	// Declare this world's own root through the documented override (resolved:
	// /tmp-style spellings never match the release set).
	const scratchRoots = world.agentTmp;
	// The owner record must name an agent; the suite scrub drops AGENT_NAME, so the
	// child gets an explicit identity instead of inheriting whatever the host set.
	const childEnv = { ...process.env, ...fixtureStateEnv(repo), OMP_KIT_SCRATCH_ROOTS: scratchRoots, AGENT_NAME: process.env.AGENT_NAME || FIXTURE_AGENT };
	const argv = [exe, "scratch", "new", "--label", label, "--json"];
	let made: { rc: number | null; stdout: Uint8Array; stderr: Uint8Array };
	try {
		made = await run(argv, { deadline_s: 60, cwd: repo, env: childEnv });
	} catch {
		world.remove();
		throw new Error(`omp-kit scratch new failed to spawn (exe=${exe} cwd=${repo})`);
	}
	const child = `exe=${exe} cwd=${repo} rc=${String(made.rc)} stdout_bytes=${made.stdout.length} stderr_bytes=${made.stderr.length}`;
	let doc: unknown;
	try {
		doc = JSON.parse(new TextDecoder().decode(made.stdout));
	} catch {
		world.remove();
		throw new Error(`omp-kit scratch new printed non-JSON (no dir/capability); ${child}`);
	}
	const data: unknown = doc !== null && typeof doc === "object" && "data" in doc ? doc.data : null;
	const dir = data !== null && typeof data === "object" && "dir" in data && typeof data.dir === "string" ? data.dir : "";
	const capability = data !== null && typeof data === "object" && "capability" in data && typeof data.capability === "string" ? data.capability : "";
	if (made.rc !== 0 || !dir || !capability) {
		world.remove();
		throw new Error(`omp-kit scratch new did not return a successful dir/capability; ${child}`);
	}
	const owner: unknown = JSON.parse(readFileSync(join(dir, ".owner"), "utf8"));
	const agent: unknown = owner !== null && typeof owner === "object" && "agent" in owner ? owner.agent : null;
	// createScratch attributes an agent only with an unambiguous main session.
	// Multiple live leases can yield main:null; a pid/capability owner is then
	// native behavior, not missing attribution. Do not mistake sessions.length
	// for proof that the native creator could choose a main session.
	if ((typeof agent !== "string" || agent.length === 0) && callerSeat(defaultRunner).main !== null) {
		await releaseFixtureRoot({ dir });
		throw new Error(`fixture root ${dir} lacks agent-attributed ownership; read-only guards cannot admit it`);
	}
	return { dir, capability };
}
// The world is this fixture's own and holds everything the fixture wrote (owner record, ledger, budgets, the
// repos), so retiring it is removing it: only ever a directory under the world base. A `scratch release --now`
// here was refused whenever the gate machine's load made its open-file proof time out or see a peer's descriptors,
// which left the world behind and failed the test over cleanup the test does not assert.
async function releaseFixtureRoot(root: { dir: string }): Promise<void> {
	const world = resolve(root.dir, "..", "..", "..");
	if (!world.startsWith(worldBase() + "/")) throw new Error(`fixture world ${world} is outside the world base ${worldBase()}; not removing it`);
	rmSync(world, { recursive: true, force: true });
}

test("SCRATCHCAPFMT1 a failing fixture allocator reports exit and safe identity, never child streams", async () => {
	const fake = join(base, "scratch-cap-format-refusal");
	const sentinel = "private-child-" + crypto.randomUUID();
	for (const { stdout, rc, reason } of [
		{ stdout: `malformed ${sentinel}`, rc: 7, reason: "printed non-JSON" },
		{ stdout: JSON.stringify({ data: { capability: sentinel } }), rc: 0, reason: "did not return a successful dir/capability" },
	]) {
		writeFileSync(fake, `#!/bin/sh\nprintf '%s' '${stdout}'\nprintf '%s' '${sentinel}' >&2\nexit ${rc}\n`, { mode: 0o700 });
		let message = "";
		try {
			await nativeFixtureRoot("refused-allocation", fake);
		} catch (error) {
			if (!(error instanceof Error)) throw error;
			message = error.message;
		}
		expect(message.includes(sentinel)).toBe(false);
		expect(message).toContain(reason);
		expect(message).toContain(`exe=${fake}`);
		expect(message).toContain(`rc=${rc}`);
		expect(message).toContain(`stdout_bytes=${stdout.length} stderr_bytes=${sentinel.length}`);
	}
});

async function brun(args: string[], cwd: string, env: Record<string, string>, brBin: string): Promise<string> {
	return sh([brBin, ...args], cwd, env);
}

function beadsSnapshot(beadsDir: string): string[] {
	return readdirSync(beadsDir).sort().map(name => `${name}\t${statSync(join(beadsDir, name), { bigint: true }).mtimeNs}`);
}
function fixtureBootstrapBr(harness: { brBinDir: string } | null): string {
	if (harness) return harness.brBinDir ? join(harness.brBinDir, "br") : "br";
	return nativeBr();
}
// PRIORART1 (ompkit-dpbsq): a claim through the shim needs the five prior-art lines, so the fixture beads carry them.
const PRIOR_ART_FIXTURE = [
	"GOAL: fixture bead for a claim test; measured by this test.",
	"NATIVE: none needed for a fixture.",
	"EXISTING: none, a fixture.",
	"DECISION: EXTEND the claim path under test; no new tool.",
	"BEST: none, a fixture.",
].join("\n");
async function claimFixture(name: string, actor: string, root: string, brBin: string): Promise<{ repo: string; gated: string; eligible: string }> {
	const repo = join(root, name);
	mkdirSync(repo, { recursive: true });
	await sh(["git", "init", "-q"], repo);
	await sh(["git", "-c", "user.name=t", "-c", "user.email=t@x", "commit", "-q", "--allow-empty", "-m", "root [test]"], repo);
	// Preserve the resolved harness authority exactly. Only local fixture
	// bootstrap selects the native backend rather than a caller's policy shim.
	mkdirSync(join(repo, ".beads"), { recursive: true });
	await brun(["init", "--db", join(repo, ".beads", "beads.db"), "--actor", actor], repo, { BEADS_DB: join(repo, ".beads", "beads.db") }, brBin);
	const ac = "- [ ] [a] [build] probe passes `true` -> rc 0";
	const gatedOut = await brun(["create", "gated bead [test]", "-l", "needs-director", "--description", PRIOR_ART_FIXTURE, "--acceptance-criteria", ac, "--silent", "--actor", actor], repo, { BEADS_DB: join(repo, ".beads", "beads.db") }, brBin);
	const eligibleOut = await brun(["create", "eligible bead [test]", "--description", PRIOR_ART_FIXTURE, "--acceptance-criteria", ac, "--silent", "--actor", actor], repo, { BEADS_DB: join(repo, ".beads", "beads.db") }, brBin);
	const gated = gatedOut.trim().split("\n").filter(l => l.length > 0).at(-1)!;
	const eligible = eligibleOut.trim().split("\n").filter(l => l.length > 0).at(-1)!;
	return { repo, gated, eligible };
}

test.skipIf(!hasBr || !hasOmpKit)("local preflight bootstrap survives a guarded outer actor while the old ambient choice is refused", { timeout: 120000 }, async () => {
	const owned = ownedTmp("preflight-bootstrap-actor");
	const savedActor = process.env.AGENT_NAME, savedPath = process.env.PATH, savedDb = process.env.BEADS_DB, savedReal = process.env.BR_REAL;
	const backend = nativeBr();
	const bin = join(owned.path, "policy-bin");
	mkdirSync(bin);
	symlinkSync(join(import.meta.dir, "../../scripts/br-shim.sh"), join(bin, "br"));
	try {
		process.env.AGENT_NAME = "OuterFixtureIdentity";
		process.env.BR_REAL = backend;
		process.env.PATH = `${bin}:${savedPath ?? ""}`;
		delete process.env.BEADS_DB;
		await expect(claimFixture("old-ambient", "BootstrapActor", owned.path, "br")).rejects.toThrow("BR_SHIM_ACTOR_MISMATCH");
		const positive = await claimFixture("native-local", "BootstrapActor", owned.path, fixtureBootstrapBr(null));
		expect(await beadRow(positive.repo, positive.gated)).toEqual({ status: "open", assignee: null, labels: expect.arrayContaining(["needs-director"]) });
		expect(await beadRow(positive.repo, positive.eligible)).toEqual({ status: "open", assignee: null, labels: [] });
	} finally {
		if (savedActor === undefined) delete process.env.AGENT_NAME; else process.env.AGENT_NAME = savedActor;
		if (savedPath === undefined) delete process.env.PATH; else process.env.PATH = savedPath;
		if (savedDb === undefined) delete process.env.BEADS_DB; else process.env.BEADS_DB = savedDb;
		if (savedReal === undefined) delete process.env.BR_REAL; else process.env.BR_REAL = savedReal;
		owned.cleanup();
	}
});

test.skipIf(!hasBr || !hasOmpKit)("preflight fixtures keep inherited tracker writes inside the child database", { timeout: 120000 }, async () => {
	const harness = resolveHarness();
	const scratchRoot = harness ? join(harness.scratch, "tmp") : base;
	mkdirSync(scratchRoot, { recursive: true });
	const owned = ownedTmp("preflight-br-init-pin", { root: scratchRoot });
	const parent = owned.path;
	const beadsDir = join(parent, ".beads");
	mkdirSync(beadsDir, { recursive: true });
	const parentDb = join(beadsDir, "beads.db");
	const brBin = fixtureBootstrapBr(harness);
	const savedDb = process.env.BEADS_DB;

	try {
		delete process.env.BEADS_DB;
		await brun(["init", "--db", join(parent, ".beads", "beads.db"), "--actor", FIXTURE_AGENT], parent, { BEADS_DB: join(parent, ".beads", "beads.db") }, brBin);
		// Track writes to the owned ancestor during the pinned operation.
		const before = beadsSnapshot(beadsDir);

		process.env.BEADS_DB = parentDb;
		const childRoot = join(parent, "children");
		mkdirSync(childRoot);
		const fixture = await claimFixture("pinned", "TestSeatNeedsDirector", childRoot, brBin);
		expect(statSync(join(fixture.repo, ".beads", "beads.db")).isFile()).toBe(true);
		expect(beadsSnapshot(beadsDir)).toEqual(before);

		// An unpinned init can be a no-op on an already initialized database.
		// Make an actual unpinned write with the same inherited parent selector
		// and read it back from both databases, independent of lock-file layout.
		const backend = nativeBr();
		const title = "unpinned preflight tracker write [test]";
		const negativeEnv = { ...process.env };
		delete negativeEnv.BEADS_DIR;
		negativeEnv.BEADS_DB = parentDb;
		const created = JSON.parse(await brun(["create", title, "--actor", FIXTURE_AGENT, "--json"],
			fixture.repo, negativeEnv, backend));
		expect(created.id).toBeString();
		const childDb = join(fixture.repo, ".beads", "beads.db");
		const parentRow = JSON.parse(await brun(["show", created.id, "--db", parentDb, "--json"], parent, negativeEnv, backend));
		expect(parentRow).toEqual([expect.objectContaining({ id: created.id, title })]);
		const childList = JSON.parse(await brun(["list", "--db", join(fixture.repo, ".beads", "beads.db"), "--limit", "0", "--json"],
			fixture.repo, { ...negativeEnv, BEADS_DB: join(fixture.repo, ".beads", "beads.db") }, backend));
		const childRows: { id: string }[] = Array.isArray(childList) ? childList : childList.issues;
		expect(childRows.map((row: { id: string }) => row.id).sort()).toEqual([fixture.eligible, fixture.gated].sort());
	} finally {
		if (savedDb === undefined) delete process.env.BEADS_DB;
		else process.env.BEADS_DB = savedDb;
		owned.cleanup();
	}
});
const BAKED_SCRATCH_RE = /^BAKED_SCRATCH = '([^'\n]{1,4096})'$/;
// The harness-provided explicit root, mirroring the grade_wave contract:
// GRADE_WAVE_SCRATCH when the tool shell keeps it, else the scratch baked
// into a grade_wave br shim anywhere on PATH (the shell keeps PATH when it
// drops the variable, but may shadow the shim behind a real br, so every
// PATH entry is scanned, not just the first `br`). Returns null when no
// harness root is resolvable; callers record the branch explicitly.
function scanBakedShim(): { scratch: string; brBinDir: string } | null {
	const pathEnv = process.env.PATH ?? "";
	for (const dir of pathEnv.split(":")) {
		if (!dir) continue;
		const cand = join(dir, "br");
		try {
			const st = statSync(cand);
			if (!st.isFile() || st.size > 65536) continue;
			const lines = readFileSync(cand, "utf8").split("\n");
			const m = BAKED_SCRATCH_RE.exec(lines[1] ?? "");
			if (m && statSync(m[1]).isDirectory()) return { scratch: m[1], brBinDir: dir };
		} catch { /* next PATH entry */ }
	}
	return null;
}
function resolveHarness(): { scratch: string; brBinDir: string; setter: string } | null {
	let envScratch = "";
	try {
		const env = process.env.GRADE_WAVE_SCRATCH;
		if (env && statSync(env).isDirectory()) envScratch = env;
	} catch { /* fall through to shim scan */ }
	const shim = scanBakedShim();
	if (envScratch) {
		const brBinDir = shim && shim.scratch === envScratch ? shim.brBinDir : "";
		return { scratch: envScratch, brBinDir, setter: "env:GRADE_WAVE_SCRATCH" };
	}
	if (shim) return { scratch: shim.scratch, brBinDir: shim.brBinDir, setter: `baked-shim:${shim.brBinDir}/br` };
	return null;
}

async function beadRow(repo: string, id: string): Promise<{ status: string; assignee: string | null; labels: string[] }> {
	const row = JSON.parse(await brun(["show", id, "--json"], repo, { BEADS_DB: join(repo, ".beads", "beads.db") }, "br"))[0];
	return { status: String(row.status), assignee: (typeof row.assignee === "string" && row.assignee) || null, labels: Array.isArray(row.labels) ? row.labels.map(String) : [] };
}
// Fleet-pane claim path: `br` resolves to the candidate shim, with a clear
// reservation answer and the seat identity, exactly as an agent pane carries.
// The claimed tracker lives in owned scratch, where the shim would run native br
// without policy (SHIMHERMETIC1); declaring the scratch root itself as the caller
// workspace keeps the claim a fleet write, since no tracker sits under its var/agent-tmp.
async function shimClaimEnv(actor: string, root: string): Promise<Record<string, string>> {
	const shimBin = join(root, "shimbin");
	mkdirSync(shimBin, { recursive: true });
	try { symlinkSync(join(import.meta.dir, "../../scripts/br-shim.sh"), join(shimBin, "br")); } catch { /* already linked */ }
	writeFileSync(join(shimBin, "am"), '#!/bin/sh\ncase "$1:$2" in file_reservations:conflicts) printf \'No conflicts detected.\\n\'; exit 0 ;; *) printf \'unexpected am call: %s\\n\' "$*" >&2; exit 99 ;; esac\n');
	chmodSync(join(shimBin, "am"), 0o755);
	// The actual shim must consult this candidate, not an older installed native policy.
	writeFileSync(join(shimBin, "omp-kit"), `#!${process.execPath}
import { runCli } from ${JSON.stringify(new URL("../../src/cli.ts", import.meta.url).pathname)};
process.exitCode = await runCli(process.argv.slice(2));
`);
	chmodSync(join(shimBin, "omp-kit"), 0o755);
	// Local claims bind the same native backend used to seed the owned DB;
	// an injected grader authority or inherited BR_REAL remains untouched.
	const localBackend = !resolveHarness() && !process.env.BR_REAL ? { BR_REAL: nativeBr() } : {};
	return { ...process.env, ...localBackend, PATH: `${shimBin}:${process.env.PATH ?? ""}`, AGENT_NAME: actor, OMP_KIT_CASE_CWD: root } as Record<string, string>;
}

test.skipIf(!hasBr || !hasOmpKit)("REWORKCLAIM1: candidate shim atomically claims a real released rework fixture", { timeout: fixtureDeadlineS(120) * 1000 }, async () => {
	const actor = "ReworkBuilder";
	const owned = await nativeFixtureRoot("released-rework");
	try {
		const brBin = nativeBr();
		const { repo, eligible } = await claimFixture("released", "OriginalImplementer", owned.dir, brBin);
		await brun(["update", eligible, "--status", "rework", "--actor", "OriginalImplementer"], repo, { BEADS_DB: join(repo, ".beads", "beads.db") }, brBin);
		const feedback = `REWORK ${eligible}: repair the original failure; do not replace acceptance.`;
		await brun(["comments", "add", eligible, feedback, "--actor", "Reviewer"], repo, { BEADS_DB: join(repo, ".beads", "beads.db") }, brBin);
		const result = await run(["br", "update", eligible, "--claim", "--actor", actor], {
			cwd: repo, deadline_s: fixtureDeadlineS(60),
			env: { ...(await shimClaimEnv(actor, owned.dir)), BEADS_DB: join(repo, ".beads", "beads.db"), BR_REAL: brBin },
		});
		expect(new TextDecoder().decode(result.stderr)).toStartWith(`${feedback}\n`);
		expect(result.rc).toBe(0);
		expect(await beadRow(repo, eligible)).toEqual({ status: "in_progress", assignee: actor, labels: [] });
	} finally {
		await releaseFixtureRoot(owned);
	}
});

test.skipIf(!hasBr || !hasOmpKit)("preflight claim: unresolved needs-director refuses NEEDS_DIRECTOR on the unit and the supported CLI path; recorded director resolution re-admits", { timeout: 120000 }, async () => {
	const actor = "TestSeatNeedsDirector";
	const savedDb = process.env.BEADS_DB;
	delete process.env.BEADS_DB;
	const harness = resolveHarness();
	let dir: string;
	let release: (() => Promise<void>) | null = null;
	if (harness) {
		const harnessTmp = join(harness.scratch, "tmp");
		mkdirSync(harnessTmp, { recursive: true });
		dir = ownedTmp("needs-director", { root: harnessTmp }).path;
		expect(dir === harnessTmp || dir.startsWith(harnessTmp + "/")).toBe(true);
	} else {
		const owned = await nativeFixtureRoot("needs-director");
		dir = owned.dir;
		release = () => releaseFixtureRoot(owned);
	}
	// Grader-visible record: which root the positive was initialized
	// against. A local run records branch=local and proves only the
	// control; the harness positive requires branch=harness.
	try {
		const brBin = fixtureBootstrapBr(harness);
		console.log(`DEFY7_FIXTURE branch=${harness ? "harness" : "local"} setter=${harness?.setter ?? "none"} scratch=${harness?.scratch ?? "none"} br=${brBin} dir=${dir}`);
		const { repo, gated, eligible } = await claimFixture("needs-director", actor, dir, brBin);
		process.env.BEADS_DB = join(repo, ".beads", "beads.db");
	// unit: the refusal is the named NEEDS_DIRECTOR code, and it is the sole
	// cause (open, unassigned, no other gated label, seat holds nothing)
	const pre = await preflightBead("claim", repo, gated, { actor });
	expect(pre.findings.filter(f => f.blocking).map(f => f.code)).toEqual(["NEEDS_DIRECTOR"]);
	expect(await beadRow(repo, gated)).toEqual({ status: "open", assignee: null, labels: expect.arrayContaining(["needs-director"]) });
	// review eligibility is unchanged: in-review never mentions needs-director
	const rev = await preflightBead("in-review", repo, gated, { actor });
	expect(rev.findings.map(f => f.code)).not.toContain("NEEDS_DIRECTOR");
	// supported actual claim path: the real CLI verb workers run refuses by name
	const cliPath = join(import.meta.dir, "../../src/cli.ts");
	const cli = await run([process.execPath, cliPath, "preflight", "claim", gated, "--project", repo, "--actor", actor, "--json"], { deadline_s: 120, cwd: repo, env: { ...process.env } });
	expect(cli.rc).not.toBe(0);
	expect(new TextDecoder().decode(cli.stdout)).toContain("NEEDS_DIRECTOR");
	expect(await beadRow(repo, gated)).toEqual({ status: "open", assignee: null, labels: expect.arrayContaining(["needs-director"]) });
	// actual supported claim boundary: the fleet-pane `br` (candidate shim) refuses by name, nothing mutates
	const mutation = await run(["br", "update", gated, "--claim", "--actor", actor], { deadline_s: 120, cwd: repo, env: { ...(await shimClaimEnv(actor, dir)), BEADS_DB: join(repo, ".beads", "beads.db") } });
	expect(mutation.rc).not.toBe(0);
	expect(new TextDecoder().decode(mutation.stderr)).toContain("NEEDS_DIRECTOR");
	expect(await beadRow(repo, gated)).toEqual({ status: "open", assignee: null, labels: expect.arrayContaining(["needs-director"]) });
	// planted negative, harness scope only: an identity-free default root
	// outside the same scratch is refused by the actual read-only shim,
	// which names its scratch; paired with the admitted in-scope fixture.
	if (harness && harness.brBinDir) {
		// Genuinely outside by construction: a sibling of the harness
		// scratch, independent of ambient TMPDIR (which the harness may
		// point inside the scratch). Only this run's fixture is owned
		// here and it is removed after its consumers exit.
		const outsideRoot = join(harness.scratch, "..", "outside-scope");
		mkdirSync(outsideRoot, { recursive: true });
		const outside = ownedTmp("outside-scope", { root: outsideRoot }).path;
		expect(outside === harness.scratch || outside.startsWith(harness.scratch + "/")).toBe(false);
		const { AGENT_NAME: _droppedAgent, BEADS_DB: _droppedDb, ...cleanEnv } = process.env;
		const neg = await run([join(harness.brBinDir, "br"), "init"], { deadline_s: 60, cwd: outside, env: cleanEnv as Record<string, string> });
		expect(neg.rc).toBe(77);
		const negErr = new TextDecoder().decode(neg.stderr);
		expect(negErr).toContain(harness.scratch);
		console.log(`DEFY7_SCOPE_NEGATIVE outside=${outside} br=${join(harness.brBinDir, "br")} rc=${neg.rc} refusal=${JSON.stringify(negErr.split("\n")[0])}`);
		rmSync(outside, { recursive: true, force: true });
		rmSync(outsideRoot, { recursive: true, force: true });
	} else {
		console.log("DEFY7_SCOPE_NEGATIVE not-run: no harness shim resolved (local control run)");
	}
	// eligible control, separate seat: preflight clean, and the real claim path mutates exactly the control bead
	const controlActor = "TestSeatControl";
	const okCtl = await preflightBead("claim", repo, eligible, { actor: controlActor });
	expect(okCtl.findings.filter(f => f.blocking)).toEqual([]);
	const okClaim = await run(["br", "update", eligible, "--claim", "--actor", controlActor], { deadline_s: 120, cwd: repo, env: { ...(await shimClaimEnv(controlActor, dir)), BEADS_DB: join(repo, ".beads", "beads.db") } });
	expect(okClaim.rc).toBe(0);
	expect(await beadRow(repo, eligible)).toEqual({ status: "in_progress", assignee: controlActor, labels: [] });
	expect(await beadRow(repo, gated)).toEqual({ status: "open", assignee: null, labels: expect.arrayContaining(["needs-director"]) });
	// recorded director disposition removes the label; the first bead becomes eligible and claims
	await brun(["comments", "add", gated, "-m", "director disposition: regrade hold released, eligible to claim", "--actor", "Director"], repo, { BEADS_DB: join(repo, ".beads", "beads.db") }, "br");
	await brun(["update", gated, "--remove-label", "needs-director", "--actor", "Director"], repo, { BEADS_DB: join(repo, ".beads", "beads.db") }, "br");
	const re = await preflightBead("claim", repo, gated, { actor });
	expect(re.findings.filter(f => f.blocking).map(f => f.code)).not.toContain("NEEDS_DIRECTOR");
	const reClaim = await run(["br", "update", gated, "--claim", "--actor", actor], { deadline_s: 120, cwd: repo, env: { ...(await shimClaimEnv(actor, dir)), BEADS_DB: join(repo, ".beads", "beads.db") } });
	expect(reClaim.rc).toBe(0);
	expect(await beadRow(repo, gated)).toEqual({ status: "in_progress", assignee: actor, labels: [] });
	} finally {
		if (savedDb === undefined) delete process.env.BEADS_DB; else process.env.BEADS_DB = savedDb;
		if (release) await release();
	}
});
test("neutralized fixture root (ownedTmp) carries no agent attribution for read-only guards", async () => {
	const dir = ownedTmp("neutralized").path;
	const raw = readFileSync(join(dir, ".owner"), "utf8");
	let agent: unknown = null;
	try {
		const parsed: unknown = JSON.parse(raw);
		if (parsed && typeof parsed === "object" && "agent" in parsed) agent = parsed.agent;
	} catch { agent = null; }
	expect(typeof agent === "string" && agent.length > 0).toBe(false);
});

test("findings grammar: parse ignores noise and malformed lines; an empty list is ok", () => {
	const parsed = parseFindingLines("noise\nFINDING\tg\tC\td\tr\tgit x y\nFINDING\tshort\nFINDING\tg2\tC2\td2\tr2\t-\n");
	expect(parsed.map(f => [f.code, f.fix])).toEqual([["C", ["git", "x", "y"]], ["C2", null]]);
	expect(envelope("commit", null, "tree:x", []).ok).toBe(true);
});

test("every preflight verb is registered at module load (GATEDIAG1 [b] as published was HANDLER_UNAVAILABLE: the registrations sat inside rchLeaseCommand)", async () => {
	const cliPath = new URL("../../src/cli.ts", import.meta.url).pathname;
	const r = await run(["bun", "run", "--silent", cliPath, "capabilities", "--json"], { deadline_s: 120, max_output_bytes: 8 * 1024 * 1024, env: { ...process.env } });
	const doc = JSON.parse(new TextDecoder().decode(r.stdout));
	const unavailable = (doc.data ?? doc).unavailable_commands ?? [];
	const names = unavailable.map((u: unknown) => (typeof u === "string" ? u : (u as { path?: string }).path ?? ""));
	expect(names.filter((n: string) => n.startsWith("preflight") || n === "verify")).toEqual([]);
});

test.skipIf(!hasBr)("GATEDIAGREPLAY1 real CLI preserves tracker and gives only an applicable reviewer remedy", async () => {
	const repo = join(base, "gatediag-native");
	mkdirSync(repo);
	const br = nativeBr();
	const db = join(repo, ".beads", "beads.db");
	const env = { ...process.env, PATH: `${join(br, "..")}:${process.env.PATH ?? ""}`, BEADS_DB: db, BEADS_DIR: join(repo, ".beads"), AGENT_NAME: "" };
	const cli = new URL("../../src/cli.ts", import.meta.url).pathname;
	const native = (args: string[]) => brun(["--db", db, ...args, "--actor", FIXTURE_AGENT], repo, env, br);
	const preview = async (args: string[]) => {
		const result = await run([process.execPath, cli, ...args, "--json"], { cwd: repo, deadline_s: fixtureDeadlineS(60), env });
		const out = new TextDecoder().decode(result.stdout);
		return { rc: result.rc, doc: JSON.parse(out) };
	};
	await native(["init", "--prefix", "gd"]);
	const policy = join(repo, ".beads", "policy.yaml");
	const workflow = `workflow:
  strict: true
  statuses: [open, in_progress, in_review, rework, closed]
  transitions:
    initial: [open]
    open: [in_progress]
    in_progress: [in_review]
    in_review: [closed, rework]
    rework: [in_progress]
    closed: [open]
`;
	writeFileSync(policy, workflow + `  gates:
    "in_review -> closed":
      require_all:
        - min_reviewers: 1
`);
	const id = (await native(["create", "GATEDIAGREPLAY1 original close fixture", "--assignee", FIXTURE_AGENT,
		"--acceptance-criteria", "- [ ] [a] [build] fixture \`true\` -> rc 0", "--silent"])).trim();
	for (const status of ["in_progress", "in_review", "rework"]) await native(["update", id, "--status", status, "--transition-comment", `fixture ${status}`]);
	const before = await native(["show", id, "--json", "--no-auto-import", "--no-auto-flush"]);
	const close = await preview(["preflight", "close", id, "--actor", FIXTURE_AGENT]);
	expect(close.rc).toBe(1);
	expect(close.doc.data.findings.map((f: { code: string }) => f.code)).toEqual([
		"NOT_IN_REVIEW", "SELF_CLOSE", "AC_UNTICKED", "REVIEWER_GATE", "TRANSITION_COMMENT",
	]);
	expect(close.doc.data.findings[3].fix).toBeNull();
	expect(await native(["show", id, "--json", "--no-auto-import", "--no-auto-flush"])).toBe(before);

	for (const status of ["in_progress", "in_review"]) await native(["update", id, "--status", status, "--transition-comment", `fixture ${status}`]);
	const configured = await preview(["preflight", "close", id, "--actor", "IndependentReviewer"]);
	const report = configured.doc.data.findings.find((f: { code: string }) => f.code === "REVIEWER_GATE");
	expect(report?.fix?.slice(0, 4)).toEqual(["br", "gate", "report", id]);
	await sh([br, "--db", db, ...report.fix.slice(1)], repo, env);
	const satisfied = await preview(["preflight", "close", id, "--actor", "IndependentReviewer"]);
	expect(satisfied.doc.data.findings.some((f: { code: string }) => f.code === "REVIEWER_GATE")).toBe(false);
	writeFileSync(policy, workflow);
	const unconfigured = await preview(["preflight", "close", id, "--actor", "IndependentReviewer"]);
	expect(unconfigured.doc.data.findings.some((f: { code: string }) => f.code === "REVIEWER_GATE")).toBe(false);

	await sh(["git", "init", "-q"], repo);
	const message = join(repo, "commit-message");
	const selftest = join(repo, "probe.sh");
	writeFileSync(message, "fixture [test]\n");
	writeFileSync(selftest, "#!/bin/sh\n# --selftest\nexit 0\n");
	await sh(["git", "add", "probe.sh"], repo);
	const clean = await preview(["preflight", "commit", "--message", message]);
	expect(clean.rc).toBe(0);
	expect(clean.doc.data.findings).toEqual([]);
	writeFileSync(selftest, "#!/bin/sh\n# --selftest\nprintf 'planted staged defect\\n'\nexit 1\n");
	await sh(["git", "add", "probe.sh"], repo);
	// The selftest must run against the staged bytes, not the now-green worktree.
	writeFileSync(selftest, "#!/bin/sh\n# --selftest\nexit 0\n");
	const planted = await preview(["preflight", "commit", "--message", message]);
	expect(planted.rc).toBe(1);
	expect(planted.doc.data.findings.map((f: { code: string }) => f.code)).toEqual(["SELFTEST_FAILED"]);
}, fixtureDeadlineS(60) * 1000);

test("GATEDIAGREPLAY1 a concurrent index edit cannot hide the pinned tree's red staged selftest", async () => {
	const repo = await repoWithChain("pinned-paths");
	const realGit = Bun.which("git")!;
	const bin = join(repo, "owned-bin");
	mkdirSync(bin);
	const shim = join(bin, "git");
	writeFileSync(shim, `#!/bin/sh
case "$*" in
  *" write-tree")
    "$FIXTURE_REAL_GIT" "$@" || exit $?
    "$FIXTURE_REAL_GIT" -C "$FIXTURE_REPO" update-index --force-remove -- pinned.sh
    ;;
  *) exec "$FIXTURE_REAL_GIT" "$@" ;;
esac
`, { mode: 0o755 });
	const message = join(repo, "message");
	writeFileSync(message, "preflight snapshot [test]\n");
	writeFileSync(join(repo, "pinned.sh"), "#!/bin/sh\n# --selftest\nprintf 'red in pinned tree\\n'\nexit 1\n");
	await sh(["git", "add", "pinned.sh"], repo);
	const pinned = (await sh(["git", "write-tree"], repo)).trim();
	const result = await run([process.execPath, new URL("../../src/cli.ts", import.meta.url).pathname,
		"preflight", "commit", "--message", message, "--json"], { cwd: repo, deadline_s: fixtureDeadlineS(60), env: {
		...process.env, PATH: `${bin}:${process.env.PATH ?? ""}`, FIXTURE_REAL_GIT: realGit, FIXTURE_REPO: repo,
	} });
	const output = new TextDecoder().decode(result.stdout);
	expect(result.rc, output + new TextDecoder().decode(result.stderr)).toBe(1);
	const doc = JSON.parse(output).data;
	expect(doc.snapshot).toBe(`tree:${pinned}`);
	expect(await sh([realGit, "diff", "--cached", "--name-only"], repo)).toBe("");
	const findings = doc.findings as { code: string; detail: string }[];
	expect(findings.map(f => f.code).sort()).toEqual(["BEAD_TRAILER", "FRAGMENT", "SELFTEST_FAILED"]);
	expect(findings.find(f => f.code === "SELFTEST_FAILED")?.detail).toContain("red in pinned tree");
}, fixtureDeadlineS(45) * 1000);


import type * as PreflightModule from "../../src/preflight.ts";
// Dynamic import so the planted-negative run can point PREFLIGHT_MODULE at the
// parent commit's copy of src/preflight.ts (box [b]); the static import above
// keeps every other test on the candidate. Static import cannot work here
// because the module specifier is runtime-selected by the plant harness.
const { preflightBead: preflightBeadUnderTest } = await import(process.env.PREFLIGHT_MODULE ?? "../../src/preflight.ts") as PreflightModule;

test("WIPLIMIT1 a seat holds 5 beads and the 6th is refused naming the five; rework counts; reclaim admitted", async () => {
	const repo = await repoWithChain("wiplimit");
	// OMP_KIT_WIP_LIMIT: "" neutralizes any ambient override so the test pins the
	// code default (5) rather than the ambient environment.
	const env = { OMP_KIT_WIP_LIMIT: "" };
	const open = { id: "kit-wip", status: "open", assignee: "", updated_at: "2026-12-19T00:00:00Z", labels: [] as string[], acceptance_criteria: "- [x] [a] [build] done\n" };
	const active = { id: "kit-wip", status: "rework", assignee: "Seat", updated_at: "2026-12-19T00:00:00Z", labels: [] as string[], acceptance_criteria: "- [x] [a] [build] done\n" };
	const heldRow = (id: string, status: string) => ({ id, status, assignee: "Seat", updated_at: "2026-12-19T00:00:00Z" });
	const readFor = (shown: Record<string, unknown>, heldIds: [string, string][]) => async (args: string[]): Promise<unknown> => {
		if (args[0] === "show") return [shown];
		if (args[0] === "list") return heldIds.map(([id, status]) => heldRow(id, status));
		throw new Error(`unexpected tracker read: ${args.join(" ")}`);
	};
	// Four held (three in_progress plus one rework): the 5th claim is admitted.
	const admitted = await preflightBeadUnderTest("claim", repo, open.id, { actor: "Seat", env, read: readFor(open, [["h1", "in_progress"], ["h2", "in_progress"], ["h3", "in_progress"], ["h4", "rework"]]) });
	expect(admitted.findings.filter(f => f.blocking).map(f => f.code)).toEqual([]);
	expect(admitted.ok, renderEnvelope(admitted)).toBe(true);
	// Five held: the 6th is refused SEAT_BUSY naming all five and the limit.
	const refused = await preflightBeadUnderTest("claim", repo, open.id, { actor: "Seat", env, read: readFor(open, [["h1", "in_progress"], ["h2", "in_progress"], ["h3", "in_progress"], ["h4", "rework"], ["h5", "in_progress"]]) });
	expect(refused.ok).toBe(false);
	const busy = refused.findings.filter(f => f.blocking).map(f => f.code);
	expect(busy).toContain("SEAT_BUSY");
	const detail = refused.findings.find(f => f.code === "SEAT_BUSY")?.detail ?? "";
	for (const id of ["h1", "h2", "h3", "h4", "h5"]) expect(detail).toContain(id);
	expect(detail).toContain("limit 5");
	// Rework counts toward the limit: five rework holds refuse the 6th too.
	const reworkRefused = await preflightBeadUnderTest("claim", repo, open.id, { actor: "Seat", env, read: readFor(open, [["r1", "rework"], ["r2", "rework"], ["r3", "rework"], ["r4", "rework"], ["r5", "rework"]]) });
	expect(reworkRefused.ok).toBe(false);
	expect(reworkRefused.findings.filter(f => f.blocking).map(f => f.code)).toContain("SEAT_BUSY");
	// Reclaim: the target itself is never a new holding, so the seat's own rework bead
	// plus four others is still room.
	const reclaim = await preflightBeadUnderTest("claim", repo, active.id, { actor: "Seat", env, read: readFor(active, [["kit-wip", "rework"], ["h1", "in_progress"], ["h2", "rework"], ["h3", "in_progress"], ["h4", "in_progress"]]) });
	expect(reclaim.findings.filter(f => f.blocking).map(f => f.code)).toEqual([]);
	expect(reclaim.ok, renderEnvelope(reclaim)).toBe(true);
});

test("RETIREGUARD1 flat claims ignore train configuration, retain actual custody and human gates", async () => {
	const env = { OMP_KIT_FLEET_WATCH_CONFIG: join(base, "unreadable-cut.json") };
	let row = { id: "repair", status: "open", assignee: null as string | null, labels: [] as string[] };
	const read = async () => [row];
	expect((await preflightBead("claim", base, "repair", { actor: "", env, read })).ok).toBe(true);
	row.assignee = "Peer";
	expect((await preflightBead("claim", base, "repair", { actor: "", env, read })).findings.map(f => f.code)).toContain("ASSIGNED");
	row.assignee = null;
	row.status = "blocked";
	expect((await preflightBead("claim", base, "repair", { actor: "", env, read })).findings.map(f => f.code)).toContain("NOT_OPEN");
	row.status = "open";
	row.labels = ["human-gate"];
	expect((await preflightBead("claim", base, "repair", { actor: "", env, read })).findings.map(f => f.code)).toContain("GATED_LABEL");
	const unknown = await preflightBead("claim", base, "repair", { actor: "", env, read: async () => { throw new Error("custody unreadable"); } });
	expect(unknown.ok).toBe(false);
	expect(unknown.findings.map(f => f.code)).toContain("UNJUDGED");
});
