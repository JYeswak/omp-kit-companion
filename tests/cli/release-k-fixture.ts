// Fixture support for RELEASEK1: builds exact main-role v3 records with authenticated platform K rows
// and a real release-qualification pending batch obligation. The store module under test is always the
// one named by FULL_SUITE_STORE (plant-parent runs these tests against the parent store).
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { runFixtureAsync } from "./fixture-process.ts";

const ROOT = resolve(import.meta.dir, "../..");
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

export interface KFixture {
	repo: string;
	cache: string;
	commit: string;
	parent: string;
	tree: string;
	recordPath: string;
	record: Record<string, any>;
	env: Record<string, string>;
}

export function runKFixture(argv: string[], cwd: string, env: Record<string, string>, floor = 30) {
	return runFixtureAsync(argv, { cwd, env, floor_s: floor, label: argv.slice(0, 3).join(" ") });
}

async function sh(argv: string[], cwd: string, env: Record<string, string>, floor = 30) {
	const result = await runFixtureAsync(argv, { cwd, env, floor_s: floor, label: argv.slice(0, 3).join(" ") });
	if (result.rc !== 0) throw new Error(`${argv.join(" ")}: ${text(result.stderr)}`);
	return text(result.stdout).trim();
}

const GENERATOR = String.raw`
import importlib.util, hashlib, json, os, sqlite3, sys
from pathlib import Path

store_path, repo, commit, cache, judge_root, mode, base = sys.argv[1:]
repo, cache, judge_root = map(Path, (repo, cache, judge_root))
spec = importlib.util.spec_from_file_location("release_k_store_under_test", store_path)
store = importlib.util.module_from_spec(spec)
sys.path.insert(0, str(Path(store_path).resolve().parent))
spec.loader.exec_module(store)

commit, base = commit, base
tree = store.text_output(store.checked_run(["git", "-C", str(repo), "rev-parse", commit + "^{tree}"]), "tree")
parent = store.text_output(store.checked_run(["git", "-C", str(repo), "rev-parse", commit + "^1"]), "parent")
checks = store.judge_identity(judge_root)
runtime = store.runtime_identity(judge_root)
metrics = store.load_metrics(judge_root)
prefix, environment = metrics.runtime_parts()
producer = store.default_producer(metrics.JUDGE_SHA256, metrics.suite_environment())
declared = sorted(store.declared_suite_files_from_git(repo, commit, "main"))
long_digest = None
if mode == "tiered":
    raw_manifest = store.checked_run(["git", "-C", str(repo), "show", f"{commit}:{store.TIER_MANIFEST}"])
    reduced, long_digest = store.release_tiers(raw_manifest, set(declared))
    declared = sorted(reduced)
rows = []
for path in declared:
    row = {
        "path": path, "runner": "bun", "elapsed_ms": 1.0, "started_ms": 0, "finished_ms": 1,
        "wait_ms": 0.0, "setup_ms": 0.0, "run_ms": 1.0, "phase_basis": "stage-queue+exec-marker",
        "cpu_user_ms": 0.0, "cpu_system_ms": 0.0, "rc": 0, "command": ["bun", "test", path],
        "complete": True, "judge": producer,
        "output_sha256": hashlib.sha256((path + ":suite").encode()).hexdigest(),
        "closure": {"kind": "whole-source-tree", "tree": tree},
    }
    rows.append(row)
log = "release-k fixture log\n"
log_sha256 = hashlib.sha256(log.encode()).hexdigest()
judge = {"role": "main", "checks_sha256": checks, "runtime": runtime}
entry = {
    "version": 3, "tree": tree, "judge_role": "main", "checks": checks, "runtime": runtime,
    "environment": environment, "verdict": "PASS", "exit_code": 0, "judge": judge,
    "evidence": {
        "log_sha256": log_sha256, "complete": True, "files": rows, "declared_files": declared,
        "suite_policy": "SUITEDECLARE1", "bun_files": len(rows), "bun_ran": len(rows), "bun_fail": 0,
        "shell_suites": 0, "shell_fail": 0, "py_suites": 0, "py_fail": 0,
        "covered_by_focused": {"bun": [], "shell": [], "py": []},
    },
}
if long_digest is not None:
    entry["evidence"]["long_tier_manifest_sha256"] = long_digest
cache.mkdir(parents=True, exist_ok=True)
record_path = cache / (store.record_key(tree, "main", checks, runtime) + ".json")
(record_path.with_suffix(".log")).write_text(log)

if mode == "full":
    # The pending older request makes its changed file an owed batch obligation.
    common = Path(store.text_output(store.checked_run(
        ["git", "-C", str(repo), "rev-parse", "--path-format=absolute", "--git-common-dir"]), "git dir"))
    db_dir = common / "omp-kit" / "release-qualification"
    db_dir.mkdir(parents=True, exist_ok=True)
    with sqlite3.connect(db_dir / "requests-v1.sqlite3") as db:
        db.execute("CREATE TABLE IF NOT EXISTS requests (id INTEGER PRIMARY KEY, sha TEXT NOT NULL UNIQUE, "
                   "created INTEGER NOT NULL, owner TEXT, done INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0, 1)), "
                   "overdue INTEGER NOT NULL DEFAULT 0 CHECK (overdue IN (0, 1)))")
        db.execute("DELETE FROM requests")
        db.execute("INSERT INTO requests(sha, created, done) VALUES (?, 1, 0)", (base,))
    parent_probe = store.run(["git", "-C", str(repo), "rev-parse", "--verify", "--quiet", base + "^1"], deadline_s=10)
    base_parent = store.text_output(parent_probe.stdout, "parent") if parent_probe.rc == 0 else None
    obligations = [
        {"commit": base, "parent": base_parent, "files": ["tests/cli/base.test.ts"]},
        {"commit": commit, "parent": parent, "files": ["tests/cli/linux.test.ts", "tests/cli/runtime.test.ts"]},
    ]
    selection = sorted({p for row in obligations for p in row["files"]})
    k_width = 2
    digest = metrics.environment_digest(environment)
    darwin_runtime = runtime if runtime.startswith("Darwin/") else f"Darwin/arm64/bun-1.3.0/python-3.11.0/env-{digest}"
    linux_runtime = f"Linux/x86_64/bun-1.3.0/python-3.11.0/env-{digest}"
    local_required = set(store.local_required(declared))
    k_rows = []
    for path in selection:
        platform = "darwin" if path in local_required else "linux"
        for copy in range(1, k_width + 1):
            k_rows.append({
                "path": path, "platform": platform, "copy": copy, "k": k_width,
                "commit": commit, "tree": tree,
                "origin": "local" if platform == "darwin" else "remote",
                "worker": None if platform == "darwin" else "omp-suite@contabo-1",
                "runtime": darwin_runtime if platform == "darwin" else linux_runtime,
                "environment": environment, "judge": producer, "rc": 0, "complete": True,
                "output_sha256": hashlib.sha256(f"{path}:{platform}:{copy}".encode()).hexdigest(),
            })
    entry["evidence"]["k"] = {
        "version": 1, "commit": commit, "tree": tree, "parent": parent, "judge": judge,
        "k": k_width, "selection": selection, "explicit_empty": False,
        "obligations": obligations, "rows": k_rows,
    }
elif mode == "tiered":
    store.release_k_proof.bind(store)
    req = store.release_k_proof.k_requirements(repo, commit)
    selection = req["selection"]
    obligations = req["obligations"]
    platforms = req["platforms"]
    k_width = 2
    digest = metrics.environment_digest(environment)
    darwin_runtime = runtime if runtime.startswith("Darwin/") else f"Darwin/arm64/bun-1.3.0/python-3.11.0/env-{digest}"
    linux_runtime = f"Linux/x86_64/bun-1.3.0/python-3.11.0/env-{digest}"
    k_rows = []
    for path in selection:
        platform = platforms[path]
        for copy in range(1, k_width + 1):
            k_rows.append({
                "path": path, "platform": platform, "copy": copy, "k": k_width,
                "commit": commit, "tree": tree,
                "origin": "local" if platform == "darwin" else "remote",
                "worker": None if platform == "darwin" else "omp-suite@contabo-1",
                "runtime": darwin_runtime if platform == "darwin" else linux_runtime,
                "environment": environment, "judge": producer, "rc": 0, "complete": True,
                "output_sha256": hashlib.sha256(f"{path}:{platform}:{copy}".encode()).hexdigest(),
            })
    entry["evidence"]["k"] = {
        "version": 1, "commit": commit, "tree": tree, "parent": parent, "judge": judge,
        "k": k_width, "selection": selection, "explicit_empty": False,
        "obligations": obligations, "rows": k_rows,
    }
else:
    entry["evidence"]["k"] = {
        "version": 1, "commit": commit, "tree": tree, "parent": parent, "judge": judge,
        "k": 2, "selection": [], "explicit_empty": True, "obligations": [], "rows": [],
    }
record_path.write_text(json.dumps(entry, indent=2, sort_keys=True) + "\n")
print(json.dumps({"recordPath": str(record_path), "tree": tree, "commit": commit, "parent": parent,
                  "checks": checks, "runtime": runtime}, sort_keys=True))
`;

