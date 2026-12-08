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
import { expect, test } from "bun:test";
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

const HOLD_S = "12";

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
 * enters while the first is still inside land. The hold keeps that window open long enough for a peer that was
 * started after `land-entered` to arrive.
 */
function installLand(h: Harness, extraRepos: string[] = []): string {
	const real = join(h.bin, "omp-kit");
	const pushRepos = [h.repo, ...extraRepos].map((r) => `"${r}"`).join(" ");
	renameSync(real, join(h.bin, "omp-kit.base"));
	const log = join(h.dir, "land.log");
	const marker = join(h.dir, "land-in-flight");
	const entered = join(h.dir, "land-entered");
	const overlap = join(h.dir, "land-overlap");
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
date > "${entered}"
pushed=""
for r in ${pushRepos}; do
	if git -C "$r" push -q origin "$sha:refs/heads/main" 2>/dev/null; then pushed=1; break; fi
done
if [ -z "$pushed" ]; then
	rmdir "${marker}"
	echo "RESERVED_BY: src/ll.txt held by OtherSeat"
	exit 1
fi
sleep "\${LAND_LEASE_HOLD_S:-${HOLD_S}}"
rmdir "${marker}"
printf '{"data":{"pushed_sha":"%s"}}' "$sha"
`,
	);
	chmodSync(real, 0o755);
	return log;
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
	return { ...h.env, ...ambient, PIPELINE_TIMEOUT_S: "120", LAND_LEASE_HOLD_S: HOLD_S, ...extra };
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

async function waitForFile(path: string, ms: number): Promise<boolean> {
	const deadline = Date.now() + ms;
	while (Date.now() < deadline) {
		if (existsSync(path)) return true;
		const pause = Promise.withResolvers<void>();
		setTimeout(pause.resolve, 50);
		await pause.promise;
	}
	return false;
}

test("two runs reach land together: the lease makes the second wait, qualify against the first tip, and land on its first try", async () => {
	const h = await makeHarness();
	await withOrigin(h);
	const log = installLand(h);
	h.mkBead("kit-ll1", { paths: "src/ll1.txt tests/ll1.test.txt" });
	h.mkBead("kit-ll2", { paths: "src/ll2.txt tests/ll2.test.txt" });

	const first = runOne(h, "kit-ll1");
	const entered = await waitForFile(join(h.dir, "land-entered"), 60_000);
	expect(entered).toBe(true);
	const second = runOne(h, "kit-ll2");
	const [a, b] = await Promise.all([first, second]);

	expect({ first: a.state, second: b.state, overlap: existsSync(join(h.dir, "land-overlap")), firstDetail: a.detail, secondDetail: b.detail }).toEqual({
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
	expect(typeof openerLedger.landTiming?.qualifyMs).toBe("number");
	expect(typeof waiterLedger.landTiming?.qualifyMs).toBe("number");
	expect(waiterLedger.shas.landed).toBe(waiter?.sha);
}, fixtureDeadlineS(240) * 1000);

test("the lease is repo-wide across worktrees: a land from a linked worktree waits on the same lease", async () => {
	const h = await makeHarness();
	await withOrigin(h);
	const wt = join(h.dir, "wt");
	await git(h, h.repo, "worktree", "add", "--detach", wt);
	const log = installLand(h, [wt]);
	h.mkBead("kit-llw1", { paths: "src/llw1.txt tests/llw1.test.txt" });
	h.mkBead("kit-llw2", { paths: "src/llw2.txt tests/llw2.test.txt" });

	const first = runOne(h, "kit-llw1", {}, h.repo);
	const entered = await waitForFile(join(h.dir, "land-entered"), 60_000);
	expect(entered).toBe(true);
	const second = runOne(h, "kit-llw2", {}, wt);
	const [a, b] = await Promise.all([first, second]);

	expect({ first: a.state, second: b.state, overlap: existsSync(join(h.dir, "land-overlap")) }).toEqual({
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

	const out = await runOne(h, "kit-ll3", { KIT_LAND_RC: "1", KIT_LAND_TEXT: '{"code":"LAND_EXACT_PARENT_CHANGED"}', LAND_LEASE_HOLD_S: "0" });
	expect(out.state).toBe("DEFERRED:land-parent");
	const ledger = ledgerOf(h, "kit-ll3");
	expect(ledger.state).toBe("DEFERRED:land-parent");
	expect(ledger.deferredFrom).toBe("LANDING");
	expect(ledger.reparents.length).toBe(0);
	expect(typeof ledger.landTiming?.waitMs).toBe("number");
	expect(typeof ledger.landTiming?.qualifyMs).toBe("number");
}, fixtureDeadlineS(180) * 1000);
