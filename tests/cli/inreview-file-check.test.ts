// BOXFILE1 (ompkit-490au): a submission may not name a test file that does not exist
// at the submitted tree. The sweep reports one row per in_review bead and the
// admission gate shares box-lint judgeItem's check: absent file AND absent parent
// directory is refused; a token under an existing directory is a file the bead will
// create and stays admissible.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { run, runSync } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

afterAll(cleanupAllOwnedTmp);
const root = resolve(import.meta.dir, "../..");
const sweep = join(root, "scripts", "inreview-file-check.py");
const boxLint = join(root, "scripts", "box-lint.ts");
const decoder = new TextDecoder();
const text = (value: unknown): string =>
	value instanceof Uint8Array ? decoder.decode(value) : typeof value === "string" ? value : "";

function sh(argv: string[], cwd: string) {
	const result = runSync(argv, { cwd, deadline_s: fixtureDeadlineS(120), max_output_bytes: 8 * 1024 * 1024 });
	return { rc: result.rc, out: `${text(result.stdout)}${text(result.stderr)}` };
}

function makeRepo(withTestsCli: boolean): { dir: string; db: string } {
	const dir = ownedTmp("inreview-file-check").path;
	mkdirSync(join(dir, ".beads"), { recursive: true });
	if (withTestsCli) mkdirSync(join(dir, "tests", "cli"), { recursive: true });
	const db = join(dir, ".beads", "beads.db");
	const git = (args: string[]) => {
		const out = sh(["git", "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", ...args], dir);
		expect(out.rc, out.out).toBe(0);
		return out.out;
	};
	git(["init", "-q", "-b", "main"]);
	writeFileSync(join(dir, "README.md"), "fixture\n");
	if (withTestsCli) writeFileSync(join(dir, "tests", "cli", "keep.txt"), "present\n");
	git(["add", "-A"]);
	git(["commit", "-qm", "fixture [test]"]);
	return { dir, db };
}

function inReviewBead(db: string, dir: string, acceptance: string): string {
	const created = sh(["br", "--db", db, "create", "fixture bead", "--description", "fixture bead",
		"--acceptance", acceptance, "--json"], dir);
	expect(created.rc, created.out).toBe(0);
	const row = JSON.parse(created.out) as { id: string };
	const moved = sh(["br", "--db", db, "update", row.id, "--status", "in_review", "--json"], dir);
	expect(moved.rc, moved.out).toBe(0);
	return row.id;
}

test("control [a]: the sweep prints one row per in_review bead and exits 0", () => {
	const { dir, db } = makeRepo(true);
	const id = inReviewBead(db, dir,
		"- [ ] [a] [build] control: run fixture `bun test tests/cli/new-thing.test.ts` -> rc 0\n");
	const out = sh(["python3", sweep, "--repo", dir, "--rev", "HEAD", "--json"], dir);
	expect(out.rc, out.out).toBe(0);
	const report = JSON.parse(out.out) as { rows: Array<{ id: string; verdict: string; missing_files: string[] }> };
	expect(report.rows).toHaveLength(1);
	expect(report.rows[0]).toMatchObject({ id, verdict: "ok", missing_files: [] });
});

test("planted [b]: only absent files with an absent parent directory report BEAD_BOX_FILE_MISSING", () => {
	const { dir, db } = makeRepo(false);
	const id = inReviewBead(db, dir,
		"- [ ] [a] [build] planted: run ghost `bun test tests/cli/ghost.test.ts` -> rc 0\n");
	const out = sh(["python3", sweep, "--repo", dir, "--rev", "HEAD", "--json"], dir);
	expect(out.rc, out.out).toBe(0);
	const report = JSON.parse(out.out) as { rows: Array<{ id: string; verdict: string; missing_files: string[] }> };
	expect(report.rows).toHaveLength(1);
	expect(report.rows[0]).toMatchObject({ id, verdict: "BEAD_BOX_FILE_MISSING" });
	expect(report.rows[0]!.missing_files).toContain("tests/cli/ghost.test.ts");
	expect(out.out).toContain("tests/cli/ghost.test.ts");
});