export async function createKFixture(name: string, mode: "full" | "empty" | "tiered", storePath: string,
	root: string): Promise<KFixture> {
	const repo = join(root, `${name}-repo`);
	const cache = join(root, `${name}-cache`);
	mkdirSync(join(repo, "tests", "cli"), { recursive: true });
	mkdirSync(join(repo, "scripts"), { recursive: true });
	writeFileSync(join(repo, "scripts", "kitlib-tmp.sh"), readFileSync(join(ROOT, "scripts", "kitlib-tmp.sh")));
	const env: Record<string, string> = { ...cleanEnv(), GIT_CEILING_DIRECTORIES: root };
	const git = (...args: string[]) => sh(["git", "-C", repo, "-c", "user.name=RELEASEK1", "-c",
		"user.email=releasek1@example.invalid", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...args],
		repo, env);
	await git("init", "-q", "-b", "main");
	const write = (path: string, body: string) => {
		const full = join(repo, path);
		mkdirSync(join(full, ".."), { recursive: true });
		writeFileSync(full, body);
	};
	const test = (name: string) => `import { expect, test } from "bun:test";\ntest("${name}", () => expect(1).toBe(1));\n`;
	write("tests/cli/base.test.ts", test("base"));
	await git("add", "tests/cli/base.test.ts", "scripts/kitlib-tmp.sh");
	await git("commit", "-q", "-m", "[test] release K base");
	const base = await git("rev-parse", "HEAD");
	if (mode === "full") {
		write("tests/cli/linux.test.ts", test("linux"));
		write("tests/cli/runtime.test.ts", test("runtime"));
		await git("add", "tests/cli/linux.test.ts", "tests/cli/runtime.test.ts");
		await git("commit", "-q", "-m", "[test] release K candidate");
	} else if (mode === "tiered") {
		write("tests/cli/linux.test.ts", test("linux"));
		write("tests/cli/release-local.test.ts", test("release-local"));
		write("tests/cli/runtime.test.ts", test("runtime"));
		write("scripts/full-suite-verdict.sh", "#!/bin/sh\n# release-test-tiers-v1\n");
		const baseTree = await git("rev-parse", `${base}^{tree}`);
		mkdirSync(join(repo, ".github"), { recursive: true });
		const manifestPath = join(repo, ".github", "release-test-tiers.json");
		await sh(["python3", "-B", "-c", MANIFEST, storePath, base, baseTree, manifestPath], repo, env, 30);
		await git("add", "tests/cli/linux.test.ts", "tests/cli/release-local.test.ts",
			"tests/cli/runtime.test.ts", "scripts/full-suite-verdict.sh", ".github/release-test-tiers.json");
		await git("commit", "-q", "-m", "[test] release K tiered candidate");
	} else {
		write("README.md", "doc-only candidate\n");
		await git("add", "README.md");
		await git("commit", "-q", "-m", "[test] release K doc-only candidate");
	}
	const commit = await git("rev-parse", "HEAD");
	mkdirSync(cache, { recursive: true });
	const result = await sh(["python3", "-B", "-c", GENERATOR, storePath, repo, commit, cache, ROOT, mode, base],
		repo, env, 60);
	const info = JSON.parse(result.split("\n").pop()!) as { recordPath: string; tree: string };
	const record = JSON.parse(readFileSync(info.recordPath, "utf8"));
	return { repo, cache, commit, parent: base, tree: info.tree, recordPath: info.recordPath, record, env };
}

