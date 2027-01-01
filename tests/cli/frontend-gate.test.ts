// FRONTENDGATE1 (ompkit-ljtuu6): the front-end gate refuses a front end that skipped the
// frontend-foundations skill at admission, land and verify; binds the candidate's served build
// to the exact digest the checker seals; and its only bypass is a Joshua decision id recorded
// on the bead. The digest is cross-checked against the real checker, the oracle for the algorithm.
import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import type { FrontendGateLedger } from "../../src/frontend-gate.ts";
import { gitFrontendTree } from "../../src/frontend-gate-tree.ts";
// The planted-parent seam: scripts/plant-parent.sh rewrites this env var to the parent copy of
// frontend-gate.ts, which does not exist there, so each planted box reddens with an assertion.
// The catch keeps the failure inside a test (a top-level import error would leave no `(fail)` line
// for verify's witness judge). The dynamic import is required: the specifier is runtime-selected.
const gate = await import(process.env.FRONTEND_GATE_MODULE ?? "../../src/frontend-gate.ts").catch(() => null);
const {
	assessFrontendAdmission,
	assessFrontendLand,
	digestFrontendBuild,
	dirTree,
	frontendBreakGlassId,
	frontendBreakGlassIdsInRecord,
	frontendBreakGlassInRecord,
	frontendCriteriaDigest,
	frontendVerifyGate,
	snapshotFrontend,
} = gate ?? ({} as NonNullable<typeof gate>);
import { makeHarness } from "../pipeline/harness.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";
import { command } from "./private-index-land.helpers.ts";
import { exactParentSetup, type ExactParentSetup } from "./land-exact-parent.helpers.ts";

const IDS = Array.from({ length: 30 }, (_, index) => `F${String(index)}`);
// The checker runs verifiers itself; the bound rides the shared fixture deadline, never a literal.
const VERIFIER_TIMEOUT_MS = Math.ceil(fixtureDeadlineS(2) * 1000);
const PASS_ARGV = ["true"];

function write(root: string, path: string, body: string | Buffer): void {
	mkdirSync(dirname(join(root, path)), { recursive: true });
	writeFileSync(join(root, path), body);
}

function storyBlock(): Record<string, unknown> {
	const beat = (finding: string) => ({
		finding, evidence: "ledger row + sha", turningPoint: "owner decided", cost: "one day", visual: "before/after panel",
	});
	return { thesis: "A thin front end earns trust before it ships.", beats: [beat("probe moved"), beat("copy shortened"), beat("price rewritten")] };
}

function foundations(overrides: { story?: unknown | false; foundations?: Record<string, unknown>; buildDir?: string; questions?: unknown } = {}): Buffer {
	const doc: Record<string, unknown> = { version: 1, buildDir: overrides.buildDir ?? "dist" };
	if (overrides.story !== false) doc.story = overrides.story ?? storyBlock();
	doc.questionsNotAsked = overrides.questions ?? [{ question: "who signs in first?", answer: "not relevant: single-owner tool" }];
	doc.foundations = overrides.foundations ?? Object.fromEntries(IDS.map((id) => [id, { choice: "default", verifier: { argv: PASS_ARGV, timeoutMs: VERIFIER_TIMEOUT_MS } }]));
	return Buffer.from(JSON.stringify(doc, null, 2));
}

function sealed(buildDigest: string, criteriaDigest: string, resultsOverride: Record<string, unknown> = {}): Buffer {
	const results = Object.fromEntries(IDS.map((id) => [id, { kind: "verifier", argv: PASS_ARGV, exit: 0, outputSha256: "sha256:0" }]));
	Object.assign(results, resultsOverride);
	return Buffer.from(JSON.stringify({ version: 1, check: "frontend-foundations check.mjs", buildDir: "dist", buildDigest, criteriaDigest, buildFiles: 1, results }, null, 2));
}

function digestOf(html: string): string {
	return digestFrontendBuild([{ path: "index.html", bytes: Buffer.from(html) }]);
}

/** A repo whose served build is one committed file, with decisions (story) and sealed evidence for the current bytes. */
function admittedRepo(root: string, opts: { story?: unknown | false } = {}): { buildDigest: string; criteriaDigest: string } {
	const html = "<!doctype html><title>one</title>\n";
	write(root, "dist/index.html", html);
	const doc = foundations(opts);
	write(root, "frontend.foundations.json", doc);
	const buildDigest = digestOf(html);
	const criteriaDigest = frontendCriteriaDigest(doc);
	write(root, "frontend.evidence.json", sealed(buildDigest, criteriaDigest));
	return { buildDigest, criteriaDigest };
}

function gitIn(cwd: string, args: string[]): string {
	const done = runFixture(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args], {
		cwd, env: { ...process.env, GIT_CEILING_DIRECTORIES: dirname(cwd) }, floor_s: fixtureDeadlineS(60), label: "git",
	});
	expect(done.rc, new TextDecoder().decode(done.stderr)).toBe(0);
	return new TextDecoder().decode(done.stdout).trim();
}

