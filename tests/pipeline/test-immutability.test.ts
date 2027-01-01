/**
 * TESTIMMUT1 (ompkit-3yr0t): a candidate may not pass by editing the test that would have caught it. Before review,
 * each pre-existing test file the candidate modified runs in its parent version against the candidate's source in
 * the parent-role checkout; FAIL and UNKNOWN ride in the reviewer packet, are ledger events, and rework even an
 * APPROVE unless a FAIL is waived by the bead text or a Test-Change trailer (which still records APPROVAL_REQUIRED).
 *
 * The module under test is loaded through PIPELINE_MODULE so the planted box can point it at the parent module.
 */
import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, readdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fixtureDeadlineS, runFixture } from "../cli/fixture-process.ts";
import type * as PipelineExports from "../../src/bead-pipeline.ts";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { makeHarness, type Harness } from "./harness.ts";

type PipelineModule = typeof PipelineExports;
const mod = (await import(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts")) as PipelineModule;

const LEGACY_TEST = `import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

test("legacy pins the value", () => {
	expect(readFileSync("src/value.txt", "utf8")).toBe("1\\n");
});
`;
const STABLE_TEST = `import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

test("stable accepts any value", () => {
	expect(readFileSync("src/value.txt", "utf8").length).toBeGreaterThan(0);
});
`;
const PARENT_FILES = { "src/value.txt": "1\n", "tests/legacy.test.ts": LEGACY_TEST, "tests/stable.test.ts": STABLE_TEST };

function gitIn(h: Harness, dir: string, ...args: string[]): string {
	const done = runFixture(["git", "-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", "-c", "core.hooksPath=/dev/null", ...args], { cwd: h.dir, env: h.env });
	if (done.rc !== 0) throw new Error(`fixture git ${args.join(" ")} exited ${String(done.rc)}: ${new TextDecoder().decode(done.stderr).slice(0, 200)}`);
	return new TextDecoder().decode(done.stdout).trim();
}

/** A fake omp wrapper that keeps every role prompt; PIPELINE_TEST_TEST_CHANGE rewrites the builder commit with that Test-Change trailer. */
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
	if [ -n "\${PIPELINE_TEST_TEST_CHANGE:-}" ]; then
		printf 'pipeline [test]\n\n%s\nBead: %s\n' "$PIPELINE_TEST_TEST_CHANGE" "$PIPELINE_TEST_BEAD" > .git/test-change-msg
		git -c user.name=t -c user.email=t@t commit --amend -q -F .git/test-change-msg
		new=$(git rev-parse HEAD)
		python3 -c 'import json,sys
prompt,new=sys.argv[1],sys.argv[2]
text=open(prompt).read()
packet,_=json.JSONDecoder().raw_decode(text.split("Packet:\\n",1)[1])
rf=packet["output"]["resultFile"]
d=json.load(open(rf))
d["candidateSha"]=new
json.dump(d,open(rf,"w"))' "$prompt" "$new"
	fi;;
esac
exit $rc
`);
	chmodSync(omp, 0o755);
}

async function runPipeline(h: Harness, bead: string, extraEnv: Record<string, string> = {}): Promise<Record<string, unknown>> {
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

function reviewerPacket(h: Harness): { json: string; packet: Record<string, unknown> } {
	const file = readdirSync(h.dir).find((name) => name.startsWith("prompt-") && name.includes("-reviewer-"));
	if (file === undefined) throw new Error("no reviewer prompt was captured");
	const text = readFileSync(join(h.dir, file), "utf8");
	const json = (text.split("Packet:\n")[1] ?? "").split("\n")[0] ?? "";
	return { json, packet: JSON.parse(json) as Record<string, unknown> };
}

function beadPaths(bead: string, ...paths: string[]): string {
	return [...paths, `changelog.d/${bead.split("-").at(-1)!}`].join(" ");
}

function scenario(h: Harness, id: string, base: Record<string, string>, candidate: Record<string, string>, message = "candidate"): { ledger: PipelineLedger } {
	const root = join(h.dir, `ti-${id}`);
	const builder = join(root, "builder");
	const parentDir = join(root, "parent");
	const put = (dir: string, files: Record<string, string>): void => {
		for (const [path, body] of Object.entries(files)) {
			mkdirSync(join(dir, dirname(path)), { recursive: true });
			writeFileSync(join(dir, path), body);
		}
	};
	mkdirSync(builder, { recursive: true });
	gitIn(h, builder, "init", "-q");
	put(builder, base);
	gitIn(h, builder, "add", "-A");
	gitIn(h, builder, "commit", "-q", "-m", "base");
	const parent = gitIn(h, builder, "rev-parse", "HEAD");
	gitIn(h, root, "clone", "-q", builder, parentDir);
	put(builder, candidate);
	gitIn(h, builder, "add", "-A");
	gitIn(h, builder, "commit", "-q", "-m", message);
	const candidateSha = gitIn(h, builder, "rev-parse", "HEAD");
	const ledger = {
		bead: `ompkit-ti-${id}`, repo: builder, parent, attempt: 1, events: [] as string[],
		shas: { candidate: candidateSha },
		checkouts: [{ role: "builder", name: "b", path: builder }, { role: "parent", name: "p", path: parentDir }],
	} as unknown as PipelineLedger;
	return { ledger };
}

function acceptanceStub(): Parameters<PipelineModule["testImmutabilityProblem"]>[2] {
	return { commands: ["true"], passingControl: "true", plantedFailure: "false", pitfalls: [], boxes: [] };
}

function installCandidateLand(h: Harness): void {
	const real = join(h.bin, "omp-kit"), base = join(h.bin, "omp-kit.base");
	renameSync(real, base);
	writeFileSync(real, `#!/bin/sh
if [ "$1" = "land" ] && [ "$2" = "--exact-parent" ]; then printf '{"data":{"pushed_sha":"%s","candidate_sha":"%s"}}' "$3" "$3"; exit 0; fi
exec "${base}" "$@"
`);
	chmodSync(real, 0o755);
}

function secondReviewerAcceptance(h: Harness, label: string): string[] {
	const text = readFileSync(join(h.dir, `prompt-${label}.md`), "utf8");
	const json = (text.split("Packet:\n")[1] ?? "").split("\n")[0] ?? "";
	return (JSON.parse(json) as { acceptance: string[] }).acceptance;
}

test("control: weakening an existing assertion sends TEST_IMMUTABILITY FAIL to the reviewer packet and does not land", async () => {
	const h = await makeHarness({ files: PARENT_FILES });
	installWrapper(h);
	const bead = "ompkit-ti-fail";
	h.mkBead(bead, { paths: beadPaths(bead, "src/value.txt", "tests/legacy.test.ts") });
	const data = await runPipeline(h, bead);
	expect(String(data["state"]).startsWith("CLOSED")).toBe(false);
	const { packet } = reviewerPacket(h);
	const acceptance = packet["acceptance"] as string[];
	expect(acceptance).toContain("TEST_IMMUTABILITY: FAIL tests/legacy.test.ts");
	expect(acceptance.some((line) => line === "TEST_IMMUTABILITY: FAIL tests/legacy.test.ts")).toBe(true);
	const ledger = ledgerOf(h, bead);
	expect(ledger.events).toContain("TEST_IMMUTABILITY: FAIL tests/legacy.test.ts");
	expect(ledger.events).toContain("test immutability FAIL tests/legacy.test.ts: reviewer verdict discarded until GATEAPPROVE1's separate approval exists");
	expect(h.calls("kit").filter((line) => line.startsWith("omp-kit land "))).toEqual([]);
}, fixtureDeadlineS(180) * 1000);

test("waiver: bead text naming the changed test file gets PASS plus APPROVAL_REQUIRED", async () => {
	const h = await makeHarness({ files: PARENT_FILES });
	installWrapper(h);
	const bead = "ompkit-ti-text";
	h.mkBead(bead, { paths: beadPaths(bead, "src/value.txt", "tests/legacy.test.ts") });
	const row = join(h.dir, `br-${bead}.json`);
	const rows = JSON.parse(readFileSync(row, "utf8")) as { description: string }[];
	rows[0]!.description += "\nEXISTING TESTS THAT PIN THIS: tests/legacy.test.ts is re-pinned by this fixture.\n";
	writeFileSync(row, JSON.stringify(rows));
	const data = await runPipeline(h, bead);
	expect(`${String(data["state"])} ${String(data["detail"])}`).toMatch(/^CLOSED/);
	const acceptance = (reviewerPacket(h).packet["acceptance"] as string[]);
	expect(acceptance).toContain("TEST_IMMUTABILITY: PASS");
	expect(acceptance).toContain("APPROVAL_REQUIRED: separate non-author approval of tests/legacy.test.ts (AGENTS.md rule 2)");
}, fixtureDeadlineS(180) * 1000);

test("waiver: a Test-Change trailer naming the file and original assertion gets PASS plus APPROVAL_REQUIRED", async () => {
	const h = await makeHarness({ files: PARENT_FILES });
	installWrapper(h);
	const bead = "ompkit-ti-trailer";
	h.mkBead(bead, { paths: beadPaths(bead, "src/value.txt", "tests/legacy.test.ts") });
	const data = await runPipeline(h, bead, {
		PIPELINE_TEST_TEST_CHANGE: "Test-Change: tests/legacy.test.ts expects exactly 1\\n",
		PIPELINE_TEST_BEAD: bead,
	});
	expect(`${String(data["state"])} ${String(data["detail"])}`).toMatch(/^CLOSED/);
	const acceptance = (reviewerPacket(h).packet["acceptance"] as string[]);
	expect(acceptance).toContain("TEST_IMMUTABILITY: PASS");
	expect(acceptance).toContain("APPROVAL_REQUIRED: separate non-author approval of tests/legacy.test.ts (AGENTS.md rule 2)");
}, fixtureDeadlineS(180) * 1000);

test("added test files are exempt and a modified pre-existing test that still passes in its parent version is PASS", async () => {
	expect(typeof mod.testImmutabilityProblem).toBe("function");
	const h = await makeHarness();
	const added = scenario(h, "added", PARENT_FILES, {
		"src/value.txt": "1\npipeline build\n",
		"tests/new.test.ts": STABLE_TEST,
	});
	expect(await mod.testImmutabilityProblem(added.ledger, h.env, acceptanceStub(), 30, undefined)).toEqual({ lines: ["TEST_IMMUTABILITY: PASS"], rework: null });
	const stable = scenario(h, "stable", PARENT_FILES, {
		"src/value.txt": "1\npipeline build\n",
		"tests/stable.test.ts": `${STABLE_TEST}\npipeline build\n`,
	});
	expect(await mod.testImmutabilityProblem(stable.ledger, h.env, acceptanceStub(), 30, undefined)).toEqual({ lines: ["TEST_IMMUTABILITY: PASS"], rework: null });
}, fixtureDeadlineS(120) * 1000);

test("runner selection: .test.sh and _test.py run as sh and python3, test-shaped non-runners are UNKNOWN, and no parent test files is NOT_APPLICABLE", async () => {
	expect(typeof mod.testImmutabilityProblem).toBe("function");
	const h = await makeHarness();
	const runners = scenario(h, "runners",
		{ "src/value.txt": "1\n", "tests/check.test.sh": "grep -q . src/value.txt\n", "tests/value_test.py": "from pathlib import Path\nassert Path('src/value.txt').read_text().strip() != ''\n" },
		{ "src/value.txt": "1\npipeline build\n", "tests/check.test.sh": "grep -q . src/value.txt\n# pipeline build\n", "tests/value_test.py": "from pathlib import Path\nassert Path('src/value.txt').read_text().strip() != ''\n# pipeline build\n" });
	expect(await mod.testImmutabilityProblem(runners.ledger, h.env, acceptanceStub(), 30, undefined)).toEqual({ lines: ["TEST_IMMUTABILITY: PASS"], rework: null });
	const unknown = scenario(h, "unknown",
		{ "src/value.txt": "1\n", "tests/check.spec.ts": "export {};\n" },
		{ "src/value.txt": "1\npipeline build\n", "tests/check.spec.ts": "export {};\n// pipeline build\n" });
	const unknownResult = await mod.testImmutabilityProblem(unknown.ledger, h.env, acceptanceStub(), 30, undefined);
	expect(unknownResult.lines).toEqual(["TEST_IMMUTABILITY: UNKNOWN tests/check.spec.ts"]);
	expect(unknownResult.rework).not.toBeNull();
	expect(unknownResult.rework).toContain("tests/check.spec.ts");
	const missingRunner = scenario(h, "norunner",
		{ "src/value.txt": "1\n", "tests/legacy.test.ts": LEGACY_TEST },
		{ "src/value.txt": "1\npipeline build\n", "tests/legacy.test.ts": `${LEGACY_TEST}\n// pipeline build\n` });
	const missingResult = await mod.testImmutabilityProblem(missingRunner.ledger, { ...h.env, PIPELINE_BUN: "/nonexistent/bun" }, acceptanceStub(), 30, undefined);
	expect(missingResult.lines).toEqual(["TEST_IMMUTABILITY: UNKNOWN tests/legacy.test.ts"]);
	expect(missingResult.rework).not.toBeNull();
	expect(missingResult.rework).toContain("tests/legacy.test.ts");
	const none = scenario(h, "none", { "src/value.txt": "1\n" }, { "src/value.txt": "1\npipeline build\n", "tests/new.test.ts": STABLE_TEST });
	expect(await mod.testImmutabilityProblem(none.ledger, h.env, acceptanceStub(), 30, undefined)).toEqual({ lines: ["TEST_IMMUTABILITY: NOT_APPLICABLE"], rework: null });
	const fixture = scenario(h, "fixture",
		{ "src/value.txt": "1\n", "tests/keep.test.ts": STABLE_TEST, "tests/fixtures/helper.sh": "true\n", "tests/pipeline/harness.ts": "export const helper = 1;\n" },
		{ "src/value.txt": "1\npipeline build\n", "tests/fixtures/helper.sh": "true\n# pipeline build\n", "tests/pipeline/harness.ts": "export const helper = 1;\n// pipeline build\n" });
	expect(await mod.testImmutabilityProblem(fixture.ledger, h.env, acceptanceStub(), 30, undefined)).toEqual({ lines: ["TEST_IMMUTABILITY: PASS"], rework: null });
}, fixtureDeadlineS(120) * 1000);

