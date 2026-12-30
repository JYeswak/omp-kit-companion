/**
 * When origin/main moves between the build and the land, the pipeline does not
 * stop at BLOCKED:parent-moved:
 *   - the reviewed diff survives byte-identical on the new tip: the commit is
 *     re-parented, replayed green and landed, with the re-parent recorded in
 *     the ledger;
 *   - it does not survive (a conflict, or a clean merge that changes the diff
 *     bytes): the bead goes back to a rework builder on the new tip, counted
 *     against the rework budget, and its new candidate is reviewed again.
 * BLOCKED:parent-moved stays for a spent rework budget, a main that keeps
 * moving, and machinery failures.
 *
 * The module under test is loaded through PIPELINE_MODULE so the planted box
 * can point this same test at the parent commit's src/bead-pipeline.ts.
 */
import { expect, test } from "bun:test";
import { run as kitRun } from "../../src/kitlib/run.ts";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import type * as PipelineExports from "../../src/bead-pipeline.ts";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { makeHarness } from "./harness.ts";
import type { Harness } from "./harness.ts";

type PipelineModule = typeof PipelineExports;
// Dynamic: the specifier is runtime-selected so a planted run can load the parent commit's module.
const mod = (await import(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts")) as PipelineModule;

async function git(h: Harness, cwd: string, ...args: string[]): Promise<string> {
	const done = await kitRun(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, env: h.env, deadline_s: fixtureDeadlineS(60) });
	if (done.rc !== 0) throw new Error(`fixture git ${args.join(" ")} exited ${String(done.rc)}: ${new TextDecoder().decode(done.stderr).slice(0, 200)}`);
	return new TextDecoder().decode(done.stdout).trim();
}

interface Origin {
	bare: string;
	/** Land one more commit on origin/main behind the pipeline's back; returns its sha. */
	moveMain: (files: Record<string, string>) => Promise<string>;
}

/** Give the fixture repo a real `origin` at the parent. */
async function withOrigin(h: Harness): Promise<Origin> {
	const bare = join(h.dir, "origin.git");
	mkdirSync(bare, { recursive: true });
	await git(h, bare, "init", "--bare", "-q", "-b", "main");
	await git(h, h.repo, "remote", "add", "origin", bare);
	await git(h, h.repo, "push", "-q", "origin", `${h.parent}:refs/heads/main`);
	await git(h, h.repo, "fetch", "-q", "origin");
	const moveMain = async (files: Record<string, string>): Promise<string> => {
		const clone = join(h.dir, "other-clone");
		await git(h, h.dir, "clone", "-q", bare, clone);
		for (const [name, text] of Object.entries(files)) {
			mkdirSync(dirname(join(clone, name)), { recursive: true });
			writeFileSync(join(clone, name), text);
		}
		await git(h, clone, "add", "-A");
		await git(h, clone, "commit", "-q", "-m", "main moved");
		await git(h, clone, "push", "-q", "origin", "HEAD:refs/heads/main");
		return await git(h, clone, "rev-parse", "HEAD");
	};
	return { bare, moveMain };
}

/**
 * `omp-kit land --exact-parent` as the real one decides it: the commit's sole parent must be the freshly fetched origin/main.
 * With `moving`, main moves once more, behind the pipeline's back, at the start of every land call: `unrelated` adds a
 * new file, `conflict` appends to work.txt, where every candidate appends too.
 */
function installLandShim(h: Harness, moving?: { bare: string; mode: "unrelated" | "conflict" }): string {
	const real = join(h.bin, "omp-kit");
	renameSync(real, join(h.bin, "omp-kit.base"));
	const log = join(h.dir, "land.log");
	const clone = join(h.dir, "moving-clone");
	const count = join(h.dir, "land.count");
	const move = moving === undefined
		? ""
		: `n=$(cat "${count}" 2>/dev/null || echo 0); n=$((n+1)); echo "$n" > "${count}"
[ -d "${clone}" ] || git clone -q "${moving.bare}" "${clone}" || exit 9
git -C "${clone}" fetch -q origin && git -C "${clone}" reset -q --hard origin/main || exit 9
${moving.mode === "conflict" ? `printf 'main edit %s\\n' "$n" >> "${clone}/work.txt"` : `echo "$n" > "${clone}/moved-$n.txt"`}
git -C "${clone}" add -A && git -C "${clone}" -c user.name=t -c user.email=t@t commit -q -m "main moved $n" && git -C "${clone}" push -q origin HEAD:refs/heads/main || exit 9
`;
	writeFileSync(
		real,
		`#!/bin/sh
if [ "$1" != "land" ]; then exec "${join(h.bin, "omp-kit.base")}" "$@"; fi
sha="$3"
${move}git -C "${h.repo}" fetch -q origin refs/heads/main || exit 9
tip=$(git -C "${h.repo}" rev-parse refs/remotes/origin/main)
par=""
for p in "${join(h.dir, "ovnfs")}"/*; do par=$(git -C "$p" rev-parse --verify -q "$sha^" 2>/dev/null) && break; done
echo "$sha parent=$par tip=$tip" >> "${log}"
if [ -z "$par" ]; then echo "LAND_EXACT_PARENT_UNKNOWN" >&2; exit 1; fi
if [ "$par" != "$tip" ]; then echo '{"code":"LAND_EXACT_PARENT_NOT_TIP"}'; exit 1; fi
printf '{"data":{"pushed_sha":"%s"}}' "$sha"
`,
	);
	chmodSync(real, 0o755);
	return log;
}

/**
 * A rework builder that does what the rework reason tells a real one to do:
 * start from the new tip the driver put in its checkout (refs/pipeline/reparent-tip)
 * and rebuild the same change as one commit there. The fake builder then amends
 * that commit with its usual files, so the candidate is parented on the new tip.
 */
function installRebuildOnTip(h: Harness): void {
	const real = join(h.bin, "omp");
	renameSync(real, join(h.bin, "omp.base"));
	writeFileSync(
		real,
		`#!/bin/sh
label=""; prev=""
for a in "$@"; do if [ "$prev" = "--agent-name" ]; then label="$a"; fi; prev="$a"; done
case "$label" in
*-r[0-9])
	tip=$(git rev-parse --verify -q refs/pipeline/reparent-tip) && git reset -q --hard "$tip" && git -c user.name=t -c user.email=t@t commit -q --allow-empty -m placeholder;;
esac
exec "${join(h.bin, "omp.base")}" "$@"
`,
	);
	chmodSync(real, 0o755);
}

function landLog(path: string): { sha: string; parent: string; tip: string }[] {
	return readFileSync(path, "utf8")
		.split("\n")
		.filter((line) => line.trim() !== "")
		.map((line) => {
			const match = /^(\S+) parent=(\S*) tip=(\S+)$/.exec(line);
			if (match === null) throw new Error(`unparseable land log line: ${line}`);
			return { sha: match[1] as string, parent: match[2] as string, tip: match[3] as string };
		});
}

async function runPipeline(h: Harness, bead: string, sub: "run" | "resume" = "run", extra: Record<string, string> = {}): Promise<{ code: number; data: Record<string, unknown> }> {
	const saved = new Map<string, string | undefined>();
	// An ambient PIPELINE_OMP / PIPELINE_KIT (a pipeline-spawned shell has them) would bypass the PATH shims; blank means "use the default name".
	const ambient = Object.fromEntries(["PIPELINE_OMP", "PIPELINE_KIT", "PIPELINE_BR", "PIPELINE_VB", "PIPELINE_OVNFS", "PIPELINE_GIT", "OMP_KIT_BOARD_CLI"].map((key) => [key, ""]));
	for (const [key, value] of Object.entries({ ...h.env, ...ambient, ...extra })) {
		saved.set(key, process.env[key]);
		process.env[key] = value;
	}
	try {
		const flags: Record<string, string | true> = { "--bead": bead, "--result-dir": h.resultDir, "--board-channel": "testchan" };
		if (sub === "run") Object.assign(flags, { "--repo": h.repo, "--parent": h.parent });
		const out = await mod.pipelineCommand(h.request(sub, flags));
		return { code: out.code, data: out.data as Record<string, unknown> };
	} finally {
		for (const [key, value] of saved) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
}

function ledgerOf(h: Harness, bead: string): PipelineLedger {
	return JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineLedger;
}

const SHA = /^[0-9a-f]{40}$/;

function reviewerRuns(h: Harness): number {
	return h.calls("omp").filter((line) => line.includes("--agent-name") && line.includes("-reviewer-")).length;
}

test("main moved on an unrelated file: the reviewed commit is re-parented, replayed and landed, and the ledger records it", async () => {
	const h = await makeHarness();
	const origin = await withOrigin(h);
	const log = installLandShim(h);
	h.mkBead("kit-rp1");
	const newTip = await origin.moveMain({ "other.txt": "unrelated main change\n" });

	const out = await runPipeline(h, "kit-rp1");
	expect(out.data["state"]).toBe("CLOSED");

	// Two lands: the first on the commit built on the old parent (refused), the second on one parented on the new tip.
	const lands = landLog(log);
	expect(lands.length).toBe(2);
	expect(lands[0]?.parent).toBe(h.parent);
	expect(lands[0]?.tip).toBe(newTip);
	expect(lands[1]?.parent).toBe(newTip);
	expect(lands[1]?.sha).not.toBe(lands[0]?.sha);

	const ledger = ledgerOf(h, "kit-rp1");
	expect(ledger.shas.landed).toBe(lands[1]?.sha as string);
	expect(ledger.shas.candidate).toBe(lands[1]?.sha as string);
	expect(ledger.parent).toBe(newTip);
	// No second review, no rework: the approval binds the diff, which did not change.
	expect(ledger.attempt).toBe(1);
	expect(reviewerRuns(h)).toBe(1);
	// The structured record keeps every full sha and the reviewed diff hash.
	expect(ledger.reparents.length).toBe(1);
	const record = ledger.reparents[0];
	expect(record).toMatchObject({ outcome: "reparented", reason: null, fromParent: h.parent, toParent: newTip, fromCandidate: lands[0]?.sha, toCandidate: lands[1]?.sha, diffSha: ledger.shas.diff });
	expect(record?.fromCandidate).toMatch(SHA);
	expect(record?.toCandidate).toMatch(SHA);
	expect(record?.diffSha).toMatch(/^[0-9a-f]{64}$/);
	expect(Number.isNaN(Date.parse(record?.at ?? ""))).toBe(false);
	expect(ledger.events.some((line) => /re-parented .* onto origin\/main .*byte-identical/.test(line) && line.includes(record?.toCandidate as string) && line.includes(record?.fromCandidate as string))).toBe(true);
	// Land runs in the canonical repo and never fetches: the new commit must already be there.
	await git(h, h.repo, "cat-file", "-e", `${lands[1]?.sha as string}^{commit}`);
	// Replayed at the old candidate, at the re-parented one, and by the verifier: every box three times.
	const replayed = ledger.evidence.filter((entry) => entry.replayClass === "driver-replayed");
	expect(replayed.length).toBe(ledger.boxes.length * 3);
	expect(h.calls("br").some((line) => line.includes("comments add kit-rp1") && line.includes("REPARENT"))).toBe(true);
}, fixtureDeadlineS(180) * 1000);

test("main moved on a file the change also edits (clean merge, different bytes): rework on the new tip, reviewed again, then landed", async () => {
	const h = await makeHarness();
	const origin = await withOrigin(h);
	const log = installLandShim(h);
	installRebuildOnTip(h);
	h.mkBead("kit-rp2");
	// The change appends to work.txt; main inserts a line before it. git merges the two cleanly, so only the diff-bytes check catches it.
	const newTip = await origin.moveMain({ "work.txt": "zero\none\n" });

	const out = await runPipeline(h, "kit-rp2");
	expect(out.data["state"]).toBe("CLOSED");

	// The first land refused the commit built on the old parent; the second landed the rework's commit, parented on the new tip.
	const lands = landLog(log);
	expect(lands.length).toBe(2);
	expect(lands[0]?.parent).toBe(h.parent);
	expect(lands[1]?.parent).toBe(newTip);
	const ledger = ledgerOf(h, "kit-rp2");
	expect(ledger.shas.landed).toBe(lands[1]?.sha as string);
	expect(ledger.parent).toBe(newTip);
	// A rework counted against the budget, built by the next builder label, and its new diff was reviewed again.
	expect(ledger.attempt).toBe(2);
	expect(ledger.labels.builder).toBe("TestSeat-builder-kit-rp2-r1");
	expect(ledger.events.some((line) => line.includes("rework round 1: rebuilding as TestSeat-builder-kit-rp2-r1"))).toBe(true);
	expect(reviewerRuns(h)).toBe(2);
	expect(ledger.roles.reviewer.attempt).toBe(2);
	expect(ledger.shas.diff).not.toBe(ledger.reparents[0]?.diffSha);
	// The record names both sides, the clean merge it could not keep, and the reason handed to the builder.
	expect(ledger.reparents.length).toBe(1);
	const record = ledger.reparents[0];
	expect(record).toMatchObject({ outcome: "rework", fromParent: h.parent, toParent: newTip });
	expect(record?.fromCandidate).toMatch(SHA);
	expect(record?.toCandidate).toMatch(SHA);
	expect(record?.reason).toContain(newTip);
	expect(record?.reason).toMatch(/changes the reviewed diff/);
	expect(record?.reason).toContain("refs/pipeline/reparent-tip");
	// Red-green proof, replay and review all ran again against the new parent: nothing landed unreviewed.
	expect(ledger.events.some((line) => line.includes(`is red at the parent ${newTip.slice(0, 12)}`))).toBe(true);
	const replayed = ledger.evidence.filter((entry) => entry.replayClass === "driver-replayed");
	expect(replayed.length).toBe(ledger.boxes.length * 3);
	// The tracker shows the bead in rework (the policy in_review -> rework edge) while the rework builder works.
	expect(h.calls("br").some((line) => line.includes("update kit-rp2 --status rework"))).toBe(true);
}, fixtureDeadlineS(240) * 1000);

test("main moved into the same hunk (conflict): rework on the new tip with the conflicted path, then landed", async () => {
	const h = await makeHarness();
	const origin = await withOrigin(h);
	const log = installLandShim(h);
	installRebuildOnTip(h);
	h.mkBead("kit-rp3");
	const newTip = await origin.moveMain({ "work.txt": "one\nmain wrote here first\n" });

	const out = await runPipeline(h, "kit-rp3");
	expect(out.data["state"]).toBe("CLOSED");
	const lands = landLog(log);
	expect(lands.length).toBe(2);
	expect(lands[1]?.parent).toBe(newTip);
	const ledger = ledgerOf(h, "kit-rp3");
	expect(ledger.parent).toBe(newTip);
	expect(ledger.attempt).toBe(2);
	expect(reviewerRuns(h)).toBe(2);
	expect(ledger.reparents.length).toBe(1);
	expect(ledger.reparents[0]).toMatchObject({ outcome: "rework", toParent: newTip, toCandidate: null });
	expect(ledger.reparents[0]?.reason).toMatch(/conflicts with the new tip \(work\.txt\)/);
}, fixtureDeadlineS(240) * 1000);

test("a rework that conflicts again after every land spends the rework budget and ends BLOCKED:parent-moved", async () => {
	const h = await makeHarness();
	const origin = await withOrigin(h);
	const log = installLandShim(h, { bare: origin.bare, mode: "conflict" });
	installRebuildOnTip(h);
	h.mkBead("kit-rp4");

	const out = await runPipeline(h, "kit-rp4");
	expect(out.data["state"]).toBe("BLOCKED:parent-moved");
	expect(String(out.data["detail"])).toMatch(/rework budget is spent/);
	// Land 1 and 2 each sent the bead back to a builder; the third had no rework left.
	expect(landLog(log).length).toBe(3);
	const ledger = ledgerOf(h, "kit-rp4");
	expect(ledger.shas.landed).toBeNull();
	expect(ledger.attempt).toBe(3);
	expect(ledger.reparents.filter((entry) => entry.outcome === "rework").length).toBe(3);
}, fixtureDeadlineS(360) * 1000);

test("main moves again after every re-parent: three re-parents, then BLOCKED:parent-moved with nothing landed", async () => {
	const h = await makeHarness();
	const origin = await withOrigin(h);
	const log = installLandShim(h, { bare: origin.bare, mode: "unrelated" });
	h.mkBead("kit-rp5");

	const out = await runPipeline(h, "kit-rp5");
	expect(out.data["state"]).toBe("BLOCKED:parent-moved");
	expect(String(out.data["detail"])).toMatch(/moved again after each of 3 re-parents/);
	// The first land plus one per re-parent; the fourth refusal ends it.
	const lands = landLog(log);
	expect(lands.length).toBe(4);
	const ledger = ledgerOf(h, "kit-rp5");
	expect(ledger.shas.landed).toBeNull();
	expect(ledger.reparents.length).toBe(3);
	expect(ledger.reparents.every((entry) => entry.outcome === "reparented")).toBe(true);
	// Each re-parent starts from the previous one's result, and each lands a different commit.
	for (let i = 1; i < ledger.reparents.length; i++) {
		expect(ledger.reparents[i]?.fromParent).toBe(ledger.reparents[i - 1]?.toParent);
		expect(ledger.reparents[i]?.fromCandidate).toBe(ledger.reparents[i - 1]?.toCandidate as string);
	}
	expect(new Set(lands.map((entry) => entry.sha)).size).toBe(4);
}, fixtureDeadlineS(240) * 1000);

test("a replay failure at the re-parented commit is BLOCKED:replay-fail and the commit never lands", async () => {
	const h = await makeHarness();
	const origin = await withOrigin(h);
	const log = installLandShim(h);
	// Green at the reviewed commit; main's new file makes it red at the re-parented one.
	h.mkBead("kit-rp6", {
		boxes: [
			"- [ ] [a] [build] first: no other file yet: `test ! -e other.txt` -> rc 0",
			"- [ ] [b] [build] control: the build is present: `git grep -q 'pipeline build' -- src` -> rc 0",
			"- [ ] [c] [build] planted: the planted command fails: `false` -> rc 1",
		],
	});
	await origin.moveMain({ "other.txt": "unrelated main change\n" });

	const out = await runPipeline(h, "kit-rp6");
	expect(out.data["state"]).toBe("BLOCKED:replay-fail");
	expect(landLog(log).length).toBe(1);
	const ledger = ledgerOf(h, "kit-rp6");
	expect(ledger.shas.landed).toBeNull();
	// The re-parent happened and was recorded; box a failed at it after passing at the reviewed commit.
	expect(ledger.reparents.length).toBe(1);
	const verdicts = ledger.evidence.filter((entry) => entry.box === "a" && entry.replayClass === "driver-replayed").map((entry) => entry.outcome);
	expect(verdicts).toEqual(["pass", "fail"]);
}, fixtureDeadlineS(180) * 1000);

test("a replay checkout that cannot be removed stays in the ledger, and the next replay takes a distinct name", async () => {
	const h = await makeHarness();
	const origin = await withOrigin(h);
	installLandShim(h);
	h.mkBead("kit-rp7");
	// `ovnfs rm` of the first replay checkout fails once, as it does when the checkout is busy.
	const real = join(h.bin, "ovnfs");
	renameSync(real, join(h.bin, "ovnfs.base"));
	const flag = join(h.dir, "rm-failed");
	writeFileSync(
		real,
		`#!/bin/sh
if [ "$1" = "rm" ] && [ "$2" = "w1-kit-rp7-replay-1" ] && [ ! -f "${flag}" ]; then
	touch "${flag}"; echo "ovnfs $*" >> "${join(h.dir, "ovnfs.log")}"; echo "checkout busy" >&2; exit 1
fi
exec "${join(h.bin, "ovnfs.base")}" "$@"
`,
	);
	chmodSync(real, 0o755);
	await origin.moveMain({ "other.txt": "unrelated main change\n" });

	const out = await runPipeline(h, "kit-rp7");
	expect(out.data["state"]).toBe("CLOSED");
	const ledger = ledgerOf(h, "kit-rp7");
	expect(ledger.events.some((line) => line.includes("replay checkout w1-kit-rp7-replay-1 kept for custody release"))).toBe(true);
	const ovnfs = h.calls("ovnfs");
	expect(ovnfs.filter((line) => line.includes("new --name w1-kit-rp7-replay-1 ")).length).toBe(1);
	expect(ovnfs.filter((line) => line.includes("new --name w1-kit-rp7-replay-1-p1 ")).length).toBe(1);
	// The failed removal at the re-parent, and the retry by custody release at the end.
	expect(ovnfs.filter((line) => line.startsWith("ovnfs rm w1-kit-rp7-replay-1") && !line.includes("-p1")).length).toBe(2);
}, fixtureDeadlineS(180) * 1000);

test("a ledger left in LANDING with nothing landed resumes by landing, not by verifying an empty SHA", async () => {
	const h = await makeHarness();
	h.mkBead("kit-rp8");
	expect((await runPipeline(h, "kit-rp8")).data["state"]).toBe("CLOSED");
	// The state a persist inside the re-parent used to leave: LANDING, nothing landed, the verifier not yet run.
	const path = join(h.resultDir, "kit-rp8.json");
	const ledger = ledgerOf(h, "kit-rp8");
	ledger.state = "LANDING";
	ledger.shas.landed = null;
	ledger.roles.verifier.outcome = "PENDING";
	ledger.roles.verifier.attempt = 0;
	ledger.roles.verifier.candidateSha = null;
	writeFileSync(path, JSON.stringify(ledger));

	const out = await runPipeline(h, "kit-rp8", "resume");
	expect(out.data["state"]).not.toBe("BLOCKED:verify-checkout");
	expect(out.data["state"]).toBe("CLOSED");
	const resumed = ledgerOf(h, "kit-rp8");
	expect(resumed.shas.landed).toBe(h.landed);
	expect(resumed.events.some((line) => line.includes("resumed from LANDING"))).toBe(true);
}, fixtureDeadlineS(180) * 1000);

/**
 * A re-parent reads and rewrites the builder checkout that holds the candidate. A resume after custody released that
 * checkout has nothing to re-parent in, and what a lead reads must say so: a missing cwd fails every later git call as
 * an ENOENT, which names no cause and no path to act on.
 */
test("a re-parent whose builder checkout is gone refuses BLOCKED:parent-moved by name, never ENOENT", async () => {
	const h = await makeHarness();
	const origin = await withOrigin(h);
	h.mkBead("kit-rp9");
	expect((await runPipeline(h, "kit-rp9")).data["state"]).toBe("CLOSED");
	// The ledger a resume reads once custody released the builder checkout: the reviewed candidate is recorded, the checkout
	// path it names no longer exists, and origin/main has left the candidate's parent.
	const reviewed = ledgerOf(h, "kit-rp9");
	const gone = join(h.dir, "ovnfs", "w1-kit-rp9-build-1");
	expect(existsSync(gone)).toBe(false);
	const newTip = await origin.moveMain({ "other.txt": "unrelated main change\n" });
	await git(h, h.repo, "fetch", "-q", "origin", "refs/heads/main");
	expect(newTip).not.toBe(reviewed.parent);
	const ledger = { ...reviewed, state: "LANDING", parent: h.parent, shas: { candidate: h.landed, diff: reviewed.shas.diff, landed: null }, checkouts: [{ name: "w1-kit-rp9-build-1", path: gone, role: "builder" as const }] };
	const env = { ...h.env } as Record<string, string>;
	const saved = new Map<string, string | undefined>();
	for (const [key, value] of Object.entries(env)) {
		saved.set(key, process.env[key]);
		process.env[key] = value;
	}
	let refusal: unknown = null;
	try {
		await mod.reparentCandidate(ledger as unknown as Parameters<typeof mod.reparentCandidate>[0], env, fixtureDeadlineS(60), { acceptance: { boxes: [], liveBoxes: [] } as unknown as Parameters<typeof mod.reparentCandidate>[3]["acceptance"] });
	} catch (error) {
		refusal = error;
	} finally {
		for (const [key, value] of saved) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
	// The parent spawns git in the missing directory: an ENOENT with no cause and no path.
	expect(refusal).not.toBeNull();
	expect((refusal as { code?: string }).code ?? String(refusal)).toBe("BLOCKED:parent-moved");
	expect(String((refusal as Error).message)).toMatch(/builder checkout .* is gone/);
	expect(String((refusal as Error).message)).toContain(gone);
	expect(String((refusal as Error).message)).not.toMatch(/ENOENT/);
}, fixtureDeadlineS(180) * 1000);

/** The builder checkout path a bead's run names, gone from disk, and the ledger a driver that stopped mid-release leaves. */
function goneBuilderLedger(h: Harness, bead: string, state: PipelineLedger["state"]): PipelineLedger {
	const ledger = ledgerOf(h, bead);
	const gone = join(h.dir, "ovnfs", "released");
	return { ...ledger, state, shas: { ...ledger.shas, landed: null }, checkouts: [{ name: `w1-${bead.toLowerCase()}-build-1`, path: gone, role: "builder" }] };
}

test("an interrupted release never leaves a pre-release ledger behind, and a stale BUILDING or REVIEWING ledger whose checkout is gone refuses by name, never ENOENT", async () => {
	const h = await makeHarness();
	// Half one: a run that ends terminal through terminal() writes the terminal state before custody removes any checkout.
	// A land refused with unrelated text is the cheapest terminal path that goes through terminal() (a close does not).
	h.mkBead("kit-rp10");
	const blocked = await runPipeline(h, "kit-rp10", "run", {
		KIT_LAND_RC: "1",
		KIT_LAND_TEXT: JSON.stringify({ ok: false, errors: [{ code: "SOMETHING_ELSE", message: "unrelated refusal text" }] }),
	});
	expect(blocked.data["state"]).toBe("BLOCKED:land-1");
	const released = ledgerOf(h, "kit-rp10");
	expect(released.checkouts.filter(checkout => existsSync(checkout.path)),
		released.events.filter(line => line.includes("checkout")).join("\n")).toEqual([]);
	const removedAt = released.events.findIndex((line) => line.startsWith("removed checkout "));
	expect(removedAt).toBeGreaterThan(-1);
	const terminalAt = released.events.findIndex((line) => line.startsWith("BLOCKED:land-1: "));
	expect(terminalAt).toBeGreaterThan(-1);
	expect(terminalAt).toBeLessThan(removedAt);
	// A resume of that finished ledger removes any checkout an interrupted release left behind.
	const stranded = ledgerOf(h, "kit-rp10");
	const strandedPath = join(h.dir, "ovnfs", "w1-kit-rp10-build-1");
	expect(existsSync(strandedPath)).toBe(false);
	stranded.checkouts = [{ name: "w1-kit-rp10-build-1", path: strandedPath, role: "builder" }];
	writeFileSync(join(h.resultDir, "kit-rp10.json"), JSON.stringify(stranded));
	mkdirSync(strandedPath, { recursive: true });
	const resumedTerminal = await runPipeline(h, "kit-rp10", "resume");
	expect(String(resumedTerminal.data["detail"])).toContain("checkout cleanup attempted");

	// Half two: the states an interrupted release would have left, if its ledger write had come first, both name a checkout that is gone.
	h.mkBead("kit-rp10-stale-building");
	h.mkBead("kit-rp10-stale-reviewing");
	for (const [bead, state] of [["kit-rp10-stale-building", "BUILDING"], ["kit-rp10-stale-reviewing", "REVIEWING"]] as const) {
		const stale = goneBuilderLedger(h, "kit-rp10", state);
		expect(existsSync(stale.checkouts[0]?.path as string)).toBe(false);
		expect(stale.shas.candidate).toMatch(SHA);
		writeFileSync(join(h.resultDir, `${bead}.json`), JSON.stringify({ ...stale, bead }));
		const resumed = await runPipeline(h, bead, "resume");
		expect(resumed.data["state"]).toBe("BLOCKED:no-builder-checkout");
		expect(String(resumed.data["detail"])).toMatch(/builder checkout .* is gone/);
		expect(String(resumed.data["detail"])).not.toMatch(/ENOENT/);
	}
}, fixtureDeadlineS(180) * 1000);

test("a candidate whose whole delta is already in the tip ends already-published naming the effective sha, not rework", async () => {
	const h = await makeHarness();
	const origin = await withOrigin(h);
	const log = installLandShim(h);
	h.mkBead("kit-rp8");
	// origin/main receives the identical change while the candidate is in review: the merged tree equals the tip tree.
	const newTip = await origin.moveMain({
		"work.txt": "one\npipeline build\n",
		"src/work.txt": "pipeline build\n",
		"tests/work.test.txt": "pipeline build\n",
		"changelog.d/rp8.md": "pipeline build\n",
	});
	const out = await runPipeline(h, "kit-rp8");
	expect(out.data["state"]).toBe("BLOCKED:already-published");
	const detail = String(out.data["detail"] ?? "");
	expect(detail).toContain("already in origin/main");
	expect(detail).toContain(`omp-kit verify kit-rp8 --export ${newTip}`);
	// The land refused once; the empty re-parent starts no rework builder and no second review.
	expect(landLog(log).length).toBe(1);
	expect(ledgerOf(h, "kit-rp8").attempt).toBe(1);
	expect(reviewerRuns(h)).toBe(1);
	expect(h.calls("br").some((line) => line.includes("update kit-rp8 --status rework"))).toBe(false);
}, fixtureDeadlineS(180) * 1000);

test("the ledger records already-published with the effective sha for a tip-equal tree", async () => {
	const h = await makeHarness();
	const origin = await withOrigin(h);
	installLandShim(h);
	h.mkBead("kit-rp9");
	const newTip = await origin.moveMain({
		"work.txt": "one\npipeline build\n",
		"src/work.txt": "pipeline build\n",
		"tests/work.test.txt": "pipeline build\n",
		"changelog.d/rp9.md": "pipeline build\n",
	});
	const out = await runPipeline(h, "kit-rp9");
	expect(out.data["state"]).toBe("BLOCKED:already-published");
	const ledger = ledgerOf(h, "kit-rp9");
	expect(ledger.parent).toBe(newTip);
	expect(ledger.shas.candidate).toBe(newTip);
	expect(ledger.shas.landed).toBeNull();
	expect(ledger.reparents.length).toBe(1);
	const record = ledger.reparents[0];
	expect(record).toMatchObject({ outcome: "already-published", fromParent: h.parent, toParent: newTip, toCandidate: newTip, diffSha: ledger.shas.diff });
	expect(record?.fromCandidate).toMatch(SHA);
	expect(record?.reason).toContain(`omp-kit verify kit-rp9 --export ${newTip}`);
	// Planted negative: a tip-equal tree recorded as rework is refused.
	expect(record?.outcome).not.toBe("rework");
	expect(ledger.events.some((line) => line.includes("already published (empty delta)") && line.includes(newTip))).toBe(true);
}, fixtureDeadlineS(180) * 1000);

/**
 * Leave a real stamped builder checkout dirty after the role exits, so custody
 * release has unique bytes to preserve before removal.
 */
function installDirtyBuilder(h: Harness): void {
	const real = join(h.bin, "omp");
	renameSync(real, join(h.bin, "omp.base"));
	writeFileSync(real, `#!/bin/sh
case "$*" in
*"--agent-name "*"-builder"*)
	"${join(h.bin, "omp.base")}" "$@" || exit $?
	echo "tracked edit" > "$PWD/work.txt"
	echo "half-finished fix" > "$PWD/partial-witness.txt"
	exit 0;;
esac
exec "${join(h.bin, "omp.base")}" "$@"
`);
	chmodSync(real, 0o755);
}

/**
 * Hermetic identity stub for resume: "refuse" exits nonzero on the dirty
 * checkout's first `ls NAME --json` confirmation, while "match" reports the
 * same instance (matching name, path, id and dev:ino) after which snap/ls/rm
 * confirm the sealed snapshot, reopen the recovery copy, and remove the
 * checkout. It delegates every other verb to the harness shim.
 */
function installIdentityStub(h: Harness): { stub: string; env: Record<string, string> } {
	const stub = join(h.bin, "ovnfs-identity");
	writeFileSync(stub, `#!/usr/bin/env python3
import json, os, shutil, subprocess, sys

ROOT = os.environ["FAKE_OVNFS_ROOT"]
SOURCE = os.environ["FAKE_OVNFS_SOURCE"]
BASE = os.environ["FAKE_OVNFS_BASE"]
STATE = os.environ["FAKE_OVNFS_STATE"]
MODE = os.environ.get("FAKE_OVNFS_MODE", "match")
TOUCHED = "2020-01-01T00:00:00Z"
args = sys.argv[1:]
cmd = args[0] if args else ""

def snaps_dir():
	return os.path.join(STATE, "snaps")

def snap_path(name):
	return os.path.join(snaps_dir(), name + ".json")

def read_snaps():
	rows = []
	d = snaps_dir()
	if os.path.isdir(d):
		for fn in sorted(os.listdir(d)):
			if fn.endswith(".json"):
				try:
					rows.append(json.load(open(os.path.join(d, fn))))
				except Exception:
					pass
	return rows

def write_snap(row):
	os.makedirs(snaps_dir(), exist_ok=True)
	json.dump(row, open(snap_path(row["checkout"]), "w"))

def checkout_row(name):
	path = os.path.join(ROOT, name)
	if not os.path.isdir(path):
		return None
	st = os.stat(path)
	return {
		"name": name, "id": "instance-" + name, "path": path, "source": SOURCE,
		"dirty": True, "created": TOUCHED, "touched": TOUCHED, "session": None,
		"dev": st.st_dev, "ino": st.st_ino,
		"dev:ino": "%d:%d" % (st.st_dev, st.st_ino),
	}

if cmd == "diff":
	p = subprocess.run([BASE] + args, env=os.environ)
	sys.exit(p.returncode)
if cmd == "snap":
	name = args[1]
	row = {"id": "snap-" + name, "checkout": name, "tree": "tree-" + name, "dependent_checkouts": []}
	write_snap(row)
	print(row["id"])
	sys.exit(0)
if cmd == "ls":
	target = None
	for a in args[1:]:
		if a == "--json":
			continue
		if not a.startswith("--"):
			target = a
			break
	snaps = read_snaps()
	checkouts = []
	if target is not None and not target.startswith("/"):
		row = checkout_row(target)
		if row is not None:
			if MODE == "refuse" and "-recover-" not in target and not any(s.get("checkout") == target for s in snaps):
				sys.stderr.write("checkout instance could not be confirmed\\n")
				sys.exit(1)
			checkouts.append(row)
		snaps = [s for s in snaps if s.get("checkout") == target]
	elif os.path.isdir(ROOT):
		for name in sorted(os.listdir(ROOT)):
			row = checkout_row(name)
			if row is not None:
				checkouts.append(row)
	print(json.dumps({"checkouts": checkouts, "snapshots": snaps}))
	sys.exit(0)
if cmd == "new":
	name = None
	frm = None
	i = 1
	while i < len(args):
		if args[i] == "--name" and i + 1 < len(args):
			name = args[i + 1]; i += 2
		elif args[i] == "--from" and i + 1 < len(args):
			frm = args[i + 1]; i += 2
		else:
			i += 1
	if frm is None or name is None:
		p = subprocess.run([BASE] + args, env=os.environ)
		sys.exit(p.returncode)
	row = next((s for s in read_snaps() if s.get("id") == frm), None)
	if row is None:
		sys.stderr.write("not_found: " + frm + "\\n")
		sys.exit(1)
	src = os.path.join(ROOT, row["checkout"])
	dest = os.path.join(ROOT, name)
	if os.path.exists(dest):
		shutil.rmtree(dest)
	if os.path.isdir(src):
		shutil.copytree(src, dest, symlinks=True)
	else:
		os.makedirs(dest, exist_ok=True)
	deps = row.setdefault("dependent_checkouts", [])
	if name not in deps:
		deps.append(name)
	write_snap(row)
	print(dest)
	sys.exit(0)
if cmd == "rm":
	name = args[1]
	if "--if-id" in args and args[args.index("--if-id") + 1] != "instance-" + name:
		sys.exit(4)
	if "--if-touched" in args and args[args.index("--if-touched") + 1] != TOUCHED:
		sys.exit(4)
	shutil.rmtree(os.path.join(ROOT, name), ignore_errors=True)
	if "--sticky-snapshots" not in args:
		try:
			os.remove(snap_path(name))
		except FileNotFoundError:
			pass
	sys.exit(0)
p = subprocess.run([BASE] + args, env=os.environ)
sys.exit(p.returncode)
`);
	chmodSync(stub, 0o755);
	const env = {
		PIPELINE_OVNFS: stub,
		FAKE_OVNFS_ROOT: join(h.dir, "ovnfs"),
		FAKE_OVNFS_SOURCE: h.repo,
		FAKE_OVNFS_BASE: join(h.bin, "ovnfs"),
		FAKE_OVNFS_STATE: join(h.dir, "ovnfs-identity-state"),
	};
	return { stub, env };
}

test("an interrupted release resume with an unconfirmed ovnfs instance keeps the dirty checkout, and a confirmed instance removes it", async () => {
	const h = await makeHarness();
	installDirtyBuilder(h);
	h.mkBead("kit-rp11");
	// The blocked builder leaves two dirty paths; the harness shim has no snap, so
	// the terminal release keeps the stamped checkout for an interrupted-release resume.
	const blocked = await runPipeline(h, "kit-rp11", "run", { OMP_BUILDER_VERDICT: "BLOCKED" });
	const state = String(blocked.data["state"]);
	expect(state).toMatch(/^BLOCKED:/);
	const name = mod.checkoutName("kit-rp11", "build", 1);
	const checkoutPath = join(h.dir, "ovnfs", name);
	expect(existsSync(join(checkoutPath, "partial-witness.txt"))).toBe(true);
	const { env } = installIdentityStub(h);

	// Half one: `ls NAME --json` exits nonzero, so the instance confirmation fails
	// and the dirty checkout must survive with the exact ledger line.
	const kept = await runPipeline(h, "kit-rp11", "resume", { ...env, FAKE_OVNFS_MODE: "refuse" });
	expect(kept.data["state"]).toBe(state);
	expect(String(kept.data["detail"])).toContain("checkout cleanup attempted");
	const keptLedger = ledgerOf(h, "kit-rp11");
	expect(keptLedger.events.some((line) => line.includes(`checkout ${name} kept: dirty checkout instance was not confirmed`))).toBe(true);
	expect(existsSync(checkoutPath)).toBe(true);
	expect(readFileSync(join(checkoutPath, "partial-witness.txt"), "utf8").trim()).toBe("half-finished fix");

	// Half two: the same fixture and stub now report the matching instance (including
	// matching dev:ino), so the sealed snapshot is confirmed and the checkout is removed.
	const removed = await runPipeline(h, "kit-rp11", "resume", { ...env, FAKE_OVNFS_MODE: "match" });
	expect(removed.data["state"]).toBe(state);
	expect(String(removed.data["detail"])).toContain("checkout cleanup attempted");
	const removedLedger = ledgerOf(h, "kit-rp11");
	expect(removedLedger.events.some((line) => line.includes(`removed checkout ${name}`))).toBe(true);
	expect(existsSync(checkoutPath)).toBe(false);
	expect(removedLedger.snapshots.some((snapshot) => snapshot.checkout === name)).toBe(true);
}, fixtureDeadlineS(180) * 1000);