/** Commit the btp-hero-shaped decisions file (all 30 foundations and questions, no story block) with valid digests. */
function commitNoStoryCandidate(setup: ExactParentSetup, branch: string): string {
	const html = "<!doctype html><title>decorative hero</title>\n";
	const doc = foundations({ story: false });
	gitIn(setup.work, ["switch", "-q", "-c", branch, setup.base]);
	write(setup.work, "dist/index.html", html);
	write(setup.work, "site/index.html", html);
	write(setup.work, "frontend.foundations.json", doc);
	write(setup.work, "frontend.evidence.json", sealed(digestOf(html), frontendCriteriaDigest(doc)));
	gitIn(setup.work, ["add", "--", "dist/index.html", "site/index.html", "frontend.foundations.json", "frontend.evidence.json"]);
	gitIn(setup.work, ["commit", "-q", "-m", "feat(site): decorative hero [test]\n\nBead: ompkit-ljtuu6"]);
	const sha = gitIn(setup.work, ["rev-parse", "HEAD"]);
	gitIn(setup.work, ["switch", "-q", "main"]);
	return sha;
}

function frontendHolds(paths: readonly string[]): { agent: string; path: string; exclusive: boolean; remaining_seconds: number }[] {
	return paths.map((path) => ({ agent: "DarkFern", path, exclusive: true, remaining_seconds: 3600 }));
}

function gitFrontendFixture(root: string): { sha: string } {
	const html = "<!doctype html><title>served</title><main><h1>The work got easy. The proof became the work.</h1></main>\n";
	write(root, "dist/index.html", html);
	write(root, "dist/assets/app.js", "console.log('front end');\n");
	write(root, ".gitignore", "dist/local-*.js\n");
	write(root, "frontend.foundations.json", foundations());
	gitIn(root, ["init", "-q"]);
	gitIn(root, ["add", "--", ".gitignore", "dist/index.html", "dist/assets/app.js", "frontend.foundations.json"]);
	gitIn(root, ["commit", "-q", "-m", "feat(site): frontend fixture [test]\n\nBead: ompkit-iaqkfl"]);
	return { sha: gitIn(root, ["rev-parse", "HEAD"]) };
}

function writeFrontendEvidence(root: string, evidencePath: string): { rc: number | null; text: string } {
	const cli = join(import.meta.dir, "../../src/cli.ts");
	const result = runFixture(["bun", "run", "--no-env-file", "--config=/dev/null", cli, "frontend", "check", "--in", join(root, "frontend.foundations.json"), "--write-evidence", evidencePath], {
		cwd: root, floor_s: fixtureDeadlineS(60), label: "frontend-check-evidence",
	});
	const decoder = new TextDecoder();
	return { rc: result.rc, text: decoder.decode(result.stdout) + "\n" + decoder.decode(result.stderr) };
}

/** One front end's own record trio under `dir`, with a served build whose digest matches its sealed evidence. */
function appFrontendRecord(root: string, dir: string, opts: { stale?: boolean } = {}): { buildDigest: string; criteriaDigest: string } {
	const html = `<!doctype html><title>${dir}</title><main><h1>The work got easy. The proof became the work.</h1></main>\n`;
	write(root, `${dir}/dist/index.html`, html);
	const doc = foundations();
	write(root, `${dir}/frontend.foundations.json`, doc);
	const buildDigest = digestFrontendBuild([{ path: "index.html", bytes: Buffer.from(html) }]);
	const criteriaDigest = frontendCriteriaDigest(doc);
	write(root, `${dir}/frontend.evidence.json`, sealed(buildDigest, criteriaDigest));
	if (opts.stale === true) {
		write(root, `${dir}/dist/index.html`, `<!doctype html><title>${dir} moved</title><main><h1>The work got easy. The proof became the work.</h1></main>\n`);
	}
	return { buildDigest, criteriaDigest };
}

test("evidence-tracked: write-evidence hashes the candidate's tracked build files and names git-ignored files as not covered", async () => {
	const root = ownedTmp("fg-evidence-tracked").path;
	const { sha } = gitFrontendFixture(root);
	write(root, "dist/local-debug.js", "ignored on disk\n");
	const evidencePath = join(root, "frontend.evidence.json");
	const ran = writeFrontendEvidence(root, evidencePath);
	expect(ran.rc, ran.text).toBe(0);
	expect(ran.text).toContain("not covered:");
	expect(ran.text).toContain("dist/local-debug.js");
	expect(ran.text).toContain("git-ignored");
	const evidence = JSON.parse(readFileSync(evidencePath, "utf8")) as { buildDigest: string; buildFiles: number; notCovered?: string[] };
	const landSnapshot = await snapshotFrontend(gitFrontendTree(root, sha, process.env, 30));
	const landDigest = digestFrontendBuild(landSnapshot.buildFiles ?? []);
	expect(evidence.buildDigest).toBe(landDigest);
	expect(evidence.buildFiles).toBe(2);
	expect(evidence.notCovered ?? []).toEqual([expect.stringContaining("dist/local-debug.js")]);
}, fixtureDeadlineS(180) * 1000);

