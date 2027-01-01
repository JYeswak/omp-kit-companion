import { afterAll, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { runSync } from "../../src/kitlib/run.ts";
import { KNOWN_JOBS, renderLaunchdPlist, resolveOperatorCommand } from "../../src/service.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

const ROOT = resolve(import.meta.dir, "..", "..");
const AUTOCUT = join(ROOT, "scripts", "autocut.sh");
const ENTRY = join(ROOT, "scripts", "autocut-entry.sh");
const scratchRoot = join(ROOT, "var", "agent-tmp");
const temp = ownedTmp("autocut-entry", { root: scratchRoot });
afterAll(() => temp.cleanup());

const sha256 = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

function git(repo: string, env: Record<string, string>, ...args: string[]): string {
	const result = runSync(["git", "-C", repo, ...args], { cwd: repo, env, deadline_s: fixtureDeadlineS(20) });
	if (result.rc !== 0) throw new Error(`git ${args.join(" ")} failed: ${text(result.stderr)}`);
	return text(result.stdout).trim();
}

function baseEnv(home: string, extra: Record<string, string> = {}): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
	Object.assign(env, {
		HOME: home,
		TMPDIR: join(home, "tmp"),
		LC_ALL: "C",
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_CONFIG_GLOBAL: join(home, ".gitconfig"),
		GIT_AUTHOR_NAME: "Fixture",
		GIT_AUTHOR_EMAIL: "fixture@example.invalid",
		GIT_COMMITTER_NAME: "Fixture",
		GIT_COMMITTER_EMAIL: "fixture@example.invalid",
		...extra,
	});
	mkdirSync(join(home, "tmp"), { recursive: true });
	writeFileSync(join(home, ".gitconfig"), "");
	return env;
}

interface RepoFixture {
	home: string;
	repo: string;
	origin: string;
	env: Record<string, string>;
	base: string;
	commit: (version: string, label: string, store?: string) => string;
	publish: () => void;
}

function fixtureRepo(label: string, options: { store?: string; commits?: number } = {}): RepoFixture {
	const home = join(temp.path, `${label}-home`);
	const repo = join(home, "repo");
	const origin = join(home, "origin.git");
	mkdirSync(join(repo, "scripts"), { recursive: true });
	mkdirSync(join(repo, "src"), { recursive: true });
	mkdirSync(join(repo, "changelog.d"), { recursive: true });
	const env = baseEnv(home, {
		AUTOCUT_NO_FETCH: "1",
		AUTOCUT_PREFLIGHT_TIMEOUT_S: "10",
		GIT_CEILING_DIRECTORIES: home,
	});
	git(repo, env, "init", "-q", "--bare", origin);
	git(repo, env, "init", "-q", "-b", "main");
	git(repo, env, "remote", "add", "origin", origin);
	writeFileSync(join(repo, "package.json"), '{"name":"fixture","version":"0.1.0"}\n');
	writeFileSync(join(repo, "CHANGELOG.md"), "# Changelog\n\n## [Unreleased]\n\n## [0.1.0] - 2026-01-01\n\n- Base.\n");
	if (options.store) writeFileSync(join(repo, "scripts", "full-suite-verdict-store.py"), options.store, { mode: 0o755 });
	git(repo, env, "add", "-A");
	git(repo, env, "commit", "-q", "-m", "base", "--no-verify");
	const base = git(repo, env, "rev-parse", "HEAD");
	git(repo, env, "tag", "v0.1.0", base);
	git(repo, env, "push", "-q", "origin", "main", "--tags");
	writeFileSync(join(home, "releases.json"),
		'[[{"tag_name":"v0.1.0","draft":false,"prerelease":false,"published_at":"2026-01-01T00:00:00Z"}]]\n');
	env.AUTOCUT_RELEASES_JSON = join(home, "releases.json");
	const commit = (version: string, label: string, store?: string): string => {
		writeFileSync(join(repo, "package.json"), `{"name":"fixture","version":"${version}"}\n`);
		writeFileSync(join(repo, "src", `${label}.txt`), `${label}\n`);
		writeFileSync(join(repo, "changelog.d", `ompkit-${label}.md`), `### Added\n- ${label}.\n`);
		if (store) writeFileSync(join(repo, "scripts", "full-suite-verdict-store.py"), store, { mode: 0o755 });
		git(repo, env, "add", "-A");
		git(repo, env, "commit", "-q", "-m", `deliver ${label}`, "-m", `Bead: ompkit-${label}`, "--no-verify");
		return git(repo, env, "rev-parse", "HEAD");
	};
	const publish = (): void => {
		git(repo, env, "push", "-q", "origin", "main");
		git(repo, env, "fetch", "-q", "origin");
	};
	if (options.commits !== undefined) {
		for (let index = 1; index <= options.commits; index++) commit("0.1.1", `work-${index}`);
		publish();
	}
	return { home, repo, origin, env, base, commit, publish };
}

const CANDIDATE_STORE = `#!/usr/bin/env python3
import os, sys
action = sys.argv[1]
tree = sys.argv[sys.argv.index("--tree") + 1]
log = os.environ.get("FIXTURE_CANDIDATE_LOG")
if log:
    with open(log, "a", encoding="utf-8") as handle:
        handle.write(action + " " + tree + "\\n")
state = os.environ.get("FIXTURE_VERDICT_STATE", "MISS")
mapping = os.environ.get("FIXTURE_VERDICT_MAP")
if mapping and os.path.exists(mapping):
    import json
    state = json.load(open(mapping, encoding="utf-8")).get(tree, state)
if action == "qualification-state":
    print(state)
    sys.exit(0 if state == "PASS" else 1)
print(state if state in ("PASS", "FAIL") else "MISS")
sys.exit(0 if state == "PASS" else 1)
`;

