import { beforeAll, expect } from "bun:test";
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { delimiter, join, resolve } from "node:path";
import type { ReleaseAsset, ReleasePlatform } from "../../src/kit-release.ts";
import { ompSourceCacheRoot } from "../../src/omp-source-cache.ts";
import { ownedTmp, type OwnedTmp } from "../../src/kitlib/tmp.ts";
import { runSync } from "../../src/kitlib/run.ts";
import { releaseProcess } from "./release-process.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { startGithubApiProcess } from "./github-api-fixture.ts";

const repo = resolve(import.meta.dir, "../..");

const caseCwd = repo;
const sourceCacheRoot = ompSourceCacheRoot(process.env);
const nativeCacheEnv = sourceCacheRoot ? { OMP_KIT_OMP_SRC_CACHE: resolve(sourceCacheRoot) } : {};
const stableSearchPath = [process.env.PATH, "/usr/bin", "/bin", "/usr/local/bin"].filter((entry): entry is string => Boolean(entry)).join(delimiter);
const gitExecutable = Bun.which("git", { PATH: stableSearchPath });
if (!gitExecutable) throw new Error("PACKAGE_RELEASE_GIT_UNAVAILABLE");
function fixtureEnvironment(extra: Record<string, string | undefined>, options: { excludeGit?: boolean } = {}): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (value === undefined || key === "OMP_KIT_CASE_CWD" || key === "GITHUB_WORKSPACE"
			|| (options.excludeGit && key.startsWith("GIT_"))) continue;
		env[key] = value;
	}
	env.PATH = stableSearchPath;
	for (const [key, value] of Object.entries(extra)) if (value !== undefined) env[key] = value;
	return env;
}
const scratch = join(caseCwd, "var", "agent-tmp");
let outputTmp: OwnedTmp;
try {
	mkdirSync(scratch, { recursive: true, mode: 0o700 });
	outputTmp = ownedTmp("p21-release", { root: scratch, autoCleanup: false });
	process.once("exit", () => {
		try { githubApi?.stop(); } catch { /* server exits with parent */ }
		delete process.env.OMP_KIT_GITHUB_API;
		const archived = join(output, "archived-source");
		try { if (existsSync(archived)) sourceTree(archived, "release"); } catch { /* fixture cleanup is best effort */ }
		try { outputTmp.cleanup(); } catch { /* owned temp left for the reaper */ }
	});
} catch (error) {
	throw new Error(`PACKAGE_RELEASE_SCRATCH_UNAVAILABLE: ${error instanceof Error ? error.message : String(error)}`);
}
const output = outputTmp.path;
// As in retainProducerOutput, bind the kitlib marker to the caller workspace,
// not an exact-commit export's cwd or the runner's unrelated TMPDIR.
writeFileSync(join(output, ".owner"),
	`pid=${process.pid}\nlabel=p21-release\nrepo=${caseCwd}\ncreated=${new Date().toISOString()}\n`, { mode: 0o600 });
// Runtime identity rebuilds fixed-env PATH from this private HOME, not stubFirstPath.
// CI installs Bun under the original HOME; retain the actual executable in this one too.
const homeBunBin = join(output, ".bun", "bin");
mkdirSync(homeBunBin, { recursive: true });
symlinkSync(process.execPath, join(homeBunBin, "bun"));
const stubBin = join(output, "stub-bin");
mkdirSync(stubBin, { recursive: true });
writeFileSync(join(stubBin, "omp"), "#!/bin/sh\nprintf 'omp stub\\n'\n");
chmodSync(join(stubBin, "omp"), 0o755);
const gitShimDir = join(output, ".git-bin");
mkdirSync(gitShimDir, { recursive: true });
writeFileSync(join(gitShimDir, "git"), `#!/bin/sh
case "$*" in
  *ls-remote*refs/tags/v1.2.3*)
    printf '%s\\t%s\\n' '${"a".repeat(40)}' 'refs/tags/v1.2.3'
    exit 0 ;;
esac
exec '${gitExecutable}' "$@"
`, { mode: 0o755 });
async function withStableGitPath<T>(callback: () => Promise<T>): Promise<T> {
	const previous = process.env.PATH;
	const next = [gitShimDir, previous].filter((entry): entry is string => Boolean(entry)).join(delimiter);
	process.env.PATH = next;
	try { return await callback(); }
	finally { if (process.env.PATH === next) { if (previous === undefined) delete process.env.PATH; else process.env.PATH = previous; } }
}
const stubFirstPath = [stubBin, stableSearchPath].join(delimiter);
// Explicitly synthetic authority-policy double, not real signature evidence.
const authorityPath = [join(repo, "tests/fixtures/kit-release"), gitShimDir, stableSearchPath].join(delimiter);
const platform: ReleasePlatform = { os: process.platform as "darwin" | "linux", arch: process.arch as "arm64" | "x64", libc: process.platform === "darwin" ? "none" : "gnu" };
const key = `${platform.os}-${platform.arch}-${platform.libc}`;
const indexPath = join(output, "release-index.json");
let asset: ReleaseAsset;
let bytes: Buffer;
let index: { schema_version: number; version: string; source_tag: string; assets: Record<string, ReleaseAsset> };
let sourceRevision: string;