const MANIFEST = String.raw`
import importlib.util, sys
from pathlib import Path

store_path, commit, tree, out = sys.argv[1:]
sys.path.insert(0, str(Path(store_path).resolve().parent))
spec = importlib.util.spec_from_file_location("release_k_store_manifest", store_path)
store = importlib.util.module_from_spec(spec)
spec.loader.exec_module(store)
measured = {
    "tests/cli/base.test.ts": 1,
    "tests/cli/linux.test.ts": 1,
    "tests/cli/release-local.test.ts": 1,
    "tests/cli/runtime.test.ts": 10001,
}
doc = store.tier_document({"commit": commit, "tree": tree, "verdict_sha256": "c" * 64}, measured)
Path(out).write_bytes(store.tier_bytes(doc))
`;

export interface HistoricalFixture {
	repo: string;
	cache: string;
	commit: string;
	tree: string;
	env: Record<string, string>;
	marker: string;
	releaseVerdict: string;
}

const HISTORICAL_STORE = String.raw`#!/usr/bin/env python3
import argparse
import json
import os
from pathlib import Path

CHECKS = "a" * 64
RUNTIME = "Darwin/arm64/fixture/env-" + "b" * 64


class _Metrics:
    def pin_runtime(self):
        return self


def load_metrics(root):
    return _Metrics()


def judge_identity(root):
    return CHECKS


def runtime_identity(root):
    return RUNTIME


def cache_directory(repo, override):
    selected = override or os.environ.get("FULL_SUITE_VERDICT_CACHE_DIR")
    return Path(selected) if selected else Path(repo) / ".git" / "omp-kit" / "full-suite-verdict"


def record_key(tree, role, checks, runtime):
    return f"{tree}.{role}.fixture"


def lookup(repo, tree, role, checks, runtime, *, judge_root, cache_dir, suite_root, commit):
    path = cache_directory(Path(repo), cache_dir) / (record_key(tree, role, checks, runtime) + ".json")
    if not path.is_file():
        return None, "MISS"
    entry = json.loads(path.read_text())
    if entry.get("tree") != tree or entry.get("judge_role") != role:
        return None, "MISS"
    return entry, ""


def main():
    parser = argparse.ArgumentParser()
    actions = parser.add_subparsers(dest="action", required=True)
    for name in ("lookup", "require-pass"):
        cmd = actions.add_parser(name)
        cmd.add_argument("--repo", required=True)
        cmd.add_argument("--cache-dir")
        cmd.add_argument("--tree", required=True)
        cmd.add_argument("--role", required=True)
        cmd.add_argument("--judge-root", required=True)
        cmd.add_argument("--suite-root", required=True)
        if name == "lookup":
            cmd.add_argument("--checks", required=True)
            cmd.add_argument("--runtime", required=True)
    args = parser.parse_args()
    entry, reason = lookup(Path(args.repo), args.tree, args.role, CHECKS, RUNTIME,
                           judge_root=Path(args.judge_root), cache_dir=args.cache_dir,
                           suite_root=Path(args.suite_root), commit=None)
    if entry is not None and entry.get("verdict") == "PASS":
        print("PASS")
        return 0
    print(reason if reason.startswith("MISS") else "MISS")
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
`;