function driver(home: string, options: { redSha?: string } = {}): { dir: string; env: Record<string, string>; events: string; dispatches: string; realStore: string; realStart: string } {
	const dir = join(home, "driver", "scripts");
	mkdirSync(dir, { recursive: true });
	const realStore = join(ROOT, "scripts", "full-suite-verdict-store.py");
	const realStart = join(ROOT, "scripts", "release-verdict-start.py");
	const realPrefilter = join(ROOT, "scripts", "autocut-verdict-prefilter.py");
	const realIntent = join(ROOT, "scripts", "qualification-intent.py");
	for (const name of ["autocut.sh", "kitlib-tmp.sh", "pysafe.py", "full-suite-verdict-store.py", "kitlib_run.py", "autocut-qualification-lookup.py"]) {
		const link = join(dir, name);
		if (!existsSync(link)) symlinkSync(join(ROOT, "scripts", name), link);
	}
	const intent = `#!/usr/bin/env python3
import os, sys
if len(sys.argv) >= 2 and sys.argv[1] == "queue":
    mode = os.environ.get("FIXTURE_QUEUE_MODE", "")
    if mode == "timeout": sys.exit(124)
    if mode == "empty": sys.exit(0)
    if mode == "post-timeout":
        marker = os.environ.get("FIXTURE_QUEUE_MARKER", "")
        count = int(open(marker, "r", encoding="utf-8").read(64).strip() or "0") if marker and os.path.exists(marker) else 0
        if marker:
            with open(marker, "w", encoding="utf-8") as handle: handle.write(str(count + 1))
        if count >= 1: sys.exit(124)
if len(sys.argv) >= 2 and sys.argv[1] == "record" and os.environ.get("FIXTURE_QUEUE_MODE") == "record-read-fail":
    import subprocess
    db = os.path.join(sys.argv[2], ".git", "omp-kit", "release-qualification", "requests-v1.sqlite3")
    saved = db + ".saved"
    if os.path.exists(db): os.replace(db, saved)
    with open(db, "w", encoding="utf-8") as handle: handle.write("corrupt")
    proc = subprocess.run([sys.executable, os.environ["REAL_INTENT"], *sys.argv[1:]], capture_output=True, text=True)
    os.unlink(db)
    if os.path.exists(saved): os.replace(saved, db)
    sys.stdout.write(proc.stdout); sys.stderr.write(proc.stderr); sys.exit(proc.returncode)
os.execv(sys.executable, [sys.executable, os.environ["REAL_INTENT"], *sys.argv[1:]])
`;
	writeFileSync(join(dir, "qualification-intent.py"), intent, { mode: 0o755 });
	const events = join(home, "events.log");
	const dispatches = join(home, "dispatches.log");
	const preflight = `#!/bin/sh
set -u
case "\${1:-}" in
  ci)
    printf 'ci %s\\n' "\${3:-}" >> "$EVENT_LOG"
    if [ -n "\${RED_SHA:-}" ] && [ "\${3:-}" = "$RED_SHA" ]; then
      printf 'CI_NOT_GREEN sha=%s workflow=ci.yml reason=fixture-red\\n' "\${3:-}"
      exit 1
    fi
    printf 'CI_GREEN sha=%s workflow=ci.yml run=1 conclusion=success\\n' "\${3:-}"
    exit 0 ;;
  product_beads)
    printf 'product_beads %s\\n' "\${4:-}" >> "$EVENT_LOG"
    exit 0 ;;
  cadence) exit 0 ;;
  *) printf 'unexpected preflight %s\\n' "\${1:-}" >&2; exit 2 ;;
esac
`;
	writeFileSync(join(dir, "release-preflight.sh"), preflight);
	const prefilter = `#!/usr/bin/env python3
import os, sys
with open(os.environ["EVENT_LOG"], "a", encoding="utf-8") as handle:
    handle.write("prefilter " + " ".join(sys.argv[1:]) + "\\n")
os.execv(sys.executable, [sys.executable, os.environ["REAL_PREFILTER"], *sys.argv[1:]])
`;
	writeFileSync(join(dir, "autocut-verdict-prefilter.py"), prefilter);
	const start = `#!/usr/bin/env python3
import os, sqlite3, sys
if len(sys.argv) >= 2 and sys.argv[1] in ("--qualification-intent", "--qualification-intent-mark"):
    os.execv(sys.executable, [sys.executable, os.environ["REAL_START"], *sys.argv[1:]])
if len(sys.argv) >= 2 and sys.argv[1] in ("--autocut-page", "--autocut-stall-watch", "--release-publish-record"):
    sys.exit(0)
with open(os.environ["DISPATCH_LOG"], "a", encoding="utf-8") as handle:
    handle.write(" ".join(sys.argv[1:]) + "\\n")
mode = os.environ.get("FIXTURE_DISPATCH_MODE", "commit")
if mode in ("commit", "commit-then-fail") and len(sys.argv) >= 3:
    repo, sha = sys.argv[1], sys.argv[2]
    state = os.path.join(repo, ".git", "omp-kit", "release-qualification")
    os.makedirs(state, exist_ok=True, mode=0o700)
    con = sqlite3.connect(os.path.join(state, "requests-v1.sqlite3"))
    con.executescript("CREATE TABLE IF NOT EXISTS frontier (id INTEGER PRIMARY KEY CHECK (id = 1), sha TEXT NOT NULL);CREATE TABLE IF NOT EXISTS requests (id INTEGER PRIMARY KEY, sha TEXT NOT NULL UNIQUE, created INTEGER NOT NULL, owner TEXT, done INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0, 1)), overdue INTEGER NOT NULL DEFAULT 0 CHECK (overdue IN (0, 1)));")
    con.execute("INSERT OR IGNORE INTO requests(sha, created) VALUES (?, 1)", (sha,))
    con.execute("INSERT OR REPLACE INTO frontier(id, sha) VALUES (1, ?)", (sha,))
    con.commit()
sys.exit(1 if mode in ("commit-then-fail", "fail-no-commit") else 0)
`;
	writeFileSync(join(dir, "release-verdict-start.py"), start);
	const env = baseEnv(home, {
		AUTOCUT_NO_FETCH: "1",
		AUTOCUT_PREFLIGHT_TIMEOUT_S: "10",
		OMP_KIT_AUTOCUT_DEV: "1",
		EVENT_LOG: events,
		DISPATCH_LOG: dispatches,
		REAL_STORE: realStore,
		REAL_START: realStart,
		REAL_PREFILTER: realPrefilter,
		REAL_INTENT: realIntent,
		FULL_SUITE_VERDICT_CACHE_DIR: join(home, "verdict-cache"),
		FIXTURE_CANDIDATE_LOG: join(home, "candidate-store.log"),
		GIT_CEILING_DIRECTORIES: home,
		RED_SHA: options.redSha ?? "",
	});
	mkdirSync(env.FULL_SUITE_VERDICT_CACHE_DIR, { recursive: true });
	return { dir, env, events, dispatches, realStore, realStart };
}