function sourceGit(directory: string, args: string[]): Buffer {
	const env = fixtureEnvironment({ GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "SourceStamp",
		GIT_AUTHOR_EMAIL: "source@example.invalid", GIT_COMMITTER_NAME: "SourceStamp", GIT_COMMITTER_EMAIL: "source@example.invalid" }, { excludeGit: true });
	const result = runSync([gitExecutable, "-C", directory, ...args], { cwd: directory, deadline_s: fixtureDeadlineS(15), env });
	expect(result.rc, Buffer.from(result.stderr).toString()).toBe(0);
	return Buffer.from(result.stdout);
}
function sourceTree(directory: string, mode: "freeze" | "digest" | "release"): string {
	const digest = createHash("sha256");
	const visit = (path: string, name: string): void => {
		const stat = lstatSync(path);
		if (stat.isDirectory()) {
			if (mode === "release") chmodSync(path, 0o700);
			for (const child of readdirSync(path).sort()) visit(join(path, child), `${name}/${child}`);
			// Keep the archive root writable for the packager's relative staging paths.
			if (mode === "freeze" && name !== "") chmodSync(path, 0o555);
			digest.update(JSON.stringify([name, "directory", lstatSync(path).mode]));
		} else if (stat.isSymbolicLink()) {
			digest.update(JSON.stringify([name, "symlink", readlinkSync(path)]));
		} else {
			if (mode === "freeze") chmodSync(path, stat.mode & 0o111 ? 0o555 : 0o444);
			digest.update(JSON.stringify([name, lstatSync(path).mode,
				createHash("sha256").update(readFileSync(path)).digest("hex")]));
		}
	};
	visit(directory, "");
	return digest.digest("hex");
}
const sourceRevisionPattern = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
function readExportStamp(directory: string): string | undefined {
	// Commit-preflight's verdict export records the HEAD it archived plus the
	// judged overlay. The export's git holds no objects, so this stamp (not
	// rev-parse) names the revision an export builds from.
	const raw = join(directory, ".git", "omp-kit-export.json");
	if (!existsSync(raw)) return undefined;
	const stamp: unknown = JSON.parse(readFileSync(raw, "utf8"));
	if (stamp === null || typeof stamp !== "object" || Array.isArray(stamp)
		|| !("source_revision" in stamp) || typeof stamp.source_revision !== "string"
		|| !sourceRevisionPattern.test(stamp.source_revision)) return undefined;
	return stamp.source_revision;
}
function copyExportTree(root: string, dest: string): void {
	// `git archive` without its object store: the export already holds the
	// archived HEAD plus the judged overlay, so copy that tree, skipping what
	// an archive never carries (the export's fresh .git, scratch, linked
	// dependencies) and what the gate generates beside the judged tree.
	const visit = (rel: string): void => {
		const parts = rel === "" ? [] : rel.split("/");
		if (parts.includes(".git") || parts.includes("node_modules")
			|| parts[0] === "var" || (parts.length === 1 && parts[0] === "MANIFEST.tsv")) return;
		const from = join(root, rel);
		const to = join(dest, rel);
		const stat = lstatSync(from);
		if (stat.isDirectory()) {
			mkdirSync(to, { recursive: true });
			for (const child of readdirSync(from).sort()) visit(rel === "" ? child : `${rel}/${child}`);
			chmodSync(to, stat.mode & 0o7777);
		} else if (stat.isSymbolicLink()) {
			symlinkSync(readlinkSync(from), to);
		} else if (stat.isFile()) {
			copyFileSync(from, to);
			chmodSync(to, stat.mode & 0o7777);
		} else {
			throw new Error(`package-release fixture: cannot copy special file ${rel}`);
		}
	};
	visit("");
}

