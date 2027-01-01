import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { copyTreeSync } from "../../src/kitlib/copy.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { runFixture } from "./fixture-process.ts";
import { releaseShellArg } from "./release-local-fixture.ts";
import { releaseBlock } from "../../scripts/readme-check.ts";

// NEXTVERSION1 (ompkit-d8qic): shared main always states the version it ships as. A published vX is followed by
// one main commit to the next patch plus the vX CHANGELOG promote; a cut tags an already-green origin commit with
// no bump commit; VERSIONSRC1 version-match still refuses a commit that states the published version.
export const ROOT = join(import.meta.dir, "..", "..");
/** OVNFSFIXTURE1 (ompkit-i26dt): copy these paths' tracked files by name rather than cpSync a whole tree. An ovnfs
 *  checkout answers ENOTSUP on the mount while copying src/ and every seat's run failed at setup; a tree without git
 *  (the fresh-gate export) has nothing to list and keeps the recursive copy, which is what runs there. */
function copyTrackedInto(paths: readonly string[], repo: string): void {
	const listed = runFixture(["git", "-C", ROOT, "ls-files", "-z", "--", ...paths], { cwd: ROOT, floor_s: 30 });
	if (listed.rc !== 0 || listed.stdout.length === 0) {
		for (const path of paths) copyTreeSync(join(ROOT, path), join(repo, path));
		return;
	}
	for (const name of decode(listed.stdout).split("\0")) {
		if (name === "") continue;
		const source = join(ROOT, name);
		const destination = join(repo, name);
		mkdirSync(dirname(destination), { recursive: true });
		const info = lstatSync(source);
		if (info.isSymbolicLink()) symlinkSync(readlinkSync(source), destination);
		else if (info.isFile()) copyFileSync(source, destination);
	}
}
export const script = readFileSync(join(ROOT, "scripts/release-local.sh"), "utf8");
export function segment(start: string, end: string): string {
	const first = script.indexOf(start);
	const last = script.indexOf(end, first + start.length);
	if (first < 0 || last < 0) throw new Error(`release-local boundary missing: ${start} / ${end}`);
	return script.slice(first, last + end.length);
}
// The sliced bounded() runs through the production supervisor: every fixture
// script that executes helpers() must export its path first.
export const helpers = () => `LIMIT_PROCESS_TREE=${releaseShellArg(join(ROOT, "scripts", "limit-process-tree.sh"))}\n${segment("bounded() {", "# ---------------------------------------------------------------------------------------------- 1. preflight")}`;
export const prelude = `set -euo pipefail
die() { echo "release-local: refused: $*" >&2; exit 4; }
say() { echo "== $*"; }
ROOT=$1; WORK=$2; STAGE_LOG="$WORK/stages"; : >"$STAGE_LOG"; CHILD=''
`;
export const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
export type Fixture = { work: string; origin: string; repo: string; git: (cwd: string, ...args: string[]) => string; env: Record<string, string | undefined> };

/** Isolate fixture repositories and index state from the release checkout. */
export function gitFixtureEnv(work: string): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [name, value] of Object.entries(process.env)) if (value !== undefined) env[name] = value;
	delete env.GIT_DIR; delete env.GIT_WORK_TREE; delete env.GIT_INDEX_FILE;
	return { ...env, GIT_CEILING_DIRECTORIES: work, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
}

/** Commit distinct, retained product changes under the real release-floor classifier. */
export function seedProductBeads(repo: string, git: (args: string[]) => string): void {
	mkdirSync(join(repo, "src"), { recursive: true });
	mkdirSync(join(repo, "changelog.d"), { recursive: true });
	for (let index = 1; index <= 10; index++) {
		const source = `src/release-product-${index}.ts`;
		const note = `changelog.d/ompkit-seed${index}.md`;
		writeFileSync(join(repo, source), `export const behavior = ${index};\n`);
		writeFileSync(join(repo, note), `### Added\n- Release fixture behavior ${index}.\n`);
		git(["add", "--", source, note]);
		git(["commit", "-qm", `Seed release product case ${index}`, "-m", `Bead: ompkit-seed${index}`]);
	}
}

export function legacyReleaseReadme(version: string): string {
	const readme = readFileSync(join(ROOT, "README.md"), "utf8");
	const block = releaseBlock(readme);
	if (block === undefined) throw new Error("fixture needs the README release block");
	const start = readme.indexOf("<!-- kit-release:start -->");
	const from = readme.indexOf(block, start);
	return readme.slice(0, from) + `Current release: v${version}` + readme.slice(from + block.length);
}