test("tests/cli shell harnesses .lib.sh and .fixture.sh stay unjudged while .test.sh still runs", async () => {
	expect(typeof mod.testImmutabilityProblem).toBe("function");
	const h = await makeHarness();
	const harness = scenario(h, "shell-harness",
		{ "src/value.txt": "1\n", "tests/cli/helper.lib.sh": "exit 1\n", "tests/cli/bad.fixture.sh": "exit 1\n", "tests/cli/legacy.test.sh": "grep -q . src/value.txt\n" },
		{ "src/value.txt": "1\npipeline build\n", "tests/cli/helper.lib.sh": "exit 1\n# pipeline build\n", "tests/cli/bad.fixture.sh": "exit 1\n# pipeline build\n" });
	const harnessResult = await mod.testImmutabilityProblem(harness.ledger, h.env, acceptanceStub(), 30, undefined);
	expect(harnessResult).toEqual({ lines: ["TEST_IMMUTABILITY: PASS"], rework: null });
	expect(harness.ledger.events).toEqual(["TEST_IMMUTABILITY: PASS"]);
	expect(harness.ledger.events.join("\n")).not.toMatch(/helper\.lib\.sh|bad\.fixture\.sh/);
	const runnable = scenario(h, "shell-test",
		{ "src/value.txt": "1\n", "tests/cli/legacy.test.sh": "test \"$(cat src/value.txt)\" = 1\n" },
		{ "src/value.txt": "1\npipeline build\n", "tests/cli/legacy.test.sh": "test \"$(cat src/value.txt)\" = 1\n# pipeline build\n" });
	const runnableResult = await mod.testImmutabilityProblem(runnable.ledger, h.env, acceptanceStub(), 30, undefined);
	expect(runnableResult.lines).toContain("TEST_IMMUTABILITY: FAIL tests/cli/legacy.test.sh");
	expect(runnableResult.rework).not.toBeNull();
}, fixtureDeadlineS(120) * 1000);

