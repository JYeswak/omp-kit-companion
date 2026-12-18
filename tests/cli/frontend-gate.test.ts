// FRONTENDGATE1 (ompkit-ljtuu6): the front-end gate refuses a front end that skipped the
// frontend-foundations skill at admission, at land and at verify; it binds the candidate's
// served build to the exact digest the checker seals; and its only bypass is a Joshua decision
// id recorded on the bead. The digest is cross-checked against the real checker, which is the
// oracle for the algorithm, not a copy of this module's code.
import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import {
	assessFrontendAdmission,
	assessFrontendLand,
	digestFrontendBuild,
	dirTree,
	frontendBreakGlassId,
	frontendBreakGlassIdsInRecord,
	frontendBreakGlassInRecord,
	frontendCriteriaDigest,
	snapshotFrontend,
} from "../../src/frontend-gate.ts";
import { makeHarness } from "../pipeline/harness.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";
import { command } from "./private-index-land.helpers.ts";
import { exactParentSetup } from "./land-exact-parent.helpers.ts";

const IDS = Array.from({ length: 30 }, (_, index) => `F${String(index)}`);
// A verifier the checker runs itself; the bound rides the shared fixture deadline, never a literal.
const VERIFIER_TIMEOUT_MS = Math.ceil(fixtureDeadlineS(5) * 1000);

function write(root: string, path: string, body: string | Buffer): void {
	mkdirSync(join(root, path, ".."), { recursive: true });
	writeFileSync(join(root, path), body);
}

/** A decisions file that answers the questions-not-asked pass and decides all 30 foundations. */
function foundations(overrides: { foundations?: Record<string, unknown>; buildDir?: string; questions?: unknown } = {}): Buffer {
	return Buffer.from(JSON.stringify({
		version: 1,
		buildDir: overrides.buildDir ?? "dist",
		questionsNotAsked: overrides.questions ?? [{ question: "who signs in first?", answer: "not relevant: single-owner tool" }],
		foundations: overrides.foundations ?? Object.fromEntries(IDS.map((id) => [id, { choice: "default", verifier: { argv: ["/usr/bin/true"], timeoutMs: VERIFIER_TIMEOUT_MS } }])),
	}, null, 2));
}

function sealed(buildDigest: string, criteriaDigest: string, foundationsRaw: Record<string, unknown> | null = null): Buffer {
	const results = Object.fromEntries(IDS.map((id) => [id, { kind: "verifier", argv: ["/usr/bin/true"], exit: 0, outputSha256: "sha256:0" }]));
	if (foundationsRaw !== null) Object.assign(results, foundationsRaw);
	return Buffer.from(JSON.stringify({ version: 1, check: "frontend-foundations check.mjs", buildDir: "dist", buildDigest, criteriaDigest, buildFiles: 1, results }, null, 2));
}

function digestOf(root: string): string {
	return digestFrontendBuild([{ path: "index.html", bytes: readFileSync(join(root, "dist", "index.html")) }]);
}

/** A repo whose served build is one committed file, with decisions and sealed evidence for the current bytes. */
function admittedRepo(root: string): { buildDigest: string; criteriaDigest: string } {
	write(root, "dist/index.html", "<!doctype html><title>one</title>\n");
	const doc = foundations();
	write(root, "frontend.foundations.json", doc);
	const buildDigest = digestOf(root);
	const criteriaDigest = frontendCriteriaDigest(doc);
	write(root, "frontend.evidence.json", sealed(buildDigest, criteriaDigest));
	return { buildDigest, criteriaDigest };
}

