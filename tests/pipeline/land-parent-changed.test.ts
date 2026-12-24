/**
 * `omp-kit land --exact-parent` refuses LAND_EXACT_PARENT_CHANGED when origin/main moved during its own gate (nothing is
 * pushed). That is a parent move like LAND_EXACT_PARENT_NOT_TIP: the reviewed candidate is re-parented byte-identical and
 * the land retried, not ended BLOCKED:land-reservation. A refusal that names a real path reservation stays that.
 *
 * The module under test is loaded through PIPELINE_MODULE so the planted box can point this same test at the parent
 * commit's src/bead-pipeline.ts.
 */
import { expect, test } from "bun:test";
import { run as kitRun } from "../../src/kitlib/run.ts";
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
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

/** Give the fixture repo a real `origin` at the parent. */
async function withOrigin(h: Harness): Promise<string> {
	const bare = join(h.dir, "origin.git");
	mkdirSync(bare, { recursive: true });
	await git(h, bare, "init", "--bare", "-q", "-b", "main");
	await git(h, h.repo, "remote", "add", "origin", bare);
	await git(h, h.repo, "push", "-q", "origin", `${h.parent}:refs/heads/main`);
	await git(h, h.repo, "fetch", "-q", "origin");
	return bare;
}

/**
 * A land that behaves like the real one for an exact parent, except that its first call is the one main moves under:
 * a disjoint file lands on origin/main behind the pipeline's back and the call refuses with `firstRefusal`, pushing nothing.
 */