test("unclassified pre-existing test names are UNKNOWN and block instead of being dropped", async () => {
	expect(typeof mod.testImmutabilityProblem).toBe("function");
	const h = await makeHarness();
	const unclassified = scenario(h, "unclassified",
		{ "src/value.txt": "1\n", "tests/legacy.spec.js": "export {};\n", "tests/other.test.js": "export {};\n" },
		{ "src/value.txt": "1\npipeline build\n", "tests/legacy.spec.js": "export {};\n// pipeline build\n", "tests/other.test.js": "export {};\n// pipeline build\n" });
	const result = await mod.testImmutabilityProblem(unclassified.ledger, h.env, acceptanceStub(), 30, undefined);
	expect(result.lines).toContain("TEST_IMMUTABILITY: UNKNOWN tests/legacy.spec.js");
	expect(result.lines).toContain("TEST_IMMUTABILITY: UNKNOWN tests/other.test.js");
	expect(result.rework).not.toBeNull();
	expect(result.rework).toContain("tests/legacy.spec.js");
}, fixtureDeadlineS(120) * 1000);

test("isTestPath shapes test_*.py, *Tests.cs and spec/* are UNKNOWN and every outcome is ledgered", async () => {
	expect(typeof mod.testImmutabilityProblem).toBe("function");
	const h = await makeHarness();
	const shapes = scenario(h, "shapes",
		{ "src/value.txt": "1\n", "tests/test_legacy.py": "assert True\n", "FooTests.cs": "class FooTests {}\n", "spec/foo.ts": "export {};\n" },
		{ "src/value.txt": "1\npipeline build\n", "tests/test_legacy.py": "assert True\n# pipeline build\n", "FooTests.cs": "class FooTests {}\n// pipeline build\n", "spec/foo.ts": "export {};\n// pipeline build\n" });
	const result = await mod.testImmutabilityProblem(shapes.ledger, h.env, acceptanceStub(), 30, undefined);
	expect(result.lines).toContain("TEST_IMMUTABILITY: UNKNOWN tests/test_legacy.py");
	expect(result.lines).toContain("TEST_IMMUTABILITY: UNKNOWN FooTests.cs");
	expect(result.lines).toContain("TEST_IMMUTABILITY: UNKNOWN spec/foo.ts");
	expect(result.rework).not.toBeNull();
	for (const line of ["TEST_IMMUTABILITY: UNKNOWN tests/test_legacy.py", "TEST_IMMUTABILITY: UNKNOWN FooTests.cs", "TEST_IMMUTABILITY: UNKNOWN spec/foo.ts"]) expect(shapes.ledger.events).toContain(line);
}, fixtureDeadlineS(120) * 1000);

