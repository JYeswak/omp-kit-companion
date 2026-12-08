/**
 * A pipeline-built commit must pass the land's notes gate: the builder packet
 * states the trailer and fragment path, and the driver sends a malformed
 * candidate (not one commit, no `Bead:` trailer, shipped paths without the
 * bead's fragment) back to the builder as rework before any reviewer spawns.
 *
 * The module under test is loaded through PIPELINE_MODULE so the planted box
 * can point this same test at the parent commit's src/bead-pipeline.ts.
 */
import { expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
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
 * Keeps a copy of every role prompt (the packet is the builder's whole world), named by agent label. `ignoreFragment`
 * simulates a builder that ignores the packet's release-note ownership: the fragment path is dropped from the builder
 * packet's ownedPaths before the fake builder (which writes every path its packet lists) reads it.
 */
function installPromptCopy(h: Harness, opts: { ignoreFragment?: boolean } = {}): void {
	const omp = join(h.bin, "omp");
	renameSync(omp, join(h.bin, "omp.base"));
	const drop = opts.ignoreFragment !== true ? "" : `
if [ -n "$prompt" ] && [ -f "$prompt" ]; then
python3 - "$prompt" <<'PYEOF'
import json, sys
path = sys.argv[1]
text = open(path).read()
head, tail = text.split("Packet:\\n", 1)
packet, end = json.JSONDecoder().raw_decode(tail)
if packet.get("role") == "builder":
    packet["ownedPaths"] = [p for p in packet["ownedPaths"] if not p.startswith("changelog.d/")]
    open(path, "w").write(head + "Packet:\\n" + json.dumps(packet) + tail[end:])
PYEOF
fi`;
	writeFileSync(omp, `#!/bin/sh
label=""; prompt=""; prev=""
for a in "$@"; do
	case "$a" in @*) prompt="\${a#@}";; esac
	if [ "$prev" = "--agent-name" ]; then label="$a"; fi
	prev="$a"
done${drop}
if [ -n "$prompt" ] && [ -f "$prompt" ]; then cp "$prompt" "${h.dir}/prompt-$label.md"; fi
exec "${h.bin}/omp.base" "$@"
`);
	chmodSync(omp, 0o755);
}

/** Makes the harness repository a project that keeps changelog.d/ (the rule applies only there): a new parent commit holding the directory, which is also origin/main. Returns it. */
function keepChangelogDir(h: Harness): string {
	const git = (...args: string[]): string => {
		const done = runFixture(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: h.repo, env: h.env });
		if (done.rc !== 0) throw new Error(`git ${args.join(" ")}: ${new TextDecoder().decode(done.stderr)}`);
		return new TextDecoder().decode(done.stdout).trim();
	};
	mkdirSync(join(h.repo, "changelog.d"), { recursive: true });
	writeFileSync(join(h.repo, "changelog.d/README.md"), "release notes\n");
	git("add", "-A");
	git("commit", "-q", "-m", "keep changelog.d");
	const parent = git("rev-parse", "HEAD");
	git("update-ref", "refs/remotes/origin/main", parent);
	return parent;
}

async function runPipeline(h: Harness, bead: string, extraEnv: Record<string, string> = {}, parent: string = h.parent): Promise<Record<string, unknown>> {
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

function ledgerOf(h: Harness, bead: string): PipelineLedger {
	return JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineLedger;
}

function roleCalls(h: Harness, role: "builder" | "reviewer"): number {
	return h.calls("omp").filter((line) => new RegExp(`--agent-name \\S*-${role}-`).test(line)).length;
}

test("a candidate without the Bead trailer goes back to the builder before any reviewer spawn", async () => {
	const h = await makeHarness();
	h.mkBead("kit-fmt1");
	const data = await runPipeline(h, "kit-fmt1", { OMP_BAD_FIRST: "trailer" });
	expect(data["state"]).toBe("CLOSED");
	expect(roleCalls(h, "builder")).toBe(2);
	expect(roleCalls(h, "reviewer")).toBe(1);
	const events = ledgerOf(h, "kit-fmt1").events;
	expect(events.some((line) => line.includes("commit format refused before review") && line.includes('trailer line "Bead: kit-fmt1"'))).toBe(true);
	// The reviewer is spawned only after the rework builder.
	const calls = h.calls("omp");
	expect(calls.findIndex((line) => line.includes("-reviewer-"))).toBeGreaterThan(calls.findIndex((line) => line.includes("-builder-kit-fmt1-r1")));
}, fixtureDeadlineS(120) * 1000);

test("a candidate that is two commits on the parent goes back to the builder before any reviewer spawn", async () => {
	const h = await makeHarness();
	h.mkBead("kit-fmt2");
	const data = await runPipeline(h, "kit-fmt2", { OMP_BAD_FIRST: "twocommits" });
	expect(data["state"]).toBe("CLOSED");
	expect(roleCalls(h, "builder")).toBe(2);
	expect(roleCalls(h, "reviewer")).toBe(1);
	expect(ledgerOf(h, "kit-fmt2").events.some((line) => line.includes("2 commits on the parent, not exactly one"))).toBe(true);
}, fixtureDeadlineS(120) * 1000);

test("shipped paths without the bead's fragment never reach a reviewer and exhaust the rework cap", async () => {
	const h = await makeHarness();
	installPromptCopy(h, { ignoreFragment: true });
	const parent = keepChangelogDir(h);
	h.mkBead("kit-fmt3", { paths: "src/feat.txt" });
	const data = await runPipeline(h, "kit-fmt3", {}, parent);
	expect(data["state"]).toBe("BLOCKED:rework-exhausted");
	expect(roleCalls(h, "reviewer")).toBe(0);
	expect(roleCalls(h, "builder")).toBe(3);
	expect(ledgerOf(h, "kit-fmt3").events.some((line) => line.includes("changelog.d/fmt3.md is not added or changed by the commit"))).toBe(true);
}, fixtureDeadlineS(180) * 1000);

test("a well-formed candidate with its fragment goes straight to review, and the packet names the trailer and fragment path", async () => {
	const h = await makeHarness();
	installPromptCopy(h);
	const parent = keepChangelogDir(h);
	h.mkBead("ompkit-fmt4", { paths: "src/feat.txt changelog.d/fmt4.md tests/fmt4.txt" });
	const data = await runPipeline(h, "ompkit-fmt4", {}, parent);
	expect(data["state"]).toBe("CLOSED");
	expect(roleCalls(h, "builder")).toBe(1);
	expect(roleCalls(h, "reviewer")).toBe(1);
	const prompt = join(h.dir, "prompt-TestSeat-builder-ompkit-fmt4.md");
	expect(existsSync(prompt)).toBe(true);
	const text = readFileSync(prompt, "utf8");
	expect(text).toContain("Bead: ompkit-fmt4");
	expect(text).toContain("changelog.d/fmt4.md");
	expect(text).toContain("exactly one commit");
}, fixtureDeadlineS(120) * 1000);

test("the packet for a multi-hyphen bead id names the fragment path the notes gate credits", async () => {
	const h = await makeHarness();
	installPromptCopy(h);
	const bead = "ompkit-spawn-smoke-probe-ztgjv";
	const parent = keepChangelogDir(h);
	h.mkBead(bead, { paths: "src/feat.txt changelog.d/ztgjv.md tests/ztgjv.txt" });
	const data = await runPipeline(h, bead, {}, parent);
	expect(data["state"]).toBe("CLOSED");
	const text = readFileSync(join(h.dir, `prompt-TestSeat-builder-${bead}.md`), "utf8");
	expect(text).toContain("changelog.d/ztgjv.md");
	expect(text).not.toContain("changelog.d/spawn-smoke-probe-ztgjv.md");
	expect(mod.fragmentPathFor(bead)).toBe("changelog.d/ztgjv.md");
	expect(mod.fragmentPathFor("ompkit-fmt4")).toBe("changelog.d/fmt4.md");
}, fixtureDeadlineS(120) * 1000);

type Repo = { path: string; env: Record<string, string>; git: (...args: string[]) => string };

/** A throwaway repo whose hooks path is empty so the operator's commit hooks never touch fixture commits. */
function gitRepo(): Repo {
	const dir = ownedTmp("commit-format-unit").path;
	const hooks = join(dir, "empty-hooks");
	mkdirSync(hooks, { recursive: true });
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
	Object.assign(env, { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.hooksPath", GIT_CONFIG_VALUE_0: hooks });
	const path = join(dir, "repo");
	mkdirSync(path, { recursive: true });
	const git = (...args: string[]): string => {
		const done = runFixture(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: path, env });
		if (done.rc !== 0) throw new Error(`git ${args.join(" ")}: ${new TextDecoder().decode(done.stderr)}`);
		return new TextDecoder().decode(done.stdout).trim();
	};
	git("init", "-q");
	return { path, env, git };
}

const BEAD = "ompkit-spawn-smoke-probe-ztgjv";

/** The parent commit already holds changelog.d/ztgjv.md; `setup` makes the candidate commit on it. */
async function problemFor(setup: (repo: Repo) => void): Promise<string | null> {
	const repo = gitRepo();
	mkdirSync(join(repo.path, "changelog.d"), { recursive: true });
	writeFileSync(join(repo.path, "changelog.d/ztgjv.md"), "- old note\n");
	writeFileSync(join(repo.path, "base.txt"), "base\n");
	repo.git("add", "-A");
	repo.git("commit", "-q", "-m", "parent");
	const parent = repo.git("rev-parse", "HEAD");
	setup(repo);
	const candidate = repo.git("rev-parse", "HEAD");
	const ledger = { bead: BEAD, repo: repo.path, parent, shas: { candidate }, checkouts: [{ role: "builder", path: repo.path }] } as unknown as PipelineLedger;
	return mod.commitFormatProblem(ledger, repo.env, 30);
}

function shippedChange(repo: Repo, message: string[], fragment: string | null): void {
	mkdirSync(join(repo.path, "src"), { recursive: true });
	writeFileSync(join(repo.path, "src/feat.ts"), "export const x = 1;\n");
	if (fragment !== null) writeFileSync(join(repo.path, "changelog.d/ztgjv.md"), fragment);
	repo.git("add", "-A");
	repo.git("commit", "-q", ...message.flatMap((paragraph) => ["-m", paragraph]));
}

test("a well-formed candidate with a freshly changed fragment passes", async () => {
	expect(await problemFor((repo) => shippedChange(repo, ["feat [test]", `Bead: ${BEAD}`], "- new note\n"))).toBeNull();
});

test("two Bead lines are refused even when one is correct", async () => {
	const problem = await problemFor((repo) => shippedChange(repo, ["feat [test]", `Bead: ompkit-other\nBead: ${BEAD}`], "- new note\n"));
	expect(problem).toContain('exactly one "Bead:" line');
});

test("a pre-existing fragment the candidate never touched is refused", async () => {
	const problem = await problemFor((repo) => shippedChange(repo, ["feat [test]", `Bead: ${BEAD}`], null));
	expect(problem).toContain("changelog.d/ztgjv.md is not added or changed by the commit");
});

test("a trailer followed by another paragraph is refused", async () => {
	const problem = await problemFor((repo) => shippedChange(repo, ["feat [test]", `Bead: ${BEAD}`, "trailing paragraph"], "- new note\n"));
	expect(problem).toContain(`trailer line "Bead: ${BEAD}"`);
});