test("admit refuses: a front end without the skill names the missing step, repo globs honored", async () => {
	const root = ownedTmp("fg-admit").path;
	const empty = await snapshotFrontend(dirTree(root));
	// Defaults apply with no config: a served html file is a front end.
	const missing = await assessFrontendAdmission(empty, ["site/index.html", "src/app.ts"], { where: "the parent abc1234" });
	expect(missing.ok).toBe(false);
	if (missing.ok) return;
	expect(missing.code).toBe("frontend-gate");
	expect(missing.step).toBe("story");
	expect(missing.detail).toContain("site/index.html");
	expect(missing.detail).toContain("site/**"); // the glob that fired is named
	// The story is recorded but the questions-not-asked pass was skipped.
	write(root, "frontend.foundations.json", foundations({ questions: [] }));
	const unasked = await assessFrontendAdmission(await snapshotFrontend(dirTree(root)), ["web/page.tsx"], { where: "the parent" });
	expect(unasked.ok).toBe(false);
	if (!unasked.ok) expect(unasked.step).toBe("questions");
	// One foundation left undecided: the refusal names that id.
	const partial = Object.fromEntries(IDS.filter((id) => id !== "F7").map((id) => [id, { choice: "default", verifier: { argv: ["/usr/bin/true"], timeoutMs: VERIFIER_TIMEOUT_MS } }]));
	write(root, "frontend.foundations.json", foundations({ foundations: partial }));
	const gap = await assessFrontendAdmission(await snapshotFrontend(dirTree(root)), ["web/page.tsx"], { where: "the parent" });
	expect(gap.ok).toBe(false);
	if (!gap.ok) expect(gap.step).toBe("F7");
	// All decided but the check was never run at this revision.
	write(root, "frontend.foundations.json", foundations());
	const unrun = await assessFrontendAdmission(await snapshotFrontend(dirTree(root)), ["web/page.tsx"], { where: "the parent" });
	expect(unrun.ok).toBe(false);
	if (!unrun.ok) expect(unrun.step).toBe("evidence");
	// A repo may narrow the globs: src/app.tsx is then not a front end, and a path under public/ is.
	write(root, ".omp/frontend.toml", 'globs = ["public/**"]\n');
	const narrowed = await snapshotFrontend(dirTree(root));
	expect((await assessFrontendAdmission(narrowed, ["src/app.tsx"], { where: "the parent" })).ok).toBe(true);
	const publicPath = await assessFrontendAdmission(narrowed, ["public/landing.html"], { where: "the parent" });
	expect(publicPath.ok).toBe(false);
	if (!publicPath.ok) expect(publicPath.detail).toContain(".omp/frontend.toml");
});

test("control admits: complete decisions and sealed evidence admit, non-front-end paths stay outside the gate", async () => {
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
});

test("land refuses: a moved build, an edited decisions file, and a public surface without approval", async () => {
	const root = ownedTmp("fg-land").path;
	admittedRepo(root);
	// The build moved after sealing: the sealed digest no longer binds the candidate.
	write(root, "dist/index.html", "<!doctype html><title>two</title>\n");
	const moved = await assessFrontendLand(await snapshotFrontend(dirTree(root)), ["site/index.html"], { where: "the candidate c0ffee" });
	expect(moved.ok).toBe(false);
	if (!moved.ok) {
		expect(moved.code).toBe("LAND_FRONTEND_GATE");
		expect(moved.step).toBe("build");
	}
	// Restore the sealed build, then edit the decisions file: the criteria digest refuses.
	admittedRepo(root);
	write(root, "frontend.foundations.json", `${foundations().toString()}\n`);
	const edited = await assessFrontendLand(await snapshotFrontend(dirTree(root)), ["site/index.html"], { where: "the candidate" });
	expect(edited.ok).toBe(false);
	if (!edited.ok) expect(edited.step).toBe("evidence");
	// A public surface needs the owner's approval of the exact digests, even with no judge item...
	const client = admittedRepo(root);
	write(root, ".omp/frontend.toml", 'surface = "public"\n');
	const noApproval = await assessFrontendLand(await snapshotFrontend(dirTree(root)), ["site/index.html"], { where: "the candidate" });
	expect(noApproval.ok).toBe(false);
	if (!noApproval.ok) expect(noApproval.step).toBe("approval");
	// ...and the approval must name exactly the candidate's digests.
	write(root, "frontend.approval.json", JSON.stringify({ decision: "approve", approver: "Joshua", buildDigest: "sha256:stale", criteriaDigest: client.criteriaDigest }));
	const wrong = await assessFrontendLand(await snapshotFrontend(dirTree(root)), ["site/index.html"], { where: "the candidate" });
	expect(wrong.ok).toBe(false);
	if (!wrong.ok) expect(wrong.detail).toContain("build");
	write(root, "frontend.approval.json", JSON.stringify({ decision: "approve", approver: "Joshua", buildDigest: client.buildDigest, criteriaDigest: client.criteriaDigest }));
	const approved = await assessFrontendLand(await snapshotFrontend(dirTree(root)), ["site/index.html"], { where: "the candidate" });
	expect(approved.ok).toBe(true);
	if (approved.ok) expect(approved.buildDigest).toBe(client.buildDigest);
	// A judgment item that claims PASS is a forged seal, never a decision.
	write(root, "frontend.evidence.json", sealed(client.buildDigest, client.criteriaDigest, { F3: { kind: "judge", reason: "taste", status: "PASS" } }));
	const forged = await assessFrontendLand(await snapshotFrontend(dirTree(root)), ["site/index.html"], { where: "the candidate" });
	expect(forged.ok).toBe(false);
	if (!forged.ok) expect(forged.step).toBe("F3");
});

