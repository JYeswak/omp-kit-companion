import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { digestBuildDir, readPassingFrontend } from "../../src/frontend-looks.ts";
import { run } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

const text = (bytes: Uint8Array) => Buffer.from(bytes).toString("utf8");
async function git(dir: string, ...args: string[]): Promise<string> {
	const result = await run(["git", "--no-optional-locks", ...args], { cwd: dir, deadline_s: fixtureDeadlineS(10) });
	expect(result.rc, text(result.stderr)).toBe(0);
	return text(result.stdout);
}
async function commit(dir: string, message: string): Promise<string> {
	await git(dir, "add", "--", ".");
	await git(dir, "commit", "-q", "-m", message);
	return (await git(dir, "rev-parse", "HEAD")).trim();
}
function repoTemplate(dir: string, surface: "client" | "private" = "client"): void {
	fs.mkdirSync(path.join(dir, ".omp"), { recursive: true });
	fs.writeFileSync(path.join(dir, ".omp", "frontend.toml"), `globs = ["apps/one/public/**"]\nsurface = "${surface}"\n`);
	fs.mkdirSync(path.join(dir, "apps", "one", "public", "screenshots"), { recursive: true });
	fs.writeFileSync(path.join(dir, "apps", "one", "public", "index.html"), "<h1>Staff checked each shift: the clock shipped with one tap saved</h1><button>clock</button>\n");
	fs.writeFileSync(path.join(dir, "apps", "one", "public", "screenshots", "shot.png"),
		Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aJj0AAAAASUVORK5CYII=", "base64"));
}
function record(dir: string, options: { buildDigest?: string; extraDir?: string; firstJudge?: boolean } = {}): void {
	const target = options.extraDir ?? path.join("apps", "one");
	const recordDir = path.join(dir, target);
	fs.mkdirSync(recordDir, { recursive: true });
	const story = { thesis: "The clock control is unmistakable.", beats: [1, 2, 3].map((n) => ({
		finding: `finding ${n}`, evidence: `evidence ${n}`, turningPoint: "owner chose the clock", cost: "delay", visual: "button",
	})) };
	const foundations = {
		story, buildDir: "public", questionsNotAsked: [{ question: "Who uses it?", answer: "staff" }],
		foundations: Object.fromEntries(Array.from({ length: 30 }, (_, i) => [
			`F${i}`, options.firstJudge === true && i === 0
				? { choice: "default", judge: "Owner judges whether a first-time staff member can identify the clock." }
				: { choice: "default", verifier: { argv: ["sh", "-c", "exit 0"] } },
		])),
	};
	const foundationsText = JSON.stringify(foundations, null, 2) + "\n";
	fs.writeFileSync(path.join(recordDir, "frontend.foundations.json"), foundationsText);
	const buildDir = path.join(dir, "apps", "one", "public");
	const current = digestBuildDir(buildDir, true);
	const criteriaDigest = "sha256:" + createHash("sha256").update(foundationsText).digest("hex");
	const evidence = {
		version: 1, check: "frontend-foundations check.mjs", buildDir: "public",
		buildDigest: options.buildDigest ?? current.digest, buildFiles: current.files, criteriaDigest,
		createdAt: "2027-01-01T00:00:00.000Z",
		results: Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`F${i}`, { kind: "verifier", exit: 0 }])),
	};
	fs.writeFileSync(path.join(recordDir, "frontend.evidence.json"), JSON.stringify(evidence, null, 2) + "\n");
	fs.writeFileSync(path.join(recordDir, "frontend.approval.json"), JSON.stringify({
		decision: "approve", approver: "Owner", buildDigest: evidence.buildDigest, criteriaDigest,
	}, null, 2) + "\n");
}

async function makeRepo(surface: "client" | "private" = "client"): Promise<{ dir: string; sha: string; cleanup: () => void }> {
	const scratch = ownedTmp("frontend-looks-records");
	const dir = scratch.path;
	await git(dir, "init", "-q");
	await git(dir, "config", "core.hooksPath", "/dev/null");
	await git(dir, "config", "user.email", "fixture@example.invalid");
	await git(dir, "config", "user.name", "Fixture");
	repoTemplate(dir, surface);
	await commit(dir, "base");
	return { dir, sha: "", cleanup: () => scratch.cleanup() };
}

test("readPassingFrontend finds the record belonging to the changed page, not only the repo root", async () => {
	const repo = await makeRepo();
	try {
		fs.writeFileSync(path.join(repo.dir, "apps", "one", "public", "index.html"), "<button>save</button>\n");
		record(repo.dir);
		const sha = await commit(repo.dir, "change page and record");
		const result = await readPassingFrontend(repo.dir, run, sha, []);
		expect("refusal" in result ? result.refusal : "").toBe("");
		expect(result.screenshots.get("<default>")?.size).toBe(1);
	} finally { repo.cleanup(); }
});

