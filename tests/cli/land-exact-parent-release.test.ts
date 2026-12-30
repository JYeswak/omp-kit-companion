// Affected-test source dependencies: src/land.ts
import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { runSync } from "../../src/kitlib/run.ts";
import { detachInheritedOvnfsRefLocks } from "../../src/ovnfs-checkouts.ts";
import type * as LandModule from "../../src/land.ts";
import type { ExactParentReleaseRunners } from "../../src/land.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";
import { LAND_DEFAULT_TIMEOUT_MS, commandEnvironment, git, repoRoot, stringEnvironment } from "./private-index-land.helpers.ts";
import { exactParentSetup, type ExactParentSetup } from "./land-exact-parent.helpers.ts";

setDefaultTimeout(Math.max(LAND_DEFAULT_TIMEOUT_MS, Math.round(fixtureDeadlineS(120) * 1000)));

// LANDLEAK1 (ompkit-6nwl2): scripts/plant-parent.sh runs the boxed integration test against the parent
// commit's src/land.ts. The helpers exist at both revisions; only the module under test goes through the seam.
// A static import cannot be used here: plant-parent selects the parent revision at run time through the env seam.
async function landUnderTest(): Promise<typeof LandModule> {
	return (await import(process.env.LANDLEAK_MODULE ?? "../../src/land.ts")) as typeof LandModule;
}

type GitReply = { rc?: number; out?: string; interrupted?: boolean };
type OvnfsReply = { rc?: number; out?: string; timed_out?: boolean; killed?: boolean };

/** Hermetic release rig: no subprocess runs; each reply stands in for one git or ovnfs exit. */
function releaseRig(options: { refs?: GitReply; main?: GitReply; status?: GitReply; snap?: OvnfsReply; rm?: OvnfsReply[] } = {}) {
	const candidate = "0123456789abcdef0123456789abcdef01234567";
	const name = `exact-parent-${candidate.slice(0, 12)}`;
	const gitCalls: string[][] = [];
	const ovnfsCalls: string[][] = [];
	const rmReplies = options.rm === undefined ? [{ rc: 0 }] : [...options.rm];
	const runners: ExactParentReleaseRunners = {
		git: (cwd, args) => {
			gitCalls.push([cwd, ...args]);
			const reply = args[0] === "for-each-ref" ? options.refs ?? { out: "refs/heads/main\n" }
				: args[0] === "rev-parse" ? options.main ?? { out: `${candidate}\n` }
					: options.status ?? { out: "" };
			return { rc: reply.rc ?? 0, out: reply.out ?? "", interrupted: reply.interrupted };
		},
		ovnfs: async (args) => {
			ovnfsCalls.push(args);
			const reply = args[0] === "snap" ? options.snap ?? { rc: 0, out: `snap-${name}\n` } : rmReplies.length > 1 ? rmReplies.shift()! : rmReplies[0]!;
			return { rc: reply.rc ?? 0, out: reply.out ?? "", timed_out: reply.timed_out, killed: reply.killed };
		},
	};
	return { candidate, name, runners, gitCalls, ovnfsCalls };
}

test("LANDLEAK1 release: a reachable, clean checkout is removed exactly once after the positive custody checks", async () => {
	const { releaseExactParentCheckout } = await landUnderTest();
	const rig = releaseRig();
	const release = await releaseExactParentCheckout({ repo: "/repo", candidate: rig.candidate, name: rig.name, checkout: "/checkout", runners: rig.runners });
	expect(release).toEqual({ removed: true, reason: null, snapshot: null });
	expect(rig.gitCalls).toEqual([
		["/repo", "for-each-ref", "--format=%(refname)", "--contains", rig.candidate],
		["/checkout", "rev-parse", "--verify", "refs/heads/main"],
		["/checkout", "status", "--porcelain", "--untracked-files=all"],
	]);
	expect(rig.ovnfsCalls).toEqual([["rm", rig.name]]);
});