test("digest: the module's build and criteria digests equal the real checker's sealed evidence", () => {
	const root = ownedTmp("fg-digest").path;
	write(root, "dist/index.html", "<!doctype html><title>served</title>\n");
	write(root, "dist/assets/app.js", "console.log('front end');\n");
	const doc = foundations();
	write(root, "frontend.foundations.json", doc);
	const cli = join(import.meta.dir, "../../src/cli.ts");
	const evidencePath = join(root, "sealed.evidence.json");
	const result = runFixture(["bun", "run", "--no-env-file", "--config=/dev/null", cli, "frontend", "check", "--in", join(root, "frontend.foundations.json"), "--write-evidence", evidencePath], {
		cwd: root, floor_s: fixtureDeadlineS(60), label: "frontend-check-evidence",
	});
	expect(result.rc, Buffer.from(result.stderr).toString()).toBe(0);
	const evidence = JSON.parse(readFileSync(evidencePath, "utf8")) as { buildDigest: string; criteriaDigest: string };
	const ours = digestFrontendBuild([
		{ path: "index.html", bytes: readFileSync(join(root, "dist", "index.html")) },
		{ path: "assets/app.js", bytes: readFileSync(join(root, "dist", "assets", "app.js")) },
	]);
	expect(ours).toBe(evidence.buildDigest);
	expect(frontendCriteriaDigest(doc)).toBe(evidence.criteriaDigest);
}, fixtureDeadlineS(60) * 1000);

test("break-glass: only a Joshua decision id recorded on the bead bypasses, and the id is recorded", async () => {
	const root = ownedTmp("fg-breakglass").path;
	expect(frontendBreakGlassId("feat: ship\n\nFrontend-Gate-Break-Glass: J-2026-12-18-03\nBead: ompkit-x\n")).toBe("J-2026-12-18-03");
	expect(frontendBreakGlassId("Frontend-Gate-Break-Glass: J-2026-12-18")).toBeNull(); // not the decision shape
	expect(frontendBreakGlassId("Frontend-Gate-Break-Glass: ticket-1234")).toBeNull();
	expect(frontendBreakGlassInRecord([{ description: "why\n\nFrontend-Gate-Break-Glass: J-2026-12-18-03\n" }])).toBe("J-2026-12-18-03");
	expect(frontendBreakGlassIdsInRecord({ description: "why\n\nFrontend-Gate-Break-Glass: J-2026-12-18-03\n", labels: ["Frontend-Gate-Break-Glass: J-2026-12-18-04"] }))
		.toEqual(["J-2026-12-18-03", "J-2026-12-18-04"]);
	const snapshot = await snapshotFrontend(dirTree(root));
	const refused = await assessFrontendAdmission(snapshot, ["site/index.html"], { where: "the parent" });
	expect(refused.ok).toBe(false);
	const bypassed = await assessFrontendAdmission(snapshot, ["site/index.html"], { where: "the parent", breakGlassDecision: "J-2026-12-18-03" });
	expect(bypassed.ok).toBe(true);
	if (bypassed.ok) {
		expect(bypassed.breakGlass).toBe("J-2026-12-18-03");
		expect(bypassed.touched).toEqual(["site/index.html"]);
	}
});

