/**
 * A builder who adds a NEW test file outside the bead's declared paths keeps its run (the file is reserved and lands with
 * the diff, and an event names it); adding a non-test file, or editing an existing unowned file, still ends the run as
 * CANDIDATE_ESCAPES_PATHS.
 *
 * The module under test is loaded through PIPELINE_MODULE so the planted box can point this same test at the parent
 * commit's src/bead-pipeline.ts.
 */
import { expect, test } from "bun:test";
import { chmodSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import type * as PipelineExports from "../../src/bead-pipeline.ts";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { makeHarness } from "./harness.ts";
import type { Harness } from "./harness.ts";

type PipelineModule = typeof PipelineExports;
// Dynamic: the specifier is runtime-selected so a planted run can load the parent commit's module.
const mod = (await import(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts")) as PipelineModule;

/**
 * Wraps the harness's fake `omp`: before the builder role runs, every `add:<path>` in OMP_EXTRA_FILES is created and every
 * `edit:<path>` is appended to in the builder's checkout, so the fake builder's `git add -A` commits them with its own files.
 */
function installExtraFiles(h: Harness): void {
	const omp = join(h.bin, "omp");
	renameSync(omp, join(h.bin, "omp.base"));
	writeFileSync(omp, `#!/bin/sh
prompt=""
for a in "$@"; do case "$a" in @*) prompt="\${a#@}";; esac; done
if [ -n "$prompt" ] && [ -f "$prompt" ] && grep -q '"role":"builder"' "$prompt"; then
	for item in $OMP_EXTRA_FILES; do
		kind="\${item%%:*}"; path="\${item#*:}"
		mkdir -p "$(dirname "$path")"
		if [ "$kind" = "add" ]; then printf 'extra\\n' > "$path"; else printf 'extra\\n' >> "$path"; fi
	done
fi
exec "${h.bin}/omp.base" "$@"
`);
	chmodSync(omp, 0o755);
}

async function runPipeline(h: Harness, bead: string, extraEnv: Record<string, string>): Promise<Record<string, unknown>> {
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
		return out.data as Record<string, unknown>;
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

const ownedFor = (id: string): string => `src/feat.txt tests/feat.txt changelog.d/${id}.md`;

test("new-test-file: an added test outside paths reaches review, is reserved for land and is named by an event", async () => {
	const h = await makeHarness();
	installExtraFiles(h);
	h.mkBead("ompkit-ntf1", { paths: ownedFor("ntf1") });
	const data = await runPipeline(h, "ompkit-ntf1", { OMP_EXTRA_FILES: "add:tests/extra-ntf1.test.ts" });
	expect(data["state"]).toBe("CLOSED");
	const ledger = ledgerOf(h, "ompkit-ntf1");
	expect(ledger.events).toContain("added test outside paths: tests/extra-ntf1.test.ts");
	expect(ledger.paths).toContain("tests/extra-ntf1.test.ts");
	expect(h.calls("kit").some((line) => /(^| )reserve /.test(line) && line.includes("tests/extra-ntf1.test.ts"))).toBe(true);
}, fixtureDeadlineS(120) * 1000);

test("new-test-file: an added non-test file outside paths still escapes", async () => {
	const h = await makeHarness();
	installExtraFiles(h);
	h.mkBead("ompkit-ntf2", { paths: ownedFor("ntf2") });
	const data = await runPipeline(h, "ompkit-ntf2", { OMP_EXTRA_FILES: "add:src/extra-ntf2.txt" });
	expect(data["state"]).toBe("BLOCKED:CANDIDATE_ESCAPES_PATHS");
	expect(ledgerOf(h, "ompkit-ntf2").events.join("\n")).toContain("src/extra-ntf2.txt");
}, fixtureDeadlineS(120) * 1000);

test("new-test-file: editing an existing unowned file still escapes, even beside an allowed added test", async () => {
	const h = await makeHarness();
	installExtraFiles(h);
	h.mkBead("ompkit-ntf3", { paths: ownedFor("ntf3") });
	const data = await runPipeline(h, "ompkit-ntf3", { OMP_EXTRA_FILES: "add:tests/extra-ntf3.test.ts edit:work.txt" });
	expect(data["state"]).toBe("BLOCKED:CANDIDATE_ESCAPES_PATHS");
	const events = ledgerOf(h, "ompkit-ntf3").events.join("\n");
	expect(events).toContain("work.txt");
}, fixtureDeadlineS(120) * 1000);