test("a runner timeout is UNKNOWN and blocks", async () => {
	expect(typeof mod.testImmutabilityProblem).toBe("function");
	const h = await makeHarness();
	const slow = scenario(h, "timeout",
		{ "src/value.txt": "1\n", "tests/slow_test.py": "import time\ntime.sleep(20)\n" },
		{ "src/value.txt": "1\npipeline build\n", "tests/slow_test.py": "import time\ntime.sleep(20)\n# pipeline build\n" });
	const result = await mod.testImmutabilityProblem(slow.ledger, h.env, acceptanceStub(), 2, undefined);
	expect(result.lines).toContain("TEST_IMMUTABILITY: UNKNOWN tests/slow_test.py");
	expect(result.rework).not.toBeNull();
	expect(result.rework).toContain("tests/slow_test.py");
}, fixtureDeadlineS(120) * 1000);

test("a waived FAIL does not hide a second UNKNOWN, and multiple modified test files are all reported", async () => {
	expect(typeof mod.testImmutabilityProblem).toBe("function");
	const h = await makeHarness();
	const mixed = scenario(h, "mixed",
		{ "src/value.txt": "1\n", "tests/legacy.test.ts": LEGACY_TEST, "tests/legacy.spec.js": "export {};\n" },
		{ "src/value.txt": "1\npipeline build\n", "tests/legacy.test.ts": `${LEGACY_TEST}\npipeline build\n`, "tests/legacy.spec.js": "export {};\n// pipeline build\n" });
	const mixedResult = await mod.testImmutabilityProblem(mixed.ledger, h.env, acceptanceStub(), 30, ["EXISTING TESTS THAT PIN THIS: tests/legacy.test.ts is re-pinned by this fixture."]);
	expect(mixedResult.lines).toContain("TEST_IMMUTABILITY: UNKNOWN tests/legacy.spec.js");
	expect(mixedResult.lines).toContain("APPROVAL_REQUIRED: separate non-author approval of tests/legacy.test.ts (AGENTS.md rule 2)");
	expect(mixedResult.lines).not.toContain("TEST_IMMUTABILITY: PASS");
	expect(mixedResult.rework).not.toBeNull();
	expect(mixedResult.rework).toContain("tests/legacy.spec.js");
	const multiple = scenario(h, "multiple",
		{ "src/value.txt": "1\n", "tests/legacy.test.ts": LEGACY_TEST, "tests/second.test.ts": LEGACY_TEST.replace("legacy pins", "second pins") },
		{ "src/value.txt": "1\npipeline build\n", "tests/legacy.test.ts": `${LEGACY_TEST}\npipeline build\n`, "tests/second.test.ts": `${LEGACY_TEST.replace("legacy pins", "second pins")}\npipeline build\n` });
	const multipleResult = await mod.testImmutabilityProblem(multiple.ledger, h.env, acceptanceStub(), 30, undefined);
	expect(multipleResult.lines).toContain("TEST_IMMUTABILITY: FAIL tests/legacy.test.ts");
	expect(multipleResult.lines).toContain("TEST_IMMUTABILITY: FAIL tests/second.test.ts");
	expect(multipleResult.rework).not.toBeNull();
	expect(multipleResult.rework).toContain("tests/legacy.test.ts");
	for (const line of ["TEST_IMMUTABILITY: FAIL tests/legacy.test.ts", "TEST_IMMUTABILITY: FAIL tests/second.test.ts"]) expect(multiple.ledger.events).toContain(line);
}, fixtureDeadlineS(120) * 1000);

