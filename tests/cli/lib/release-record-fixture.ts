// Shared disposable publication fixture for tests/cli/release-publish-record.test.ts.
// It executes the production release-local.sh attest/post-attest slice with fake GitHub and Board
// transports; no remote release or Board write happens. Routes cover direct, copied controller,
// and stock autocut invocation provenance.
import { createHash } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture, runFixtureAsync } from "../fixture-process.ts";
import { createFixture as createAutocutFixture, type PageFixture } from "./autocut-page-fixture.ts";
import { attestStage, releaseShellArg, stagePrelude } from "../release-local-fixture.ts";

export const ROOT = join(import.meta.dir, "..", "..", "..");
export const RECORD_SOURCE = "0123456789abcdef0123456789abcdef01234567";
export const RECORD_VERSION = "0.0.0";
export const RECORD_REPO = "fixture/release";
export const RECORD_CUT_START = "2026-12-31T12:00:00Z";
export const RECORD_PUBLISHED_AT = "2026-12-31T12:05:00Z";

const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
export type Route = "direct" | "copied" | "autocut" | "autocut-resume";
export type FixtureResult = { rc: number; out: string; err: string };
export type VbCall = { args: string[]; text: string; key: string; dir: string };

const fakeGh = `#!/bin/sh
case "$*" in
	"workflow run release.yml "*) exit 0 ;;
	"run list "*) echo 4242 ;;
	"run view 4242 "*"--json"*)
		printf '{"headBranch":"v0.0.0","headSha":"%s","status":"completed","conclusion":"success","jobs":[{"name":"attest-local","databaseId":321,"status":"completed","conclusion":"success"}]}\\n' "\${RELEASE_RECORD_SOURCE:-${RECORD_SOURCE}}" ;;
	"run view 4242 "*"--log"*) printf 'PUBLISHED draft=false url=https://example.invalid/releases/v0.0.0\\n' ;;
	"release view v0.0.0 "*)
		case "\${RELEASE_RECORD_RELEASE_VIEW_FAIL:-0}" in 1) exit 1 ;; esac
		case "\${RELEASE_RECORD_PUBLISHED_AT-${RECORD_PUBLISHED_AT}}" in
			""|none|null) pub=null ;;
			*) pub="\\"\${RELEASE_RECORD_PUBLISHED_AT-${RECORD_PUBLISHED_AT}}\\"" ;;
		esac
		printf '{"tagName":"v0.0.0","isDraft":false,"publishedAt":%s}\\n' "$pub" ;;
	*) printf 'unexpected gh %s\\n' "$*" >&2; exit 97 ;;
esac
`;

const fakeVb = `#!/bin/sh
dir=\${FAKE_VB_DIR:?}
call="$dir/call.$$"
mkdir -p "$call"
for arg in "$@"; do printf '%s\\n' "$arg" >> "$call/args"; done
cat > "$call/stdin"
printf '%s\\n' "$call" >> "$dir/calls"
if [ -n "\${FAKE_VB_HOLD_FILE:-}" ]; then
	printf 'started\\n' > "$dir/started"
	while [ ! -e "$FAKE_VB_HOLD_FILE" ]; do sleep 0.05; done
	printf 'finished\\n' > "$dir/finished"
fi
if [ -n "\${FAKE_VB_FAIL:-}" ]; then printf 'fixture board refusal\\n' >&2; exit 2; fi
printf '{"ok":true,"id":"fixture-post"}\\n'
exit 0
`;

const fakeInstall = `#!/bin/sh
printf '%s\\n' "$1"
`;

export type ReleaseRecordFixture = {
	work: ReturnType<typeof ownedTmp>;
	root: string;
	logPath: string;
	bin: string;
	vbDir: string;
	env: Record<string, string>;
	cleanup(): void;
	run(route: Route, options?: { env?: Record<string, string>; source?: string; publishedAt?: string | null; modifyController?: boolean }): Promise<FixtureResult>;
	rows(): Array<Record<string, unknown>>;
	vbCalls(): VbCall[];
	waitForCalls(count: number, timeoutS?: number): Promise<VbCall[]>;
	waitForFile(path: string, timeoutS?: number): Promise<boolean>;
	controllerPath(route: Route, modify?: boolean): string;
	controllerSha(path?: string): string;
};