function releaseFixture(label: string): { home: string; env: Record<string, string>; prefix: string; release: string; entry: string; version: string } {
	const home = join(temp.path, `${label}-home`);
	const prefix = join(home, ".local", "opt", "omp-kit");
	const version = "0.9.9";
	const release = join(prefix, "releases", version);
	mkdirSync(join(release, "scripts"), { recursive: true });
	mkdirSync(join(release, "bin"), { recursive: true });
	const members = [
		"scripts/autocut-entry.sh",
		"scripts/autocut.sh",
		"scripts/release-local.sh",
		"scripts/release-preflight.sh",
		"scripts/release-verdict-start.py",
		"scripts/release-verdict.sh",
		"scripts/full-suite-verdict-store.py",
		"scripts/autocut-verdict-prefilter.py",
		"scripts/autocut-qualification-lookup.py",
		"scripts/qualification-intent.py",
		"scripts/kitlib-tmp.sh",
		"scripts/pysafe.py",
	];
	const rows: { path: string; sha256: string }[] = [];
	const binary = Buffer.from("#!/bin/sh\nexit 0\n");
	writeFileSync(join(release, "bin", "omp-kit"), binary);
	rows.push({ path: "bin/omp-kit", sha256: sha256(binary) });
	for (const member of members) {
		const dest = join(release, member);
		copyFileSync(join(ROOT, member), dest);
		rows.push({ path: member, sha256: sha256(readFileSync(dest)) });
	}
	rows.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
	const manifest = Buffer.from(JSON.stringify({ schema_version: 1, version, source_tag: `v${version}`, files: rows }, null, 2) + "\n");
	writeFileSync(join(release, "release-manifest.json"), manifest);
	const proofDir = join(prefix, "verified-releases");
	mkdirSync(proofDir, { recursive: true, mode: 0o700 });
	chmodSync(proofDir, 0o700);
	writeFileSync(join(proofDir, `${version}.json`), JSON.stringify({
		schema_version: 1, version, archive_sha256: "a".repeat(64), manifest_sha256: sha256(manifest),
	}) + "\n", { mode: 0o600 });
	const env = baseEnv(home);
	// Plan reaches cadence without touching the network or any candidate.
	return { home, env, prefix, release, entry: join(release, "scripts", "autocut-entry.sh"), version };
}

test("AUTOCUTENTRY1 box 1: the installed entry runs from its verified closure; copied, tampered and unverified members refuse before any candidate effect", () => {
	const f = releaseFixture("entry");
	const repo = fixtureRepo("entry-repo");
	const runEntry = (entry = f.entry, env: Record<string, string> = {}) => runSync(
		["sh", entry, "plan", "--repo", repo.repo], { cwd: f.home, env: { ...f.env, ...repo.env, ...env }, deadline_s: fixtureDeadlineS(30) });
	const logPath = join(repo.repo, ".git", "omp-kit", "autocut.log");
	const positive = runEntry();
	const positiveOut = text(positive.stdout) + text(positive.stderr);
	expect(positive.rc, positiveOut).toBe(0);
	expect(positiveOut, positiveOut).toContain('"action":"WAIT"');
	expect(existsSync(logPath)).toBe(true);

	// Copied member: the same bytes outside the release layout refuse with no effect.
	const copiedHome = join(temp.path, "entry-copied-home");
	mkdirSync(join(copiedHome, "scripts"), { recursive: true });
	const copied = join(copiedHome, "scripts", "autocut-entry.sh");
	copyFileSync(ENTRY, copied);
	const copiedRepo = fixtureRepo("entry-copied-repo");
	const copiedLog = join(copiedRepo.repo, ".git", "omp-kit", "autocut.log");
	const marker = join(copiedHome, "qualify-called");
	const copiedRun = runSync(["sh", copied, "plan", "--repo", copiedRepo.repo], {
		cwd: copiedHome,
		env: { ...f.env, ...copiedRepo.env, AUTOCUT_QUALIFY: `sh -c 'echo called > ${marker}'` },
		deadline_s: fixtureDeadlineS(20),
	});
	expect(copiedRun.rc).toBe(4);
	expect(text(copiedRun.stderr)).toContain("COPIED_MEMBER");
	expect(existsSync(copiedLog)).toBe(false);
	expect(existsSync(marker)).toBe(false);

	// Tampered closure member: changing a shipped script refuses before any candidate effect.
	const tamperedRepo = fixtureRepo("entry-tampered-repo");
	const tampered = releaseFixture("entry-tampered");
	writeFileSync(join(tampered.release, "scripts", "release-local.sh"), readFileSync(join(tampered.release, "scripts", "release-local.sh"), "utf8") + "\n# tampered\n");
	const tamperedRun = runSync(["sh", tampered.entry, "plan", "--repo", tamperedRepo.repo], {
		cwd: tampered.home, env: { ...tampered.env, ...tamperedRepo.env }, deadline_s: fixtureDeadlineS(20),
	});
	expect(tamperedRun.rc).toBe(4);
	expect(text(tamperedRun.stderr)).toContain("TAMPERED_MEMBER");
	expect(existsSync(join(tamperedRepo.repo, ".git", "omp-kit", "autocut.log"))).toBe(false);

	// Unverified release: missing proof refuses, and an unlisted member refuses.
	const unverifiedRepo = fixtureRepo("entry-unverified-repo");
	const unverified = releaseFixture("entry-unverified");
	rmSync(join(unverified.prefix, "verified-releases", `${unverified.version}.json`));
	const unverifiedRun = runSync(["sh", unverified.entry, "plan", "--repo", unverifiedRepo.repo], {
		cwd: unverified.home, env: { ...unverified.env, ...unverifiedRepo.env }, deadline_s: fixtureDeadlineS(20),
	});
	expect(unverifiedRun.rc).toBe(4);
	expect(text(unverifiedRun.stderr)).toContain("UNVERIFIED_MEMBER");
	expect(existsSync(join(unverifiedRepo.repo, ".git", "omp-kit", "autocut.log"))).toBe(false);

	const extraRepo = fixtureRepo("entry-extra-repo");
	const extra = releaseFixture("entry-extra");
	writeFileSync(join(extra.release, "scripts", "copied-autocut.sh"), "#!/bin/sh\n", { mode: 0o755 });
	const extraRun = runSync(["sh", extra.entry, "plan", "--repo", extraRepo.repo], {
		cwd: extra.home, env: { ...extra.env, ...extraRepo.env }, deadline_s: fixtureDeadlineS(20),
	});
	expect(extraRun.rc).toBe(4);
	expect(text(extraRun.stderr)).toContain("UNVERIFIED_MEMBER");
	expect(existsSync(join(extraRepo.repo, ".git", "omp-kit", "autocut.log"))).toBe(false);

	// Planted direct autocut.sh in a copied non-checkout directory also refuses.
	const directCopy = join(copiedHome, "scripts", "autocut.sh");
	copyFileSync(AUTOCUT, directCopy);
	const directRun = runSync(["sh", directCopy, "plan", "--repo", copiedRepo.repo], {
		cwd: copiedHome, env: { ...f.env, ...copiedRepo.env }, deadline_s: fixtureDeadlineS(20),
	});
	expect(directRun.rc).toBe(4);
	expect(text(directRun.stderr)).toContain("COPIED_MEMBER");
	expect(existsSync(copiedLog)).toBe(false);
}, fixtureDeadlineS(120) * 1000);

