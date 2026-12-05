/**
 * REPLAYOBJ1: the builder's candidate commit exists only in the builder's ovnfs checkout. The replay checkout is made
 * with `ovnfs new --rev <candidate>` in the canonical repo and land resolves it there too, so the driver must fetch it
 * home first. The harness's ovnfs stub refuses a revision the cwd repo cannot resolve, as real ovnfs does.
 * The module is runtime-selected (PIPELINE_MODULE, see tests/pipeline/harness.ts): a planted box points it at the
 * parent commit's bead-pipeline.ts, which never fetches and must end BLOCKED:replay-checkout.
 */
import { expect, test } from "bun:test";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { run } from "../../src/kitlib/run.ts";
import { makeHarness } from "../pipeline/harness.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

const FLAGS = (h: { repo: string; parent: string; resultDir: string }, bead: string): Record<string, string> => ({
	"--bead": bead,
	"--repo": h.repo,
	"--parent": h.parent,
	"--result-dir": h.resultDir,
	"--board-channel": "testchan",
});

function ledgerOf(h: { resultDir: string }, bead: string): PipelineLedger {
	return JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineLedger;
}

async function hasCommit(repo: string, sha: string): Promise<boolean> {
	const done = await run(["git", "-C", repo, "cat-file", "-e", `${sha}^{commit}`], { deadline_s: fixtureDeadlineS(30) });
	return done.rc === 0;
}

test("a candidate that exists only in the builder checkout is fetched home, replays green and lands", async () => {
	const h = await makeHarness();
	h.mkBead("kit-fetch1");
	const out = await h.run("run", FLAGS(h, "kit-fetch1"));
	expect(out.data["state"]).toBe("CLOSED");
	expect(out.code).toBe(0);

	const ledger = ledgerOf(h, "kit-fetch1");
	const candidate = ledger.shas.candidate ?? "";
	expect(candidate).toMatch(/^[0-9a-f]{40}$/);
	// The builder committed in its own checkout; the canonical repo holds it only because the driver fetched it.
	expect(await hasCommit(h.repo, candidate)).toBe(true);
	expect(ledger.events.some((line) => line.startsWith("driver replay green at "))).toBe(true);
	const replayCheckouts = ledger.checkouts.filter((entry) => entry.role === "replay");
	expect(replayCheckouts.length).toBe(1);
	expect(h.calls("ovnfs").some((line) => line.includes(`new --name ${replayCheckouts[0]?.name ?? "?"} --rev ${candidate}`))).toBe(true);
	expect(h.calls("kit").filter((line) => /(^| )land /.test(line)).length).toBe(1);
}, fixtureDeadlineS(120) * 1000);

test("a failed fetch of the candidate ends BLOCKED:candidate-fetch before any replay checkout or land", async () => {
	const h = await makeHarness();
	h.mkBead("kit-fetch2");
	// Only the driver's own `git fetch` fails; every other git call goes to the real git.
	const found = await run(["sh", "-c", "command -v git"], { deadline_s: fixtureDeadlineS(30) });
	const gitPath = new TextDecoder().decode(found.stdout).trim();
	const shim = join(h.bin, "git-fetch-refuses");
	writeFileSync(shim, `#!/bin/sh\nfor a in "$@"; do if [ "$a" = fetch ]; then echo "fatal: simulated fetch failure" >&2; exit 128; fi; done\nexec "${gitPath}" "$@"\n`);
	chmodSync(shim, 0o755);
	const out = await h.run("run", FLAGS(h, "kit-fetch2"), { PIPELINE_GIT: shim });
	expect(out.data["state"]).toBe("BLOCKED:candidate-fetch");
	expect(out.code).toBe(0);
	expect(String(out.data["detail"])).toContain("simulated fetch failure");
	expect(h.calls("ovnfs").some((line) => line.includes("--name") && line.includes("-replay-"))).toBe(false);
	expect(h.calls("kit").filter((line) => /(^| )land /.test(line)).length).toBe(0);
}, fixtureDeadlineS(120) * 1000);
