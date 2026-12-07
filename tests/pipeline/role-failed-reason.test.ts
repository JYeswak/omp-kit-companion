/**
 * A role that exits non-zero with no result file ends BLOCKED:ROLE_FAILED, and
 * the logged reason is the role's real cause, never the fleet-guard banner the
 * installed kit prints first on every role's stderr.
 *
 * The module under test is loaded through PIPELINE_MODULE so the planted box
 * can point this same test at the parent commit's src/bead-pipeline.ts.
 */
import { expect, test } from "bun:test";
import { chmodSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import type * as PipelineExports from "../../src/bead-pipeline.ts";
import { makeHarness, type Harness } from "./harness.ts";

type PipelineModule = typeof PipelineExports;
// Dynamic: the specifier is runtime-selected so a planted run can load the parent commit's module.
const mod = (await import(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts")) as PipelineModule;

const BANNER = "fleet-guard: Agent Mail storage-root discovery unavailable; reservation admission reports storage failures separately";

/** FAKE_MODE=terminal: banner on stderr, a terminal assistant error event, exit 1, no result. tail: banner, 300 bytes of filler, then a last real line, no terminal error. banneronly: only the banner. */
function installFailShim(h: Harness): void {
	const omp = join(h.bin, "omp");
	renameSync(omp, join(h.bin, "omp.base"));
	writeFileSync(omp, `#!/bin/sh
if [ "$1" = "usage" ]; then exec "${h.bin}/omp.base" "$@"; fi
case "\${FAKE_MODE:-}" in
terminal)
	echo "${BANNER}" >&2
	echo '{"type":"message_end","message":{"role":"assistant","stopReason":"error","errorMessage":"500 boom: the real cause"}}'
	exit 1;;
tail)
	echo "${BANNER}" >&2
	printf '%0300d\\n' 0 | tr 0 x >&2
	echo "tail: real stderr cause" >&2
	exit 1;;
banneronly)
	echo "${BANNER}" >&2
	exit 1;;
esac
exec "${h.bin}/omp.base" "$@"
`);
	chmodSync(omp, 0o755);
}

async function runPipeline(h: Harness, bead: string, extraEnv: Record<string, string>): Promise<{ code: number; data: Record<string, unknown> }> {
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
		return { code: out.code, data: out.data as Record<string, unknown> };
	} finally {
		for (const [key, value] of saved) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
}

test("a role's terminal error, not the stderr banner, is the ROLE_FAILED reason", async () => {
	const h = await makeHarness();
	installFailShim(h);
	h.mkBead("kit-rfr1");
	const out = await runPipeline(h, "kit-rfr1", { FAKE_MODE: "terminal" });
	expect(out.data["state"]).toBe("BLOCKED:ROLE_FAILED");
	expect(String(out.data["detail"])).toContain("the real cause");
	expect(String(out.data["detail"])).not.toContain("fleet-guard");
}, fixtureDeadlineS(60) * 1000);

test("with no terminal error the reason is the stderr tail without the banner", async () => {
	const h = await makeHarness();
	installFailShim(h);
	h.mkBead("kit-rfr2");
	const out = await runPipeline(h, "kit-rfr2", { FAKE_MODE: "tail" });
	expect(out.data["state"]).toBe("BLOCKED:ROLE_FAILED");
	expect(String(out.data["detail"])).toContain("real stderr cause");
	expect(String(out.data["detail"])).not.toContain("fleet-guard");
}, fixtureDeadlineS(60) * 1000);

test("stderr holding only the banner gets the no-error-output reason", async () => {
	const h = await makeHarness();
	installFailShim(h);
	h.mkBead("kit-rfr3");
	const out = await runPipeline(h, "kit-rfr3", { FAKE_MODE: "banneronly" });
	expect(out.data["state"]).toBe("BLOCKED:ROLE_FAILED");
	expect(String(out.data["detail"])).toContain("no error output (stderr held only fleet-guard lines)");
}, fixtureDeadlineS(60) * 1000);