test("AUTOCUTENTRY1 box 1: the legacy archive-main operator config refuses", () => {
	const home = join(temp.path, "legacy-home");
	mkdirSync(join(home, ".config", "omp-kit"), { recursive: true });
	const configPath = join(home, ".config", "omp-kit", "fleet-watch.json");
	writeFileSync(configPath, JSON.stringify({
		autocut: {
			argv: ["/bin/sh", "-c", "git archive refs/remotes/origin/main scripts | tar -x -C /tmp/legacy && sh /tmp/legacy/scripts/autocut.sh run"],
			cwd: home,
		},
	}));
	const resolved = resolveOperatorCommand(home, "autocut", configPath);
	expect(resolved.status).toBe("INVALID");
	expect(resolved.status === "INVALID" ? resolved.reason : "").toContain("AUTOCUT_LEGACY_ARCHIVE_MAIN");
	const program = { argv: ["/bin/sh", "-c", "git archive refs/remotes/origin/main scripts | tar -x"], cwd: home };
	expect(() => renderLaunchdPlist(home, { ...KNOWN_JOBS["autocut"]!, program }, "/bin/true", null)).toThrow("AUTOCUT_LEGACY_ARCHIVE_MAIN");

	writeFileSync(configPath, JSON.stringify({
		autocut: { argv: ["/bin/sh", join(home, "checkout", "scripts", "autocut.sh"), "run", "--repo", home], cwd: home },
	}));
	const direct = resolveOperatorCommand(home, "autocut", configPath);
	expect(direct.status).toBe("INVALID");
	expect(direct.status === "INVALID" ? direct.reason : "").toContain("AUTOCUT_INSTALLED_UNAVAILABLE");
	const directProgram = { argv: ["/bin/sh", join(home, "checkout", "scripts", "autocut.sh"), "run", "--repo", home], cwd: home };
	expect(() => renderLaunchdPlist(home, { ...KNOWN_JOBS["autocut"]!, program: directProgram }, "/bin/true", null)).toThrow("AUTOCUT_NOT_INSTALLED");

	const repo = fixtureRepo("dev-closure-refuses");
	const env = { ...repo.env };
	delete env.OMP_KIT_AUTOCUT_DEV;
	const refused = runSync(["sh", AUTOCUT, "plan", "--repo", repo.repo], {
		cwd: repo.home, env, deadline_s: fixtureDeadlineS(20),
	});
	expect(refused.rc).toBe(4);
	expect(text(refused.stderr)).toContain("COPIED_MEMBER");
});

test("AUTOCUTENTRY1 box 2: a 20-MISS scan uses one verdict read, checks hosted CI first, and skips a red-CI tree", () => {
	const repo = fixtureRepo("scan-repo", { store: CANDIDATE_STORE, commits: 20 });
	const d = driver(repo.home);
	const run = (extra: Record<string, string> = {}) => runSync(
		["sh", join(d.dir, "autocut.sh"), "plan", "--repo", repo.repo, "--now", "--max-candidates", "20"],
		{ cwd: repo.home, env: { ...repo.env, ...d.env, ...extra }, deadline_s: fixtureDeadlineS(60) });
	const result = run();
	const out = text(result.stdout) + text(result.stderr);
	expect(result.rc, out).toBe(0);
	expect(out, out).toContain('"action":"WAIT"');
	const events = readFileSync(d.events, "utf8").split("\n").filter(Boolean);
	const prefilters = events.filter((line) => line.startsWith("prefilter "));
	expect(prefilters).toHaveLength(1);
	expect(prefilters[0]!.trim().split(/\s+/).length).toBeGreaterThan(20);
	const firstPrefilter = events.findIndex((line) => line.startsWith("prefilter "));
	expect(events.slice(firstPrefilter + 1).some((line) => line.startsWith("ci "))).toBe(false);
	expect(events.length - firstPrefilter - 1).toBe(0);
	expect(existsSync(join(repo.home, "candidate-store.log"))).toBe(false);

	const red = git(repo.repo, repo.env, "rev-parse", "refs/remotes/origin/main");
	const redTree = git(repo.repo, repo.env, "rev-parse", `${red}^{tree}`);
	writeFileSync(d.events, "");
	const redRun = run({ RED_SHA: red });
	expect(redRun.rc).toBe(0);
	const redEvents = readFileSync(d.events, "utf8");
	const redPrefilter = redEvents.split("\n").find((line) => line.startsWith("prefilter ")) ?? "";
	expect(redPrefilter).not.toContain(redTree);
	expect(redEvents.split("\n").findIndex((line) => line === `ci ${red}`)).toBeLessThan(redEvents.split("\n").findIndex((line) => line.startsWith("prefilter ")));
}, fixtureDeadlineS(120) * 1000);

interface IntentFixture extends RepoFixture {
	dir: string;
	env: Record<string, string>;
	dispatches: string;
	events: string;
	run: (extra?: Record<string, string>) => { rc: number; out: string };
	intents: () => { tree: string; role: string; sha: string; state: string }[];
}