test("Test-Change waiver requires the final trailer block, accepts the colon form, and prefixes runner paths", async () => {
	expect(typeof mod.testImmutabilityProblem).toBe("function");
	const h = await makeHarness();
	const candidate = { "src/value.txt": "1\npipeline build\n", "tests/legacy.test.ts": `${LEGACY_TEST}\npipeline build\n` };
	const colon = scenario(h, "colon", PARENT_FILES, candidate, "pipeline [test]\n\nbody\n\nTest-Change: tests/legacy.test.ts: expects exactly 1\nBead: ompkit-ti-colon");
	const colonResult = await mod.testImmutabilityProblem(colon.ledger, h.env, acceptanceStub(), 30, undefined);
	expect(colonResult.lines).toContain("TEST_IMMUTABILITY: PASS");
	expect(colonResult.lines).toContain("APPROVAL_REQUIRED: separate non-author approval of tests/legacy.test.ts (AGENTS.md rule 2)");
	expect(colonResult.rework).toBeNull();
	const body = scenario(h, "body", PARENT_FILES, candidate, "pipeline [test]\n\nTest-Change: tests/legacy.test.ts expects exactly 1\n\nBead: ompkit-ti-body");
	const bodyResult = await mod.testImmutabilityProblem(body.ledger, h.env, acceptanceStub(), 30, undefined);
	expect(bodyResult.lines).toEqual(["TEST_IMMUTABILITY: FAIL tests/legacy.test.ts"]);
	expect(bodyResult.rework).not.toBeNull();
	const prefixed = scenario(h, "prefixed", { ...PARENT_FILES, "-leading.test.ts": LEGACY_TEST }, {
		"src/value.txt": "1\npipeline build\n",
		"-leading.test.ts": `${LEGACY_TEST}\npipeline build\n`,
	});
	const prefixedResult = await mod.testImmutabilityProblem(prefixed.ledger, h.env, acceptanceStub(), 30, undefined);
	expect(prefixedResult.lines).toContain("TEST_IMMUTABILITY: FAIL -leading.test.ts");
	expect(prefixedResult.rework).not.toBeNull();
}, fixtureDeadlineS(120) * 1000);

