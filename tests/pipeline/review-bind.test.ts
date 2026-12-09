/**
 * REVIEWBIND1 (ompkit-7dn2l): the review binds the bytes it judges.
 * builderStation binds when the builder finishes, but a resume (or any
 * commit after that bind) can move the judged bytes. reviewerStation
 * rebinds via bindDiffHash immediately before spawning the reviewer.
 *
 * These tests prove the rebind half: an unreadable candidate refuses rather
 * than binding nothing, and the bound hash always reflects the current bytes
 * (a post-commit rebind admits). identity-fill.test.ts kit-idf5 proves the
 * refuse half: a reviewer that judged other bytes is still refused.
 *
 * The module under test is loaded through PIPELINE_MODULE so the planted box
 * can point this same test at the parent commit's src/bead-pipeline.ts, where
 * bindDiffHash does not exist yet.
 */
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type * as PipelineExports from "../../src/bead-pipeline.ts";
import { run as kitRun } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";

type PipelineModule = typeof PipelineExports;
// Dynamic: the specifier is runtime-selected so a planted run can load the parent commit's module.
const mod = (await import(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts")) as PipelineModule;

const env = process.env as unknown as Record<string, string>;
const decode = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

// One git runner for every call site: same hooks-off config, same deadline.
async function git(cwd: string, ...args: string[]): Promise<string> {
	const done = await kitRun(["git", ...args], {
		cwd,
		env: { ...env, GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.hooksPath", GIT_CONFIG_VALUE_0: "" },
		deadline_s: fixtureDeadlineS(60),
	});
	if (done.rc !== 0) throw new Error(`git ${args.join(" ")} exited ${String(done.rc)}: ${decode(done.stderr).slice(0, 200)}`);
	return decode(done.stdout).trim();
}

async function freshRepo(): Promise<{ dir: string; parent: string }> {
	const dir = ownedTmp("reviewbind").path;
	await git(dir, "init", "-b", "main", "-q");
	await git(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q", "--allow-empty", "-m", "c0");
	return { dir, parent: await git(dir, "rev-parse", "HEAD") };
}

async function commitFile(dir: string, name: string, body: string, message: string): Promise<string> {
	writeFileSync(join(dir, name), body);
	await git(dir, "add", ".");
	await git(dir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", message);
	return git(dir, "rev-parse", "HEAD");
}

// Three call sites hash the same fresh-diff bytes; one name keeps them in lockstep.
const digest = (bytes: Uint8Array): string => createHash("sha256").update(bytes).digest("hex");

async function freshDiff(dir: string, parent: string, candidate: string): Promise<Uint8Array> {
	const done = await kitRun(["git", "diff", "--full-index", "--binary", parent, candidate, "--"], { cwd: dir, env, deadline_s: fixtureDeadlineS(60) });
	expect(done.rc).toBe(0);
	return done.stdout;
}

test("bindDiffHash reflects the current bytes: a post-commit rebind admits", async () => {
	const { dir, parent } = await freshRepo();
	const c1 = await commitFile(dir, "work.txt", "one\n", "c1");
	const h1 = await mod.bindDiffHash(env, dir, parent, c1, 60);
	expect(h1).toBe(digest(await freshDiff(dir, parent, c1)));

	// A commit after the first bind moves the judged bytes; the rebind follows.
	const c2 = await commitFile(dir, "work.txt", "one\ntwo\n", "c2");
	const h2 = await mod.bindDiffHash(env, dir, parent, c2, 60);
	expect(h2).not.toBe(h1);
	expect(h2).toBe(digest(await freshDiff(dir, parent, c2)));
}, fixtureDeadlineS(120) * 1000);

test("bindDiffHash on an unreadable candidate refuses instead of binding nothing", async () => {
	const { dir, parent } = await freshRepo();
	let code = "";
	try {
		await mod.bindDiffHash(env, dir, parent, "deadbeef".repeat(8), 60);
	} catch (error) {
		if (error && typeof error === "object" && "code" in error) code = String(error.code);
		else code = String(error);
	}
	expect(code).toBe("CANDIDATE_DIFF_UNREADABLE");
}, fixtureDeadlineS(60) * 1000);