test("LANDLEAK1 release: no canonical ref reaches the candidate, so the checkout is kept and rm is never called", async () => {
	const { releaseExactParentCheckout } = await landUnderTest();
	const rig = releaseRig({ refs: { out: "" } });
	const release = await releaseExactParentCheckout({ repo: "/repo", candidate: rig.candidate, name: rig.name, checkout: "/checkout", runners: rig.runners });
	expect(release.removed).toBe(false);
	expect(release.reason).toContain("no canonical ref reaches");
	expect(rig.gitCalls).toEqual([["/repo", "for-each-ref", "--format=%(refname)", "--contains", rig.candidate]]);
	expect(rig.ovnfsCalls).toEqual([]);
});

test("LANDLEAK1 release: a diverged checkout main is kept even though the candidate is reachable", async () => {
	const { releaseExactParentCheckout } = await landUnderTest();
	const rig = releaseRig({ main: { out: `${"f".repeat(40)}\n` } });
	const release = await releaseExactParentCheckout({ repo: "/repo", candidate: rig.candidate, name: rig.name, checkout: "/checkout", runners: rig.runners });
	expect(release.removed).toBe(false);
	expect(release.reason).toContain("holds commits the canonical repository does not");
	expect(rig.ovnfsCalls).toEqual([]);
});

test("LANDLEAK1 release: a dirty checkout is snapshotted before removal and the snapshot id is reported", async () => {
	const { releaseExactParentCheckout } = await landUnderTest();
	const rig = releaseRig({ status: { out: " M reviewed.txt\n?? scratch.txt\n" } });
	const release = await releaseExactParentCheckout({ repo: "/repo", candidate: rig.candidate, name: rig.name, checkout: "/checkout", runners: rig.runners });
	expect(release).toEqual({ removed: true, reason: null, snapshot: `snap-${rig.name}` });
	expect(rig.ovnfsCalls).toEqual([["snap", rig.name, "-m", `land ${rig.candidate}`], ["rm", rig.name]]);
});

test("LANDLEAK1 release: a refused snapshot keeps the checkout without removing it", async () => {
	const { releaseExactParentCheckout } = await landUnderTest();
	const rig = releaseRig({ status: { out: " M reviewed.txt\n" }, snap: { rc: 1, out: "" } });
	const release = await releaseExactParentCheckout({ repo: "/repo", candidate: rig.candidate, name: rig.name, checkout: "/checkout", runners: rig.runners });
	expect(release.removed).toBe(false);
	expect(release.reason).toContain("could not be snapshotted");
	expect(rig.ovnfsCalls).toEqual([["snap", rig.name, "-m", `land ${rig.candidate}`]]);
});

test("LANDLEAK1 release: a failed rm keeps the checkout with the removal reason, and only a timeout is retried", async () => {
	const { releaseExactParentCheckout } = await landUnderTest();
	const plain = releaseRig({ rm: [{ rc: 3, out: "", }] });
	const refused = await releaseExactParentCheckout({ repo: "/repo", candidate: plain.candidate, name: plain.name, checkout: "/checkout", runners: plain.runners });
	expect(refused.removed).toBe(false);
	expect(refused.reason).toContain(`ovnfs rm ${plain.name} exited 3`);
	expect(plain.ovnfsCalls).toEqual([["rm", plain.name]]);
	const timedOut = releaseRig({ rm: [{ rc: 124, timed_out: true }, { rc: 0 }] });
	const retried = await releaseExactParentCheckout({ repo: "/repo", candidate: timedOut.candidate, name: timedOut.name, checkout: "/checkout", runners: timedOut.runners });
	expect(retried.removed).toBe(true);
	expect(timedOut.ovnfsCalls).toEqual([["rm", timedOut.name], ["rm", timedOut.name]]);
});

const OVERLAY_DIRS = ["src", "extensions", "config", "installer", "scripts", "skills"] as const;

/** An ovnfs/NFS checkout view does not support fs.cpSync's recursive copy, so the tree goes through cp(1). */
function copyTree(from: string, to: string): void {
	const run = runSync(["cp", "-R", from, to], { cwd: repoRoot, env: stringEnvironment(process.env), deadline_s: fixtureDeadlineS(60), max_output_bytes: 1 << 20 });
	if (run.rc !== 0) throw new Error(`cp -R ${from} failed (${String(run.rc)}): ${new TextDecoder().decode(run.stderr)}`);
}

