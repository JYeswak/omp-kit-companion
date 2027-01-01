// Shared fixture for tests/cli/autocut-page.test.ts: a real fixture repository, fake gh/omp-kit/vb
// binaries, and the pager diagnostic under an owned temp directory. No external Board is contacted.
import {
	appendFileSync,
	chmodSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture, runFixtureAsync } from "../fixture-process.ts";

export const ROOT = join(import.meta.dir, "..", "..", "..");
export const AUTOCUT_SCRIPT = process.env.AUTOCUT_SCRIPT ?? join(ROOT, "scripts", "autocut.sh");
export const VERDICT_START = process.env.RELEASE_VERDICT_START ?? join(ROOT, "scripts", "release-verdict-start.py");

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

export type RunResult = { rc: number; out: string; err: string };
export type VbCall = { args: string[]; text: string; key: string; dir: string };

export type PageFixture = {
	work: ReturnType<typeof ownedTmp>;
	repo: string;
	base: string;
	candidate: string;
	logPath: string;
	releasesJson: string;
	diagPath: string;
	vbDir: string;
	env: Record<string, string>;
		cleanup(): void;
		verdictCache: string;
	runAutocut(args?: string[], extraEnv?: Record<string, string>): Promise<RunResult>;
	dispatchRow(row: Record<string, unknown>, extraEnv?: Record<string, string>): Promise<RunResult>;
	rows(): Array<Record<string, unknown>>;
	lastRow(): Record<string, unknown> | undefined;
	vbCalls(): VbCall[];
	waitForCalls(count: number, timeoutS?: number): Promise<VbCall[]>;
	diag(): Record<string, unknown> | null;
	waitForDiag(predicate: (doc: Record<string, unknown>) => boolean, timeoutS?: number): Promise<Record<string, unknown>>;
	waitForFile(path: string, timeoutS?: number): Promise<boolean>;
	git(args: string[]): string;
};

const verdictStore = `#!/usr/bin/env python3
import sys
if sys.argv[1:2] in (["require-pass"], ["qualification-state"]):
    print("PASS")
    sys.exit(0)
print("MISS")
sys.exit(1)
`;

const fakeGh = `#!/bin/sh
sha=
prev=
for arg in "$@"; do
	if [ "$prev" = "--commit" ]; then sha=$arg; fi
	prev=$arg
done
printf '[{"databaseId":2,"headSha":"%s","headBranch":"main","event":"push","status":"completed","conclusion":"success"}]\\n' "$sha"
`;

const fakeVb = `#!/bin/sh
dir=\${FAKE_VB_DIR:?}
call="$dir/call.$$"
mkdir -p "$call"
for arg in "$@"; do printf '%s\\n' "$arg" >> "$call/args"; done
cat > "$call/stdin"
printf '%s\\n' "$call" >> "$dir/calls"
if [ -n "\${FAKE_VB_SLEEP_S:-}" ]; then
	printf 'started\\n' > "$dir/started"
	sleep "$FAKE_VB_SLEEP_S"
	printf 'finished\\n' > "$dir/finished"
fi
if [ -n "\${FAKE_VB_HOLD_FILE:-}" ]; then
	printf 'started\\n' > "$dir/started"
	while [ ! -e "$FAKE_VB_HOLD_FILE" ]; do sleep 0.05; done
	printf 'finished\\n' > "$dir/finished"
fi
if [ -n "\${FAKE_VB_FAIL:-}" ]; then printf 'fixture board refusal\\n' >&2; exit 2; fi
printf '{"ok":true,"id":"fixture-post","bounded":true}\\n'
exit 0
`;

const fakeReleaseLocal = `#!/bin/sh
printf 'release-local: refused: archive verification failed: fixture archive refusal\\n' >&2
exit 4
`;