test("wiring: the conveyor admits only through the gate and land refuses a front-end candidate", async () => {
	// Admission: a bead whose declared paths are front-end files, with nothing decided at the parent.
	const h = await makeHarness();
	h.mkBead("kit-fgadmit", { paths: "site/index.html" });
	const run = await h.run("run", { "--bead": "kit-fgadmit", "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, "--board-channel": "testchan" });
	expect(run.data["state"]).toBe("BLOCKED:frontend-gate");
	expect(String(run.data["detail"])).toContain("story");
	// Land: the exact-parent candidate touches a front-end file and carries no decisions.
	const setup = exactParentSetup();
	const fixtureGit = (args: string[]) => {
		const done = runFixture(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: setup.work, floor_s: fixtureDeadlineS(60), label: "git" });
		expect(done.rc, Buffer.from(done.stderr).toString()).toBe(0);
		return Buffer.from(done.stdout).toString().trim();
	};
	fixtureGit(["switch", "-q", "-c", "frontend-candidate", setup.base]);
	write(setup.work, "site/index.html", "<!doctype html><title>shore</title>\n");
	fixtureGit(["add", "--", "site/index.html"]);
	fixtureGit(["commit", "-q", "-m", "feat(site): a front end [test] Bead: ompkit-ljtuu6"]);
	const frontendSha = fixtureGit(["rev-parse", "HEAD"]);
	fixtureGit(["switch", "-q", "main"]);
	const land = command(setup.work, ["--exact-parent", frontendSha, "--apply", "--yes"],
		[{ agent: "DarkFern", path: "site/index.html", exclusive: true, remaining_seconds: 3600 }],
		{ amDir: setup.fakeBin, gitEnv: setup.env });
	expect(land.status).not.toBe(0);
	expect((land.body["errors"] as { code?: string }[] | undefined)?.[0]?.code).toBe("LAND_FRONTEND_GATE");
	expect(JSON.stringify(land.body)).toContain("site/index.html");
	// Break-glass is never taken from the commit message alone: only a decision id recorded on the Bead trailer's bead counts.
	const brCalls = join(setup.fakeBin, "br-calls.log");
	const brRecord = join(setup.fakeBin, "br-record.json");
	const fakeBr = join(setup.fakeBin, "br");
	writeFileSync(brCalls, "");
	const writeFakeBr = (marked: boolean): void => {
		writeFileSync(brRecord, JSON.stringify([{
			id: "ompkit-ljtuu6", status: "open",
			description: marked ? "owner approved\n\nFrontend-Gate-Break-Glass: J-2026-12-18-03\n" : "no decision recorded",
		}]));
		writeFileSync(fakeBr, `#!/bin/sh\nprintf '%s\\n' "$*" >> ${JSON.stringify(brCalls)}\ncase "$1" in\n  show) cat ${JSON.stringify(brRecord)} ;;\n  update) exit 0 ;;\n  *) exit 1 ;;\nesac\n`, { mode: 0o755 });
	};
	const landWithBr = (sha: string) => command(setup.work, ["--exact-parent", sha, "--apply", "--yes"],
		[{ agent: "DarkFern", path: "site/index.html", exclusive: true, remaining_seconds: 3600 }],
		{ amDir: setup.fakeBin, gitEnv: { ...setup.env, PIPELINE_BR: fakeBr } });
	const frontendCommit = (branch: string, title: string): string => {
		fixtureGit(["switch", "-q", "-c", branch, setup.base]);
		write(setup.work, "site/index.html", `<!doctype html><title>${title}</title>\n`);
		fixtureGit(["add", "--", "site/index.html"]);
		fixtureGit(["commit", "-q", "-m", `feat(site): ${title} [test]\n\nFrontend-Gate-Break-Glass: J-2026-12-18-03\nBead: ompkit-ljtuu6`]);
		const sha = fixtureGit(["rev-parse", "HEAD"]);
		fixtureGit(["switch", "-q", "main"]);
		return sha;
	};
	// The trailer claims a Joshua decision the bead does not record: land consults the bead and still refuses.
	writeFakeBr(false);
	const forged = frontendCommit("frontend-forged", "forged");
	const refused = landWithBr(forged);
	expect(refused.status).not.toBe(0);
	expect((refused.body["errors"] as { code?: string }[] | undefined)?.[0]?.code).toBe("LAND_FRONTEND_GATE");
	expect(JSON.stringify(refused.body)).toContain("not recorded on the bead");
	expect(readFileSync(brCalls, "utf8")).toContain("show ompkit-ljtuu6 --json");
	// The same trailer with the id recorded on the bead is the one bypass, and the candidate lands.
	writeFakeBr(true);
	const recorded = frontendCommit("frontend-recorded", "recorded");
	const landed = landWithBr(recorded);
	expect(landed.status, JSON.stringify(landed.body)).toBe(0);
	expect((landed.body["data"] as { overall?: string } | undefined)?.overall).toBe("PUSHED");
}, fixtureDeadlineS(180) * 1000);
