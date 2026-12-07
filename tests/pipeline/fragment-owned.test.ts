/**
 * The release-note fragment belongs to the project that keeps changelog.d/: a project whose parent commit has no such
 * directory is never asked for a fragment, and a project with one gets the bead's fragment path owned by the run (the
 * author never has to list a name the tracker has not made yet). The decision reads the PARENT's tree, so a candidate
 * cannot exempt itself, and nothing else is exempted from the owned-path check.
 *
 * The module under test is loaded through PIPELINE_MODULE so the planted box can point this same test at the parent
 * commit's src/bead-pipeline.ts.
 */
import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "../cli/fixture-process.ts";
import type * as PipelineExports from "../../src/bead-pipeline.ts";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { makeHarness, type Harness } from "./harness.ts";

type PipelineModule = typeof PipelineExports;
// Dynamic: the specifier is runtime-selected so a planted run can load the parent commit's module.
const mod = (await import(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts")) as PipelineModule;

/**
 * Wraps the fake `omp`: keeps a copy of every role prompt (the packet is the builder's whole world) and, when `extra`
 * is given, appends those paths to the builder packet's ownedPaths in the prompt before the fake builder reads it, to
 * simulate a builder that touches a path the run never owned (the fake writes every path its packet lists).
 */
function wrapOmp(h: Harness, extra: string[] = []): void {
	const omp = join(h.bin, "omp");
	renameSync(omp, join(h.bin, "omp.base"));
	const widen = extra.length === 0 ? "" : `
if [ -n "$prompt" ] && [ -f "$prompt" ]; then
python3 - "$prompt" <<'PYEOF'
import json, sys
path = sys.argv[1]
text = open(path).read()
head, tail = text.split("Packet:\\n", 1)
packet, end = json.JSONDecoder().raw_decode(tail)
if packet.get("role") == "builder":
    packet["ownedPaths"] += ${JSON.stringify(extra)}
    open(path, "w").write(head + "Packet:\\n" + json.dumps(packet) + tail[end:])
PYEOF
fi`;
	writeFileSync(omp, `#!/bin/sh
label=""; prompt=""; prev=""
for a in "$@"; do
	case "$a" in @*) prompt="\${a#@}";; esac
	if [ "$prev" = "--agent-name" ]; then label="$a"; fi
	prev="$a"
done${widen}
if [ -n "$prompt" ] && [ -f "$prompt" ]; then cp "$prompt" "${h.dir}/prompt-$label.md"; fi
exec "${h.bin}/omp.base" "$@"
`);
	chmodSync(omp, 0o755);
}

function git(h: Harness, ...args: string[]): string {
	const done = runFixture(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: h.repo, env: h.env });
	if (done.rc !== 0) throw new Error(`git ${args.join(" ")}: ${new TextDecoder().decode(done.stderr)}`);
	return new TextDecoder().decode(done.stdout).trim();
}

/** Makes the harness repository a project that keeps changelog.d/: a new parent commit holding the directory, which is also origin/main. */
function keepChangelogDir(h: Harness): string {
	mkdirSync(join(h.repo, "changelog.d"), { recursive: true });
	writeFileSync(join(h.repo, "changelog.d/README.md"), "release notes\n");
	git(h, "add", "-A");
	git(h, "commit", "-q", "-m", "keep changelog.d");
	const parent = git(h, "rev-parse", "HEAD");
	git(h, "update-ref", "refs/remotes/origin/main", parent);
	return parent;
}

async function runPipeline(h: Harness, bead: string, parent: string): Promise<Record<string, unknown>> {
	const saved = new Map<string, string | undefined>();
	for (const [key, value] of Object.entries(h.env)) {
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

function ledgerOf(h: Harness, bead: string): PipelineLedger {
	return JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineLedger;
}

function builderPacket(h: Harness, bead: string): { ownedPaths: string[]; gateContract: string } {
	const text = readFileSync(join(h.dir, `prompt-TestSeat-builder-${bead}.md`), "utf8");
	return JSON.parse((text.split("Packet:\n")[1] ?? "").split("\n")[0] ?? "") as { ownedPaths: string[]; gateContract: string };
}

function roleCalls(h: Harness, role: "builder" | "reviewer"): number {
	return h.calls("omp").filter((line) => new RegExp(`--agent-name \\S*-${role}-`).test(line)).length;
}

test("no-changelog-dir: a project whose parent has no changelog.d is not asked for a fragment and reaches review", async () => {
	const h = await makeHarness();
	wrapOmp(h);
	h.mkBead("kit-fo1", { paths: "src/x.ts tests/x.test.ts" });
	const data = await runPipeline(h, "kit-fo1", h.parent);
	expect(data["state"]).toBe("CLOSED");
	expect(roleCalls(h, "builder")).toBe(1);
	expect(roleCalls(h, "reviewer")).toBe(1);
	const packet = builderPacket(h, "kit-fo1");
	expect(packet.ownedPaths).toEqual(["src/x.ts", "tests/x.test.ts"]);
	expect(packet.gateContract).toContain("Bead: kit-fo1");
	expect(packet.gateContract).not.toContain("changelog.d");
}, fixtureDeadlineS(120) * 1000);

test("fragment-owned: a project that keeps changelog.d owns the bead's fragment even when the paths line omits it", async () => {
	const h = await makeHarness();
	wrapOmp(h);
	const parent = keepChangelogDir(h);
	h.mkBead("kit-fo2", { paths: "src/x.ts tests/x.test.ts" });
	const data = await runPipeline(h, "kit-fo2", parent);
	expect(data["state"]).toBe("CLOSED");
	expect(roleCalls(h, "reviewer")).toBe(1);
	const packet = builderPacket(h, "kit-fo2");
	expect(packet.ownedPaths).toEqual(["src/x.ts", "tests/x.test.ts", "changelog.d/fo2.md"]);
	expect(packet.gateContract).toContain("release note at changelog.d/fo2.md");
	expect(ledgerOf(h, "kit-fo2").events.some((line) => line.includes("CANDIDATE_ESCAPES_PATHS"))).toBe(false);
}, fixtureDeadlineS(120) * 1000);

type Repo = { path: string; env: Record<string, string>; git: (...args: string[]) => string };

/** A throwaway repo whose hooks path is empty so the operator's commit hooks never touch fixture commits. */
function gitRepo(): Repo {
	const dir = ownedTmp("fragment-owned-unit").path;
	const hooks = join(dir, "empty-hooks");
	mkdirSync(hooks, { recursive: true });
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
	Object.assign(env, { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.hooksPath", GIT_CONFIG_VALUE_0: hooks });
	const path = join(dir, "repo");
	mkdirSync(path, { recursive: true });
	const run = (...args: string[]): string => {
		const done = runFixture(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: path, env });
		if (done.rc !== 0) throw new Error(`git ${args.join(" ")}: ${new TextDecoder().decode(done.stderr)}`);
		return new TextDecoder().decode(done.stdout).trim();
	};
	run("init", "-q");
	return { path, env, git: run };
}

const BEAD = "ompkit-fo3";

/** The parent keeps changelog.d/ (with another bead's note); `setup` makes the candidate commit on it. */
async function problemWithDirAtParent(setup: (repo: Repo) => void): Promise<{ problem: string | null; kept: boolean | undefined }> {
	const repo = gitRepo();
	mkdirSync(join(repo.path, "changelog.d"), { recursive: true });
	writeFileSync(join(repo.path, "changelog.d/other.md"), "- other note\n");
	writeFileSync(join(repo.path, "base.txt"), "base\n");
	repo.git("add", "-A");
	repo.git("commit", "-q", "-m", "parent");
	const parent = repo.git("rev-parse", "HEAD");
	setup(repo);
	const candidate = repo.git("rev-parse", "HEAD");
	const ledger = { bead: BEAD, repo: repo.path, parent, shas: { candidate }, checkouts: [{ role: "builder", path: repo.path }] } as unknown as PipelineLedger;
	const problem = await mod.commitFormatProblem(ledger, repo.env, 30);
	return { problem, kept: ledger.fragmentKept };
}

function commitSrc(repo: Repo): void {
	mkdirSync(join(repo.path, "src"), { recursive: true });
	writeFileSync(join(repo.path, "src/x.ts"), "export const x = 1;\n");
	repo.git("add", "-A");
	repo.git("commit", "-q", "-m", "feat [test]", "-m", `Bead: ${BEAD}`);
}

test("fragment-owned: the same candidate without the fragment is refused naming the fragment path", async () => {
	const { problem, kept } = await problemWithDirAtParent(commitSrc);
	expect(problem).toContain("changelog.d/fo3.md is not added or changed by the commit");
	expect(kept).toBe(true);
});

test("fragment-owned: a candidate cannot exempt itself by deleting the directory the parent keeps", async () => {
	const { problem } = await problemWithDirAtParent((repo) => {
		rmSync(join(repo.path, "changelog.d"), { recursive: true });
		commitSrc(repo);
	});
	expect(problem).toContain("changelog.d/fo3.md is not added or changed by the commit");
});

test("fragment-owned: a git failure reading the parent tree keeps the every-repository rule", async () => {
	const repo = gitRepo();
	writeFileSync(join(repo.path, "base.txt"), "base\n");
	repo.git("add", "-A");
	repo.git("commit", "-q", "-m", "parent");
	const parent = repo.git("rev-parse", "HEAD");
	commitSrc(repo);
	const candidate = repo.git("rev-parse", "HEAD");
	const ledger = { bead: BEAD, repo: repo.path, parent: "0".repeat(40), shas: { candidate }, checkouts: [{ role: "builder", path: repo.path }] } as unknown as PipelineLedger;
	expect(await mod.fragmentRequired(ledger, repo.env, 30)).toBe(true);
	ledger.parent = parent;
	delete ledger.fragmentKept;
	expect(await mod.fragmentRequired(ledger, repo.env, 30)).toBe(false);
});

test("escapes-still-refused: a file that is neither listed nor the fragment is still refused naming that file", async () => {
	const h = await makeHarness();
	const parent = keepChangelogDir(h);
	wrapOmp(h, ["src/extra.ts"]);
	h.mkBead("kit-fo4", { paths: "src/x.ts tests/x.test.ts" });
	// The builder is told (in its packet) to own the listed paths and the fragment; this one also writes src/extra.ts.
	const data = await runPipeline(h, "kit-fo4", parent);
	expect(data["state"]).toBe("BLOCKED:CANDIDATE_ESCAPES_PATHS");
	expect(JSON.stringify(data)).toContain("src/extra.ts");
	expect(JSON.stringify(data)).not.toContain("changelog.d/fo4.md");
	expect(roleCalls(h, "reviewer")).toBe(0);
}, fixtureDeadlineS(120) * 1000);