export function createFixture(label: string, options: { releases?: string; gitHooks?: boolean } = {}): PageFixture {
	const work = ownedTmp(label, { root: join(ROOT, "var", "agent-tmp") });
	const repo = join(work.path, "repo");
	const origin = join(work.path, "origin.git");
	const bin = join(work.path, "bin");
	const home = join(work.path, "home");
	const tmp = join(work.path, "tmp");
	const vbDir = join(work.path, "vb");
	const diagPath = join(work.path, "disposition.json");
	const releasesJson = join(work.path, "releases.json");
	const prsJson = join(work.path, "prs.json");
	const verdictCache = join(work.path, "verdict-cache");
	const logPath = join(repo, ".git", "omp-kit", "autocut.log");
	for (const dir of [bin, home, tmp, vbDir, verdictCache]) mkdirSync(dir, { recursive: true, mode: 0o700 });
	writeFileSync(join(bin, "gh"), fakeGh, { mode: 0o755 });
	writeFileSync(join(bin, "vb"), fakeVb, { mode: 0o755 });
	const releaseLocal = join(bin, "release-local-fixture");
	writeFileSync(releaseLocal, fakeReleaseLocal, { mode: 0o755 });
	writeFileSync(prsJson, "[]\n");
	writeFileSync(
		releasesJson,
		options.releases ??
			'[[{"tag_name":"v0.1.0","draft":false,"prerelease":false,"published_at":"2026-01-01T00:00:00Z"}]]\n',
	);
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
	Object.assign(env, {
		PATH: `${bin}:${env.PATH ?? "/usr/bin:/bin"}`,
		HOME: home,
		TMPDIR: tmp,
		XDG_CONFIG_HOME: join(work.path, "config"),
		XDG_STATE_HOME: join(work.path, "state"),
		XDG_DATA_HOME: join(work.path, "data"),
		XDG_CACHE_HOME: join(work.path, "cache"),
		LANG: "C",
		LC_ALL: "C",
		BOARD_PROFILE: "omp-kit-autocut",
		BOARD_TOKEN: "fixture-secret-token-never-persisted",
		BOARD_URL: "http://127.0.0.1:4178/api/board",
		FAKE_VB_DIR: vbDir,
		OMP_KIT_REPO: "fixture/repo",
		OMP_KIT_AUTOCUT_PAGE_DISPOSITION: diagPath,
		AUTOCUT_NO_FETCH: "1",
		OMP_KIT_AUTOCUT_DEV: "1",
		AUTOCUT_RELEASES_JSON: releasesJson,
		AUTOCUT_PRS_JSON: prsJson,
		AUTOCUT_RELEASE_LOCAL: releaseLocal,
		AUTOCUT_INSTALL: "true",
		AUTOCUT_ADVANCE: "true",
		AUTOCUT_PREFLIGHT_TIMEOUT_S: "30",
		FULL_SUITE_VERDICT_CACHE_DIR: verdictCache,
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_CONFIG_GLOBAL: "/dev/null",
		GIT_CEILING_DIRECTORIES: work.path,
	});
	const gitEnv = {
		...env,
		GIT_AUTHOR_NAME: "Fixture",
		GIT_AUTHOR_EMAIL: "fixture@example.invalid",
		GIT_COMMITTER_NAME: "Fixture",
		GIT_COMMITTER_EMAIL: "fixture@example.invalid",
	};
	const git = (args: string[]): string => {
		const result = runFixture(["git", ...args], { cwd: work.path, env: gitEnv, floor_s: 30 });
		if (result.rc !== 0) throw new Error(`git ${args.join(" ")} failed: ${decode(result.stderr)}`);
		return decode(result.stdout).trim();
	};
	git(["init", "-q", "--bare", origin]);
	git(["init", "-q", "-b", "main", repo]);
	git(["-C", repo, "config", "user.name", "Fixture"]);
	git(["-C", repo, "config", "user.email", "fixture@example.invalid"]);
	mkdirSync(join(repo, "scripts"), { recursive: true });
	writeFileSync(join(repo, "scripts", "full-suite-verdict-store.py"), verdictStore, { mode: 0o755 });
	// shellcheck disable=SC2016 # fixture fixed-env is sourced by the candidate shell
	writeFileSync(join(repo, "scripts", "fixed-env.sh"), 'PATH="${PINNED_DIR:+$PINNED_DIR:}$PATH"\nexport PATH\n');
	writeFileSync(join(repo, "package.json"), '{"name":"fixture","version":"0.1.0"}\n');
	writeFileSync(join(repo, "CHANGELOG.md"), "# Changelog\n\n## [Unreleased]\n\n## [0.1.0] - 2026-01-01\n\n- Base.\n");
	mkdirSync(join(repo, "src"), { recursive: true });
	mkdirSync(join(repo, "changelog.d"), { recursive: true });
	git(["-C", repo, "add", "-A"]);
	git(["-C", repo, "commit", "-q", "-m", "base", "--no-verify"]);
	const base = git(["-C", repo, "rev-parse", "HEAD"]);
	git(["-C", repo, "tag", "v0.1.0", base]);
	git(["-C", repo, "remote", "add", "origin", origin]);
	git(["-C", repo, "push", "-q", "origin", "main", "--tags"]);
	writeFileSync(join(repo, "src", "product-1.txt"), "fixture\n");
	writeFileSync(join(repo, "changelog.d", "ompkit-auto1.md"), "### Added\n- Fixture.\n");
	git(["-C", repo, "add", "--", "src/product-1.txt", "changelog.d/ompkit-auto1.md"]);
	git(["-C", repo, "commit", "-q", "-m", "deliver test product", "-m", "Bead: ompkit-auto1", "--no-verify"]);
	writeFileSync(join(repo, "package.json"), '{"name":"fixture","version":"0.1.1"}\n');
	writeFileSync(join(repo, "note.txt"), "work one\n");
	git(["-C", repo, "add", "-A"]);
	git(["-C", repo, "commit", "-q", "-m", "work one", "--no-verify"]);
	const candidate = git(["-C", repo, "rev-parse", "HEAD"]);
	git(["-C", repo, "push", "-q", "origin", "main"]);
	git(["-C", repo, "fetch", "-q", "origin"]);
	mkdirSync(join(repo, ".git", "omp-kit"), { recursive: true });
	writeFileSync(join(verdictCache, `${git(["-C", repo, "rev-parse", `${candidate}^{tree}`])}.main.fixture.json`), "{}\n");

	const vbCalls = (): VbCall[] => {
		const callsFile = join(vbDir, "calls");
		if (!existsSync(callsFile)) return [];
		return readFileSync(callsFile, "utf8")
			.split("\n")
			.filter(Boolean)
			.map((dir) => {
				const argsPath = join(dir, "args");
				const args = existsSync(argsPath) ? readFileSync(argsPath, "utf8").split("\n").filter(Boolean) : [];
				const idx = args.indexOf("--idempotency-key");
				return {
					args,
					text: existsSync(join(dir, "stdin")) ? readFileSync(join(dir, "stdin"), "utf8") : "",
					key: idx >= 0 ? (args[idx + 1] ?? "") : "",
					dir,
				};
			})
			.sort((a, b) => statSync(a.dir).mtimeMs - statSync(b.dir).mtimeMs);
	};
	const waitFiles = async (predicate: () => boolean, timeoutS = 8): Promise<boolean> => {
		const deadline = Date.now() + fixtureDeadlineS(timeoutS) * 1000;
		while (Date.now() < deadline) {
			if (predicate()) return true;
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
		return predicate();
	};
	const fixture: PageFixture = {
		work,
		repo,
		base,
		candidate,
		logPath,
		releasesJson,
		diagPath,
		vbDir,
		verdictCache,
		env,
		cleanup: () => work.cleanup(),
		async runAutocut(args = ["run", "--now"], extraEnv = {}) {
			const result = await runFixtureAsync(["sh", AUTOCUT_SCRIPT, ...args, "--repo", repo], {
				cwd: work.path,
				env: { ...env, ...extraEnv },
				floor_s: 90,
			});
			return { rc: result.rc ?? -1, out: decode(result.stdout), err: decode(result.stderr) };
		},
		async dispatchRow(row, extraEnv = {}) {
			appendFileSync(logPath, `${JSON.stringify(row)}\n`);
			const result = await runFixtureAsync(["python3", "-B", VERDICT_START, "--autocut-page", repo, logPath], {
				cwd: work.path,
				env: { ...env, OMP_KIT_AUTOCUT_PAGE_ROW: JSON.stringify(row), ...extraEnv },
				floor_s: 30,
			});
			return { rc: result.rc ?? -1, out: decode(result.stdout), err: decode(result.stderr) };
		},
		rows() {
			if (!existsSync(logPath)) return [];
			return readFileSync(logPath, "utf8")
				.split("\n")
				.filter(Boolean)
				.flatMap((line) => {
					try {
						return [JSON.parse(line) as Record<string, unknown>];
					} catch {
						return [];
					}
				});
		},
		lastRow() {
			const rows = fixture.rows();
			return rows[rows.length - 1];
		},
		vbCalls,
		async waitForCalls(count, timeoutS = 8) {
			await waitFiles(() => vbCalls().length >= count, timeoutS);
			return vbCalls();
		},
		diag() {
			if (!existsSync(diagPath)) return null;
			try {
				return JSON.parse(readFileSync(diagPath, "utf8")) as Record<string, unknown>;
			} catch {
				return null;
			}
		},
		async waitForDiag(predicate, timeoutS = 8) {
			await waitFiles(() => {
				const doc = fixture.diag();
				return doc !== null && predicate(doc);
			}, timeoutS);
			const doc = fixture.diag();
			if (doc === null) throw new Error(`diagnostic ${diagPath} was not written`);
			return doc;
		},
		async waitForFile(path, timeoutS = 8) {
			return waitFiles(() => existsSync(path), timeoutS);
		},
		git,
	};
	return fixture;
}

export function jsonLines(path: string): Array<Record<string, unknown>> {
	if (!existsSync(path)) return [];
	return readFileSync(path, "utf8")
		.split("\n")
		.filter(Boolean)
		.flatMap((line) => {
			try {
				return [JSON.parse(line) as Record<string, unknown>];
			} catch {
				return [];
			}
		});
}

export function writeLog(path: string, rows: Array<Record<string, unknown>>): void {
	rmSync(path, { force: true });
	mkdirSync(join(path, ".."), { recursive: true });
	writeFileSync(path, rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
}

export { fixtureDeadlineS };
