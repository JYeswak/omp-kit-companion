// Shared production-stage slices, host preflight and fixture repositories for the
// release-local suites (test, install and chain). Those suites execute these exact
// shell stages and fixtures; they live here so each suite file stays under budget.
import { chmodSync, cpSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { runFixture } from "./fixture-process.ts";
import { gitFixtureEnv } from "./release-fixture.ts";

const ROOT = join(import.meta.dir, "..", "..");

// Execute the production shell stages with real curl/checksums and only the
// GitHub transport redirected to a loopback server. No signing or remote writes.
const localScript = readFileSync(process.env.RELEASE_LOCAL_SCRIPT ?? join(ROOT, "scripts/release-local.sh"), "utf8");
function releaseStage(start: string, end: string, source = localScript): string {
	if (start === "" || end === "") throw new Error(`release stage boundary missing: ${start} / ${end}`);
	const first = source.indexOf(start);
	const last = source.indexOf(end, first + start.length);
	if (first < 0 || last < 0 || last <= first) throw new Error(`release stage boundary missing: ${start} / ${end}`);
	return source.slice(first, last);
}
export function releaseShellArg(value: string): string {
	return `'${value.replaceAll("'", "'\\''")}'`;
}
const processTreeHelper = join(ROOT, "scripts", "limit-process-tree.sh");
export function releaseHelpers(source: string): string {
	const bounded = releaseStage("bounded() {", "# ---------------------------------------------------------------------------------------------- 1. preflight", source);
	return `LIMIT_PROCESS_TREE=${releaseShellArg(processTreeHelper)}\n${bounded}`;
}
const helperScript = releaseHelpers(localScript);
const downloadStage = releaseStage("stage verify\n", "substep verify.archive-chains");
const attestStage = releaseStage("stage attest\n", "# -------------------------------------------------------------------------------------------------- 8. verify");
const stagePrelude = `set -euo pipefail
die() { echo "release-local: refused: $*" >&2; exit 4; }
say() { echo "== $*"; }
WORK=$1; DIST="$WORK/dist"; VERSION=0.0.0; REPO=fixture/release
DARWIN="omp-kit-v$VERSION-darwin-arm64-none.tar.gz"
STAGE_LOG="$WORK/stages"; : >"$STAGE_LOG"
${helperScript}`;

// Host preflights own their deployment policy; caller PATH cannot override the
// real release policy. Only transport/admission are fixtures in these tests.
function hostPreflight(work: string): string {
	const root = join(work, "release-root"), scripts = join(root, "scripts");
	mkdirSync(scripts, { recursive: true });
	for (const file of ["release-local.sh", "release-preflight.sh", "kitlib-tmp.sh", "kitlib-proc.sh", "limit-process-tree.sh", "release-local-process.sh", "release-load-wait.sh", "next-version-advance.sh"])
		cpSync(join(ROOT, "scripts", file), join(scripts, file));
	writeFileSync(join(scripts, "fixed-env.sh"), 'PATH="$RELEASE_TEST_BIN:$PATH"\nLANG=C\nLC_ALL=C\nexport PATH LANG LC_ALL\n# Host preflight fixture owns its tool policy; environment isolation is tested in fixed-env.test.ts.\nfixed_env_exec() { shift; exec "$@"; }\n');
	symlinkSync(join(ROOT, "skills"), join(root, "skills"), "dir");
	const entry = join(scripts, "release-test-entry.sh");
	writeFileSync(entry, '#!/bin/sh\nif [ -n "${RELEASE_TEST_PIDFILE:-}" ]; then printf "%s" "$$" >"${RELEASE_TEST_PIDFILE}"; fi\nexec /bin/bash "$(dirname "$0")/release-local.sh" "$@"\n');
	chmodSync(entry, 0o755);
	return entry;
}

type Job = { if?: string; needs?: string | string[]; "continue-on-error"?: boolean; permissions?: Record<string, string>; steps?: { name?: string; run?: string; uses?: string; with?: Record<string, unknown> }[] };
type Workflow = { on: Record<string, { inputs?: Record<string, { default?: unknown; options?: string[] }> } | null>; jobs: Record<string, Job> };
const release = Bun.YAML.parse(readFileSync(join(ROOT, ".github/workflows/release.yml"), "utf8")) as Workflow;

// A fixture repository with an isolated git identity, for the cut and advance suites.
function catchUpRepo(label: string) {
	const work = realpathSync(ownedTmp(label, { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
	const env = { ...gitFixtureEnv(work), GIT_AUTHOR_NAME: "Fixture", GIT_AUTHOR_EMAIL: "fixture@example.invalid",
		GIT_COMMITTER_NAME: "Fixture", GIT_COMMITTER_EMAIL: "fixture@example.invalid", AGENT_NAME: "ReleaseFixture" };
	const repo = join(work, "repo");
	const git = (cwd: string, args: string[], extra: Record<string, string> = {}) => {
		const result = runFixture(["git", "-C", cwd, ...args], { cwd, env: { ...env, ...extra }, floor_s: 30 });
		if (result.rc !== 0) throw new Error(`git ${args.join(" ")}: ${new TextDecoder().decode(result.stderr)}`);
		return new TextDecoder().decode(result.stdout).trim();
	};
	return { work, env, repo, git };
}
const catchUpPackage = (version: string) => `{\n  "name": "fixture",\n  "version": "${version}",\n  "omp": {\n    "version": "${version}"\n  }\n}\n`;

export { attestStage, catchUpPackage, catchUpRepo, downloadStage, helperScript, hostPreflight, release, releaseStage, stagePrelude };