export function createReleaseRecordFixture(label: string): ReleaseRecordFixture {
	const work = ownedTmp(label, { root: join(ROOT, "var", "agent-tmp") });
	const root = join(work.path, "repo");
	const scripts = join(root, "scripts");
	const bin = join(work.path, "bin");
	const vbDir = join(work.path, "vb");
	const logPath = join(root, ".git", "omp-kit", "autocut.log");
	for (const dir of [scripts, bin, vbDir, join(work.path, "home"), join(work.path, "tmp")]) mkdirSync(dir, { recursive: true, mode: 0o700 });
	for (const name of ["release-verdict-start.py", "pysafe.py", "kitlib_run.py", "kitlib_lock.py"]) copyFileSync(join(ROOT, "scripts", name), join(scripts, name));
	const gitEnv: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (value !== undefined) gitEnv[key] = value;
	Object.assign(gitEnv, { GIT_CEILING_DIRECTORIES: work.path, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" });
	const init = runFixture(["git", "init", "-q", root], { cwd: work.path, env: gitEnv, floor_s: 30 });
	if (init.rc !== 0) throw new Error(`git init failed: ${decode(init.stderr)}`);
	writeFileSync(join(bin, "gh"), fakeGh, { mode: 0o755 });
	writeFileSync(join(bin, "vb"), fakeVb, { mode: 0o755 });
	const installScript = join(work.path, "install-fixture.sh");
	writeFileSync(installScript, fakeInstall, { mode: 0o755 });

	const runnerPrelude = stagePrelude.replace("WORK=$1", `WORK=${releaseShellArg(work.path)}`);
	const runnerSource = `#!/usr/bin/env bash
export PATH=${releaseShellArg(bin)}:"$PATH"
export FAKE_VB_DIR=${releaseShellArg(vbDir)}
${runnerPrelude}
STAGE_LOG="$WORK/stages"
DIST="$WORK/dist"
: >"$STAGE_LOG"
ROOT=${releaseShellArg(root)}
BASE_TAG=v0.0.1
SOURCE="\${RELEASE_RECORD_SOURCE:-${RECORD_SOURCE}}"
HOTFIX_DECISION=''
EMERGENCY=0
EMERGENCY_MARKER=''
CUT_STARTED_AT=${releaseShellArg(RECORD_CUT_START)}
floor_gate() { return 0; }
${attestStage}
`;
	const directPath = join(scripts, "release-local.sh");
	const copiedPath = join(work.path, "copied-release-local.sh");
	const modifiedPath = join(work.path, "modified-release-local.sh");
	writeFileSync(directPath, runnerSource, { mode: 0o755 });
	writeFileSync(copiedPath, runnerSource, { mode: 0o755 });
	writeFileSync(modifiedPath, `${runnerSource}# modified copied controller\n`, { mode: 0o755 });
	chmodSync(directPath, 0o755);

	const baseEnv: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (value !== undefined) baseEnv[key] = value;
	Object.assign(baseEnv, {
		PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
		HOME: join(work.path, "home"),
		TMPDIR: join(work.path, "tmp"),
		GIT_CEILING_DIRECTORIES: work.path,
		GIT_CONFIG_GLOBAL: "/dev/null",
		GIT_CONFIG_NOSYSTEM: "1",
		AGENT_NAME: "ReleaseFixture",
		BOARD_PROFILE: "omp-kit-autocut",
		BOARD_TOKEN: "fixture-secret-token-never-persisted",
		BOARD_URL: "http://127.0.0.1:4178/api/board",
		OMP_KIT_REPO: RECORD_REPO,
		RELEASE_RECORD_SOURCE: RECORD_SOURCE,
		RELEASE_RECORD_PUBLISHED_AT: RECORD_PUBLISHED_AT,
	});
	let autocut: PageFixture | undefined;
	let autocutResume: PageFixture | undefined;

	const vbCalls = (): VbCall[] => {
		const callsFile = join(vbDir, "calls");
		if (!existsSync(callsFile)) return [];
		return readFileSync(callsFile, "utf8").split("\n").filter(Boolean).map((dir) => {
			const argsPath = join(dir, "args");
			const args = existsSync(argsPath) ? readFileSync(argsPath, "utf8").split("\n").filter(Boolean) : [];
			const idx = args.indexOf("--idempotency-key");
			return { args, text: existsSync(join(dir, "stdin")) ? readFileSync(join(dir, "stdin"), "utf8") : "", key: idx >= 0 ? (args[idx + 1] ?? "") : "", dir };
		}).sort((a, b) => statSync(a.dir).mtimeMs - statSync(b.dir).mtimeMs);
	};
	const waitFiles = async (predicate: () => boolean, timeoutS: number): Promise<boolean> => {
		const deadline = Date.now() + fixtureDeadlineS(timeoutS) * 1000;
		while (Date.now() < deadline) {
			if (predicate()) return true;
			await new Promise((resolve) => setTimeout(resolve, 20));
		}
		return predicate();
	};
	const fixture: ReleaseRecordFixture = {
		work, root, logPath, bin, vbDir, env: baseEnv,
		cleanup: () => { autocut?.cleanup(); autocutResume?.cleanup(); work.cleanup(); },
		controllerPath(route, modify = false) {
			if (route === "copied") return modify ? modifiedPath : copiedPath;
			return directPath;
		},
		controllerSha(path = directPath) { return createHash("sha256").update(readFileSync(path)).digest("hex"); },
		async run(route, options = {}) {
			const source = options.source ?? RECORD_SOURCE;
			const published = options.publishedAt === undefined ? RECORD_PUBLISHED_AT : options.publishedAt === null ? "" : options.publishedAt;
			const recordEnv = { ...baseEnv, ...(options.env ?? {}), RELEASE_RECORD_SOURCE: source, RELEASE_RECORD_PUBLISHED_AT: published };
			if (route === "autocut" || route === "autocut-resume") {
				if (route === "autocut-resume") {
					autocutResume ??= createAutocutFixture(`record-${label}`.slice(0, 32) + "-resume", {
						releases: '[[{"tag_name":"v0.1.0","draft":false,"prerelease":false,"published_at":"2026-01-01T00:00:00Z"},{"tag_name":"v0.1.1","draft":true,"prerelease":false,"published_at":"2026-01-02T00:00:00Z"}]]\n',
					});
					autocutResume.git(["-C", autocutResume.repo, "tag", "v0.1.1", autocutResume.candidate]);
				} else autocut ??= createAutocutFixture(`record-${label}`.slice(0, 40));
				const fixture = route === "autocut-resume" ? autocutResume! : autocut!;
				const result = await fixture.runAutocut(["run", "--now"], {
					...(options.env ?? {}),
					RELEASE_RECORD_SOURCE: source,
					RELEASE_RECORD_PUBLISHED_AT: published,
					AGENT_NAME: options.env?.AGENT_NAME ?? baseEnv.AGENT_NAME,
					AUTOCUT_RELEASE_LOCAL: directPath,
					AUTOCUT_INSTALL: installScript,
					AUTOCUT_ADVANCE: "true",
				});
				return result;
			}
			const script = route === "copied" ? (options.modifyController ? modifiedPath : copiedPath) : directPath;
			const extra: Record<string, string> = route === "copied" ? { OMP_KIT_RELEASE_LOCAL_COPIED: "1", OMP_KIT_RELEASE_LOCAL_ROOT: root } : {};
			const result = await runFixtureAsync(["bash", script, work.path], {
				cwd: root,
				env: { ...recordEnv, ...extra, ...(options.env ?? {}) },
				floor_s: 60,
			});
			return { rc: result.rc ?? -1, out: decode(result.stdout), err: decode(result.stderr) };
		},
		rows() {
			if (!existsSync(logPath)) return [];
			return readFileSync(logPath, "utf8").split("\n").filter(Boolean).flatMap((line) => {
				try { return [JSON.parse(line) as Record<string, unknown>]; } catch { return []; }
			});
		},
		vbCalls,
		async waitForCalls(count, timeoutS = 8) { await waitFiles(() => vbCalls().length >= count, timeoutS); return vbCalls(); },
		async waitForFile(path, timeoutS = 8) { return waitFiles(() => existsSync(path), timeoutS); },
	};
	return fixture;
}
