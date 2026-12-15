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
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS, runFixture } from "../cli/fixture-process.ts";
import type * as PipelineExports from "../../src/bead-pipeline.ts";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { makeHarness } from "./harness.ts";
import type { Harness } from "./harness.ts";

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

// ---- TESTPATH1: what the red-green proof counts as a test, in any layout ----

/** A real builder repo (base commit, then the candidate commit) and a parent checkout at the base, wired into a ledger. */
function scenario(h: Harness, id: string, base: Record<string, string>, candidate: Record<string, string | null>): { ledger: PipelineLedger; parentDir: string } {
	const root = join(h.dir, `tp-${id}`);
	const builder = join(root, "builder");
	const parentDir = join(root, "parent");
	const gitIn = (dir: string, ...args: string[]): string => {
		const done = runFixture(["git", "-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.hooksPath=/dev/null", ...args], { env: h.env });
		if (done.rc !== 0) throw new Error(`fixture git ${args.join(" ")} exited ${String(done.rc)}: ${new TextDecoder().decode(done.stderr).slice(0, 200)}`);
		return new TextDecoder().decode(done.stdout).trim();
	};
	const put = (dir: string, files: Record<string, string | null>): void => {
		for (const [path, body] of Object.entries(files)) {
			if (body === null) {
				rmSync(join(dir, path), { force: true });
				continue;
			}
			mkdirSync(join(dir, path, ".."), { recursive: true });
			writeFileSync(join(dir, path), body);
		}
	};
	mkdirSync(builder, { recursive: true });
	gitIn(builder, "init", "-q");
	put(builder, base);
	gitIn(builder, "add", "-A");
	gitIn(builder, "commit", "-q", "-m", "base");
	const parent = gitIn(builder, "rev-parse", "HEAD");
	gitIn(root, "clone", "-q", builder, parentDir);
	put(builder, candidate);
	gitIn(builder, "add", "-A");
	gitIn(builder, "commit", "-q", "-m", "candidate");
	const ledger = {
		bead: `ompkit-tp-${id}`, repo: builder, parent, attempt: 1, events: [] as string[], shas: { candidate: gitIn(builder, "rev-parse", "HEAD") },
		checkouts: [{ role: "builder", name: "b", path: builder }, { role: "parent", name: "p", path: parentDir }],
	} as unknown as PipelineLedger;
	return { ledger, parentDir };
}

function acceptanceOf(control: string, planted: boolean): Parameters<PipelineModule["controlRedProblem"]>[2] {
	const boxes = [{ label: "a", cmd: control, expected: "rc 0", role: "control" as const }, ...(planted ? [{ label: "b", cmd: "false", expected: "rc 1", role: "planted" as const }] : [])];
	return { commands: boxes.map((box) => box.cmd), passingControl: control, plantedFailure: planted ? "false" : "", pitfalls: [], boxes };
}

test("the classifier accepts test roots, their data and co-located test files in any layout, and nothing else", () => {
	expect(typeof mod.isTestPath).toBe("function");
	for (const path of ["tests/x.test.ts", "tests/fixtures/needed.txt", "test/a/b.txt", "spec/x_spec.rb", "__tests__/x.js", "Tests/XTests.swift", "extensions/kit-flywheel-guard.test.ts", "src/x.spec.ts", "pkg/x_test.go", "Sources/FooTests.swift"]) {
		expect([path, mod.isTestPath(path)]).toEqual([path, true]);
	}
	for (const path of ["src/x.ts", "docs/x.md", "data/needed.txt", "Sources/X.swift", "extensions/x.ts", "tests", "latest/x.ts", "src/contest.ts", "src/Tests", "scripts/run-tests.sh", "changelog.d/x.md"]) {
		expect([path, mod.isTestPath(path)]).toEqual([path, false]);
	}
});

test("layouts: src/ + tests/, docs/ + tests/ and Sources/ + Tests/ candidates whose test is red at the parent reach review", async () => {
	const h = await makeHarness();
	expect(typeof mod.controlRedProblem).toBe("function");
	const cases: { id: string; files: Record<string, string>; control: string; overlaid: string[]; judged: "parent-run" | "planted" }[] = [
		{ id: "src", files: { "src/x.ts": "ok\n", "tests/x.test.sh": "grep -q ok src/x.ts\n" }, control: "sh tests/x.test.sh", overlaid: ["tests/x.test.sh"], judged: "parent-run" },
		{ id: "docs", files: { "docs/x.md": "ok\n", "tests/x.sh": "grep -q ok docs/x.md\n" }, control: "sh tests/x.sh", overlaid: ["tests/x.sh"], judged: "planted" },
		{ id: "swift", files: { "Sources/X.swift": "ok\n", "Tests/XTests.swift": "grep -q ok Sources/X.swift\n" }, control: "sh Tests/XTests.swift", overlaid: ["Tests/XTests.swift"], judged: "parent-run" },
	];
	for (const entry of cases) {
		const { ledger, parentDir } = scenario(h, entry.id, { "README.md": "base\n" }, entry.files);
		expect([entry.id, await mod.controlRedProblem(ledger, h.env, acceptanceOf(entry.control, true), 30)]).toEqual([entry.id, null]);
		const events = ledger.events.join("\n");
		if (entry.judged === "parent-run") expect(events).toMatch(/is red at the parent .* with 1 candidate test path\(s\) overlaid/);
		else expect(events).toContain("its planted box is the proof");
		for (const path of Object.keys(entry.files)) expect([entry.id, path, existsSync(join(parentDir, path))]).toEqual([entry.id, path, entry.overlaid.includes(path) && entry.judged === "parent-run"]);
	}
}, fixtureDeadlineS(120) * 1000);