function intentFixture(label: string): IntentFixture {
	const repo = fixtureRepo(label, { store: CANDIDATE_STORE });
	const candidate = repo.commit("0.1.1", label);
	repo.publish();
	const d = driver(repo.home);
	const env = { ...repo.env, ...d.env };
	const run = (extra: Record<string, string> = {}) => {
		const result = runSync(["sh", join(d.dir, "autocut.sh"), "run", "--repo", repo.repo, "--now"], {
			cwd: repo.home, env: { ...env, ...extra }, deadline_s: fixtureDeadlineS(40),
		});
		return { rc: result.rc, out: text(result.stdout) + text(result.stderr) };
	};
	const intents = () => {
		const dbPath = join(repo.repo, ".git", "omp-kit", "release-qualification", "intents-v1.sqlite3");
		if (!existsSync(dbPath)) return [];
		const db = new Database(dbPath, { readonly: true });
		try {
			return db.query("SELECT tree, role, sha, state FROM intents ORDER BY id").all() as { tree: string; role: string; sha: string; state: string }[];
		} finally {
			db.close();
		}
	};
	return { ...repo, candidate, dir: d.dir, env, dispatches: d.dispatches, events: d.events, run, intents };
}

test("AUTOCUTENTRY1 box 3: a genuine MISS records one durable exact tree+role intent across two ticks and dispatches once", () => {
	const f = intentFixture("miss");
	const tree = git(f.repo, f.env, "rev-parse", `${f.candidate}^{tree}`);
	const first = f.run();
	expect(first.rc, first.out).toBe(0);
	expect(first.out, first.out).toContain('"action":"QUALIFYING"');
	expect(first.out, first.out).toContain("release qualification requested");
	const dispatches = existsSync(f.dispatches) ? readFileSync(f.dispatches, "utf8").trim().split("\n").filter(Boolean) : [];
	expect(dispatches.length, dispatches.join(" | ")).toBe(1);
	expect(dispatches[0]).toContain(f.candidate);
	expect(f.intents()).toEqual([{ tree, role: "main", sha: f.candidate, state: "DISPATCHED" }]);

	const second = f.run();
	expect(second.rc, second.out).toBe(0);
	expect(second.out, second.out).toContain("qualification already requested");
	expect(readFileSync(f.dispatches, "utf8").trim().split("\n").filter(Boolean)).toHaveLength(1);
	expect(f.intents()).toHaveLength(1);

	// A second candidate during the open intent creates no second intent and dispatches nothing.
	f.commit("0.1.1", "miss-second");
	f.publish();
	const third = f.run();
	expect(third.rc, third.out).toBe(0);
	expect(third.out, third.out).toContain("no second intent dispatched");
	expect(readFileSync(f.dispatches, "utf8").trim().split("\n").filter(Boolean)).toHaveLength(1);
	expect(f.intents()).toEqual([{ tree, role: "main", sha: f.candidate, state: "DISPATCHED" }]);
}, fixtureDeadlineS(120) * 1000);

test("AUTOCUTENTRY1 box 3: FAIL and UNAVAILABLE dispatch nothing; UNAVAILABLE gives a typed wait", () => {
	for (const state of ["FAIL", "UNAVAILABLE"] as const) {
		const f = intentFixture(`verdict-${state.toLowerCase()}`);
		const tree = git(f.repo, f.env, "rev-parse", `${f.candidate}^{tree}`);
		writeFileSync(join(f.env.FULL_SUITE_VERDICT_CACHE_DIR!, `${tree}.main.fixture.json`), "{}\n");
		const result = f.run({ FIXTURE_VERDICT_STATE: state });
		expect(result.rc, result.out).toBe(0);
		expect(result.out, result.out).toContain('"action":"WAIT"');
		const dispatchLog = existsSync(f.dispatches) ? readFileSync(f.dispatches, "utf8") : "";
		expect(dispatchLog, dispatchLog).toBe("");
		expect(f.intents()).toEqual([]);
		expect(existsSync(join(f.home, "candidate-store.log"))).toBe(true);
		if (state === "UNAVAILABLE") {
			expect(result.out, result.out).toContain("verdict UNAVAILABLE");
			expect(result.out, result.out).toContain("no qualification intent dispatched");
		} else {
			expect(result.out, result.out).toContain("NOT_QUALIFIED(FAIL)");
		}
	}
}, fixtureDeadlineS(120) * 1000);

function seedQualification(f: { repo: string }, intent?: { tree: string; role: string; sha: string; state: string }, requestSha?: string, emptyQueue = false): void {
	const state = join(f.repo, ".git", "omp-kit", "release-qualification");
	mkdirSync(state, { recursive: true, mode: 0o700 });
	if (intent) {
		const db = new Database(join(state, "intents-v1.sqlite3"));
		try {
			db.exec(`CREATE TABLE IF NOT EXISTS intents (id INTEGER PRIMARY KEY, tree TEXT NOT NULL, role TEXT NOT NULL, sha TEXT NOT NULL, created INTEGER NOT NULL, state TEXT NOT NULL CHECK (state IN ('OPEN', 'DISPATCHED', 'DONE', 'FAILED')), UNIQUE (tree, role)); CREATE UNIQUE INDEX IF NOT EXISTS one_open_intent ON intents(role) WHERE state IN ('OPEN', 'DISPATCHED');`);
			db.query("INSERT INTO intents(tree, role, sha, created, state) VALUES (?, ?, ?, 1, ?)").run(intent.tree, intent.role, intent.sha, intent.state);
		} finally { db.close(); }
	}
	if (requestSha || emptyQueue) {
		const db = new Database(join(state, "requests-v1.sqlite3"));
		try {
			db.exec("CREATE TABLE IF NOT EXISTS frontier (id INTEGER PRIMARY KEY CHECK (id = 1), sha TEXT NOT NULL); CREATE TABLE IF NOT EXISTS requests (id INTEGER PRIMARY KEY, sha TEXT NOT NULL UNIQUE, created INTEGER NOT NULL, owner TEXT, done INTEGER NOT NULL DEFAULT 0 CHECK (done IN (0, 1)), overdue INTEGER NOT NULL DEFAULT 0 CHECK (overdue IN (0, 1)));");
			if (requestSha) {
				db.query("INSERT OR IGNORE INTO requests(sha, created) VALUES (?, 1)").run(requestSha);
				db.query("INSERT OR REPLACE INTO frontier(id, sha) VALUES (1, ?)").run(requestSha);
			}
		} finally { db.close(); }
	}
}

function requestShas(f: { repo: string }): string[] {
	const path = join(f.repo, ".git", "omp-kit", "release-qualification", "requests-v1.sqlite3");
	if (!existsSync(path)) return [];
	const db = new Database(path, { readonly: true });
	try { return (db.query("SELECT sha FROM requests ORDER BY id").all() as { sha: string }[]).map((row) => row.sha); }
	finally { db.close(); }
}

