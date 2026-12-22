import { afterAll, beforeAll, expect, jest, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { changeIdentity, writeApproval } from "../../src/approval-binding.ts";
import { run } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { acceptanceDigest } from "../../src/self-replay-receipt.ts";
import type { VerifyInput, VerifyResult } from "../../src/verify.ts";
import type * as VerifyModule from "../../src/verify.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { fakeBr, inReview, installFixtureIdentity, restoreFixtureIdentity, sh } from "./verify-fixture.ts";

// Exception to ts-no-dynamic-import: the specifier is genuinely runtime-selected —
// plant-parent.sh runs the planted case with VERIFY_MANIFEST_MODULE pointed at the
// parent commit's copy of src/verify.ts (which has no manifest-generation step),
// while the control uses the working tree's module.
const modPath = process.env.VERIFY_MANIFEST_MODULE ?? "../../src/verify.ts";
const mod = (await import(modPath)) as typeof VerifyModule;

jest.setTimeout(fixtureDeadlineS(15) * 1_000);
const scratch = ownedTmp("verify-export-manifest-test", process.env.GRADE_WAVE_SCRATCH === undefined
	? {} : { root: process.env.GRADE_WAVE_SCRATCH });
const base = scratch.path;
const callerStateHome = process.env.XDG_STATE_HOME;
beforeAll(() => {
	installFixtureIdentity();
	process.env.XDG_STATE_HOME = join(base, "state");
});
afterAll(() => {
	restoreFixtureIdentity();
	if (callerStateHome === undefined) delete process.env.XDG_STATE_HOME;
	else process.env.XDG_STATE_HOME = callerStateHome;
	scratch.cleanup();
});

// VERIFYMANIFEST1: MANIFEST.tsv is gitignored, so no committed tree has it; scripts/build-manifest.sh
// regenerates it. The export must run the generator (like fresh-gate.sh and commit-preflight.py do)
// before replaying boxes, or a box that reads MANIFEST.tsv fails ENOENT on a gap the candidate never made.
// Control: `bun test tests/cli/verify-export-manifest.test.ts -t VERIFYMANIFEST1` -> rc 0 (0 fail).
// Planted: `sh scripts/plant-parent.sh src/verify.ts VERIFY_MANIFEST_MODULE -- bun test
// tests/cli/verify-export-manifest.test.ts -t VERIFYMANIFEST1-planted` -> rc 1 (the parent module has
// no generation step, so the same replay fails ENOENT through the real verify path).
const KNOWN_ROW = "widget\taabbcc\ttripwire\ttestpack";
const GENERATOR = "#!/bin/sh\nprintf 'name\\tsha256\\tclass\\tpack\\n" + KNOWN_ROW + "\\n'\n";
const CHECK = "#!/bin/sh\nif [ ! -f MANIFEST.tsv ]; then echo MANIFEST_MISSING ENOENT; exit 1; fi\nif grep -q '^widget\taabbcc' MANIFEST.tsv; then echo MANIFEST_OK; else echo MANIFEST_WRONG; exit 1; fi\n";

async function manifestRepo(name: string): Promise<{ dir: string; sha: string }> {
	const dir = join(base, name);
	mkdirSync(join(dir, "scripts"), { recursive: true });
	writeFileSync(join(dir, ".gitignore"), "/MANIFEST.tsv\n");
	writeFileSync(join(dir, "scripts", "build-manifest.sh"), GENERATOR);
	writeFileSync(join(dir, "scripts", "check-manifest.sh"), CHECK);
	await sh(["git", "init", "-q", "-b", "main"], dir);
	await sh(["git", "-c", "user.name=t", "-c", "user.email=t@x", "add", "-A"], dir);
	await sh(["git", "-c", "user.name=t", "-c", "user.email=t@x", "commit", "-q", "-m", "fixture [test]"], dir);
	const origin = join(base, `${name}.origin.git`);
	await sh(["git", "init", "--bare", "-q", "-b", "main", origin], base);
	await sh(["git", "remote", "add", "origin", origin], dir);
	await sh(["git", "push", "-q", "origin", "HEAD:main"], dir);
	return { dir, sha: (await sh(["git", "rev-parse", "HEAD"], dir)).trim() };
}

/** verifyFixture's approval preamble, but the replay runs through the module under test
 * (the working tree's verify.ts, or the parent's copy under plant-parent.sh). */
async function verifyWithModule(input: VerifyInput): Promise<VerifyResult> {
	const env: Record<string, string> = { ...(input.env ?? {}) };
	if (input.dryRun === true || input.selfReplay === true) return mod.verifyBead({ ...input, env });
	if (env.XDG_STATE_HOME === undefined || env.XDG_STATE_HOME === "") env.XDG_STATE_HOME = process.env.XDG_STATE_HOME ?? "";
	const bin = env.BR_REAL ?? "br";
	const shown = await run([bin, "show", input.bead, "--json"], { cwd: input.trackerRepo ?? input.repo, deadline_s: fixtureDeadlineS(30), env: { ...process.env, ...env } as Record<string, string> });
	if (shown.rc === 0) {
		try {
			const doc: unknown = JSON.parse(new TextDecoder().decode(shown.stdout));
			const row = (Array.isArray(doc) ? doc[0] : doc) as Record<string, unknown> | null;
			const acceptance = row !== null && typeof row === "object" && typeof row.acceptance_criteria === "string" ? row.acceptance_criteria : "";
			if (acceptance !== "") {
				const identity = changeIdentity(input.repo, input.exportSha, { ...process.env, ...env } as Record<string, string>);
				if (identity !== null) writeApproval({ ...process.env, ...env } as Record<string, string>, {
					schema: 1, bead: input.bead, export: identity.commit, tree: identity.tree, patch_sha256: identity.patch_sha256,
					acceptance_sha256: acceptanceDigest(mod.parseBoxes(acceptance)), approved_classes: [...identity.classes],
					reviewer: "Reviewer", time: new Date().toISOString(),
				});
			}
		} catch { /* an unreadable fixture row leaves the close to refuse */ }
	}
	return mod.verifyBead({ ...input, env });
}

test("VERIFYMANIFEST1 control: verify replays the export with a generated MANIFEST.tsv and closes", async () => {
	const { dir, sha } = await manifestRepo("manifest-control");
	const br = fakeBr(inReview("- [ ] [a] [build] `sh scripts/check-manifest.sh` -> MANIFEST_OK"));
	const res = await verifyWithModule({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: br.env });
	expect(res.replays.map(r => [r.letter, r.pass])).toEqual([["a", true]]);
	expect(res.code).toBe("CLOSED");
	expect(br.state().status).toBe("closed");
}, fixtureDeadlineS(60) * 1_000);

test("VERIFYMANIFEST1-planted: without the generation step the same replay fails ENOENT on MANIFEST.tsv", async () => {
	// Same assertions as the control: under plant-parent.sh the module under test is the parent
	// verify.ts, which has no generation step, so the box fails ENOENT and this test fails (rc 1).
	const { dir, sha } = await manifestRepo("manifest-planted");
	const br = fakeBr(inReview("- [ ] [a] [build] `sh scripts/check-manifest.sh` -> MANIFEST_OK"));
	const res = await verifyWithModule({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: br.env });
	expect(res.replays.map(r => [r.letter, r.pass])).toEqual([["a", true]]);
	expect(res.code).toBe("CLOSED");
}, fixtureDeadlineS(60) * 1_000);