/** fullTree: the README-checked inputs (src registry, rules, skills, the real package.json) so the staged README hook can judge commits. */
/** Copy every script that src imports (transitively), derived from the imports themselves rather than a hand list. */
export function copyImportedScripts(root: string, repo: string): string[] {
	const seen = new Set<string>();
	const copied: string[] = [];
	const scan = (file: string): void => {
		if (seen.has(file)) return;
		seen.add(file);
		const text = readFileSync(file, "utf8");
		const imports = /(?:^|\n)[ \t]*(?:import|export)\b[\s\S]*?\bfrom\s*["'](\.{1,2}\/[^"']+)["']|(?:^|\n)[ \t]*import\s*["'](\.{1,2}\/[^"']+)["']|(?:^|\n)[ \t]*[^/\n]*\bimport\s*\(\s*["'](\.{1,2}\/[^"']+)["']/g;
		for (const match of text.matchAll(imports)) {
			const specifier = match[1] ?? match[2] ?? match[3];
			if (specifier === undefined) continue;
			const target = resolve(dirname(file), specifier);
			const rel = relative(root, target);
			if (!rel.startsWith("scripts/") || rel.startsWith("scripts/../")) continue;
			if (rel === "scripts/readme-check.ts" && !existsSync(target)) throw new Error(`release fixture is missing readme-check hook checker: ${rel} (from ${relative(root, file)}; expected at ${rel} under fixture root)`);
			if (!existsSync(target)) throw new Error(`release fixture is missing script imported by src: ${rel} (from ${relative(root, file)})`);
			// The fixture installs this hook checker from ROOT; shipping it in the candidate tree would declare kit README policy.
			if (rel === "scripts/readme-check.ts") continue;
			const destination = join(repo, rel);
			if (!existsSync(destination)) {
				mkdirSync(dirname(destination), { recursive: true });
				copyFileSync(target, destination);
				copied.push(rel);
			}
			scan(target);
		}
	};
	const walk = (directory: string): void => {
		for (const entry of readdirSync(directory, { withFileTypes: true })) {
			const full = join(directory, entry.name);
			if (entry.isDirectory()) walk(full);
			else if (entry.isFile() && /\.(?:ts|tsx|js|mjs|cjs)$/.test(entry.name)) scan(full);
		}
	};
	walk(join(root, "src"));
	return copied;
}

export function fixture(label: string, mainVersion: string, fullTree = false, { productBeads = false } = {}): Fixture {
	const work = realpathSync(ownedTmp(label, { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
	const origin = join(work, "origin.git");
	const repo = join(work, "repo");
	const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "fixture",
		GIT_AUTHOR_EMAIL: "fixture@example.invalid", GIT_COMMITTER_NAME: "fixture", GIT_COMMITTER_EMAIL: "fixture@example.invalid" };
	const git = (cwd: string, ...args: string[]) => {
		const result = runFixture(["git", ...args], { cwd, env, floor_s: 30 });
		if (result.rc !== 0) throw new Error(`git ${args.join(" ")}: ${decode(result.stderr)}`);
		return decode(result.stdout).trim();
	};
	git(work, "init", "-q", "--bare", "-b", "main", origin);
	git(work, "init", "-q", "-b", "main", repo);
	// release-local names the commit agent from AGENT_NAME or user.name; a grader shell may have neither.
	git(repo, "config", "user.name", "fixture");
	for (const dir of ["scripts", "changelog.d", ".github/workflows"]) mkdirSync(join(repo, dir), { recursive: true });
	for (const name of ["release-notes.sh", "release-notes.ts", "release-preflight.sh", "release-train.sh", "stamp-release-line.sh", "kitlib-tmp.sh", "kitlib-proc.sh", "kitlib-manifest-pack.txt", "fixed-env.sh", "limit-process-tree.sh", "release-local-process.sh"])
		copyFileSync(join(ROOT, "scripts", name), join(repo, "scripts", name));
	// Execute the real preflight in the fixture cwd without maintaining a second dependency closure.
	writeFileSync(join(repo, "scripts/commit-preflight.sh"),
		`#!/bin/sh\nexec sh ${JSON.stringify(join(ROOT, "scripts/commit-preflight.sh"))} "$@"\n`);
	// README states the latest published release (v1.2.3) while main states the next version.
	writeFileSync(join(repo, "README.md"), legacyReleaseReadme("1.2.3"));
	const pkg = (version: string) => `{\n  "name": "fixture",\n  "version": "${version}",\n  "omp": {\n    "version": "${version}"\n  }\n}\n`;
	writeFileSync(join(repo, "package.json"), fullTree
		? readFileSync(join(ROOT, "package.json"), "utf8").replace(/^([ \t]*"version": )"[^"\n]*"/gm, `$1"${mainVersion}"`)
		: pkg(mainVersion));
	if (fullTree) {
		copyTrackedInto(["src", "rules", "skills", "extensions"], repo);
		copyImportedScripts(ROOT, repo);
	}
	writeFileSync(join(repo, "CHANGELOG.md"), "# Changelog\n\n## [Unreleased]\n\n## [1.2.3] - 2026-01-01\n\n### Changed\n\n- Base release.\n");
	writeFileSync(join(repo, "changelog.d/shipped.md"), "### Fixed\n\n- Shipped in the tagged source.\n");
	writeFileSync(join(repo, "scripts/release-signing.json"), '{"schema_version": 1, "darwin_signing": "developer-id"}\n');
	writeFileSync(join(repo, ".github/workflows/release.yml"), "jobs:\n  attest-local:\n    runs-on: ubuntu-latest\n");
	git(repo, "add", "."); git(repo, "commit", "-qm", "fixture base");
	git(repo, "remote", "add", "origin", origin);
	git(repo, "tag", "v1.2.3"); git(repo, "push", "-q", "origin", "v1.2.3");
	if (productBeads) seedProductBeads(repo, (args) => git(repo, ...args));
	git(repo, "push", "-q", "origin", "main");
	git(repo, "fetch", "-q", "origin", "+refs/heads/main:refs/remotes/origin/main");
	const bin = join(work, "bin");
	mkdirSync(bin);
	// The real startup pins PATH. Put the fixture transport and current Bun in its first search slot.
	const runtime = join(work, "Library", "Application Support", "Tern", "omp");
	mkdirSync(runtime, { recursive: true });
	symlinkSync(bin, join(runtime, "bin"), "dir");
	symlinkSync(process.execPath, join(bin, "bun"));
	const head = git(repo, "rev-parse", "HEAD");
	writeFileSync(join(bin, "gh"), `#!/bin/sh
case "$*" in
	"api --paginate --slurp "*) printf '[[{"tag_name":"v1.2.3","draft":false,"prerelease":false,"published_at":"%s"}]]\\n' "\${RELEASE_TEST_PUBLISHED_AT:-2020-01-01T00:00:00Z}" ;;
	"run list "*)
		[ "$5 $7 $8" = "--workflow --commit ${head}" ] || exit 98
		case "$6" in ci.yml|ci-long.yml) ;; *) exit 98 ;; esac
		conclusion=success
		if [ "$6" = ci-long.yml ] && [ "\${RELEASE_TEST_HOSTED_CI_RED:-0}" = 1 ]; then conclusion=failure; fi
		jq -cn --arg sha "$8" --arg conclusion "$conclusion" \
			'[{headSha:$sha,headBranch:"main",event:"push",status:"completed",conclusion:$conclusion,databaseId:1}]' ;;
	*) echo "unexpected gh $*" >&2; exit 97 ;;
esac
`);
	chmodSync(join(bin, "gh"), 0o755);
	// README_GATE: the optional readme-update skill gate is machine state, not part of this contract.
	const runEnv = { ...env, HOME: work, PATH: `${bin}:${process.env.PATH ?? ""}`, TMPDIR: work, README_GATE: join(work, "no-readme-update-gate") };
	return { work, origin, repo, git, env: runEnv };
}

export const originMain = (f: Fixture) => f.git(f.origin, "rev-parse", "refs/heads/main");
export const showMain = (f: Fixture, path: string) => f.git(f.origin, "show", `refs/heads/main:${path}`);

/**
 * Install the shipped pre-commit README member (scripts/check-staged-readme.sh) as the repo's commit hook, beside the
 * given readme-check source, the way the kit installs it. Every hook run is recorded in `<hooks>/ran`.
 */
export function installReadmeHook(f: Fixture, name: string, readmeCheck: string): string {
	const hooks = join(f.work, name);
	mkdirSync(hooks);
	for (const file of ["check-staged-readme.sh", "kitlib-tmp.sh"]) copyFileSync(join(ROOT, "scripts", file), join(hooks, file));
	writeFileSync(join(hooks, "readme-check.ts"), readmeCheck);
	writeFileSync(join(hooks, "pre-commit"), `#!/bin/sh\necho ran >>"${join(hooks, "ran")}"\nexec sh "${join(hooks, "check-staged-readme.sh")}"\n`);
	chmodSync(join(hooks, "pre-commit"), 0o755);
	f.git(f.repo, "config", "core.hooksPath", hooks);
	return hooks;
}
export const readmeCheckSource = readFileSync(join(ROOT, "scripts/readme-check.ts"), "utf8");

// The native converge command publishes when origin moved; the tests use the same default as release-local.sh.
// decision: default CONVERGE to the repo's src/cli.ts, never a home-folder checkout; reason: portability rule, GitHub runners have no ~/Developer/omp-kit; who: FoggyValley/AmberHeron; when: 2026-12-23
export const CONVERGE = process.env.OMP_KIT_GIT_CONVERGE ?? join(ROOT, "src/cli.ts");
export function advance(f: Fixture, source: string, installed: 0 | 1) {
	// advance_next_version is defined after the dry-run exit, so no GitHub write is reachable before it.
	const body = `${prelude}${helpers()}\n${segment("# NEXTVERSION1 (ompkit-d8qic", "\n}\n")}\nVERSION=1.2.4; SOURCE=${source}; INSTALLED=${installed}; INSTALL_PREFIX=/fixture/kit\nadvance_next_version\n`;
	writeFileSync(join(f.work, "advance.sh"), body);
	return runFixture(["bash", join(f.work, "advance.sh"), f.repo, f.work], { cwd: f.repo, env: { ...f.env, OMP_KIT_GIT_CONVERGE: CONVERGE }, floor_s: 180 });
}

export function publishedFixture(label: string, fragmentOwner = false) {
	const f = fixture(label, "1.2.4", true);
	if (fragmentOwner) {
		writeFileSync(join(f.repo, "changelog.d/owned.md"), "### Fixed\n\n- Separately owned shipped fragment.\n");
		f.git(f.repo, "add", "changelog.d/owned.md");
		f.git(f.repo, "commit", "-qm", "shipped fragment\n\nBead: fixture-fragment");
	}
	const source = f.git(f.repo, "rev-parse", "HEAD");
	// The tag stage of the run publishes v1.2.4 before the next-version step.
	f.git(f.repo, "tag", "v1.2.4", source); f.git(f.repo, "push", "-q", "origin", "v1.2.4");
	// Work that landed after the tagged source keeps its fragment for the next release.
	writeFileSync(join(f.repo, "changelog.d/later.md"), "### Added\n\n- Landed after the tag.\n");
	f.git(f.repo, "add", "."); f.git(f.repo, "commit", "-qm", "later work"); f.git(f.repo, "push", "-q", "origin", "main");
	return { f, source, before: originMain(f) };
}

export function advanceOnly(f: Fixture, version = "1.2.4") {
	copyFileSync(join(ROOT, "scripts/release-local.sh"), join(f.repo, "scripts/release-local.sh"));
	return runFixture(["bash", join(f.repo, "scripts/release-local.sh"), "--advance-only", "--version", version],
		{ cwd: f.repo, env: f.env, floor_s: 180 });
}

export function publishEvidence(f: Fixture, missing = "") {
	const assets = ["SHA256SUMS", "release-index.json",
		...["darwin-arm64-none", "linux-arm64-gnu", "linux-x64-gnu"].map(p => `omp-kit-v1.2.4-${p}.tar.gz`)]
		.filter(name => name !== missing).map(name => ({ name, digest: `sha256:${"a".repeat(64)}` }));
	writeFileSync(join(f.work, "release.json"), JSON.stringify({ tagName: "v1.2.4", isDraft: false, isPrerelease: false, assets }));
	writeFileSync(join(f.work, "bin/gh"), `#!/bin/sh
printf '%s\\n' "$*" >>"${join(f.work, "gh.calls")}"
case "$*" in
  "release view v1.2.4 "*) cat "${join(f.work, "release.json")}" ;;
  "api --hostname github.com "*"/attestations/sha256:"*) printf '%s\\n' '{"attestations":[{"bundle":{"mediaType":"application/vnd.dev.sigstore.bundle.v0.3+json"}}]}' ;;
  *) echo "unexpected gh $*" >&2; exit 97 ;;
esac
`);
}
