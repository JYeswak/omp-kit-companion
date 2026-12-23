import { expect, test } from "bun:test";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { run } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { installFixtureRole } from "./full-suite-role-fixture.ts";

const root = resolve(import.meta.dir, "../..");
const judge = process.env.FULL_SUITE_JUDGE_UNDER_TEST ?? join(root, "scripts/full-suite-verdict.sh");
const recent = "tests/cli/zz-recent.test.ts";
const changed = "tests/cli/yy-changed.test.ts";
const dependent = "tests/cli/xx-dependent.test.ts";
const unrelated = "tests/cli/aa-unrelated.test.ts";
const local = "tests/cli/service.test.ts";
const localTail = "tests/cli/runtime.test.ts";
const paths = [recent, changed, dependent, unrelated, local, localTail].sort();
const notice = "FULL-SUITE: FIRST_FILE_FAILURE ";
const decoder = new TextDecoder();

function input(root: string, path: string, data: string, mode?: number) {
	const file = join(root, path);
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, data, { mode });
}

const header = 'import { expect, test } from "bun:test";\n';
const visit = 'import { appendFileSync, readFileSync } from "node:fs";\nconst trace = "var/agent-tmp/likelyfirst-order";\n';

// A single worker slot makes the first actual entry deterministic. The unrelated
// suite reads the real predecessor's start latch from the same owned archive.
test.skipIf(process.platform !== "linux")("LIKELYFIRST1 runs the regression before unrelated work and retains every row", async () => {
	const tmp = ownedTmp("likelyfirst", { autoCleanup: false });
	const repo = join(tmp.path, "repo");
	const worker = join(tmp.path, "worker");
	const cache = join(tmp.path, "cache");
	const command = async (argv: string[], env?: Record<string, string>) => {
		const p = await run(argv, { cwd: repo, env, deadline_s: fixtureDeadlineS(30) });
		return { rc: p.rc, stdout: decoder.decode(p.stdout).trim(), stderr: decoder.decode(p.stderr) };
	};
	const git = async (...args: string[]) => {
		const r = await command(["git", "-c", "core.hooksPath=/dev/null", ...args]);
		expect(r.rc, r.stderr).toBe(0);
		return r.stdout;
	};
	const commit = async (subject: string) => {
		await git("add", "scripts", "src", "tests");
		await git("-c", "user.name=LIKELYFIRST fixture", "-c", "user.email=test@example.invalid", "commit", "-qm", subject);
		return git("rev-parse", "HEAD");
	};
	try {
		mkdirSync(repo);
		mkdirSync(join(worker, "work"), { recursive: true });
		const pins = await command(["python3", "-B", join(root, "scripts/full-suite-remote.py"), "pins", "--marker"]);
		expect(pins.rc, pins.stderr).toBe(0);
		installFixtureRole(worker, pins.stdout);
		const ssh = join(tmp.path, "ssh");
		input(tmp.path, "ssh", `#!/usr/bin/env python3
import json, os, sys
cmd = sys.argv[-1]
if "@@disk" in cmd:
    print(json.dumps({"pins": ${JSON.stringify(pins.stdout)}}))
    print("@@disk 99999999\\n@@mem 9999999\\n@@cpu 2")
    sys.exit(0)
os.environ["HOME"] = ${JSON.stringify(worker)}
os.execvp("sh", ["sh", "-c", cmd])
`, 0o700);
		const env = { ...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)), OMP_KIT_OMP_SRC_FETCH: "0", FULL_SUITE_REMOTE: "1", FULL_SUITE_REMOTE_JOBS: "1",
			FULL_SUITE_REMOTE_WORKERS: "omp-suite@fixture", FULL_SUITE_REMOTE_SSH: ssh, FULL_SUITE_JOBS: "1",
			FULL_SUITE_LEASE_DIR: join(tmp.path, "lease") };
		const invoke = async (sha: string) => {
			const result = await command(["sh", judge, "--repo", repo, "--commit", sha, "--judge-role", "main", "--cache-dir", cache], env);
			const tree = await git("rev-parse", `${sha}^{tree}`);
			const names = readdirSync(cache).filter(name => name.startsWith(`${tree}.main.`) && name.endsWith(".json"));
			expect(names, result.stdout + result.stderr).toHaveLength(1);
			const filename = join(cache, names[0]!);
			return { ...result, tree, record: JSON.parse(readFileSync(filename, "utf8")), log: readFileSync(filename.replace(/\.json$/, ".log"), "utf8") };
		};
		input(repo, "scripts/kitlib-tmp.sh", readFileSync(join(root, "scripts/kitlib-tmp.sh"), "utf8"));
		input(repo, "src/edition.ts", "export const edition = 1;\n");
		input(repo, "src/edition-api.ts", 'export { edition } from "./edition.ts";\n');
		input(repo, dependent, header + 'import { edition } from "../../src/edition-api.ts"; test("dependent", () => expect(edition).toBeGreaterThan(0));');
		input(repo, changed, header + 'test("original test", () => expect(1).toBe(1));');
		const setLocal = (label: string) => { input(repo, local, header + visit +
			`test(${JSON.stringify(label)}, () => { appendFileSync(trace, "local-front\\n"); expect(1).toBe(1); });`);
		};
		setLocal("original local case");
		input(repo, localTail, header + visit + 'test("local unrelated", () => { appendFileSync(trace, "local-tail\\n"); console.log("LIKELYFIRST_LOCAL=" + JSON.stringify(readFileSync(trace, "utf8").trim().split("\\n"))); });');
		input(repo, unrelated, header + visit + 'test("unrelated", () => { appendFileSync(trace, "unrelated\\n"); console.log("LIKELYFIRST_ENTRY=" + JSON.stringify(readFileSync(trace, "utf8").trim().split("\\n"))); });');
		const setRecent = (value: number, suffix = "") => input(repo, recent, header + visit +
			`test("seeded release regression", () => { appendFileSync(trace, "regression\\n"); expect(${value}).toBe(1); });\n${suffix}`);
		setRecent(1);
		await git("init", "-q");
		const good = await invoke(await commit("complete green comparison anchor"));
		expect(good.rc, good.stdout + good.stderr).toBe(0);
		setRecent(2);
		const bad = await invoke(await commit("regression seen in a prior terminal run"));
		expect(bad.record).toMatchObject({ verdict: "FAIL", evidence: { complete: true } });
		expect(bad.log).toContain("seeded release regression");
		expect(bad.record.evidence.files).toContainEqual(expect.objectContaining({ path: recent, complete: true, rc: 1 }));
		input(cache, "only-local-timing-hints.json", JSON.stringify({ judge_role: "main", checks: bad.record.checks,
			evidence: { files: [{ path: localTail, elapsed_ms: 60_000 }, { path: local, elapsed_ms: 100 }] } }));
		input(cache, "timings/remote-linux.json", JSON.stringify({ files: { [unrelated]: 60_000, [dependent]: 40_000, [changed]: 20_000, [recent]: 100 } }));
		setRecent(2, "// The prior failure is also changed in this exact candidate.\n");
		input(repo, changed, header + 'test("changed test", () => expect(2).toBe(2));');
		input(repo, "src/edition.ts", "export const edition = 2;\n");
		setLocal("changed local case");
		const exact = await commit("candidate with a changed test and changed implementation");
		const result = await invoke(exact);
		expect(result.record).toMatchObject({ verdict: "FAIL", judge_role: "main", evidence: { complete: true } });
		expect(result.record.evidence.declared_files.slice().sort()).toEqual(paths);
		expect(result.record.evidence.remote.local_required.slice().sort()).toEqual([localTail, local]);
		expect(result.record.evidence.remote.shards).toEqual([expect.objectContaining({
			worker: "omp-suite@fixture", files: expect.arrayContaining([recent, changed, dependent, unrelated]),
		})]);
		const rows: {path: string; complete: boolean; rc: number}[] = result.record.evidence.files;
		expect(rows.map(row => ({ path: row.path, complete: row.complete, rc: row.rc })).sort((a, b) => a.path.localeCompare(b.path)))
			.toEqual(paths.map(path => ({ path, complete: true, rc: path === recent ? 1 : 0 })));
		const emitted = result.stdout.split("\n").filter(line => line.startsWith(notice)).map(line => JSON.parse(line.slice(notice.length)));
		expect(emitted).toContainEqual(expect.objectContaining({ commit: exact, path: recent, test: "seeded release regression", role: "main", origin: "remote" }));
		const entry = result.log.match(/^LIKELYFIRST_ENTRY=(.+)$/m)?.[1];
		if (entry === '["unrelated"]' && process.env.FULL_SUITE_JUDGE_UNDER_TEST) {
			console.log("LIKELYFIRST1_PARENT_ASSERTION unrelated_file_started_before_regression");
		}
		expect(entry, "unrelated work must observe the actual regression's start latch").toBe('["regression","unrelated"]');
		expect(result.stdout).toContain("advisory priorities=4;");
		expect(result.log.match(/^LIKELYFIRST_LOCAL=(.+)$/m)?.[1]).toBe('["local-front","local-tail"]');

		// A shared-runtime edit makes the real selector return FULL. Keep all
		// assignments and the original timing order, even with a prior named RED.
		input(repo, "src/kitlib/run.ts", "export const shared = true;\n");
		const overbroad = await commit("shared runtime edit");
		const fileList = join(tmp.path, "files");
		const requiredList = join(tmp.path, "required");
		writeFileSync(fileList, paths.join("\n"));
		writeFileSync(requiredList, local + "\n" + localTail + "\n");
		input(cache, "timings/remote-linux.json", JSON.stringify({ files: { [unrelated]: 60_000, [dependent]: 40_000, [changed]: 20_000, [recent]: 100 } }));
		const plan = async (mode: "stock" | "full" | "likely", sha: string) => {
			const out = join(tmp.path, mode);
			mkdirSync(out);
			const result = await command(["python3", "-B", join(root, "scripts/full-suite-remote.py"), "plan",
				"--repo", repo, "--commit", sha, "--tree", await git("rev-parse", `${sha}^{tree}`),
				"--role", "main", "--checks", "fixture", "--files", fileList, "--local-required", requiredList,
				"--cache-dir", cache, "--out", out, "--archive", repo, ...(mode === "stock" ? ["--selection"] : [])], env);
			expect(result.rc, result.stdout + result.stderr).toBe(0);
			const priorityFile = join(out, "priority");
			return { result, plan: JSON.parse(readFileSync(join(out, "plan.json"), "utf8")),
				priorities: Bun.file(priorityFile),
				status: mode === "full" ? readFileSync(join(out, "priority.status"), "utf8").trim() : null };
		};
		const likely = await plan("likely", exact);
		expect((await likely.priorities.text()).trim().split("\n")).toEqual([recent, local, changed, dependent]);
		const stock = await plan("stock", overbroad);
		const full = await plan("full", overbroad);
		expect(full.status).toBe("FULL src/kitlib/run.ts");
		expect(full.result.stdout).toContain("advisory priorities unavailable; using the original timing order");
		expect(await full.priorities.exists()).toBe(false);
		expect(full.plan).toEqual(stock.plan);
		expect(full.plan.shards).toEqual([{ worker: "omp-suite@fixture", jobs: 1, files: [unrelated, dependent, changed, recent] }]);
		console.log("LIKELYFIRST1_CONTROL=recent,changed,dependent,once,whole,selector_bounded");
	} finally {
		tmp.cleanup();
	}
}, fixtureDeadlineS(120) * 1000);