test("product-never-overlaid: a control that passes only with a product path present is red at the parent, and one that passes at the parent is CONTROL_PASSES_AT_PARENT", async () => {
	const h = await makeHarness();
	expect(typeof mod.isTestPath).toBe("function");
	// Every product path, in four layouts, stays at the parent: a control that needs it is red there.
	const product = { "src/p.ts": "p\n", "docs/p.md": "p\n", "Sources/P.swift": "p\n", "data/p.txt": "p\n" };
	const { ledger, parentDir } = scenario(h, "pno", { "README.md": "base\n" }, { ...product, "tests/p.test.sh": "x\n" });
	const needs = "sh -c 'test -f src/p.ts && test -f docs/p.md && test -f Sources/P.swift && test -f data/p.txt && test -f tests/p.test.sh'";
	expect(await mod.controlRedProblem(ledger, h.env, acceptanceOf(needs, true), 30)).toBeNull();
	for (const path of Object.keys(product)) expect([path, existsSync(join(parentDir, path))]).toEqual([path, false]);
	expect(existsSync(join(parentDir, "tests/p.test.sh"))).toBe(true);
	// A control that passes at the parent no matter what the product is: refused, with the count of test paths overlaid.
	const same = scenario(h, "pno2", { "README.md": "base\n" }, { "src/q.ts": "q\n", "tests/q.test.sh": "x\n" });
	const problem = await mod.controlRedProblem(same.ledger, h.env, acceptanceOf("test -f tests/q.test.sh", true), 30);
	expect(problem).toMatch(/^CONTROL_PASSES_AT_PARENT: .*even with the candidate's 1 changed test path\(s\) \(tests and fixtures\) overlaid/);
}, fixtureDeadlineS(120) * 1000);

test("colocated: an extension change with its co-located extensions test is a test path; a product-only extension change is still NO_TEST_PATH", async () => {
	const h = await makeHarness();
	expect(typeof mod.isTestPath).toBe("function");
	const colocated = scenario(h, "co1", { "README.md": "base\n" }, { "extensions/guard.ts": "ok\n", "extensions/guard.test.sh": "grep -q ok extensions/guard.ts\n" });
	expect(await mod.controlRedProblem(colocated.ledger, h.env, acceptanceOf("sh extensions/guard.test.sh", true), 30)).toBeNull();
	expect(colocated.ledger.events.join("\n")).toMatch(/is red at the parent .* with 1 candidate test path\(s\) overlaid/);
	expect(existsSync(join(colocated.parentDir, "extensions/guard.ts"))).toBe(false);
	const productOnly = scenario(h, "co2", { "README.md": "base\n" }, { "extensions/guard.ts": "ok\n", "extensions/helper.ts": "h\n" });
	expect(await mod.controlRedProblem(productOnly.ledger, h.env, acceptanceOf("false", true), 30)).toMatch(/^NO_TEST_PATH: /);
}, fixtureDeadlineS(120) * 1000);

test("docs-only-planted: a candidate changing only tests, docs, rules-fleet, skills or cases takes the planted route; one product path takes the parent proof", async () => {
	const h = await makeHarness();
	expect(typeof mod.changesNoProduct).toBe("function");
	// A test-only fix: its control passes at the parent with the test overlaid, by construction. It is not refused.
	const testOnly = scenario(h, "do1", { "README.md": "base\n" }, { "tests/flake.test.sh": "true\n" });
	expect(await mod.controlRedProblem(testOnly.ledger, h.env, acceptanceOf("sh tests/flake.test.sh", true), 30)).toBeNull();
	expect(testOnly.ledger.events.join("\n")).toContain("not run at the parent");
	expect(testOnly.ledger.events.join("\n")).toContain("its planted box is the proof");
	// Docs, rules-fleet, skills and cases with no test at all: same route, no NO_TEST_PATH.
	const docs = scenario(h, "do2", { "README.md": "base\n" }, { "docs/a.md": "a\n", "rules-fleet/r.md": "r\n", "skills/s/SKILL.md": "s\n", "cases/c.tsv": "c\n" });
	expect(await mod.controlRedProblem(docs.ledger, h.env, acceptanceOf("true", true), 30)).toBeNull();
	const readme = scenario(h, "do-readme", { "README.md": "old queue instructions\n" }, { "README.md": "fixed queue instructions\n", "docs/operating-protocol.md": "fixed protocol\n" });
	expect(await mod.controlRedProblem(readme.ledger, h.env, acceptanceOf("true", true), 30)).toBeNull();
	expect(await mod.controlRedProblem(readme.ledger, h.env, acceptanceOf("true", false), 30)).toMatch(/^NO_PLANTED_BOX: /);
	const rootArtifact = scenario(h, "do-root-artifact", { "README.md": "base\n" }, { "README.md": "updated\n", "module.ts": "export {};\n" });
	expect(await mod.controlRedProblem(rootArtifact.ledger, h.env, acceptanceOf("true", true), 30)).toMatch(/^NO_TEST_PATH: /);
	// The planted box is the proof, so a box set without one is refused.
	const unplanted = scenario(h, "do3", { "README.md": "base\n" }, { "docs/a.md": "a\n" });
	expect(await mod.controlRedProblem(unplanted.ledger, h.env, acceptanceOf("true", false), 30)).toMatch(/^NO_PLANTED_BOX: /);
	// One product path puts the candidate back on the parent proof: here no test path at all.
	const mixed = scenario(h, "do4", { "README.md": "base\n" }, { "docs/a.md": "a\n", "Sources/X.swift": "x\n" });
	expect(await mod.controlRedProblem(mixed.ledger, h.env, acceptanceOf("true", true), 30)).toMatch(/^NO_TEST_PATH: /);
}, fixtureDeadlineS(120) * 1000);

test("readme-exact: a spaced lookalike and a deleted product path are not documentation-only, and a deleted test is not archived", async () => {
	const h = await makeHarness();
	// EXACTREADME1: the root README exception is exact equality on a byte-safe path. A file named
	// " README.md" is product code; the old newline-split plus trim normalized it into README.md.
	const spaced = scenario(h, "do5", { "README.md": "base\n" }, { " README.md": "lookalike\n" });
	expect(await mod.controlRedProblem(spaced.ledger, h.env, acceptanceOf("true", true), 30)).toMatch(/^NO_TEST_PATH: /);
	// A deleted path is classified, not filtered out: README plus a deleted root product file is
	// product, so the candidate cannot take the documentation-only route.
	const deletedProduct = scenario(h, "do6", { "README.md": "base\n", "module.ts": "export {};\n" }, { "README.md": "updated\n", "module.ts": null });
	expect(await mod.controlRedProblem(deletedProduct.ledger, h.env, acceptanceOf("true", true), 30)).toMatch(/^NO_TEST_PATH: /);
	// A deleted test is test material but cannot be overlaid on the parent, so a product change
	// whose only test change is that deletion still has no test path.
	const deletedTest = scenario(h, "do7", { "README.md": "base\n", "src/p.ts": "p\n", "tests/p.test.ts": "export {};\n" }, { "src/p.ts": "p2\n", "tests/p.test.ts": null });
	expect(await mod.controlRedProblem(deletedTest.ledger, h.env, acceptanceOf("true", true), 30)).toMatch(/^NO_TEST_PATH: /);
	expect(existsSync(join(deletedTest.parentDir, "tests/p.test.ts"))).toBe(true);
}, fixtureDeadlineS(120) * 1000);

test("incomplete-capture: a truncated or unterminated changed-path stream is refused before any docs-only classification", async () => {
	const h = await makeHarness();
	const shimPath = join(h.bin, "git");
	const shim = (emit: string): void => {
		writeFileSync(shimPath, `#!/bin/sh\ncase " $* " in\n  *" --name-status "*) ${emit}; exit 0;;\nesac\nexec /usr/bin/git "$@"\n`);
		chmodSync(shimPath, 0o755);
	};
	const refusal = async (id: string): Promise<{ code?: string; message?: string }> => {
		const { ledger } = scenario(h, id, { "README.md": "base\n" }, { "README.md": "fixed\n" });
		return (await mod.controlRedProblem(ledger, h.env, acceptanceOf("true", true), 30)
			.catch((caught: { code?: string; message?: string }) => caught)) as { code?: string; message?: string };
	};
	// A prefix that happens to parse as an even status/path list: the spaced lookalike is product, so
	// the old parser reached NO_TEST_PATH on bytes it had never completely read. Refused on framing.
	shim("printf 'M\\000 README.md'");
	const unterminated = await refusal("ic1");
	expect(unterminated.code).toBe("BLOCKED:parent-overlay");
	expect(unterminated.message).toContain("did not end at a NUL delimiter");
	// Bytes dropped by the capture bound while the child still exits 0: rc alone does not bind the set.
	shim("python3 -c 'import sys; sys.stdout.buffer.write(b\"M\\000x\"*2097152)'");
	const truncated = await refusal("ic2");
	expect(truncated.code).toBe("BLOCKED:parent-overlay");
	expect(truncated.message).toContain("was truncated");
	// Positive control for the shim: a complete docs-only stream still takes the planted route.
	shim("printf 'M\\000README.md\\000'");
	const { ledger } = scenario(h, "ic3", { "README.md": "base\n" }, { "README.md": "fixed\n" });
	expect(await mod.controlRedProblem(ledger, h.env, acceptanceOf("true", true), 30)).toBeNull();
	expect(ledger.events.join("\n")).toContain("its planted box is the proof");
}, fixtureDeadlineS(120) * 1000);