const dispatchLines = (f: { dispatches: string }) => existsSync(f.dispatches)
	? readFileSync(f.dispatches, "utf8").trim().split("\n").filter(Boolean)
	: [];

test("AUTOCUTENTRY1 box 3 planted: detach-before-commit exit records no dispatch and retries the same intent", () => {
	const f = intentFixture("detach-before-commit");
	const tree = git(f.repo, f.env, "rev-parse", `${f.candidate}^{tree}`);
	const first = f.run({ FIXTURE_DISPATCH_MODE: "detach-no-commit" });
	expect(first.rc, first.out).toBe(0);
	expect(first.out, first.out).toContain('"action":"WAIT"');
	expect(first.out, first.out).toContain("not acknowledged");
	expect(f.intents()).toEqual([{ tree, role: "main", sha: f.candidate, state: "FAILED" }]);
	expect(requestShas(f)).toEqual([]);
	expect(dispatchLines(f)).toHaveLength(1);
	const second = f.run();
	expect(second.rc, second.out).toBe(0);
	expect(second.out, second.out).toContain('"action":"QUALIFYING"');
	expect(second.out, second.out).toContain("recovered idempotent intent");
	expect(f.intents()).toEqual([{ tree, role: "main", sha: f.candidate, state: "DISPATCHED" }]);
	expect(requestShas(f)).toEqual([f.candidate]);
	expect(dispatchLines(f)).toHaveLength(2);
	expect(f.run().out).toContain("qualification already requested");
	expect(dispatchLines(f)).toHaveLength(2);
}, fixtureDeadlineS(120) * 1000);

test("AUTOCUTENTRY1 box 3 planted: termination after intent commit before enqueue leaves no dispatch and recovers once", () => {
	const f = intentFixture("before-enqueue");
	const tree = git(f.repo, f.env, "rev-parse", `${f.candidate}^{tree}`);
	const failed = f.run({ FIXTURE_DISPATCH_MODE: "fail-no-commit" });
	expect(failed.rc, failed.out).toBe(0);
	expect(failed.out, failed.out).toContain('"action":"WAIT"');
	expect(f.intents()).toEqual([{ tree, role: "main", sha: f.candidate, state: "FAILED" }]);
	expect(requestShas(f)).toEqual([]);
	const recovered = f.run();
	expect(recovered.rc, recovered.out).toBe(0);
	expect(recovered.out, recovered.out).toContain('"action":"QUALIFYING"');
	expect(f.intents()).toHaveLength(1);
	expect(f.intents()).toEqual([{ tree, role: "main", sha: f.candidate, state: "DISPATCHED" }]);
	expect(requestShas(f)).toEqual([f.candidate]);
}, fixtureDeadlineS(120) * 1000);

test("AUTOCUTENTRY1 box 3 planted: termination after durable enqueue before ack reconciles DISPATCHED with no second call", () => {
	const f = intentFixture("enqueue-before-ack");
	const tree = git(f.repo, f.env, "rev-parse", `${f.candidate}^{tree}`);
	const result = f.run({ FIXTURE_DISPATCH_MODE: "commit-then-fail" });
	expect(result.rc, result.out).toBe(0);
	expect(result.out, result.out).toContain('"action":"QUALIFYING"');
	expect(result.out, result.out).toContain("release qualification requested");
	expect(f.intents()).toEqual([{ tree, role: "main", sha: f.candidate, state: "DISPATCHED" }]);
	expect(requestShas(f)).toEqual([f.candidate]);
	expect(dispatchLines(f)).toHaveLength(1);
	const next = f.run();
	expect(next.out, next.out).toContain("qualification already requested");
	expect(dispatchLines(f)).toHaveLength(1);
}, fixtureDeadlineS(120) * 1000);

test("AUTOCUTENTRY1 box 3: stranded OPEN/DISPATCHED/FAILED intents recover by existing key and queued OPEN reconciles", () => {
	for (const state of ["OPEN", "DISPATCHED", "FAILED"] as const) {
		const f = intentFixture(`stranded-${state.toLowerCase()}`);
		const tree = git(f.repo, f.env, "rev-parse", `${f.candidate}^{tree}`);
		seedQualification(f, { tree, role: "main", sha: f.candidate, state });
		const result = f.run();
		expect(result.rc, result.out).toBe(0);
		expect(result.out, result.out).toContain('"action":"QUALIFYING"');
		expect(result.out, result.out).toContain("recovered idempotent intent");
		expect(f.intents()).toEqual([{ tree, role: "main", sha: f.candidate, state: "DISPATCHED" }]);
		expect(requestShas(f)).toEqual([f.candidate]);
		expect(dispatchLines(f)).toHaveLength(1);
	}
	const queued = intentFixture("open-queued");
	const queuedTree = git(queued.repo, queued.env, "rev-parse", `${queued.candidate}^{tree}`);
	seedQualification(queued, { tree: queuedTree, role: "main", sha: queued.candidate, state: "OPEN" }, queued.candidate);
	const reconciled = queued.run();
	expect(reconciled.rc, reconciled.out).toBe(0);
	expect(reconciled.out, reconciled.out).toContain('"action":"QUALIFYING"');
	expect(reconciled.out, reconciled.out).toContain("qualification already requested");
	expect(queued.intents()).toEqual([{ tree: queuedTree, role: "main", sha: queued.candidate, state: "DISPATCHED" }]);
	expect(dispatchLines(queued)).toHaveLength(0);
}, fixtureDeadlineS(180) * 1000);

