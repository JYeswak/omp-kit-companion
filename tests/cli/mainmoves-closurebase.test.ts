// Affected-test source dependencies: src/pr-dispatch.ts, src/pr.ts
import { expect, mock, onTestFinished, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { runSync } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";

const repoRoot = resolve(import.meta.dir, "../..");
const decoder = new TextDecoder();
const CI = ".github/workflows/ci.yml";

function git(cwd: string, args: string[]): string {
	const run = runSync(["git", "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", "-c", "core.hooksPath=/dev/null", ...args],
		{ cwd, deadline_s: fixtureDeadlineS(20), max_output_bytes: 1 << 20 });
	if (run.rc !== 0) throw new Error(`git ${args.join(" ")} -> ${String(run.rc)}: ${decoder.decode(run.stderr)}`);
	return decoder.decode(run.stdout);
}

function workflow(label: string): string {
	return `name: CI
on:
  pull_request:
jobs:
  fast-tests:
    steps:
      - run: echo ${label}
`;
}

function ghStub(fakeBin: string, head: string, rows: unknown[]): string {
	const script = join(fakeBin, "gh");
	const list = JSON.stringify([{ number: 7, url: "https://example.invalid/pr/7", headRefOid: head }]);
	const view = JSON.stringify({ headRefOid: head, baseRefName: "main", url: "https://example.invalid/pr/7", headRefName: "wip/fixture" });
	writeFileSync(script, [
		"#!/bin/sh",
		`if [ "$1 $2" = "pr list" ]; then cat <<'JSON'\n${list}\nJSON\nexit 0; fi`,
		`if [ "$1 $2" = "pr view" ]; then cat <<'JSON'\n${view}\nJSON\nexit 0; fi`,
		`if [ "$1 $2" = "pr checks" ]; then cat <<'JSON'\n${JSON.stringify(rows)}\nJSON\nexit 0; fi`,
		"exit 1",
		"",
	].join("\n"));
	chmodSync(script, 0o755);
	return script;
}

type Mode = "ordinary" | "workflow-edit" | "earlier-commit-edit" | "push-only" | "equals-main";

/** A stale branch cut before main changed CI, with the provider's ordinary green check rows. */
function closureFixture(mode: Mode, rows: unknown[] = [
	{ name: "fast-tests", state: "SUCCESS", bucket: "pass", workflow: "ci.yml", event: "pull_request" },
]): { work: string; head: string; gh: string } {
	const root = ownedTmp(`mainmoves-closurebase-${mode}`).path;
	const work = join(root, "repo");
	mkdirSync(join(work, ".github", "workflows"), { recursive: true });
	mkdirSync(join(root, "bin"), { recursive: true });
	git(work, ["init", "-q", "-b", "main"]);
	git(work, ["remote", "add", "origin", "https://github.com/JYeswak/omp-kit-companion.git"]);
	writeFileSync(join(work, CI), workflow("base"));
	writeFileSync(join(work, "product.txt"), "base\n");
	git(work, ["add", "-A"]);
	git(work, ["commit", "-q", "-m", "fixture: base"]);
	const base = git(work, ["rev-parse", "HEAD"]).trim();

	git(work, ["switch", "-q", "-c", "wip/fixture", base]);
	if (mode === "workflow-edit") {
		writeFileSync(join(work, CI), workflow("candidate edit"));
		git(work, ["add", CI]);
		git(work, ["commit", "-q", "-m", "fixture: candidate edits the workflow"]);
	} else if (mode === "earlier-commit-edit") {
		writeFileSync(join(work, CI), workflow("candidate edit"));
		git(work, ["add", CI]);
		git(work, ["commit", "-q", "-m", "fixture: earlier candidate edits the workflow"]);
		writeFileSync(join(work, "product.txt"), "candidate\n");
		git(work, ["add", "product.txt"]);
		git(work, ["commit", "-q", "-m", "fixture: tip edits only product"]);
	} else if (mode === "equals-main") {
		writeFileSync(join(work, "product.txt"), "candidate\n");
		git(work, ["add", "product.txt"]);
		git(work, ["commit", "-q", "-m", "fixture: candidate edits product"]);
	} else {
		writeFileSync(join(work, "product.txt"), "candidate\n");
		git(work, ["add", "product.txt"]);
		git(work, ["commit", "-q", "-m", "fixture: candidate edits product"]);
	}
	const branchHead = git(work, ["rev-parse", "HEAD"]).trim();

	git(work, ["switch", "-q", "main"]);
	writeFileSync(join(work, CI), workflow("main update"));
	git(work, ["add", CI]);
	git(work, ["commit", "-q", "-m", "fixture: main updates the workflow"]);
	git(work, ["update-ref", "refs/remotes/origin/main", git(work, ["rev-parse", "HEAD"]).trim()]);

	let head = branchHead;
	if (mode === "equals-main") {
		git(work, ["switch", "-q", "wip/fixture"]);
		writeFileSync(join(work, CI), workflow("main update"));
		git(work, ["add", CI]);
		git(work, ["commit", "-q", "-m", "fixture: candidate carries main closure"]);
		head = git(work, ["rev-parse", "HEAD"]).trim();
		git(work, ["switch", "-q", "main"]);
	}
	return { work, head, gh: ghStub(join(root, "bin"), head, rows) };
}

async function prCiForFixture(f: { work: string; head: string; gh: string }) {
	const plantedPath = process.env.MAINMOVES_CLOSUREBASE_PARENT;
	if (plantedPath !== undefined) {
		const current = await import("../../src/pr-dispatch.ts");
		const planted = await import(plantedPath);
		mock.module(join(repoRoot, "src/pr-dispatch.ts"), () => planted);
		onTestFinished(() => mock.module(join(repoRoot, "src/pr-dispatch.ts"), () => current));
	}
	const pr = await import("../../src/pr.ts");
	const saved = process.env.OMP_KIT_GH;
	process.env.OMP_KIT_GH = f.gh;
	try {
		return pr.prCiForCommit(f.work, f.head);
	} finally {
		if (saved === undefined) delete process.env.OMP_KIT_GH;
		else process.env.OMP_KIT_GH = saved;
	}
}

test("MAINMOVES closurebase ordinary: a stale non-gate PR takes ordinary green on the exact head", async () => {
	const f = closureFixture("ordinary");
	const verdict = await prCiForFixture(f);
	expect(verdict.state, JSON.stringify(verdict)).toBe("green");
	expect(verdict.sha).toBe(f.head);
});

test("MAINMOVES closurebase workflow-edit: a tip workflow edit stays a prior-policy transition", async () => {
	const f = closureFixture("workflow-edit");
	const verdict = await prCiForFixture(f);
	expect(verdict.state, JSON.stringify(verdict)).not.toBe("green");
	expect(verdict.detail).toContain(`${CI} differs`);
	expect(verdict.detail).toContain("prior-policy");
});

test("MAINMOVES closurebase earlier-commit-edit: an earlier workflow edit in the range stays a transition", async () => {
	const f = closureFixture("earlier-commit-edit");
	const verdict = await prCiForFixture(f);
	expect(verdict.state, JSON.stringify(verdict)).not.toBe("green");
	expect(verdict.detail).toContain(`${CI} differs`);
	expect(verdict.detail).toContain("prior-policy");
});

test("MAINMOVES closurebase push-only: a stale ordinary head with only a push success stays pending", async () => {
	const f = closureFixture("push-only", [
		{ name: "fast-tests", state: "SUCCESS", bucket: "pass", workflow: "ci.yml", event: "push" },
	]);
	const verdict = await prCiForFixture(f);
	expect(verdict.state, JSON.stringify(verdict)).toBe("pending");
	expect(verdict.detail).toContain("have not reported a check");
});

test("MAINMOVES closurebase equals-main: a head carrying main's exact closure gets ordinary green", async () => {
	const f = closureFixture("equals-main");
	const verdict = await prCiForFixture(f);
	expect(verdict.state, JSON.stringify(verdict)).toBe("green");
	expect(verdict.sha).toBe(f.head);
});