/** LANDLEAK1: both integration tests drive the real CLI through one overlay — a temp copy of everything the
 * CLI loads whose src/land.ts is the module under test (plant-parent's copy when LANDLEAK_MODULE names one).
 * A broken overlay fails the control, which is the blocking direction; the planted run can then fail only on
 * the keep assertions. */
function landOverlayCli(): string {
	const root = ownedTmp("land-leak", { root: join(repoRoot, "var", "agent-tmp") }).path;
	for (const dir of OVERLAY_DIRS) copyTree(join(repoRoot, dir), join(root, dir));
	copyTree(join(repoRoot, "package.json"), join(root, "package.json"));
	writeFileSync(join(root, "src", "land.ts"), readFileSync(process.env.LANDLEAK_MODULE ?? join(repoRoot, "src", "land.ts")));
	return join(root, "src", "cli.ts");
}

type LandData = {
	overall?: string;
	text?: string;
	exact_parent?: { candidate?: string; base?: string; checkout?: string; checkout_removed?: boolean };
	exact_parent_custody?: { keep_reason?: string | null; snapshot?: string | null };
};

function landThroughOverlay(setup: ExactParentSetup, cli: string) {
	const env = commandEnvironment(setup.work, setup.hold, { amDir: setup.fakeBin, gitEnv: setup.env });
	const run = runFixture(["bun", cli, "land", "--exact-parent", setup.reviewed, "--apply", "--yes", "--json"], {
		cwd: setup.work, env: stringEnvironment(env), floor_s: 120, label: "overlay land",
	});
	const stdout = new TextDecoder().decode(run.stdout);
	const stderr = new TextDecoder().decode(run.stderr);
	let body: Record<string, unknown>;
	try {
		body = JSON.parse(stdout) as Record<string, unknown>;
	} catch {
		throw new Error(`overlay land emitted invalid JSON (status ${String(run.rc)}): ${stdout}\n${stderr}`);
	}
	return { status: run.rc === null || run.rc < 0 ? 1 : run.rc, body, data: body.data as LandData, stderr };
}

test("a pin is deleted only once origin/main reaches the candidate", async () => {
	const { pruneCandidatePin } = await landUnderTest();
	const dir = ownedTmp("pin-prune").path;
	const run = (...args: string[]) => {
		const result = runSync(["git", "-C", dir, ...args], { deadline_s: fixtureDeadlineS(10) });
		if (result.rc !== 0) throw new Error(`git ${args.join(" ")}: ${new TextDecoder().decode(result.stderr)}`);
		return new TextDecoder().decode(result.stdout).trim();
	};
	run("init", "-q", "-b", "main");
	run("config", "user.email", "fixture@local");
	run("config", "user.name", "fixture");
	run("config", "core.hooksPath", "/dev/null");
	writeFileSync(join(dir, "a.txt"), "1\n");
	run("add", "a.txt");
	run("commit", "-qm", "base");
	writeFileSync(join(dir, "b.txt"), "2\n");
	run("add", "b.txt");
	run("commit", "-qm", "candidate");
	const candidate = run("rev-parse", "HEAD");
	run("update-ref", "refs/omp-kit/land-candidates/" + candidate, candidate);
	run("update-ref", "refs/remotes/origin/main", candidate + "^");
	// Planted control: origin/main does not reach it, so the pin must survive.
	expect(pruneCandidatePin(dir, candidate)).toBe(false);
	expect(run("for-each-ref", "--format=%(refname)", "refs/omp-kit/land-candidates/")).toContain(candidate);
	run("update-ref", "refs/remotes/origin/main", candidate);
	expect(pruneCandidatePin(dir, candidate)).toBe(true);
	expect(run("for-each-ref", "--format=%(refname)", "refs/omp-kit/land-candidates/")).toBe("");
});