test("nested receipt replay reads the receipt beside the record and resolves its build from the record dir", async () => {
	const repo = await makeRepo("private");
	try {
		fs.writeFileSync(path.join(repo.dir, "apps", "one", "public", "index.html"), "<h1>Staff checked each shift: the clock shipped with one tap saved</h1><button>receipt</button>\n");
		record(repo.dir);
		const sha = await commit(repo.dir, "nested receipt page");
		const cli = path.join(import.meta.dir, "..", "..", "src", "cli.ts");
		const checked = await run([process.execPath, cli, "frontend", "check", "--in", "apps/one/frontend.foundations.json"], {
			cwd: repo.dir, deadline_s: fixtureDeadlineS(30),
		});
		expect(checked.rc, text(checked.stderr)).toBe(0);
		expect(fs.existsSync(path.join(repo.dir, "apps", "one", "frontend.receipt.json"))).toBe(true);
		const result = await readPassingFrontend(repo.dir, run, sha, []);
		expect("refusal" in result ? result.refusal : "").toBe("");
		expect(result.screenshots.get("<default>")?.size).toBe(1);
	} finally { repo.cleanup(); }
});

test("nested judge receipt calibration resolves approval image and build from the record dir", async () => {
	const repo = await makeRepo("private");
	try {
		fs.writeFileSync(path.join(repo.dir, ".gitignore"), "apps/one/frontend.approval.json\napps/one/broken.png\n");
		fs.writeFileSync(path.join(repo.dir, "apps", "one", "public", "index.html"), "<h1>Staff checked each shift: the clock shipped with one tap saved</h1><button>judge</button>\n");
		record(repo.dir, { firstJudge: true });
		const sha = await commit(repo.dir, "nested judge page");
		const recordDir = path.join(repo.dir, "apps", "one");
		const current = digestBuildDir(path.join(recordDir, "public"), true);
		expect("error" in current ? current.error : "").toBe("");
		if ("error" in current) throw new Error(current.error);
		const foundationsPath = path.join(recordDir, "frontend.foundations.json");
		const criteriaDigest = "sha256:" + createHash("sha256").update(fs.readFileSync(foundationsPath)).digest("hex");
		const brokenImage = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64");
		const brokenDigest = "sha256:" + createHash("sha256").update(brokenImage).digest("hex");
		fs.writeFileSync(path.join(recordDir, "broken.png"), brokenImage);
		fs.writeFileSync(path.join(recordDir, "frontend.approval.json"), JSON.stringify({
			decision: "approve", approver: "DesignReviewer", buildDigest: current.digest, criteriaDigest,
			calibration: {
				sourceCommit: sha,
				good: { digest: current.screenshots[0], verdict: "pass" },
				broken: { image: "broken.png", digest: brokenDigest, verdict: "fail" },
			},
		}, null, 2) + "\n");
		const cli = path.join(import.meta.dir, "..", "..", "src", "cli.ts");
		const checked = await run([process.execPath, cli, "frontend", "check", "--require-approval",
			"--approval", "apps/one/frontend.approval.json", "--in", "apps/one/frontend.foundations.json"], {
			cwd: repo.dir, deadline_s: fixtureDeadlineS(30),
		});
		expect(checked.rc, text(checked.stderr)).toBe(0);
		expect(fs.existsSync(path.join(recordDir, "frontend.receipt.json"))).toBe(true);
		const result = await readPassingFrontend(repo.dir, run, sha, []);
		expect("refusal" in result ? result.refusal : "").toBe("");
		expect(result.screenshots.get("<default>")?.size).toBe(1);
	} finally { repo.cleanup(); }
});

test("a changed page with a missing or red record is still refused, and another page's record does not count", async () => {
	const missing = await makeRepo();
	try {
		fs.writeFileSync(path.join(missing.dir, "apps", "one", "public", "index.html"), "<button>missing</button>\n");
		const sha = await commit(missing.dir, "change page without record");
		const result = await readPassingFrontend(missing.dir, run, sha, []);
		expect("refusal" in result ? result.refusal : "").toContain("no frontend record belongs to");
	} finally { missing.cleanup(); }

	const red = await makeRepo();
	try {
		fs.writeFileSync(path.join(red.dir, "apps", "one", "public", "index.html"), "<button>red</button>\n");
		record(red.dir, { buildDigest: "sha256:" + "0".repeat(64) });
		const sha = await commit(red.dir, "change page with red record");
		const result = await readPassingFrontend(red.dir, run, sha, []);
		expect("refusal" in result ? result.refusal : "").toContain("build");
	} finally { red.cleanup(); }

	const other = await makeRepo();
	try {
		fs.writeFileSync(path.join(other.dir, "apps", "one", "public", "index.html"), "<button>other</button>\n");
		record(other.dir, { extraDir: path.join("apps", "two") });
		const sha = await commit(other.dir, "change page one with another page's record");
		const result = await readPassingFrontend(other.dir, run, sha, []);
		expect("refusal" in result ? result.refusal : "").toContain("no frontend record belongs to");
	} finally { other.cleanup(); }
});