test("evidence-planted: an ignored file on disk does not change the digest while a changed tracked file does", () => {
	const root = ownedTmp("fg-evidence-planted").path;
	gitFrontendFixture(root);
	const evidencePath = join(root, "frontend.evidence.json");
	const readDigest = (): { digest: string; files: number; text: string; notCovered: string[] } => {
		const ran = writeFrontendEvidence(root, evidencePath);
		expect(ran.rc, ran.text).toBe(0);
		const evidence = JSON.parse(readFileSync(evidencePath, "utf8")) as { buildDigest: string; buildFiles: number; notCovered?: string[] };
		return { digest: evidence.buildDigest, files: evidence.buildFiles, text: ran.text, notCovered: evidence.notCovered ?? [] };
	};
	const before = readDigest();
	write(root, "dist/local-debug.js", "first ignored\n");
	const modified = readDigest();
	expect(modified.digest).toBe(before.digest);
	expect(modified.text).toContain("dist/local-debug.js");
	write(root, "dist/local-debug.js", "changed ignored bytes\n");
	write(root, "dist/local-extra.js", "new ignored\n");
	const planted = readDigest();
	expect(planted.digest).toBe(before.digest);
	expect(planted.notCovered.some((line) => line.includes("dist/local-extra.js"))).toBe(true);
	const changedHtml = "<!doctype html><title>served</title><main><h1>The work got easy. The proof became the work.</h1><p>changed</p></main>\n";
	write(root, "dist/index.html", changedHtml);
	const changed = readDigest();
	expect(changed.digest).not.toBe(before.digest);
	expect(changed.digest).toBe(digestFrontendBuild([
		{ path: "index.html", bytes: Buffer.from(changedHtml) },
		{ path: "assets/app.js", bytes: Buffer.from("console.log('front end');\n") },
	]));
}, fixtureDeadlineS(240) * 1000);

test("per-front-end-control: the gate resolves each record by changed paths; A passes while B is stale and only B refuses naming A's own missing record", async () => {
	const root = ownedTmp("fg-per-front-end").path;
	const lead = appFrontendRecord(root, "lead-desk");
	appFrontendRecord(root, "time-clock", { stale: true });
	const snapshot = await snapshotFrontend(dirTree(root));
	const admitted = await assessFrontendAdmission(snapshot, ["lead-desk/dist/index.html"], { where: "the parent" });
	expect(admitted.ok).toBe(true);
	if (admitted.ok) {
		expect(admitted.applies).toBe(true);
		expect(admitted.buildDigest).toBe(lead.buildDigest);
		expect(admitted.touched).toEqual(["lead-desk/dist/index.html"]);
	}
	const staleB = await assessFrontendLand(snapshot, ["time-clock/dist/index.html"], { where: "the candidate" });
	expect(staleB.ok).toBe(false);
	if (!staleB.ok) {
		expect(staleB.code).toBe("LAND_FRONTEND_GATE");
		expect(staleB.step).toBe("build");
	}
	const onlyB = ownedTmp("fg-only-b").path;
	appFrontendRecord(onlyB, "time-clock");
	const refusedA = await assessFrontendLand(await snapshotFrontend(dirTree(onlyB)), ["lead-desk/dist/page.html"], { where: "the candidate" });
	expect(refusedA.ok).toBe(false);
	if (!refusedA.ok) {
		expect(refusedA.code).toBe("LAND_FRONTEND_GATE");
		expect(refusedA.step).toBe("story");
		expect(refusedA.detail).toContain("lead-desk/frontend.foundations.json");
		expect(refusedA.detail).not.toContain("time-clock");
		expect(refusedA.touched).toEqual(["lead-desk/dist/page.html"]);
	}
}, fixtureDeadlineS(180) * 1000);

test("per-front-end-planted: app A changed with only app B record refuses naming A's own missing record; A's own valid record passes while B is stale", async () => {
	const onlyB = ownedTmp("fg-per-front-end-planted-b").path;
	appFrontendRecord(onlyB, "time-clock");
	const missing = await assessFrontendLand(await snapshotFrontend(dirTree(onlyB)), ["lead-desk/dist/index.html"], { where: "the candidate" });
	expect(missing.ok).toBe(false);
	if (!missing.ok) {
		expect(missing.detail).toContain("lead-desk/frontend.foundations.json");
		expect(missing.detail).not.toContain("time-clock");
	}
	const root = ownedTmp("fg-per-front-end-planted").path;
	const lead = appFrontendRecord(root, "lead-desk");
	appFrontendRecord(root, "time-clock", { stale: true });
	const snapshot = await snapshotFrontend(dirTree(root));
	const passed = await assessFrontendLand(snapshot, ["lead-desk/dist/index.html"], { where: "the candidate" });
	expect(passed.ok).toBe(true);
	if (passed.ok) expect(passed.buildDigest).toBe(lead.buildDigest);
}, fixtureDeadlineS(180) * 1000);

