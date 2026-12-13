import { afterAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { run, RunResult } from "../../src/kitlib/run.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { nativeBr } from "./lib/native-br.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

const TEST_BUDGET_MS = fixtureDeadlineS(120) * 1_000;

afterAll(cleanupAllOwnedTmp);
const ROOT = resolve(import.meta.dir, "../..");
const decoder = new TextDecoder();
const AUTHOR = "FxAuthor";
const BUILDER = "FxBuilder";

function statusOf(node: unknown): string {
	if (node && typeof node === "object" && "status" in node && typeof node.status === "string") return node.status;
	throw new Error("native tracker returned no status");
}
async function fixture() {
	const dir = ownedTmp("review-route-native").path;
	const repo = join(dir, "repo"), origin = join(dir, "origin.git"), bin = join(dir, "bin");
	mkdirSync(repo); mkdirSync(bin);
	const backend = nativeBr();
	symlinkSync(backend, join(bin, "br"));
	const mailLog = join(dir, "mail.log");
	const env: Record<string, string> = {
		HOME: dir, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_COUNT: "0",
		PATH: `${bin}:${process.env.PATH ?? ""}`, AGENT_NAME: BUILDER, BR_REAL: backend,
		// AMPROBE1: owned scratch would skip shim policy; this workspace keeps the handoff a fleet write.
		OMP_KIT_CASE_CWD: dir,
		AM_MAIL_LOG: mailLog,
	};
	for (const [key, value] of Object.entries(process.env)) if (typeof value === "string" && !(key in env)) env[key] = value;
	for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "BEADS_DB", "BD_DB", "BD_DATABASE", "BEADS_JSONL", "GRADE_WAVE_SCRATCH"]) delete env[key];
	const checked = async (argv: string[], cwd = repo) => {
		const result = await run(argv, { cwd, env, deadline_s: fixtureDeadlineS(30), max_output_bytes: 4 << 20 });
		if (result.rc !== 0 || result.timed_out || result.truncated) throw new Error(`${argv.join(" ")}: ${result.rc}\n${decoder.decode(result.stdout)}${decoder.decode(result.stderr)}`);
		return decoder.decode(result.stdout).trim();
	};
	const git = (args: string[]) => checked(["git", "-C", repo, ...args]);
	await checked(["git", "init", "--bare", "-q", origin], dir);
	await git(["init", "-q", "-b", "main"]);
	await git(["config", "user.name", "Fixture"]);
	await git(["config", "user.email", "fixture@invalid.example"]);
	await git(["commit", "--allow-empty", "-q", "-m", "owned native fixture", "-m", "Bead: rr-trailer", "-m", `Agent: ${BUILDER}`]);
	await git(["remote", "add", "origin", origin]);
	await git(["push", "-q", "--set-upstream", "origin", "main"]);
	const published = await git(["rev-parse", "HEAD"]);
	const db = join(repo, ".beads/beads.db");
	const br = (args: string[]) => checked([backend, "--db", db, "--no-auto-import", "--no-auto-flush", ...args]);
	await br(["init", "--prefix", "rr", "--actor", BUILDER]);
	mkdirSync(join(repo, "tests"));
	writeFileSync(join(repo, "payload.txt"), "preserved\n");
	writeFileSync(join(repo, "tests/replay.sh"), "#!/bin/sh\n[ -f payload.txt ]\n", { mode: 0o755 });
	// Only custody has a fixture response; native tracker writes and the
	// transition guard still run. Any attempt to call the retired transport is recorded.
	writeFileSync(join(bin, "omp-kit"), `#!/bin/sh
[ "$1" = reservations ] || exit 9
printf '{"ok":true,"data":{"overall":"OK","verdicts":[{"path":".beads/issues.jsonl","covered":false,"conflicts":[]},{"path":".beads/beads.db","covered":false,"conflicts":[]}]}}\\n'
`, { mode: 0o755 });
	writeFileSync(join(bin, "am"), `#!/bin/sh
printf '%s\\n' "$*" >> "$AM_MAIL_LOG"
exit 99
`, { mode: 0o755 });
	mkdirSync(join(repo, ".git/omp-kit"), { recursive: true });
	writeFileSync(join(repo, ".git/omp-kit/fresh-gate-runs.jsonl"), JSON.stringify({ version: 2, commit: published, rc: 0, evidence: { complete: true } }) + "\n");
	const record = {
		id: "rr-main", title: "Verified tracker review handoff", issue_type: "task", priority: 2,
		created_at: "2026-11-01T00:00:00Z", updated_at: "2026-11-01T00:00:00Z", created_by: AUTHOR,
		status: "in_progress", assignee: BUILDER, labels: ["fixture"],
		description: "WHAT: enter review through native tracker. WHY: retain the handoff without retired transport.",
		acceptance_criteria: "- [x] [a] [build] review fixture retains the payload `sh tests/replay.sh` -> rc 0; planted negative refuses a missing payload",
		dependencies: [], comments: [],
	};
	writeFileSync(join(repo, ".beads/issues.jsonl"), JSON.stringify(record) + "\n");
	await br(["sync", "--import-only", "--actor", BUILDER]);
	const state = async (id: string) => {
		const parsed: unknown = JSON.parse(await br(["show", id, "--json"]));
		return statusOf(Array.isArray(parsed) ? parsed[0] : parsed);
	};
	const shim = (args: string[], actor = BUILDER) => run(["sh", join(ROOT, "scripts/br-shim.sh"), "--db", db, ...args], {
		cwd: repo, env: { ...env, AGENT_NAME: actor }, deadline_s: fixtureDeadlineS(60), max_output_bytes: 4 << 20,
	});
	// LANDPIPE1: the in_review admission requires the bead author's Lesson (verify's LESSON_MISSING predicate), so the handoff carries one.
	const reason = `DONE ${repo}@${published}: native fixture qualification\nLesson: a handoff names its reviewer`;
	return { state, shim, reason, mailLog };
}

function output(result: RunResult): string {
	return decoder.decode(result.stdout) + decoder.decode(result.stderr);
}

function mailSent(logPath: string): string {
	try { return readFileSync(logPath, "utf8"); } catch { return ""; }
}

test("SHIMREL1 native review transition keeps its result without invoking Agent Mail", async () => {
	const f = await fixture();
	const moved = await f.shim(["update", "rr-main", "--status", "in_review", "--transition-comment", f.reason]);
	expect(moved.rc, output(moved)).toBe(0);
	expect(await f.state("rr-main")).toBe("in_review");
	expect(mailSent(f.mailLog)).toBe("");
}, TEST_BUDGET_MS);

test("SHIMREL1 rejects a foreign actor before the review transition", async () => {
	const f = await fixture();
	const moved = await f.shim(["update", "rr-main", "--status", "in_review", "--transition-comment", f.reason, "--actor", AUTHOR]);
	expect(moved.rc, output(moved)).toBe(4);
	expect(output(moved)).toContain("BR_SHIM_ACTOR_MISMATCH");
	expect(await f.state("rr-main")).toBe("in_progress");
	expect(mailSent(f.mailLog)).toBe("");
}, TEST_BUDGET_MS);
