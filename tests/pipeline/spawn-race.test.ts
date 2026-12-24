/**
 * A role spawned in a just-created ovnfs checkout must not die because the
 * NFS mount shows the path late: the driver waits (bounded) until
 * `<checkout>/.git` is visible, and a spawn that still fails ENOENT ends
 * BLOCKED:spawn-failed with the claim and holds released, never an
 * unhandled exception.
 *
 * The module under test is loaded through PIPELINE_MODULE so the planted box
 * can point this same test at the parent commit's src/bead-pipeline.ts.
 */
import { expect, test } from "bun:test";
import { chmodSync, existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import type * as PipelineExports from "../../src/bead-pipeline.ts";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { makeHarness } from "./harness.ts";
import type { Harness } from "./harness.ts";

type PipelineModule = typeof PipelineExports;
// Dynamic: the specifier is runtime-selected so a planted run can load the parent commit's module.
const mod = (await import(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts")) as PipelineModule;

/** The first `ovnfs new` (the builder checkout) returns its path but the path is hidden under `<path>.hidden`, like an NFS mount that has not shown it yet. */
function installLaggingOvnfs(h: Harness): string {
	const ovnfs = join(h.bin, "ovnfs");
	renameSync(ovnfs, join(h.bin, "ovnfs.base"));
	const root = join(h.dir, "ovnfs");
	writeFileSync(ovnfs, `#!/bin/sh
if [ "$1" = "ls" ] && [ -d "${root}/$2.hidden" ]; then
	# The daemon knows its checkout instance before the mounted path is visible.
	printf '{"checkouts":[{"name":"%s","id":"instance-%s","path":"%s","source":"%s","touched":"2020-01-01T00:00:00Z"}]}\\n' "$2" "$2" "${root}/$2" "$PWD"
	exit 0
fi
out=$("${h.bin}/ovnfs.base" "$@"); rc=$?
if [ "$1" = "new" ] && [ "$rc" = "0" ] && [ ! -e "${h.dir}/lagged" ]; then
	: > "${h.dir}/lagged"
	mv "$out" "$out.hidden"
fi
printf '%s\\n' "$out"
exit $rc
`);
	chmodSync(ovnfs, 0o755);
	return root;
}

async function runPipeline(h: Harness, bead: string, extraEnv: Record<string, string>): Promise<{ state: string; detail: string }> {
	const merged: Record<string, string> = { ...h.env, ...extraEnv };
	const saved = new Map<string, string | undefined>();
	for (const [key, value] of Object.entries(merged)) {
		saved.set(key, process.env[key]);
		process.env[key] = value;
	}
	try {
		const out = await mod.pipelineCommand(h.request("run", {
			"--bead": bead, "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, "--board-channel": "testchan",
		}));
		const data = out.data as Record<string, unknown>;
		return { state: String(data["state"]), detail: String(data["detail"]) };
	} catch (error) {
		// An exception escaping the driver is the defect under test; report it as a state so the assertion names it.
		return { state: `THREW ${error instanceof Error ? error.message : String(error)}`, detail: "" };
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

test("a checkout that appears 1s after `ovnfs new` returns is waited for, and the role spawns in it", async () => {
	const h = await makeHarness();
	const root = installLaggingOvnfs(h);
	h.mkBead("ompkit-sr1");
	// The mount "shows" the checkout one second after the hidden path first exists. A real timer is the point:
	// the driver's wait is wall-clock polling of a path another party makes visible, which fake timers cannot drive.
	let revealAt: number | null = null;
	const timer = setInterval(() => {
		const hidden = existsSync(root) ? readdirSync(root).find((name) => name.endsWith(".hidden")) : undefined;
		if (hidden === undefined) return;
		revealAt ??= Date.now() + 1000;
		if (Date.now() >= revealAt) renameSync(join(root, hidden), join(root, hidden.slice(0, -".hidden".length)));
	}, 50);
	let out: { state: string; detail: string };
	try {
		out = await runPipeline(h, "ompkit-sr1", { PIPELINE_CHECKOUT_WAIT_S: "30" });
	} finally {
		clearInterval(timer);
	}
	expect(out.state).toBe("CLOSED");
	expect(ledgerOf(h, "ompkit-sr1").events.some((line) => /became visible after \d+ms/.test(line))).toBe(true);
}, fixtureDeadlineS(120) * 1000);

test("a spawn that still fails ENOENT ends BLOCKED:spawn-failed with the claim and holds released", async () => {
	const h = await makeHarness();
	installLaggingOvnfs(h);
	h.mkBead("ompkit-sr2", { assignee: "TestSeat-builder-ompkit-sr2" });
	const out = await runPipeline(h, "ompkit-sr2", { PIPELINE_CHECKOUT_WAIT_S: "1" });
	expect(out.state).toBe("BLOCKED:spawn-failed");
	expect(out.detail).toMatch(/ENOENT/);
	const ledger = ledgerOf(h, "ompkit-sr2");
	expect(ledger.state).toBe("BLOCKED:spawn-failed");
	// The builder never ran, the claim was handed back with the bead parked blocked, and the reservation was released.
	expect(h.calls("omp").filter((line) => line.includes("--agent-name"))).toEqual([]);
	expect(h.calls("br").some((line) => line.includes("update ompkit-sr2") && line.includes("--status blocked"))).toBe(true);
	expect(h.calls("kit").some((line) => line.startsWith("omp-kit release"))).toBe(true);
	expect(ledger.reservation.released).toBe(true);
}, fixtureDeadlineS(60) * 1000);