test("admit refuses: missing steps are named, repo globs are honored, and the conveyor refuses before any spawn", async () => {
	const root = ownedTmp("fg-admit").path;
	const empty = await snapshotFrontend(dirTree(root));
	const missing = await assessFrontendAdmission(empty, ["site/index.html", "src/app.ts"], { where: "the parent abc1234" });
	expect(missing.ok).toBe(false);
	if (missing.ok) return;
	expect(missing.code).toBe("frontend-gate");
	expect(missing.step).toBe("story");
	expect(missing.detail).toContain("site/index.html");
	expect(missing.detail).toContain("site/**"); // the declared glob set is named in the refusal
	// Story block present, but the questions-not-asked pass was skipped.
	write(root, "frontend.foundations.json", foundations({ questions: [] }));
	const unasked = await assessFrontendAdmission(await snapshotFrontend(dirTree(root)), ["web/page.tsx"], { where: "the parent" });
	expect(unasked.ok).toBe(false);
	if (!unasked.ok) expect(unasked.step).toBe("questions");
	// One foundation left undecided: the refusal names that id.
	const partial = Object.fromEntries(IDS.filter((id) => id !== "F7").map((id) => [id, { choice: "default", verifier: { argv: PASS_ARGV, timeoutMs: VERIFIER_TIMEOUT_MS } }]));
	write(root, "frontend.foundations.json", foundations({ foundations: partial }));
	const gap = await assessFrontendAdmission(await snapshotFrontend(dirTree(root)), ["web/page.tsx"], { where: "the parent" });
	expect(gap.ok).toBe(false);
	if (!gap.ok) {
		expect(gap.step).toBe("F7");
		expect(gap.detail).toContain("foundation F7");
	}
	// All decided but the check was never run at this revision.
	write(root, "frontend.foundations.json", foundations());
	const unrun = await assessFrontendAdmission(await snapshotFrontend(dirTree(root)), ["web/page.tsx"], { where: "the parent" });
	expect(unrun.ok).toBe(false);
	if (!unrun.ok) expect(unrun.step).toBe("evidence");
	// A repo narrows its globs: src/app.tsx is outside the gate, public/landing.html is inside and named.
	write(root, ".omp/frontend.toml", 'globs = ["public/**"]\n');
	const narrowed = await snapshotFrontend(dirTree(root));
	expect((await assessFrontendAdmission(narrowed, ["src/app.tsx"], { where: "the parent" })).ok).toBe(true);
	const publicPath = await assessFrontendAdmission(narrowed, ["public/landing.html"], { where: "the parent" });
	expect(publicPath.ok).toBe(false);
	if (!publicPath.ok) {
		expect(publicPath.detail).toContain(".omp/frontend.toml");
		expect(publicPath.detail).toContain("public/**");
	}
	// The real conveyor: a bead touching site/index.html is refused BLOCKED:frontend-gate before any checkout or builder spawn.
	const h = await makeHarness();
	h.mkBead("kit-fgadmit", { paths: "site/index.html" });
	const run = await h.run("run", { "--bead": "kit-fgadmit", "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, "--board-channel": "testchan" });
	expect(run.data["state"]).toBe("BLOCKED:frontend-gate");
	expect(String(run.data["detail"])).toContain("story");
	expect(h.calls("ovnfs").some((line) => line.startsWith("ovnfs new"))).toBe(false);
}, fixtureDeadlineS(180) * 1000);

test("control admits: complete decisions with a story block and sealed evidence admit, and non-front-end paths stay outside", async () => {
	const root = ownedTmp("fg-control").path;
	const { buildDigest } = admittedRepo(root);
	const snapshot = await snapshotFrontend(dirTree(root));
	const verdict = await assessFrontendAdmission(snapshot, ["src/app.ts", "site/index.html"], { where: "the parent" });
	expect(verdict.ok).toBe(true);
	if (!verdict.ok) return;
	expect(verdict.applies).toBe(true);
	expect(verdict.buildDigest).toBe(buildDigest);
	expect(verdict.breakGlass).toBeNull();
	const unrelated = await assessFrontendAdmission(snapshot, ["src/bead-pipeline.ts", "docs/readme.md"], { where: "the parent" });
	expect(unrelated.ok).toBe(true);
	if (unrelated.ok) expect(unrelated.applies).toBe(false);
	// The same bead shape in a fixture whose parent carries a valid decisions file is admitted by the conveyor.
	const html = "<!doctype html><title>control</title>\n";
	const doc = foundations();
	const files = {
		"dist/index.html": html,
		"frontend.foundations.json": doc.toString("utf8"),
		"frontend.evidence.json": sealed(digestOf(html), frontendCriteriaDigest(doc)).toString("utf8"),
	};
	const h = await makeHarness({ files });
	h.mkBead("kit-fgctrl", { paths: "site/index.html src/work.txt tests/work.test.txt" });
	const run = await h.run("run", { "--bead": "kit-fgctrl", "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, "--board-channel": "testchan" });
	expect(String(run.data["state"]), JSON.stringify(run.data)).not.toBe("BLOCKED:frontend-gate");
	expect(String(run.data["state"]).split(" ")[0], JSON.stringify(run.data)).toBe("CLOSED");
	expect(h.calls("ovnfs").length).toBeGreaterThan(0);
}, fixtureDeadlineS(240) * 1000);

test("land refuses: the btp-hero da03d29556 decisions file (no story block) is refused naming the missing step", async () => {
	const root = ownedTmp("fg-nostory").path;
	admittedRepo(root, { story: false });
	const verdict = await assessFrontendLand(await snapshotFrontend(dirTree(root)), ["site/index.html"], { where: "the candidate da03d29556" });
	expect(verdict.ok).toBe(false);
	if (!verdict.ok) {
		expect(verdict.code).toBe("LAND_FRONTEND_GATE");
		expect(verdict.step).toBe("story");
		expect(verdict.detail).toContain("story");
		expect(verdict.detail).toContain("site/**");
	}
	// The questions and foundation steps are named on the same shared predicate.
	write(root, "frontend.foundations.json", foundations({ questions: [] }));
	const noQuestions = await assessFrontendLand(await snapshotFrontend(dirTree(root)), ["site/index.html"], { where: "the candidate" });
	expect(noQuestions.ok).toBe(false);
	if (!noQuestions.ok) expect(noQuestions.step).toBe("questions");
	const missingF3 = Object.fromEntries(IDS.filter((id) => id !== "F3").map((id) => [id, { choice: "default", verifier: { argv: PASS_ARGV, timeoutMs: VERIFIER_TIMEOUT_MS } }]));
	write(root, "frontend.foundations.json", foundations({ foundations: missingF3 }));
	const noF3 = await assessFrontendLand(await snapshotFrontend(dirTree(root)), ["site/index.html"], { where: "the candidate" });
	expect(noF3.ok).toBe(false);
	if (!noF3.ok) expect(noF3.step).toBe("F3");
	// Real land: the candidate carries valid digests and all 30 foundations but no story block; land refuses it.
	const setup = exactParentSetup();
	const sha = commitNoStoryCandidate(setup, "btp-hero-shape");
	const paths = ["dist/index.html", "site/index.html", "frontend.foundations.json", "frontend.evidence.json"];
	const land = command(setup.work, ["--exact-parent", sha, "--apply", "--yes"], frontendHolds(paths), { amDir: setup.fakeBin, gitEnv: setup.env });
	expect(land.status).not.toBe(0);
	expect((land.body["errors"] as { code?: string }[] | undefined)?.[0]?.code).toBe("LAND_FRONTEND_GATE");
	const text = JSON.stringify(land.body);
	expect(text).toContain("missing step story");
	expect(text).toContain("site/index.html");
}, fixtureDeadlineS(180) * 1000);

test("digest: the module equals the real checker, and land and verify refuse stale digests and unapproved public surfaces", async () => {
	// Digest oracle: our build and criteria digests equal what the real checker seals.
	const root = ownedTmp("fg-digest").path;
	// HEADLINECHECK1: the served page carries a passing headline (the BTP
	// replacement) so the real checker's headline check stays green here.
	const html = "<!doctype html><title>served</title><main><h1>The work got easy. The proof became the work.</h1></main>\n";
	write(root, "dist/index.html", html);
	write(root, "dist/assets/app.js", "console.log('front end');\n");
	const doc = foundations();
	write(root, "frontend.foundations.json", doc);
	const cli = join(import.meta.dir, "../../src/cli.ts");
	const evidencePath = join(root, "sealed.evidence.json");
	const result = runFixture(["bun", "run", "--no-env-file", "--config=/dev/null", cli, "frontend", "check", "--in", join(root, "frontend.foundations.json"), "--write-evidence", evidencePath], {
		cwd: root, floor_s: fixtureDeadlineS(60), label: "frontend-check-evidence",
	});
	expect(result.rc, new TextDecoder().decode(result.stderr)).toBe(0);
	const evidence = JSON.parse(readFileSync(evidencePath, "utf8")) as { buildDigest: string; criteriaDigest: string };
	const ours = digestFrontendBuild([
		{ path: "index.html", bytes: Buffer.from(html) },
		{ path: "assets/app.js", bytes: Buffer.from("console.log('front end');\n") },
	]);
	expect(ours).toBe(evidence.buildDigest);
	expect(frontendCriteriaDigest(doc)).toBe(evidence.criteriaDigest);
	// Land: a moved build and an edited decisions file refuse against the sealed digests.
	const landRoot = ownedTmp("fg-digest-land").path;
	admittedRepo(landRoot);
	write(landRoot, "dist/index.html", "<!doctype html><title>two</title>\n");
	const moved = await assessFrontendLand(await snapshotFrontend(dirTree(landRoot)), ["site/index.html"], { where: "the candidate c0ffee" });
	expect(moved.ok).toBe(false);
	if (!moved.ok) {
		expect(moved.code).toBe("LAND_FRONTEND_GATE");
		expect(moved.step).toBe("build");
	}
	admittedRepo(landRoot);
	write(landRoot, "frontend.foundations.json", `${foundations().toString()}\n`);
	const edited = await assessFrontendLand(await snapshotFrontend(dirTree(landRoot)), ["site/index.html"], { where: "the candidate" });
	expect(edited.ok).toBe(false);
	if (!edited.ok) expect(edited.step).toBe("evidence");
	// A judgment item that claims PASS is a forged seal, never a decision.
	const forgedRepo = admittedRepo(landRoot);
	write(landRoot, "frontend.evidence.json", sealed(forgedRepo.buildDigest, forgedRepo.criteriaDigest, { F3: { kind: "judge", reason: "taste", status: "PASS" } }));
	const forged = await assessFrontendLand(await snapshotFrontend(dirTree(landRoot)), ["site/index.html"], { where: "the candidate" });
	expect(forged.ok).toBe(false);
	if (!forged.ok) expect(forged.step).toBe("F3");
	// An unrecognized surface fails closed instead of defaulting to private; inline comments and case parse properly.
	const surfaceRoot = ownedTmp("fg-surface-parse").path;
	admittedRepo(surfaceRoot);
	write(surfaceRoot, ".omp/frontend.toml", 'surface = "pubic"\n');
	const badSurface = await assessFrontendLand(await snapshotFrontend(dirTree(surfaceRoot)), ["site/index.html"], { where: "the candidate" });
	expect(badSurface.ok).toBe(false);
	if (!badSurface.ok) {
		expect(badSurface.step).toBe("config");
		expect(badSurface.detail).toContain("pubic");
	}
	write(surfaceRoot, ".omp/frontend.toml", 'surface = "Public" # landing page\n');
	const inlineSurface = await assessFrontendLand(await snapshotFrontend(dirTree(surfaceRoot)), ["site/index.html"], { where: "the candidate" });
	expect(inlineSurface.ok).toBe(false);
	if (!inlineSurface.ok) expect(inlineSurface.step).toBe("approval");
	// A public or client surface needs owner approval of the exact digests.
	for (const surface of ["public", "client"]) {
		const surfaceRoot = ownedTmp(`fg-approval-${surface}`).path;
		const client = admittedRepo(surfaceRoot);
		write(surfaceRoot, ".omp/frontend.toml", `surface = "${surface}"\n`);
		const noApproval = await assessFrontendLand(await snapshotFrontend(dirTree(surfaceRoot)), ["site/index.html"], { where: "the candidate" });
		expect(noApproval.ok).toBe(false);
		if (!noApproval.ok) expect(noApproval.step).toBe("approval");
		write(surfaceRoot, "frontend.approval.json", JSON.stringify({ decision: "approve", approver: "Joshua", buildDigest: "sha256:stale", criteriaDigest: client.criteriaDigest }));
		const wrong = await assessFrontendLand(await snapshotFrontend(dirTree(surfaceRoot)), ["site/index.html"], { where: "the candidate" });
		expect(wrong.ok).toBe(false);
		if (!wrong.ok) expect(wrong.detail).toContain("build");
		write(surfaceRoot, "frontend.approval.json", JSON.stringify({ decision: "approve", approver: "Joshua", buildDigest: client.buildDigest, criteriaDigest: client.criteriaDigest }));
		const approved = await assessFrontendLand(await snapshotFrontend(dirTree(surfaceRoot)), ["site/index.html"], { where: "the candidate" });
		expect(approved.ok).toBe(true);
		if (approved.ok) expect(approved.buildDigest).toBe(client.buildDigest);
	}
	// Verify: a candidate whose evidence does not bind its own build is refused before any verifier model call.
	const setup = exactParentSetup();
	const missingBr = join(setup.fakeBin, "fg-missing-br");
	writeFileSync(missingBr, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
	const env = { ...process.env, GIT_CEILING_DIRECTORIES: dirname(setup.work), PIPELINE_BR: missingBr };
	const commitVerify = (branch: string, current: string, sealedFor: string, opts: { surface?: string; approval?: "exact" | "wrong" } = {}): string => {
		gitIn(setup.work, ["switch", "-q", "-c", branch, setup.base]);
		const decisions = foundations();
		const files = ["frontend.foundations.json", "frontend.evidence.json", "dist/index.html", "site/index.html"];
		write(setup.work, "frontend.foundations.json", decisions);
		write(setup.work, "frontend.evidence.json", sealed(digestOf(sealedFor), frontendCriteriaDigest(decisions)));
		write(setup.work, "dist/index.html", current);
		write(setup.work, "site/index.html", current);
		if (opts.surface !== undefined) {
			write(setup.work, ".omp/frontend.toml", `surface = "${opts.surface}"\n`);
			files.push(".omp/frontend.toml");
		}
		if (opts.approval !== undefined) {
			write(setup.work, "frontend.approval.json", JSON.stringify({
				decision: "approve", approver: "Joshua", buildDigest: digestOf(current),
				criteriaDigest: frontendCriteriaDigest(decisions), ...(opts.approval === "wrong" ? { buildDigest: "sha256:stale" } : {}),
			}));
			files.push("frontend.approval.json");
		}
		gitIn(setup.work, ["add", "--", ...files]);
		gitIn(setup.work, ["commit", "-q", "-m", "feat(site): verify candidate [test]\n\nBead: ompkit-ljtuu6"]);
		return gitIn(setup.work, ["rev-parse", "HEAD"]);
	};
	const ledger: FrontendGateLedger = { bead: "ompkit-ljtuu6", repo: setup.work, parent: setup.base, paths: ["site/index.html"], events: [] };
	const stale = commitVerify("verify-stale", "<!doctype html><title>new</title>\n", "<!doctype html><title>old</title>\n");
	const verifyRefusal = await frontendVerifyGate(ledger, env, setup.work, stale, fixtureDeadlineS(60));
	expect(verifyRefusal).not.toBeNull();
	expect(String(verifyRefusal)).toContain("build");
	const valid = commitVerify("verify-valid", "<!doctype html><title>same</title>\n", "<!doctype html><title>same</title>\n");
	expect(await frontendVerifyGate(ledger, env, setup.work, valid, fixtureDeadlineS(60))).toBeNull();
	expect(ledger.frontendGate?.buildDigest ?? "").toMatch(/^sha256:/);
	// Verify enforces owner approval for a public/client surface too, not only land.
	const publicLedger: FrontendGateLedger = { bead: "ompkit-ljtuu6", repo: setup.work, parent: setup.base, paths: ["site/index.html"], events: [] };
	const publicNo = commitVerify("verify-public-none", "<!doctype html><title>pub</title>\n", "<!doctype html><title>pub</title>\n", { surface: "public" });
	const publicRefusal = await frontendVerifyGate(publicLedger, env, setup.work, publicNo, fixtureDeadlineS(60));
	expect(publicRefusal).not.toBeNull();
	expect(String(publicRefusal)).toContain("approval");
	const publicOk = commitVerify("verify-public-approved", "<!doctype html><title>pub2</title>\n", "<!doctype html><title>pub2</title>\n", { surface: "public", approval: "exact" });
	expect(await frontendVerifyGate(publicLedger, env, setup.work, publicOk, fixtureDeadlineS(60))).toBeNull();
}, fixtureDeadlineS(240) * 1000);

test("break-glass: only a Joshua decision id recorded on the bead bypasses, and the refusal names the declared glob set", async () => {
	expect(frontendBreakGlassId("feat: ship\n\nFrontend-Gate-Break-Glass: J-2026-12-18-03\nBead: ompkit-x\n")).toBe("J-2026-12-18-03");
	expect(frontendBreakGlassId("Frontend-Gate-Break-Glass: J-2026-12-18")).toBeNull(); // not the decision shape
	expect(frontendBreakGlassId("Frontend-Gate-Break-Glass: ticket-1234")).toBeNull();
	expect(frontendBreakGlassInRecord([{ description: "why\n\nFrontend-Gate-Break-Glass: J-2026-12-18-03\n" }])).toBe("J-2026-12-18-03");
	expect(frontendBreakGlassIdsInRecord({ description: "why\n\nFrontend-Gate-Break-Glass: J-2026-12-18-03\n", labels: ["Frontend-Gate-Break-Glass: J-2026-12-18-04"] }))
		.toEqual(["J-2026-12-18-03", "J-2026-12-18-04"]);
	const root = ownedTmp("fg-breakglass").path;
	write(root, ".omp/frontend.toml", 'globs = ["public/**"]\n');
	const snapshot = await snapshotFrontend(dirTree(root));
	const refused = await assessFrontendAdmission(snapshot, ["public/landing.html"], { where: "the parent" });
	expect(refused.ok).toBe(false);
	if (!refused.ok) expect(refused.detail).toContain("public/**");
	const bypassed = await assessFrontendAdmission(snapshot, ["public/landing.html"], { where: "the parent", breakGlassDecision: "J-2026-12-18-03" });
	expect(bypassed.ok).toBe(true);
	if (bypassed.ok) {
		expect(bypassed.breakGlass).toBe("J-2026-12-18-03");
		expect(bypassed.touched).toEqual(["public/landing.html"]);
	}
	// Land consults the bead record named by the Bead trailer: a commit-message marker alone never bypasses.
	const setup = exactParentSetup();
	const brCalls = join(setup.fakeBin, "fg-br-calls.log");
	const brRecord = join(setup.fakeBin, "fg-br-record.json");
	const fakeBr = join(setup.fakeBin, "fg-br");
	writeFileSync(brCalls, "");
	const writeFakeBr = (marked: boolean): void => {
		writeFileSync(brRecord, JSON.stringify([{
			id: "ompkit-ljtuu6", status: "open",
			description: marked ? "owner approved\n\nFrontend-Gate-Break-Glass: J-2026-12-18-03\n" : "no decision recorded",
		}]));
		writeFileSync(fakeBr, `#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(brCalls)}\ncase "$1" in\n  show) cat ${JSON.stringify(brRecord)} ;;\n  update) exit 0 ;;\n  *) exit 1 ;;\nesac\n`, { mode: 0o755 });
	};
	const landWithBr = (target: ExactParentSetup, sha: string) => command(target.work, ["--exact-parent", sha, "--apply", "--yes"],
		[{ agent: "DarkFern", path: "site/index.html", exclusive: true, remaining_seconds: 3600 }],
		{ amDir: target.fakeBin, gitEnv: { ...target.env, PIPELINE_BR: fakeBr } });
	const frontendCommit = (target: ExactParentSetup, branch: string, title: string, marker = true): string => {
		gitIn(target.work, ["switch", "-q", "-c", branch, target.base]);
		write(target.work, "site/index.html", `<!doctype html><title>${title}</title>\n`);
		gitIn(target.work, ["add", "--", "site/index.html"]);
		gitIn(target.work, ["commit", "-q", "-m", `feat(site): ${title} [test]\n\n${marker ? "Frontend-Gate-Break-Glass: J-2026-12-18-03\n" : ""}Bead: ompkit-ljtuu6`]);
		const sha = gitIn(target.work, ["rev-parse", "HEAD"]);
		gitIn(target.work, ["switch", "-q", "main"]);
		return sha;
	};
	writeFakeBr(false);
	const forged = frontendCommit(setup, "frontend-forged", "forged");
	const refusedLand = landWithBr(setup, forged);
	expect(refusedLand.status).not.toBe(0);
	expect((refusedLand.body["errors"] as { code?: string }[] | undefined)?.[0]?.code).toBe("LAND_FRONTEND_GATE");
	expect(JSON.stringify(refusedLand.body)).toContain("not recorded on the bead");
	expect(readFileSync(brCalls, "utf8")).toContain("show ompkit-ljtuu6 --json");
	writeFakeBr(true);
	const recorded = frontendCommit(setup, "frontend-recorded", "recorded");
	const landed = landWithBr(setup, recorded);
	expect(landed.status, JSON.stringify(landed.body)).toBe(0);
	expect((landed.body["data"] as { overall?: string } | undefined)?.overall).toBe("PUSHED");
	// Both seams are required at land: the bead records the id but the commit lacks the trailer, and the refusal names that missing trailer.
	const setup2 = exactParentSetup();
	const beadOnly = frontendCommit(setup2, "frontend-beadonly", "beadonly", false);
	const beadOnlyLand = landWithBr(setup2, beadOnly);
	expect(beadOnlyLand.status).not.toBe(0);
	expect((beadOnlyLand.body["errors"] as { code?: string }[] | undefined)?.[0]?.code).toBe("LAND_FRONTEND_GATE");
	expect(JSON.stringify(beadOnlyLand.body)).toContain("lacks the Frontend-Gate-Break-Glass: trailer");
}, fixtureDeadlineS(240) * 1000);

test("wiring: the predicate lives in src/frontend-gate.ts, call sites are one-line, and --paths refuses", () => {
	const repoRoot = resolve(import.meta.dir, "../..");
	const gateSource = readFileSync(join(repoRoot, "src", "frontend-gate.ts"), "utf8");
	const treeSource = readFileSync(join(repoRoot, "src", "frontend-gate-tree.ts"), "utf8");
	const pipeline = readFileSync(join(repoRoot, "src", "bead-pipeline.ts"), "utf8");
	const land = readFileSync(join(repoRoot, "src", "land.ts"), "utf8");
	expect(gateSource.split("\n").length).toBeLessThanOrEqual(500);
	expect(treeSource.split("\n").length).toBeLessThanOrEqual(500);
	expect(gateSource).toContain("export async function assessFrontend(");
	expect(gateSource).toContain("export async function frontendAdmissionGate(");
	expect(gateSource).toContain("export async function frontendLandRefusal(");
	expect(gateSource).toContain("export async function frontendLandWorktreeRefusal(");
	const singleCall = (source: string, fn: string, count: number): void => {
		const lines = source.split("\n").filter((line) => line.includes(`${fn}(`) && !line.trimStart().startsWith("import "));
		expect(lines.length, `${fn} must be called ${count} time(s)`).toBe(count);
		for (const line of lines) expect(line).toContain("if (");
	};
	singleCall(pipeline, "frontendAdmissionGate", 1);
	singleCall(pipeline, "frontendVerifyGate", 1);
	singleCall(land, "frontendLandRefusal", 2);
	singleCall(land, "frontendLandWorktreeRefusal", 1);
	for (const helper of ["function gitFrontendTree", "function landFrontendTree", "function frontendAdmissionGate", "function frontendVerifyGate", "function frontendLandRefusal", "function landBeadBreakGlass"]) {
		expect(pipeline).not.toContain(helper);
		expect(land).not.toContain(helper);
	}
	const skill = readFileSync(join(repoRoot, "skills", "frontend-foundations", "SKILL.md"), "utf8");
	expect(skill).toContain("Every front end in every kit project goes through this skill; the conveyor and land refuse it otherwise.");
	// The shared predicate refuses a real candidate at the land seam.
	const setup = exactParentSetup();
	gitIn(setup.work, ["switch", "-q", "-c", "frontend-wiring", setup.base]);
	write(setup.work, "site/index.html", "<!doctype html><title>wiring</title>\n");
	gitIn(setup.work, ["add", "--", "site/index.html"]);
	gitIn(setup.work, ["commit", "-q", "-m", "feat(site): wiring [test]\n\nBead: ompkit-ljtuu6"]);
	const sha = gitIn(setup.work, ["rev-parse", "HEAD"]);
	gitIn(setup.work, ["switch", "-q", "main"]);
	const landResult = command(setup.work, ["--exact-parent", sha, "--apply", "--yes"],
		[{ agent: "DarkFern", path: "site/index.html", exclusive: true, remaining_seconds: 3600 }],
		{ amDir: setup.fakeBin, gitEnv: setup.env });
	expect(landResult.status).not.toBe(0);
	expect((landResult.body["errors"] as { code?: string }[] | undefined)?.[0]?.code).toBe("LAND_FRONTEND_GATE");
	expect(JSON.stringify(landResult.body)).toContain("site/index.html");
	// The legacy --paths route routes through commitOwnedPathsAndPublish and refuses before minting a commit.
	const headBefore = gitIn(setup.work, ["rev-parse", "HEAD"]);
	write(setup.work, "site/index.html", "<!doctype html><title>paths route</title>\n");
	const pathsLand = command(setup.work, ["--paths", "site/index.html", "--message", "feat(site): paths route [test]\n\nBead: ompkit-ljtuu6", "--apply", "--yes"],
		[{ agent: "DarkFern", path: "site/index.html", exclusive: true, remaining_seconds: 3600 }],
		{ amDir: setup.fakeBin, gitEnv: setup.env });
	expect(pathsLand.status).not.toBe(0);
	expect((pathsLand.body["errors"] as { code?: string }[] | undefined)?.[0]?.code).toBe("LAND_FRONTEND_GATE");
	expect(JSON.stringify(pathsLand.body)).toContain("site/index.html");
	expect(gitIn(setup.work, ["rev-parse", "HEAD"])).toBe(headBefore);
}, fixtureDeadlineS(180) * 1000);