test("AUTOCUTENTRY1 box 3: newest exact green FAIL/UNAVAILABLE blocks an older MISS with typed wait", () => {
	for (const state of ["FAIL", "UNAVAILABLE"] as const) {
		const repo = fixtureRepo(`two-green-${state.toLowerCase()}`, { store: CANDIDATE_STORE });
		const older = repo.commit("0.1.1", "older-miss");
		const newer = repo.commit("0.1.2", "newer-verdict");
		repo.publish();
		const d = driver(repo.home);
		const olderTree = git(repo.repo, repo.env, "rev-parse", `${older}^{tree}`);
		const newerTree = git(repo.repo, repo.env, "rev-parse", `${newer}^{tree}`);
		const cache = join(repo.home, "verdict-cache");
		mkdirSync(cache, { recursive: true });
		writeFileSync(join(cache, `${olderTree}.main.fixture.json`), "{}\n");
		writeFileSync(join(cache, `${newerTree}.main.fixture.json`), "{}\n");
		const map = join(repo.home, "verdict-map.json");
		writeFileSync(map, JSON.stringify({ [olderTree]: "MISS", [newerTree]: state }));
		const result = runSync(["sh", join(d.dir, "autocut.sh"), "run", "--repo", repo.repo, "--now"], {
			cwd: repo.home, env: { ...repo.env, ...d.env, FIXTURE_VERDICT_MAP: map }, deadline_s: fixtureDeadlineS(60),
		});
		const out = text(result.stdout) + text(result.stderr);
		expect(result.rc, out).toBe(0);
		expect(out, out).toContain('"action":"WAIT"');
		expect(out, out).toContain(`verdict ${state}`);
		expect(out, out).toContain("no qualification intent dispatched");
		expect(existsSync(d.dispatches) ? readFileSync(d.dispatches, "utf8") : "").toBe("");
		const intentsDb = join(repo.repo, ".git", "omp-kit", "release-qualification", "intents-v1.sqlite3");
		expect(existsSync(intentsDb)).toBe(false);
	}
}, fixtureDeadlineS(180) * 1000);

test("AUTOCUTENTRY1 box 3: newest MISS with an older MISS dispatches exactly one intent for the newest", () => {
	const repo = fixtureRepo("two-green-miss", { store: CANDIDATE_STORE });
	const older = repo.commit("0.1.1", "older-miss");
	const newer = repo.commit("0.1.2", "newer-miss");
	repo.publish();
	const d = driver(repo.home);
	const olderTree = git(repo.repo, repo.env, "rev-parse", `${older}^{tree}`);
	const newerTree = git(repo.repo, repo.env, "rev-parse", `${newer}^{tree}`);
	const cache = join(repo.home, "verdict-cache");
	mkdirSync(cache, { recursive: true });
	writeFileSync(join(cache, `${olderTree}.main.fixture.json`), "{}\n");
	writeFileSync(join(cache, `${newerTree}.main.fixture.json`), "{}\n");
	const map = join(repo.home, "verdict-map.json");
	writeFileSync(map, JSON.stringify({ [olderTree]: "MISS", [newerTree]: "MISS" }));
	const result = runSync(["sh", join(d.dir, "autocut.sh"), "run", "--repo", repo.repo, "--now"], {
		cwd: repo.home, env: { ...repo.env, ...d.env, FIXTURE_VERDICT_MAP: map }, deadline_s: fixtureDeadlineS(60),
	});
	const out = text(result.stdout) + text(result.stderr);
	expect(result.rc, out).toBe(0);
	expect(out, out).toContain('"action":"QUALIFYING"');
	const dispatches = readFileSync(d.dispatches, "utf8").trim().split("\n").filter(Boolean);
	expect(dispatches).toHaveLength(1);
	expect(dispatches[0]).toContain(newer);
	const dbPath = join(repo.repo, ".git", "omp-kit", "release-qualification", "intents-v1.sqlite3");
	const db = new Database(dbPath, { readonly: true });
	try {
		expect(db.query("SELECT tree, role, sha, state FROM intents ORDER BY id").all()).toEqual([{ tree: newerTree, role: "main", sha: newer, state: "DISPATCHED" }]);
	} finally { db.close(); }
}, fixtureDeadlineS(120) * 1000);

function twoTreeMissFixture(label: string) {
	const repo = fixtureRepo(label, { store: CANDIDATE_STORE });
	const older = repo.commit("0.1.1", "older-miss");
	const newer = repo.commit("0.1.2", "newer-miss");
	repo.publish();
	const d = driver(repo.home);
	const olderTree = git(repo.repo, repo.env, "rev-parse", `${older}^{tree}`);
	const newerTree = git(repo.repo, repo.env, "rev-parse", `${newer}^{tree}`);
	const cache = join(repo.home, "verdict-cache");
	mkdirSync(cache, { recursive: true });
	writeFileSync(join(cache, `${olderTree}.main.fixture.json`), "{}\n");
	writeFileSync(join(cache, `${newerTree}.main.fixture.json`), "{}\n");
	const map = join(repo.home, "verdict-map.json");
	writeFileSync(map, JSON.stringify({ [olderTree]: "MISS", [newerTree]: "MISS" }));
	const env = { ...repo.env, ...d.env, FIXTURE_VERDICT_MAP: map };
	const run = (extra: Record<string, string> = {}) => {
		const result = runSync(["sh", join(d.dir, "autocut.sh"), "run", "--repo", repo.repo, "--now"], {
			cwd: repo.home, env: { ...env, ...extra }, deadline_s: fixtureDeadlineS(60),
		});
		return { rc: result.rc, out: text(result.stdout) + text(result.stderr) };
	};
	const intents = () => {
		const dbPath = join(repo.repo, ".git", "omp-kit", "release-qualification", "intents-v1.sqlite3");
		const db = new Database(dbPath, { readonly: true });
		try { return db.query("SELECT tree, role, sha, state FROM intents ORDER BY id").all() as { tree: string; role: string; sha: string; state: string }[]; }
		finally { db.close(); }
	};
	return { repo, exchange: { repo: repo.repo }, d, older, newer, olderTree, newerTree, run, intents };
}

test("AUTOCUTENTRY1 box 3 planted: stranded OPEN/DISPATCHED intent A reconciles when newer MISS B becomes selected", () => {
	for (const scenario of [
		{ state: "OPEN" as const, emptyQueue: false },
		{ state: "DISPATCHED" as const, emptyQueue: false },
		{ state: "OPEN" as const, emptyQueue: true },
	]) {
		const f = twoTreeMissFixture(`two-tree-${scenario.state.toLowerCase()}-${scenario.emptyQueue ? "absent" : "missing"}`);
		seedQualification({ repo: f.repo.repo }, { tree: f.olderTree, role: "main", sha: f.older, state: scenario.state }, undefined, scenario.emptyQueue);
		const result = f.run();
		expect(result.rc, result.out).toBe(0);
		expect(result.out, result.out).toContain('"action":"QUALIFYING"');
		expect(result.out, result.out).toContain(`older qualification intent ${f.older} is queued after reconciliation`);
		const dispatches = dispatchLines(f.d);
		expect(dispatches).toHaveLength(1);
		expect(dispatches[0]).toContain(f.older);
		expect(dispatches[0]).not.toContain(f.newer);
		expect(requestShas(f.exchange)).toEqual([f.older]);
		expect(f.intents()).toEqual([{ tree: f.olderTree, role: "main", sha: f.older, state: "DISPATCHED" }]);
		const next = f.run();
		expect(next.rc, next.out).toBe(0);
		expect(next.out, next.out).toContain('"action":"WAIT"');
		expect(next.out, next.out).toContain("no second intent dispatched");
		expect(dispatchLines(f.d)).toHaveLength(1);
		expect(requestShas(f.exchange)).toEqual([f.older]);
		expect(f.intents()).toEqual([{ tree: f.olderTree, role: "main", sha: f.older, state: "DISPATCHED" }]);
	}
}, fixtureDeadlineS(240) * 1000);