// The installer reads the tag and the attestation bundle from the public API; the double answers for it, out of process
// because several tests block the event loop with spawnSync. Children inherit OMP_KIT_GITHUB_API through process.env.
let githubApi: { url: string; stop(): void } | undefined;
beforeAll(async () => {
	githubApi = startGithubApiProcess({ dir: output, version: "1.2.3" });
	process.env.OMP_KIT_GITHUB_API = githubApi.url;
	const metadata: unknown = JSON.parse(readFileSync(join(repo, "package.json"), "utf8"));
	const exported = metadata !== null && typeof metadata === "object" && !Array.isArray(metadata)
		&& "source_revision" in metadata && typeof metadata.source_revision === "string"
		&& metadata.source_revision !== "$Format:%H$" ? metadata.source_revision : undefined;
	const stampRevision = readExportStamp(repo);
	const selected = process.env.OMP_KIT_CASE_SOURCE_SHA ?? stampRevision ?? exported;
	const archived = join(output, "archived-source");
	if (stampRevision !== undefined || exported !== undefined) {
		// Export layout (commit-preflight's verdict export or the push gate's
		// exact-commit archive): the fresh `git init -q` leaves HEAD unborn
		// with no objects, so rev-parse/archive would refuse. Both layouts
		// stamp the revision instead (.git/omp-kit-export.json names HEAD;
		// git's export-subst stamps package.json on archive); cross-check the
		// two git-authored stamps and build from the exported tree, never the
		// caller's checkout or its history.
		expect(selected).toMatch(sourceRevisionPattern);
		if (stampRevision !== undefined && exported !== undefined) expect(exported).toBe(stampRevision);
		sourceRevision = selected as string;
		copyExportTree(repo, archived);
	} else {
		// A real checkout carries its history; resolve and archive HEAD there.
		expect(sourceGit(repo, ["rev-parse", "--show-toplevel"]).toString().trim()).toBe(repo);
		sourceRevision = sourceGit(repo, ["rev-parse", "--verify", "--end-of-options", `${selected ?? "HEAD"}^{commit}`]).toString().trim();
		if (selected !== undefined) expect(sourceRevision).toBe(selected);
		const sourceArchive = join(output, "selected-source.tar");
		sourceGit(repo, ["archive", "--format=tar", `--output=${sourceArchive}`, sourceRevision]);
		mkdirSync(archived);
		const extracted = await releaseProcess(["tar", "-xf", sourceArchive, "-C", archived], { env: fixtureEnvironment({}), stdout: "pipe", stderr: "pipe", deadline_s: fixtureDeadlineS(120) });
		expect(extracted.exitCode, extracted.stderr.toString()).toBe(0);
	}
	// plant-parent.sh selects the immutable parent module. Substitute it only in
	// this owned test export so the normal package command exercises that module.
	const packagerModule = process.env.PACKAGER_MODULE;
	if (packagerModule !== undefined) {
		if (!lstatSync(packagerModule).isFile()) throw new Error("PACKAGER_MODULE_NOT_FILE");
		const target = join(archived, "scripts", "package-release.ts");
		chmodSync(target, (lstatSync(target).mode & 0o777) | 0o200);
		copyFileSync(packagerModule, target);
	}
	expect(existsSync(join(archived, "MANIFEST.tsv"))).toBe(false);
	const sourceBefore = sourceTree(archived, "freeze");
	const built = await releaseProcess(["sh", join(archived, "scripts", "package-release.sh"), "--version", "1.2.3", "--platform", key, "--out", output], { cwd: output, env: fixtureEnvironment({ OMP_KIT_CASE_CWD: caseCwd, GITHUB_WORKSPACE: caseCwd, OMP_KIT_TEST_WORK_ROOT: output, TMPDIR: output }), stdout: "pipe", stderr: "pipe", deadline_s: fixtureDeadlineS(120) });
	expect(built.exitCode, built.stdout.toString() + built.stderr.toString()).toBe(0);
	expect(readdirSync(output).filter(name => name.startsWith("omp-kit-work."))).toEqual([]);
	if (process.env.OMP_KIT_TEST_PACKAGER_LEFTOVER === "1") {
		mkdirSync(join(archived, ".tmp-kit-package-leftover"));
	}
	expect(sourceTree(archived, "digest"), "packager changed the archived source tree").toBe(sourceBefore);
	expect(existsSync(join(archived, "MANIFEST.tsv"))).toBe(false);
	asset = JSON.parse(built.stdout.toString()) as ReleaseAsset;
	bytes = readFileSync(join(output, asset.filename));
	expect(createHash("sha256").update(bytes).digest("hex")).toBe(asset.sha256);
	index = { schema_version: 1, version: "1.2.3", source_tag: "v1.2.3", assets: { [key]: asset } };
	writeFileSync(indexPath, `${JSON.stringify(index)}\n`);
	writeFileSync(join(output, `${asset.filename}.sigstore.json`), '{"fixture":true}\n');
}, fixtureDeadlineS(300) * 1_000);
export { repo, caseCwd, nativeCacheEnv, output, stubFirstPath, authorityPath, platform, key,
 indexPath, asset, bytes, index, sourceRevision, sourceGit, sourceTree, installArgs, installCandidate, run, candidateEnv, gitExecutable, stableSearchPath, withStableGitPath };
