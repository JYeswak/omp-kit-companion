/**
 * LANDRACE1 (ompkit-odae1): two runs that reach land together must not both qualify. The land station holds a
 * repo-wide single-writer lease for the qualify-to-push window, so the second waits, then qualifies against the
 * first's landed tip and lands on its first try. Repo-wide includes linked worktrees: they share the main
 * worktree's git common dir, so a land from a worktree waits on the same lease. A LAND_EXACT_PARENT_CHANGED
 * refusal whose fetched tip is already the candidate parent is DEFERRED:land-parent, not a reservation.
 *
 * The module under test is loaded through PIPELINE_MODULE so the planted box can point this same test at the parent
 * commit's src/bead-pipeline.ts, which lets both qualify at once (and takes a per-worktree lease).
 */
import { expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { pollUntil } from "../../src/kitlib/poll.ts";
import { run as kitRun } from "../../src/kitlib/run.ts";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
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

/** A real origin at the parent, so a land can fast-forward main and the waiter can fetch that tip. */
async function withOrigin(h: Harness): Promise<void> {
	const bare = join(h.dir, "origin.git");
	mkdirSync(bare, { recursive: true });
	await git(h, bare, "init", "--bare", "-q", "-b", "main");
	await git(h, h.repo, "remote", "add", "origin", bare);
	await git(h, h.repo, "push", "-q", "origin", `${h.parent}:refs/heads/main`);
	await git(h, h.repo, "fetch", "-q", "origin");
}

/**
 * A land that publishes the exact candidate when it is the only qualifier, and refuses a second qualifier that
 * enters while the first is still inside land. Keep it there until the test confirms real lease contention.
 */
function installLand(h: Harness, extraRepos: string[] = []): { log: string; entered: string; overlap: string; release: string } {
	const real = join(h.bin, "omp-kit");
	const pushRepos = [h.repo, ...extraRepos].map((r) => `"${r}"`).join(" ");
	renameSync(real, join(h.bin, "omp-kit.base"));
	const log = join(h.dir, "land.log");
	const marker = join(h.dir, "land-in-flight");
	const entered = join(h.dir, "land-entered");
	const overlap = join(h.dir, "land-overlap");
	const release = join(h.dir, "land-release");
	writeFileSync(
		real,
		`#!/bin/sh
if [ "$1" != "land" ]; then exec "${join(h.bin, "omp-kit.base")}" "$@"; fi
sha="$3"
par=$(git -C "${h.repo}" rev-parse --verify -q "$sha^" 2>/dev/null || true)
if [ -z "$par" ]; then
	for p in "${join(h.dir, "ovnfs")}"/*; do par=$(git -C "$p" rev-parse --verify -q "$sha^" 2>/dev/null) && break; done
fi
if ! mkdir "${marker}" 2>/dev/null; then
	echo overlap > "${overlap}"
	echo "RESERVED_BY: src/ll.txt held by OtherSeat"
	exit 1
fi
echo "$sha parent=$par" >> "${log}"
pushed=""
for r in ${pushRepos}; do
	if git -C "$r" push -q origin "$sha:refs/heads/main" 2>/dev/null; then pushed=1; break; fi
done
if [ -z "$pushed" ]; then
	rmdir "${marker}"
	echo "RESERVED_BY: src/ll.txt held by OtherSeat"
	exit 1
fi
: > "${entered}"
while [ ! -e "${release}" ]; do sleep 0.05; done
rmdir "${marker}"
printf '{"ok":true,"tool_version":"0.2.999","meta":{"verification":"PERFORMED"},"data":{"overall":"PUSHED","candidate_sha":"%s","pushed_sha":"%s","base":"%s"}}' "$sha" "$sha" "$par"
`,
	);
	chmodSync(real, 0o755);
	return { log, entered, overlap, release };
}

function landLog(path: string): { sha: string; parent: string }[] {
	return readFileSync(path, "utf8")
		.split("\n")
		.filter((line) => line.trim() !== "")
		.map((line) => {
			const match = /^(\S+) parent=(\S*)$/.exec(line);
			if (match === null) throw new Error(`unparseable land log line: ${line}`);
			return { sha: match[1] as string, parent: match[2] as string };
		});
}

function runEnv(h: Harness, extra: Record<string, string> = {}): Record<string, string> {
	const ambient = Object.fromEntries(["PIPELINE_OMP", "PIPELINE_KIT", "PIPELINE_BR", "PIPELINE_VB", "PIPELINE_OVNFS", "PIPELINE_GIT", "OMP_KIT_BOARD_CLI"].map((key) => [key, ""]));
	return { ...h.env, ...ambient, PIPELINE_TIMEOUT_S: "120", ...extra };
}

async function runOne(h: Harness, bead: string, extra: Record<string, string> = {}, repo?: string): Promise<{ state: string; detail: string }> {
	const result = await mod.runBeadPipeline({
		bead,
		repo: repo ?? h.repo,
		parent: h.parent,
		resultDir: h.resultDir,
		boardChannel: "testchan",
		timeoutS: 120,
		env: runEnv(h, extra),
	});
	return { state: result.state, detail: result.detail };
}

function ledgerOf(h: Harness, bead: string): PipelineLedger {
	return JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineLedger;
}

type PipelineOutcome = Pick<PipelineExports.PipelineResult, "state" | "detail">;

async function waitForLand(condition: () => boolean, run: Promise<PipelineOutcome>, description: string): Promise<void> {
	let exit: string | undefined;
	void run.then(
		({ state, detail }) => { exit = `${state}: ${detail}`; },
		(error) => { exit = String(error); },
	);
	const result = await pollUntil(() => condition() ? "ready" : exit === undefined ? "waiting" : "exited", {
		deadline_s: fixtureDeadlineS(60),
		interval_s: 0.05,
		classify: (state) => state === "ready" ? "success" : state === "exited" ? "terminal" : "retry",
	});
	if (result.outcome !== "success") throw new Error(`waiting for ${description}: ${exit ?? result.outcome}`);
}

test("two runs reach land together: the lease makes the second wait, qualify against the first tip, and land on its first try", async () => {
	const h = await makeHarness();
	await withOrigin(h);
	const { log, entered, overlap, release } = installLand(h);
	h.mkBead("kit-ll1", { paths: "src/ll1.txt tests/ll1.test.txt" });
	h.mkBead("kit-ll2", { paths: "src/ll2.txt tests/ll2.test.txt" });

	const first = runOne(h, "kit-ll1");
	let second: Promise<PipelineOutcome> | undefined;
	try {
		await waitForLand(() => existsSync(entered), first, "the first land to publish");
		expect(existsSync(entered)).toBe(true);
		// The repo may resolve through a symlinked temp path, so match the lease by its location under .git.
		const lease = join(".git", "omp-kit", "land-lease.json");
		// Pass through real reads. While the first land is held, a read of this lease proves
		// the second couldn't create it. A missing lease implementation hits the overlap marker instead.
		const reads = spyOn(fs, "readFileSync");
		try {
			second = runOne(h, "kit-ll2");
			await waitForLand(() => existsSync(overlap) || reads.mock.calls.some(([path]) => String(path).endsWith(lease)), second, "the second land to contend");
		} finally {
			reads.mockRestore();
		}
	} finally {
		writeFileSync(release, "");
		await Promise.allSettled(second === undefined ? [first] : [first, second]);
	}
	const [a, b] = await Promise.all([first, second]);

	expect({ first: a.state, second: b.state, overlap: existsSync(overlap), firstDetail: a.detail, secondDetail: b.detail }).toEqual({
		first: "CLOSED",
		second: "CLOSED",
		overlap: false,
		firstDetail: a.detail,
		secondDetail: b.detail,
	});
	const lands = landLog(log);
	expect(lands.length).toBe(2);
	const opener = lands.find((line) => line.parent === h.parent);
	const waiter = lands.find((line) => line.parent !== h.parent);
	expect(opener).toBeDefined();
	expect(waiter?.parent).toBe(opener?.sha);
	expect(lands.filter((line) => line.sha === waiter?.sha).length).toBe(1);

	const openerLedger = ledgerOf(h, opener?.sha === ledgerOf(h, "kit-ll1").shas.landed ? "kit-ll1" : "kit-ll2");
	const waiterBead = openerLedger.bead === "kit-ll1" ? "kit-ll2" : "kit-ll1";
	const waiterLedger = ledgerOf(h, waiterBead);
	expect(waiterLedger.landTiming?.waitMs).toBeGreaterThan(0);
	expect(waiterLedger.events.some((line) => line.startsWith("land lease acquired after ") && line.endsWith("(waited)"))).toBe(true);
	expect(typeof openerLedger.landTiming?.qualifyMs).toBe("number");
	expect(typeof waiterLedger.landTiming?.qualifyMs).toBe("number");
	expect(waiterLedger.shas.landed).toBe(waiter?.sha);
	expect(openerLedger.landReviewReady).toMatchObject({ candidate: opener?.sha, base: h.parent, diffSha256: openerLedger.shas.diff });
	expect(openerLedger.landObservation).toMatchObject({
		class: "ordinary-exact", candidate: opener?.sha, base: h.parent,
		reviewedAt: openerLedger.landReviewReady?.at, diffSha256: openerLedger.shas.diff,
	});
	const observation = openerLedger.landObservation!;
	expect(observation.reviewToHostedMs).toBe(Date.parse(observation.observedAt) - Date.parse(observation.reviewedAt!));
	expect(observation.reviewToHostedMs).toBeGreaterThanOrEqual(0);
	expect(waiterLedger.landObservation).toMatchObject({
		class: "different-tip", candidate: waiter?.sha, base: waiter?.parent, reviewToHostedMs: null,
	});
	expect(await git(h, h.repo, "ls-remote", "--refs", "origin", "refs/heads/main")).toBe(`${waiter?.sha}\trefs/heads/main`);
}, fixtureDeadlineS(240) * 1000);

test("the lease is repo-wide across worktrees: a land from a linked worktree waits on the same lease", async () => {
	const h = await makeHarness();
	await withOrigin(h);
	const wt = join(h.dir, "wt");
	await git(h, h.repo, "worktree", "add", "--detach", wt);
	h.registerTracker(wt, ["kit-llw1", "kit-llw2"]);
	const { log, entered, overlap, release } = installLand(h, [wt]);
	h.mkBead("kit-llw1", { paths: "src/llw1.txt tests/llw1.test.txt" });
	h.mkBead("kit-llw2", { paths: "src/llw2.txt tests/llw2.test.txt" });

	const first = runOne(h, "kit-llw1", {}, h.repo);
	let second: Promise<PipelineOutcome> | undefined;
	try {
		await waitForLand(() => existsSync(entered), first, "the first land to publish");
		// The linked worktree shares the main worktree's git common dir, so its land reads the same lease file; the
		// common dir may come back through a symlinked temp path, so match the lease by its location under .git.
		const lease = join(".git", "omp-kit", "land-lease.json");
		const reads = spyOn(fs, "readFileSync");
		try {
			second = runOne(h, "kit-llw2", {}, wt);
			await waitForLand(() => existsSync(overlap) || reads.mock.calls.some(([path]) => String(path).endsWith(lease)), second, "the worktree land to contend");
		} finally {
			reads.mockRestore();
		}
	} finally {
		writeFileSync(release, "");
		await Promise.allSettled(second === undefined ? [first] : [first, second]);
	}
	const [a, b] = await Promise.all([first, second]);

	expect({ first: a.state, second: b.state, overlap: existsSync(overlap) }).toEqual({
		first: "CLOSED",
		second: "CLOSED",
		overlap: false,
	});
	const lands = landLog(log);
	expect(lands.length).toBe(2);
	const opener = lands.find((line) => line.parent === h.parent);
	const waiter = lands.find((line) => line.parent !== h.parent);
	expect(opener).toBeDefined();
	expect(waiter?.parent).toBe(opener?.sha);
	expect(lands.filter((line) => line.sha === waiter?.sha).length).toBe(1);

	const openerLedger = ledgerOf(h, opener?.sha === ledgerOf(h, "kit-llw1").shas.landed ? "kit-llw1" : "kit-llw2");
	const waiterBead = openerLedger.bead === "kit-llw1" ? "kit-llw2" : "kit-llw1";
	const waiterLedger = ledgerOf(h, waiterBead);
	expect(waiterLedger.landTiming?.waitMs).toBeGreaterThan(0);
	expect(typeof openerLedger.landTiming?.qualifyMs).toBe("number");
	expect(typeof waiterLedger.landTiming?.qualifyMs).toBe("number");
	expect(waiterLedger.shas.landed).toBe(waiter?.sha);
	await git(h, h.repo, "worktree", "remove", "--force", wt);
}, fixtureDeadlineS(240) * 1000);

test("a LAND_EXACT_PARENT_CHANGED refusal whose tip is already the candidate parent records DEFERRED:land-parent", async () => {
	const h = await makeHarness();
	await withOrigin(h);
	h.mkBead("kit-ll3", { paths: "src/ll3.txt tests/ll3.test.txt" });

	const out = await runOne(h, "kit-ll3", { KIT_LAND_RC: "1", KIT_LAND_TEXT: '{"code":"LAND_EXACT_PARENT_CHANGED"}' });
	expect(out.state).toBe("DEFERRED:land-parent");
	const ledger = ledgerOf(h, "kit-ll3");
	expect(ledger.state).toBe("DEFERRED:land-parent");
	expect(ledger.deferredFrom).toBe("LANDING");
	expect(ledger.reparents.length).toBe(0);
	expect(typeof ledger.landTiming?.waitMs).toBe("number");
	expect(typeof ledger.landTiming?.qualifyMs).toBe("number");
	expect(ledger.landReviewReady).toMatchObject({ candidate: ledger.shas.candidate, base: h.parent });
	expect(ledger.landHadRefusal).toBe(true);
	expect(ledger.landObservation).toBeUndefined();
}, fixtureDeadlineS(180) * 1000);