test("private exact-parent Git can write through copied ref locks without moving a canonical lock", () => {
	const fixture = ownedTmp("exact-private-ref-lease").path;
	const repo = join(fixture, "source"), checkout = join(fixture, "work"), privateGit = join(fixture, "exact-parent-poison");
	for (const dir of [repo, checkout]) mkdirSync(dir);
	git(repo, ["init", "-q", "-b", "main"]);
	git(checkout, ["init", "-q", "-b", "main", "--separate-git-dir", privateGit]);
	git(checkout, ["config", "--local", "ovnfs.checkout", "exact-parent-poison"]);
	git(checkout, ["config", "--local", "ovnfs.source", repo]);
	const sourceGit = git(repo, ["rev-parse", "--absolute-git-dir"]).trim();
	const lock = "refs/omp-kit/converge-lock.lock";
	const source = join(sourceGit, lock), privateLock = join(privateGit, lock);
	for (const dir of [sourceGit, privateGit]) mkdirSync(join(dir, "refs", "omp-kit"), { recursive: true });
	writeFileSync(source, "");
	writeFileSync(privateLock, "not a copy");
	const stamped = new Date(Date.now() - 60_000);
	for (const file of [source, privateLock]) utimesSync(file, stamped, stamped);
	const inspect = (cwd: string, args: string[]) => {
		const result = runSync(["git", "-C", cwd, ...args], { deadline_s: fixtureDeadlineS(10) });
		return { rc: result.rc, out: new TextDecoder().decode(result.stdout).trim() };
	};
	const detached = () => detachInheritedOvnfsRefLocks({ repo, sourceGit, checkout, name: "exact-parent-poison", git: inspect });
	const object = join(fixture, "token");
	writeFileSync(object, "fixture lease\n");
	const token = git(repo, ["hash-object", "-w", "--", object]).trim();
	// The fixture supplies the source object store, as ovnfs does, without a Git write in the private checkout.
	writeFileSync(join(privateGit, "objects", "info", "alternates"), `${join(sourceGit, "objects")}\n`);
	expect(detached()).toEqual({ ok: false, lock });
	expect(readFileSync(privateLock, "utf8")).toBe("not a copy");
	writeFileSync(privateLock, "");
	utimesSync(privateLock, stamped, stamped);
	const original = lstatSync(source);
	// Real Git on the private Git dir is poisoned while the copied lock exists.
	expect(inspect(checkout, ["update-ref", "refs/omp-kit/converge-lock", token]).rc).toBe(128);
	expect(detached()).toEqual({ ok: true });
	git(checkout, ["update-ref", "refs/omp-kit/converge-lock", token]);
	expect(git(checkout, ["rev-parse", "refs/omp-kit/converge-lock"]).trim()).toBe(token);
	expect(lstatSync(source).ino).toBe(original.ino);
	expect(readFileSync(source)).toEqual(Buffer.alloc(0));
	expect(existsSync(privateLock)).toBe(false);
});

test("a land with an inherited main ref lock publishes and leaves the canonical lock untouched", () => {
	const setup = exactParentSetup();
	const sourceLock = join(setup.work, ".git", "refs", "heads", "main.lock");
	writeFileSync(sourceLock, "canonical lock\n");
	const before = lstatSync(sourceLock);
	const ovnfs = join(setup.fakeBin, "ovnfs");
	// Model the real ovnfs Git layout (separate directory, config markers, copied lock timestamp)
	// while running the real Git switch, push, and hosted readback against the local remote.
	const script = readFileSync(ovnfs, "utf8");
	const anchor = '    printf "%s\\n" "$dest" ;;';
	const configured = script.replace(anchor, [
		'    private="$OVNFS_COPY_ROOT/git/$name"',
		'    mkdir -p "$OVNFS_COPY_ROOT/git" && mv "$dest/.git" "$private" || exit 1',
		'    printf "gitdir: %s\\n" "$private" > "$dest/.git" || exit 1',
		'    git -C "$dest" config --local ovnfs.checkout "$name" && git -C "$dest" config --local ovnfs.source "$PWD" || exit 1',
		'    touch -r "$PWD/.git/refs/heads/main.lock" "$private/refs/heads/main.lock" || exit 1',
		anchor,
	].join("\n"));
	if (configured === script) throw new Error("fixture ovnfs checkout return was not found");
	writeFileSync(ovnfs, configured);
	const run = landThroughOverlay(setup, landOverlayCli());
	expect(run.status, JSON.stringify(run.body)).toBe(0);
	expect(run.data.overall).toBe("PUSHED");
	expect(git(setup.bare, ["rev-parse", "refs/heads/main"]).trim()).toBe(setup.reviewed);
	expect(run.data.exact_parent?.checkout_removed).toBe(true);
	expect(lstatSync(sourceLock).ino).toBe(before.ino);
	expect(readFileSync(sourceLock, "utf8")).toBe("canonical lock\n");
});