export type { Candidate };
type Candidate = { home: string; installedRoot: string; installedBinary: string };
function installArgs(name: string): { home: string; prefix: string; command: string[]; options: { cwd: string; env: Record<string, string | undefined> } } {
	const home = join(output, name);
	mkdirSync(home);
	const prefix = join(home, ".local", "opt", "omp-kit");
	return { home, prefix, command: ["sh", join(repo, "installer", "install.sh"), "--version", "1.2.3",
		"--index", indexPath, "--offline", join(output, asset.filename), "--prefix", prefix],
	options: { cwd: output, env: fixtureEnvironment({ PATH: authorityPath, HOME: home, TMPDIR: output, OMP_KIT_CASE_CWD: caseCwd,
		GITHUB_WORKSPACE: caseCwd, OMP: "", OMP_BIN: "", OMP_PATH: "", OMP_SRC: "" }) } };
}
async function installCandidate(name: string): Promise<Candidate> {
	const { home, prefix, command, options } = installArgs(name);
	const installed = await releaseProcess(command, { ...options, stdout: "pipe", stderr: "pipe", deadline_s: fixtureDeadlineS(120) });
	expect(installed.exitCode, installed.stdout.toString() + installed.stderr.toString()).toBe(0);
	return { home, installedRoot: join(prefix, "releases", "1.2.3"), installedBinary: join(prefix, "bin", "omp-kit") };
}
type Run = { exitCode: number | null; stdout: string; stderr: string };
async function run(command: string[], options: { cwd: string; env: Record<string, string | undefined> }): Promise<Run> {
	const child = await releaseProcess(command, { ...options, deadline_s: fixtureDeadlineS(120) });
	return { exitCode: child.exitCode, stdout: child.stdout.toString(), stderr: child.stderr.toString() };
}
function candidateEnv(home: string, extra: Record<string, string> = {}): Record<string, string | undefined> {
	return fixtureEnvironment({ ...nativeCacheEnv, HOME: home, XDG_STATE_HOME: join(home, "xdg-state"),
		XDG_CACHE_HOME: join(home, "xdg-cache"), TMPDIR: output,
		OMP_KIT_CASE_CWD: caseCwd, GITHUB_WORKSPACE: caseCwd, OMP_KIT_TEST_WORK_ROOT: output,
		OMP: "", OMP_BIN: "", OMP_PATH: "", OMP_SRC: "", ...extra });
}