const HISTORICAL_RUNNER = String.raw`#!/bin/sh
printf 'ran\n' >> "$HISTORICAL_RUN_MARKER"
exit 0
`;

export async function createHistoricalReleaseFixture(name: string, root: string): Promise<HistoricalFixture> {
	const repo = join(root, `${name}-repo`);
	const cache = join(root, `${name}-cache`);
	const marker = join(root, `${name}-ran.marker`);
	mkdirSync(join(repo, "scripts"), { recursive: true });
	mkdirSync(cache, { recursive: true });
	const env: Record<string, string> = { ...cleanEnv(), GIT_CEILING_DIRECTORIES: root };
	const git = (...args: string[]) => sh(["git", "-C", repo, "-c", "user.name=RELEASEK1", "-c",
		"user.email=releasek1@example.invalid", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", ...args],
		repo, env);
	await git("init", "-q", "-b", "main");
	writeFileSync(join(repo, "scripts", "full-suite-verdict-store.py"), HISTORICAL_STORE);
	writeFileSync(join(repo, "scripts", "full-suite-verdict.sh"), HISTORICAL_RUNNER);
	await git("add", "scripts/full-suite-verdict-store.py", "scripts/full-suite-verdict.sh");
	await git("commit", "-q", "-m", "[test] historical release tree");
	const commit = await git("rev-parse", "HEAD");
	const tree = await git("rev-parse", `${commit}^{tree}`);
	const record = { version: 3, tree, judge_role: "main", verdict: "PASS", exit_code: 0, evidence: {} };
	writeFileSync(join(cache, `${tree}.main.fixture.json`), JSON.stringify(record));
	for (const script of ["release-verdict.sh", "fixed-env.sh", "kitlib-shimpath.sh", "kitlib-tmp.sh"]) {
		copyFileSync(join(ROOT, "scripts", script), join(repo, "scripts", script));
	}
	return { repo, cache, commit, tree, env, marker,
		releaseVerdict: join(repo, "scripts", "release-verdict.sh") };
}

function cleanEnv(): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (value !== undefined && !key.startsWith("FULL_SUITE_REMOTE") && !key.startsWith("FIXTURE_")) env[key] = value;
	}
	env.OMP_KIT_OMP_SRC_FETCH = "0";
	return env;
}

export async function requirePassWithStore(storePath: string, f: KFixture, options: {
	cache?: string; enrolled?: boolean; tree?: string;
} = {}) {
	const argv = ["python3", "-B", storePath, "require-pass", "--repo", f.repo, "--tree", options.tree ?? f.tree,
		"--role", "main", "--judge-root", ROOT, "--suite-root", f.repo, "--cache-dir", options.cache ?? f.cache];
	if (options.enrolled) argv.push("--commit", f.commit, "--parent", f.parent);
	const result = await runFixtureAsync(argv, { cwd: f.repo, env: f.env, floor_s: 30, label: "release K store" });
	return { rc: result.rc, out: `${text(result.stdout)}\n${text(result.stderr)}`.trim() };
}