test("a preconstructed exact-parent checkout at the candidate is reused", () => {
	const setup = exactParentSetup();
	const name = `exact-parent-${setup.reviewed.slice(0, 12)}`;
	const env = {
		...stringEnvironment(setup.env), PWD: setup.work,
		PATH: `${setup.fakeBin}:${process.env.PATH ?? ""}`,
	};
	const preconstructed = runFixture([join(setup.fakeBin, "ovnfs"), "new", "--name", name, "--rev", setup.reviewed], {
		cwd: setup.work, env, floor_s: 120, label: "preconstruct exact-parent checkout",
	});
	expect(preconstructed.rc).toBe(0);
	const before = readFileSync(setup.calls, "utf8").trim().split("\n").filter((line) => line.length > 0);
	const run = landThroughOverlay(setup, landOverlayCli());
	expect(run.status, JSON.stringify(run.body)).toBe(0);
	expect(run.data.overall).toBe("PUSHED");
	expect(git(setup.bare, ["rev-parse", "refs/heads/main"]).trim()).toBe(setup.reviewed);
	const calls = readFileSync(setup.calls, "utf8").trim().split("\n").filter((line) => line.length > 0).slice(before.length);
	expect(calls).toContain("ls --json");
	expect(calls).not.toContain(`snap ${name}`);
	expect(existsSync(join(setup.copyRoot, name))).toBe(false);
});

test("refused land with a post-creation refusal removes the exact-parent checkout", () => {
	const setup = exactParentSetup("reviewed");
	const run = landThroughOverlay(setup, landOverlayCli());
	const name = `exact-parent-${setup.reviewed.slice(0, 12)}`;
	expect(run.status, JSON.stringify(run.body)).not.toBe(0);
	expect(run.data.overall).toBe("REFUSED");
	const calls = readFileSync(setup.calls, "utf8").trim().split("\n").filter((line) => line.length > 0);
	expect(calls[0]).toBe(`new --name ${name} --rev ${setup.reviewed}`);
	expect(calls).toContain(`rm ${name}`);
	expect(existsSync(join(setup.copyRoot, name))).toBe(false);
	expect(run.data.exact_parent).toEqual({ candidate: setup.reviewed, base: setup.base, checkout: name, checkout_removed: true });
	expect(run.data.exact_parent_custody?.keep_reason).toBeNull();
});

test("a candidate with no human branch is pinned by land, so its checkout is removed and recoverable", () => {
	const setup = exactParentSetup("reviewed");
	// LANDLEAK2 (ompkit-x84ie): land pins every candidate at refs/omp-kit/land-candidates/<sha> before the
	// checkout exists. "No ref reaches it" can no longer be staged from outside, and that is the point: the
	// refusal path now removes its checkout while the bytes stay recoverable from the pin.
	git(setup.work, ["branch", "-D", "reviewed"]);
	const run = landThroughOverlay(setup, landOverlayCli());
	const name = `exact-parent-${setup.reviewed.slice(0, 12)}`;
	expect(["PUSHED", "REFUSED", "UNRUN"]).toContain(run.data.overall ?? "");
	const calls = readFileSync(setup.calls, "utf8").trim().split("\n").filter((line) => line.length > 0);
	expect(calls).toContain(`new --name ${name} --rev ${setup.reviewed}`);
	expect(calls).toContain(`rm ${name}`);
	expect(existsSync(join(setup.copyRoot, name))).toBe(false);
	const pins = git(setup.work, ["for-each-ref", "--format=%(refname)", "refs/omp-kit/land-candidates/"]);
	expect(pins).toContain(`refs/omp-kit/land-candidates/${setup.reviewed}`);
	expect(run.data.exact_parent).toEqual({ candidate: setup.reviewed, base: setup.base, checkout: name, checkout_removed: true });
});