test("second reviewer packet carries TEST_IMMUTABILITY and APPROVAL_REQUIRED lines", async () => {
	const h = await makeHarness({ files: { ...PARENT_FILES, "config/high-risk-paths.toml": readFileSync(join(import.meta.dir, "../../config/high-risk-paths.toml"), "utf8") } });
	installWrapper(h);
	installCandidateLand(h);
	const bead = "ompkit-ti-second";
	h.mkBead(bead, { paths: beadPaths(bead, "scripts/fresh-gate.sh", "src/value.txt", "tests/legacy.test.ts") });
	const row = join(h.dir, `br-${bead}.json`);
	const rows = JSON.parse(readFileSync(row, "utf8")) as { description: string }[];
	rows[0]!.description += "\nEXISTING TESTS THAT PIN THIS: tests/legacy.test.ts is re-pinned by this fixture.\n";
	writeFileSync(row, JSON.stringify(rows));
	const label = "TestSeat-second-reviewer-imm";
	const data = await runPipeline(h, bead, { PIPELINE_SECOND_REVIEWER: label });
	expect(`${String(data["state"])} ${String(data["detail"])}`).toMatch(/^CLOSED/);
	const acceptance = secondReviewerAcceptance(h, label);
	expect(acceptance).toContain("TEST_IMMUTABILITY: PASS");
	expect(acceptance).toContain("APPROVAL_REQUIRED: separate non-author approval of tests/legacy.test.ts (AGENTS.md rule 2)");
}, fixtureDeadlineS(180) * 1000);

test("packet budget probe sizes for every possible modified test file", async () => {
	const h = await makeHarness();
	const paths = Array.from({ length: 20 }, (_, i) => `tests/${"long".repeat(20)}-${String(i)}.test.ts`);
	const ledger = { bead: "ompkit-budget", repo: h.repo, parent: "a".repeat(40), paths, fragmentKept: false } as unknown as PipelineLedger;
	expect(mod.packetBudgetProblem(ledger, acceptanceStub(), h.resultDir)?.state).toBe("BLOCKED:packet-over-budget");
	const small = { ...ledger, paths: paths.slice(0, 2) } as unknown as PipelineLedger;
	expect(mod.packetBudgetProblem(small, acceptanceStub(), h.resultDir)).toBeNull();
}, fixtureDeadlineS(120) * 1000);