test("control [c]: a file under an existing directory is admissible (the bead will create it)", () => {
	const { dir, db } = makeRepo(true);
	const id = inReviewBead(db, dir,
		"- [ ] [a] [build] control: create fixture `bun test tests/cli/new-thing.test.ts` -> rc 0\n");
	const out = sh(["python3", sweep, "--repo", dir, "--rev", "HEAD", "--json"], dir);
	expect(out.rc, out.out).toBe(0);
	const report = JSON.parse(out.out) as { rows: Array<{ id: string; verdict: string; missing_files: string[] }> };
	expect(report.rows).toHaveLength(1);
	expect(report.rows[0]).toMatchObject({ id, verdict: "ok", missing_files: [] });
});

test("gate: box-lint --admission refuses the absent-parent token through the same judgeItem", async () => {
	const { dir } = makeRepo(false);
	const acceptance = "- [ ] [a] [build] planted: run ghost `bun test tests/cli/ghost.test.ts` -> rc 0\n";
	const refusedResult = await run(["bun", boxLint, "--admission", "--repo", dir, "--rev", "HEAD"], {
		cwd: dir, deadline_s: fixtureDeadlineS(30), max_output_bytes: 4 * 1024 * 1024,
		stdin: JSON.stringify({ items: [{ id: "ghost", acceptance, baseline: null }] }),
	});
	const refused = { rc: refusedResult.rc, out: `${text(refusedResult.stdout)}${text(refusedResult.stderr)}` };
	expect(refused.rc, refused.out).toBe(0);
	const refusedDoc = JSON.parse(refused.out) as { items: Array<{ refused: Array<{ reason: string; detail: string }> }> };
	expect(refusedDoc.items[0]!.refused.some(f => f.reason === "box-file-missing"
		&& f.detail.includes("BEAD_BOX_FILE_MISSING") && f.detail.includes("tests/cli/ghost.test.ts"))).toBe(true);
});

test("unreadable tree: the sweep refuses with exit 3 instead of reporting ok", () => {
	const { dir, db } = makeRepo(true);
	inReviewBead(db, dir,
		"- [ ] [a] [build] control: run fixture `bun test tests/cli/new-thing.test.ts` -> rc 0\n");
	const out = sh(["python3", sweep, "--repo", dir, "--rev", "NOT_A_REVISION", "--json"], dir);
	expect(out.rc).toBe(3);
	expect(out.out).toContain("unreadable");
});

test("full-tree: a repo path inside a worktree still sees the whole submitted tree", async () => {
	const { dir } = makeRepo(true);
	mkdirSync(join(dir, "pkg"), { recursive: true });
	const acceptance = "- [ ] [a] [build] control: create fixture `bun test tests/cli/new-thing.test.ts` -> rc 0\n";
	const result = await run(["bun", boxLint, "--admission", "--repo", join(dir, "pkg"), "--rev", "HEAD"], {
		cwd: dir, deadline_s: fixtureDeadlineS(30), max_output_bytes: 4 * 1024 * 1024,
		stdin: JSON.stringify({ items: [{ id: "subdir", acceptance, baseline: null }] }),
	});
	const out = `${text(result.stdout)}${text(result.stderr)}`;
	expect(result.rc, out).toBe(0);
	const doc = JSON.parse(out) as { items: Array<{ missingFiles: string[]; refused: Array<{ reason: string }> }> };
	expect(doc.items[0]!.missingFiles).toEqual([]);
	expect(doc.items[0]!.refused.some(f => f.reason === "box-file-missing")).toBe(false);
});

test("submission path: br update --status in_review reports BEAD_BOX_FILE_MISSING", async () => {
	const { dir, db } = makeRepo(false);
	const acceptance = "- [ ] [a] [build] planted: run ghost `bun test tests/cli/ghost.test.ts` -> rc 0\n";
	const created = sh(["br", "--db", db, "create", "ghost bead", "--description", "WHAT: fixture ghost bead. WHY: test the submission gate.",
		"--acceptance", acceptance, "--json"], dir);
	expect(created.rc, created.out).toBe(0);
	const id = (JSON.parse(created.out) as { id: string }).id;
	const moved = await run(["python3", "scripts/br-update-lint.py", "update", id, "--status", "in_review"], {
		cwd: root, deadline_s: fixtureDeadlineS(60), max_output_bytes: 4 * 1024 * 1024,
		env: { ...process.env, BR_UPDATE_REAL: "br", BR_UPDATE_PROJECT: dir } as Record<string, string>,
	});
	const out = `${text(moved.stdout)}${text(moved.stderr)}`;
	expect(moved.rc, out).toBe(4);
	expect(out).toContain("BEAD_BOX_FILE_MISSING");
	expect(out).toContain("tests/cli/ghost.test.ts");
});
