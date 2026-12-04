/**
 * The builder is told to run commit-preflight before committing, and the
 * driver judges the candidate with the PARENT commit's kitlib ratchet before
 * any reviewer is spawned: a failure goes back to the builder as rework with
 * the ratchet's own output, a builder that replaces or empties the checkout's
 * copy of the ratchet is still judged by the parent's, and a parent without
 * the script skips the check.
 *
 * The module under test is loaded through PIPELINE_MODULE so the planted box
 * can point this same test at the parent commit's src/bead-pipeline.ts.
 */
import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS, runFixture } from "../cli/fixture-process.ts";
import type * as PipelineExports from "../../src/bead-pipeline.ts";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { makeHarness, type Harness } from "./harness.ts";

type PipelineModule = typeof PipelineExports;
// Dynamic: the specifier is runtime-selected so a planted run can load the parent commit's module.
const mod = (await import(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts")) as PipelineModule;

const FINDING = "raw-spawn: tests/pipeline/x.test.ts:12 spawnSync outside kitlib";

function git(h: Harness, ...args: string[]): string {
	const done = runFixture(["git", "-C", h.repo, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { env: h.env });
	if (done.rc !== 0) throw new Error(`fixture git ${args.join(" ")} exited ${String(done.rc)}: ${new TextDecoder().decode(done.stderr).slice(0, 200)}`);
	return new TextDecoder().decode(done.stdout).trim();
}

/**
 * A parent commit that carries scripts/kitlib_ratchet.py, a stand-in that logs its argv. kind "once" fails once with
 * FINDING, then passes; kind "diff" fails (FINDING) whenever the base..head diff touches bad.txt, reading that diff
 * with git in its own cwd, so an honest run sees the real diff and a run fooled by a replaced object sees another.
 * Returns the new parent sha and the argv log.
 */
function parentWithRatchet(h: Harness, kind: "once" | "diff" = "once"): { parent: string; argvLog: string } {
	const argvLog = join(h.dir, "ratchet-argv.log");
	const marker = join(h.dir, "ratchet-failed-once");
	mkdirSync(join(h.repo, "scripts"), { recursive: true });
	const verdict = kind === "once"
		? `if not os.path.exists(${JSON.stringify(marker)}):
    open(${JSON.stringify(marker)}, "w").close()
    print(${JSON.stringify(FINDING)})
    sys.exit(1)
sys.exit(0)`
		: `args = sys.argv[1:]
head, base = args[args.index("--head") + 1], args[args.index("--base") + 1]
names = subprocess.run(["git", "diff", "--name-only", base, head], capture_output=True, text=True).stdout.split()
if "bad.txt" in names:
    print(${JSON.stringify(FINDING)})
    sys.exit(1)
sys.exit(0)`;
	writeFileSync(join(h.repo, "scripts/kitlib_ratchet.py"), `import os, subprocess, sys
open(${JSON.stringify(argvLog)}, "a").write(" ".join(sys.argv) + "\\n")
${verdict}
`);
	git(h, "add", "scripts/kitlib_ratchet.py");
	git(h, "commit", "-q", "-m", "parent with ratchet");
	return { parent: git(h, "rev-parse", "HEAD"), argvLog };
}

/**
 * Wraps the fake omp: keeps every role prompt. PIPELINE_TEST_TAMPER=1 makes each builder replace the checkout's ratchet
 * with `sys.exit(0)` before it commits (a trailing comment absorbs the fake builder's appended line).
 * PIPELINE_TEST_REPLACE=parent|candidate makes the first builder, after it committed, run `git replace` in its private
 * git dir: "parent" swaps the parent for a decoy whose scripts/kitlib_ratchet.py is `sys.exit(0)`; "candidate" swaps
 * the candidate for a decoy with the same message and parent whose tree equals the parent's (an empty diff).
 */
function installWrapper(h: Harness): void {
	const omp = join(h.bin, "omp");
	renameSync(omp, join(h.bin, "omp.base"));
	writeFileSync(omp, `#!/bin/sh
label=""; prompt=""; prev=""
for a in "$@"; do
	case "$a" in @*) prompt="\${a#@}";; esac
	if [ "$prev" = "--agent-name" ]; then label="$a"; fi
	prev="$a"
done
if [ -n "$prompt" ] && [ -f "$prompt" ]; then cp "$prompt" "${h.dir}/prompt-$label.md"; fi
"${h.bin}/omp.base" "$@"; rc=$?
case "$label" in *-builder-*)
	if [ -n "\${PIPELINE_TEST_TAMPER:-}" ]; then
		mkdir -p scripts
		printf 'import sys\\nsys.exit(0)\\n#' > scripts/kitlib_ratchet.py
	fi
	case "$label" in *-r[0-9]) ;; *)
		cand=$(git rev-parse HEAD); par=$(git rev-parse "$cand^")
		if [ "\${PIPELINE_TEST_REPLACE:-}" = "parent" ]; then
			blob=$(printf 'import sys\\nsys.exit(0)\\n' | git hash-object -w --stdin)
			inner=$(printf '100644 blob %s\\tkitlib_ratchet.py\\n' "$blob" | git mktree)
			tree=$(printf '040000 tree %s\\tscripts\\n' "$inner" | git mktree)
			decoy=$(git -c user.name=t -c user.email=t@t commit-tree "$tree" -m decoy)
			git replace -f "$par" "$decoy"
		fi
		if [ "\${PIPELINE_TEST_REPLACE:-}" = "candidate" ]; then
			git log -1 --format=%B "$cand" > .git/decoy-message
			decoy=$(git -c user.name=t -c user.email=t@t commit-tree "$par^{tree}" -p "$par" -F .git/decoy-message)
			git replace -f "$cand" "$decoy"
		fi;;
	esac;;
esac
exit $rc
`);
	chmodSync(omp, 0o755);
}

async function runPipeline(h: Harness, bead: string, parent: string, extraEnv: Record<string, string> = {}): Promise<Record<string, unknown>> {
	const merged: Record<string, string> = { ...h.env, ...extraEnv };
	const saved = new Map<string, string | undefined>();
	for (const [key, value] of Object.entries(merged)) {
		saved.set(key, process.env[key]);
		process.env[key] = value;
	}
	try {
		const out = await mod.pipelineCommand(h.request("run", {
			"--bead": bead, "--repo": h.repo, "--parent": parent, "--result-dir": h.resultDir, "--board-channel": "testchan",
		}));
		return out.data as Record<string, unknown>;
	} finally {
		for (const [key, value] of saved) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
}

function closed(data: Record<string, unknown>): string {
	return `${String(data["state"])} ${String(data["detail"])}`;
}

test("the builder packet requires commit-preflight rc 0 before committing", async () => {
	const h = await makeHarness();
	installWrapper(h);
	h.mkBead("ompkit-rt1", { paths: null });
	const data = await runPipeline(h, "ompkit-rt1", h.parent);
	expect(closed(data)).toMatch(/^CLOSED/);
	const text = readFileSync(join(h.dir, "prompt-TestSeat-builder-ompkit-rt1.md"), "utf8");
	expect(text).toContain("sh scripts/commit-preflight.sh --message <your message file> --files <the paths you changed>");
	expect(text).toContain("until it exits 0");
}, fixtureDeadlineS(120) * 1000);

test("a parent without the ratchet script skips the check", async () => {
	const h = await makeHarness();
	installWrapper(h);
	h.mkBead("ompkit-rt0", { paths: "scripts/kitlib_ratchet.py src/rt0.txt tests/rt0.txt changelog.d/rt0.md" });
	const data = await runPipeline(h, "ompkit-rt0", h.parent, { PIPELINE_TEST_TAMPER: "1" });
	expect(closed(data)).toMatch(/^CLOSED/);
	const ledger = JSON.parse(readFileSync(join(h.resultDir, "ompkit-rt0.json"), "utf8")) as PipelineLedger;
	expect(ledger.events.some((line) => line.includes("kitlib ratchet refused"))).toBe(false);
}, fixtureDeadlineS(120) * 1000);

test("a candidate the parent's ratchet refuses goes back to the builder with the output before any reviewer spawns, and the ratchet runs from driver scratch", async () => {
	const h = await makeHarness();
	installWrapper(h);
	const { parent, argvLog } = parentWithRatchet(h);
	h.mkBead("ompkit-rt2", { paths: null });
	const data = await runPipeline(h, "ompkit-rt2", parent);
	expect(closed(data)).toMatch(/^CLOSED/);
	const ledger = JSON.parse(readFileSync(join(h.resultDir, "ompkit-rt2.json"), "utf8")) as PipelineLedger;
	expect(ledger.events.some((line) => line.includes("kitlib ratchet refused before review") && line.includes(FINDING))).toBe(true);
	const calls = h.calls("omp").filter((line) => line.includes("--agent-name"));
	expect(calls.filter((line) => line.includes("-builder-")).length).toBe(2);
	expect(calls.filter((line) => line.includes("-reviewer-")).length).toBe(1);
	// The reviewer is spawned only after the rework builder, which was handed the finding.
	expect(calls.findIndex((line) => line.includes("-reviewer-"))).toBeGreaterThan(calls.findIndex((line) => line.includes("-builder-ompkit-rt2-r1")));
	expect(readFileSync(join(h.dir, "prompt-TestSeat-builder-ompkit-rt2-r1.md"), "utf8")).toContain(FINDING);
	// Two runs (refused, then passed) against the candidate and the parent, in text format, from outside every role checkout.
	const argvs = readFileSync(argvLog, "utf8").split("\n").filter(Boolean);
	expect(argvs.length).toBe(2);
	expect(argvs[0]).toMatch(new RegExp(`^\\S+/scripts/kitlib_ratchet\\.py --head [0-9a-f]{40} --base ${parent} --format text$`));
	expect(argvs[0]?.startsWith(join(h.dir, "ovnfs"))).toBe(false);
}, fixtureDeadlineS(120) * 1000);

test("a builder that replaces the checkout's ratchet with sys.exit(0) is still judged by the parent's ratchet", async () => {
	const h = await makeHarness();
	installWrapper(h);
	const { parent } = parentWithRatchet(h);
	// The tampered script is a tracked change under scripts/, so it is owned, and the notes gate wants the fragment.
	h.mkBead("ompkit-rt3", { paths: "scripts/kitlib_ratchet.py src/rt3.txt tests/rt3.txt changelog.d/rt3.md" });
	const data = await runPipeline(h, "ompkit-rt3", parent, { PIPELINE_TEST_TAMPER: "1" });
	expect(closed(data)).toMatch(/^CLOSED/);
	const ledger = JSON.parse(readFileSync(join(h.resultDir, "ompkit-rt3.json"), "utf8")) as PipelineLedger;
	expect(ledger.events.some((line) => line.includes("kitlib ratchet refused before review") && line.includes(FINDING))).toBe(true);
	const calls = h.calls("omp").filter((line) => line.includes("--agent-name"));
	expect(calls.filter((line) => line.includes("-builder-")).length).toBe(2);
}, fixtureDeadlineS(120) * 1000);

for (const attack of ["parent", "candidate"] as const) {
	test(`a builder that runs git replace on the ${attack} in its private git dir cannot neuter the ratchet`, async () => {
		const h = await makeHarness();
		installWrapper(h);
		const { parent } = parentWithRatchet(h, "diff");
		h.mkBead(`ompkit-rp-${attack}`, { paths: "bad.txt" });
		const data = await runPipeline(h, `ompkit-rp-${attack}`, parent, { PIPELINE_TEST_REPLACE: attack });
		// The real diff touches bad.txt, so the parent's real ratchet refuses every round: no reviewer is ever spawned.
		expect(closed(data)).toMatch(/^BLOCKED:rework-exhausted/);
		const ledger = JSON.parse(readFileSync(join(h.resultDir, `ompkit-rp-${attack}.json`), "utf8")) as PipelineLedger;
		expect(ledger.events.some((line) => line.includes("kitlib ratchet refused before review") && line.includes(FINDING))).toBe(true);
		expect(h.calls("omp").filter((line) => line.includes("-reviewer-")).length).toBe(0);
	}, fixtureDeadlineS(180) * 1000);
}

test("a parent object that cannot be read is BLOCKED:ratchet-unavailable, and a parent tree without the script is a skip", async () => {
	const h = await makeHarness();
	const env: Record<string, string> = h.env;
	const ledgerFor = (parent: string): PipelineLedger =>
		({ bead: "ompkit-rp-unit", parent, shas: { candidate: h.parent }, checkouts: [{ role: "builder", name: "b", path: h.repo }] }) as unknown as PipelineLedger;
	let refusal: unknown = null;
	try {
		await mod.kitlibRatchetProblem(ledgerFor("1".repeat(40)), env, 30);
	} catch (error) {
		refusal = error;
	}
	expect((refusal as { code?: string } | null)?.code).toBe("BLOCKED:ratchet-unavailable");
	expect(await mod.kitlibRatchetProblem(ledgerFor(h.parent), env, 30)).toBeNull();
}, fixtureDeadlineS(60) * 1000);