function installLand(h: Harness, bare: string, firstRefusal: string): string {
	const real = join(h.bin, "omp-kit");
	renameSync(real, join(h.bin, "omp-kit.base"));
	const log = join(h.dir, "land.log");
	const clone = join(h.dir, "moving-clone");
	const count = join(h.dir, "land.count");
	writeFileSync(
		real,
		`#!/bin/sh
if [ "$1" != "land" ]; then exec "${join(h.bin, "omp-kit.base")}" "$@"; fi
sha="$3"
n=$(cat "${count}" 2>/dev/null || echo 0); n=$((n+1)); echo "$n" > "${count}"
par=""
for p in "${join(h.dir, "ovnfs")}"/*; do par=$(git -C "$p" rev-parse --verify -q "$sha^" 2>/dev/null) && break; done
echo "$sha parent=$par" >> "${log}"
if [ "$n" = 1 ]; then
	git clone -q "${bare}" "${clone}" || exit 9
	echo moved > "${clone}/moved.txt"
	git -C "${clone}" add -A && git -C "${clone}" -c user.name=t -c user.email=t@t commit -q -m "main moved" && git -C "${clone}" push -q origin HEAD:refs/heads/main || exit 9
	printf '%s' '${firstRefusal}'
	exit 1
fi
git -C "${h.repo}" fetch -q origin refs/heads/main || exit 9
tip=$(git -C "${h.repo}" rev-parse refs/remotes/origin/main)
if [ "$par" != "$tip" ]; then echo '{"code":"LAND_EXACT_PARENT_NOT_TIP"}'; exit 1; fi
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

async function runPipeline(h: Harness, bead: string, extraEnv: Record<string, string> = {}): Promise<{ code: number; data: Record<string, unknown> }> {
	const saved = new Map<string, string | undefined>();
	// An ambient PIPELINE_OMP / PIPELINE_KIT (a pipeline-spawned shell has them) would bypass the PATH shims; blank means "use the default name".
	const ambient = Object.fromEntries(["PIPELINE_OMP", "PIPELINE_KIT", "PIPELINE_BR", "PIPELINE_VB", "PIPELINE_OVNFS", "PIPELINE_GIT", "OMP_KIT_BOARD_CLI"].map((key) => [key, ""]));
	for (const [key, value] of Object.entries({ ...h.env, ...ambient, ...extraEnv })) {
		saved.set(key, process.env[key]);
		process.env[key] = value;
	}
	try {
		const flags: Record<string, string | true> = { "--bead": bead, "--result-dir": h.resultDir, "--board-channel": "testchan", "--repo": h.repo, "--parent": h.parent };
		const out = await mod.pipelineCommand(h.request("run", flags));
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

function reviewerRuns(h: Harness): number {
	return h.calls("omp").filter((line) => line.includes("--agent-name") && line.includes("-reviewer-")).length;
}

const REFUSALS: { name: string; bead: string; text: string }[] = [
	{ name: "plain", bead: "kit-pc1", text: '{"code":"LAND_EXACT_PARENT_CHANGED"}' },
	// A refusal text that also mentions a reservation must not win over the parent-move class.
	{ name: "text also naming a reservation", bead: "kit-pc2", text: '{"code":"LAND_EXACT_PARENT_CHANGED","message":"origin/main moved; RESERVED_BY OtherSeat held src/work.txt during the gate"}' },
	// LANDREBASE1: land re-parents an identical diff itself, so these two are the only parent-move notes left.
	// CONFLICT is the reservation class' word too, which is why this row also proves the order of the branches.
	{ name: "land's own re-parent refused on a conflict at the tip", bead: "kit-pc3", text: '{"code":"LAND_EXACT_PARENT_REBASE_CONFLICT","message":"The commit 1111111 does not rebase onto fresh origin/main 2222222: it conflicts with src/work.txt"}' },
	{ name: "land's own re-parent refused because the patch moved", bead: "kit-pc4", text: '{"code":"LAND_EXACT_PARENT_REBASE_CHANGED","message":"Rebasing 1111111 onto fresh origin/main 2222222 changes the reviewed patch"}' },
	{ name: "queue re-parent refused on a conflict at the tip", bead: "kit-pc5", text: '{"code":"LAND_QUEUE_REBASE_CONFLICT","message":"The commit 1111111 does not rebase onto fresh origin/main 2222222: it conflicts with src/work.txt"}' },
];

for (const refusal of REFUSALS) {
	test(`land refusing LAND_EXACT_PARENT_CHANGED once (${refusal.name}): the reviewed candidate is re-parented byte-identical, landed on the second try and closed`, async () => {
		const h = await makeHarness();
		const bare = await withOrigin(h);
		const log = installLand(h, bare, refusal.text);
		h.mkBead(refusal.bead);

		const out = await runPipeline(h, refusal.bead);
		expect(out.data["state"]).toBe("CLOSED");

		const lands = landLog(log);
		expect(lands.length).toBe(2);
		expect(lands[0]?.parent).toBe(h.parent);
		expect(lands[1]?.parent).not.toBe(h.parent);
		expect(lands[1]?.sha).not.toBe(lands[0]?.sha);

		const ledger = ledgerOf(h, refusal.bead);
		expect(ledger.shas.landed).toBe(lands[1]?.sha as string);
		expect(ledger.parent).toBe(lands[1]?.parent as string);
		// The approval binds the diff, which did not change: no second review, no rework.
		expect(ledger.attempt).toBe(1);
		expect(reviewerRuns(h)).toBe(1);
		expect(ledger.reparents.length).toBe(1);
		expect(ledger.reparents[0]).toMatchObject({ outcome: "reparented", fromParent: h.parent, toParent: lands[1]?.parent, fromCandidate: lands[0]?.sha, toCandidate: lands[1]?.sha, diffSha: ledger.shas.diff });
	}, fixtureDeadlineS(180) * 1000);
}

test("a refusal naming a real path reservation conflict still ends BLOCKED:land-reservation and re-parents nothing", async () => {
	const h = await makeHarness();
	const bare = await withOrigin(h);
	const log = installLand(h, bare, "RESERVED_BY: src/work.txt held by OtherSeat");
	h.mkBead("kit-pc3");

	// PIPELINE_DEFER_MAX_TICKS=0: the wait is not deferred, it ends as the terminal state at once.
	const out = await runPipeline(h, "kit-pc3", { PIPELINE_DEFER_MAX_TICKS: "0" });
	expect(out.data["state"]).toBe("BLOCKED:land-reservation");
	expect(landLog(log).length).toBe(1);
	expect(ledgerOf(h, "kit-pc3").reparents.length).toBe(0);
}, fixtureDeadlineS(180) * 1000);