test("AUTOCUTENTRY1 box 3 planted: an unreadable queue does not prove absence and preserves the blocked intent", () => {
	const f = twoTreeMissFixture("two-tree-unreadable");
	seedQualification({ repo: f.repo.repo }, { tree: f.olderTree, role: "main", sha: f.older, state: "OPEN" });
	writeFileSync(join(f.repo.repo, ".git", "omp-kit", "release-qualification", "requests-v1.sqlite3"), "not a sqlite database\n");
	const result = f.run();
	expect(result.rc, result.out).toBe(0);
	expect(result.out, result.out).toContain('"action":"WAIT"');
	expect(result.out, result.out).toContain("queue state for existing intent");
	expect(dispatchLines(f.d)).toEqual([]);
	expect(f.intents()).toEqual([{ tree: f.olderTree, role: "main", sha: f.older, state: "OPEN" }]);
}, fixtureDeadlineS(120) * 1000);

test("AUTOCUTENTRY1 box 3 planted: a queue timeout yields unavailable and preserves the blocked two-tree intent", () => {
	const f = twoTreeMissFixture("two-tree-timeout");
	seedQualification({ repo: f.repo.repo }, { tree: f.olderTree, role: "main", sha: f.older, state: "OPEN" });
	const result = f.run({ FIXTURE_QUEUE_MODE: "timeout" });
	expect(result.rc, result.out).toBe(0);
	expect(result.out, result.out).toContain('"action":"WAIT"');
	expect(result.out, result.out).toContain("queue state for existing intent");
	expect(dispatchLines(f.d)).toEqual([]);
	expect(f.intents()).toEqual([{ tree: f.olderTree, role: "main", sha: f.older, state: "OPEN" }]);
}, fixtureDeadlineS(120) * 1000);

test("AUTOCUTENTRY1 box 3 planted: same-candidate unreadable or timed-out queue never dispatches and preserves OPEN", () => {
	for (const Mode of ["corrupt", "timeout", "empty"] as const) {
		const f = intentFixture(`same-${Mode}`);
		const tree = git(f.repo, f.env, "rev-parse", `${f.candidate}^{tree}`);
		seedQualification(f, { tree, role: "main", sha: f.candidate, state: "OPEN" });
		let extra: Record<string, string> = {};
		if (Mode === "corrupt") {
			writeFileSync(join(f.repo, ".git", "omp-kit", "release-qualification", "requests-v1.sqlite3"), "not a sqlite database\n");
		} else {
			extra = { FIXTURE_QUEUE_MODE: Mode };
		}
		const result = f.run(extra);
		expect(result.rc, result.out).toBe(0);
		expect(result.out, result.out).toContain('"action":"WAIT"');
		expect(result.out, result.out).toContain(Mode === "corrupt" ? "open-request read UNAVAILABLE" : "queue state UNAVAILABLE");
		expect(dispatchLines(f)).toEqual([]);
		expect(f.intents()).toEqual([{ tree, role: "main", sha: f.candidate, state: "OPEN" }]);
	}
}, fixtureDeadlineS(240) * 1000);

test("AUTOCUTENTRY1 box 3 planted: an unavailable post-dispatch queue read preserves A and reconciles next tick", () => {
	const f = intentFixture("post-dispatch-timeout");
	const tree = git(f.repo, f.env, "rev-parse", `${f.candidate}^{tree}`);
	seedQualification(f, { tree, role: "main", sha: f.candidate, state: "OPEN" });
	const marker = join(f.home, "queue-calls");
	const result = f.run({ FIXTURE_QUEUE_MODE: "post-timeout", FIXTURE_QUEUE_MARKER: marker });
	expect(result.rc, result.out).toBe(0);
	expect(result.out, result.out).toContain('"action":"WAIT"');
	expect(result.out, result.out).toContain("post-dispatch queue state UNAVAILABLE");
	expect(dispatchLines(f)).toHaveLength(1);
	expect(requestShas(f)).toEqual([f.candidate]);
	expect(f.intents()).toEqual([{ tree, role: "main", sha: f.candidate, state: "OPEN" }]);
	const next = f.run();
	expect(next.rc, next.out).toBe(0);
	expect(next.out, next.out).toContain("qualification already requested");
	expect(dispatchLines(f)).toHaveLength(1);
	expect(f.intents()).toEqual([{ tree, role: "main", sha: f.candidate, state: "DISPATCHED" }]);
}, fixtureDeadlineS(120) * 1000);

test("AUTOCUTENTRY1 box 3 planted: a transient open-request read failure preserves a durable competing request", () => {
	const other = "b".repeat(40);
	for (const mode of ["same", "blocked"] as const) {
		const f: any = mode === "same" ? intentFixture("open-fail-same") : twoTreeMissFixture("open-fail-blocked");
		const targetRepo = mode === "same" ? f.repo : f.repo.repo;
		const tree = mode === "same" ? git(f.repo, f.env, "rev-parse", `${f.candidate}^{tree}`) : f.olderTree;
		const sha = mode === "same" ? f.candidate : f.older;
		seedQualification({ repo: targetRepo }, { tree, role: "main", sha, state: "OPEN" }, other);
		const result = f.run({ FIXTURE_QUEUE_MODE: "record-read-fail" });
		expect(result.rc, result.out).toBe(0);
		expect(result.out, result.out).toContain('"action":"WAIT"');
		expect(result.out, result.out).toContain("open-request read UNAVAILABLE");
		const dispatchPath = mode === "same" ? f.dispatches : f.d.dispatches;
		expect(dispatchLines({ dispatches: dispatchPath })).toEqual([]);
		expect(requestShas({ repo: targetRepo })).toEqual([other]);
		expect(f.intents()).toEqual([{ tree, role: "main", sha, state: "OPEN" }]);
	}
}, fixtureDeadlineS(240) * 1000);
