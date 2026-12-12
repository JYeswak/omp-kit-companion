import { afterAll, expect, test } from "bun:test";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

const ROOT = resolve(import.meta.dir, "../..");
const work = ownedTmp("release-ready", { root: process.env.TMPDIR!, bead: "ompkit-1ra0d.32" });
afterAll(() => work.cleanup());
const repo = join(work.path, "repo");
mkdirSync(repo);
const env: NodeJS.ProcessEnv = { ...process.env, TMPDIR: work.path, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1",
	GIT_DIR: undefined, GIT_INDEX_FILE: undefined, GIT_WORK_TREE: undefined, BEADS_DB: undefined, BEADS_DIR: undefined,
	FULL_SUITE_VERDICT_CACHE_DIR: join(work.path, "cache"), GIT_AUTHOR_NAME: "fixture", GIT_COMMITTER_NAME: "fixture",
	GIT_AUTHOR_EMAIL: "fixture@example.invalid", GIT_COMMITTER_EMAIL: "fixture@example.invalid" };
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
function run(argv: string[], extra: Record<string, string> = {}) {
	return runFixture(argv, { cwd: repo, env: { ...env, ...extra }, floor_s: 60 });
}
function ok(argv: string[]) {
	const result = run(argv);
	expect({ rc: result.rc, out: text(result.stdout), err: text(result.stderr) }).toMatchObject({ rc: 0 });
	return text(result.stdout).trim();
}
const git = (...args: string[]) => ok(["git", ...args]);
function file(path: string, body: string) {
	mkdirSync(dirname(join(repo, path)), { recursive: true });
	writeFileSync(join(repo, path), body);
}
// Real, deliberately tiny repository: the actual suite/store produce the main PASS.
// GitHub transport is a fixture; source, runtime, suite and both release preflight predicates are real.
let source = "";
let belowFloor = "";
function setup() {
	if (source) return;
	git("init", "-q", "--template=", "-b", "main");
	git("remote", "add", "origin", repo);
	const bin = join(work.path, "bin");
	mkdirSync(bin);
	writeFileSync(join(bin, "gh"), `#!/bin/sh
case "$1 $2" in
  "api --paginate") printf '%s\\n' '[[{"tag_name":"v0.2.98","draft":false,"prerelease":false}]]' ;;
  "run list")
    sha=$(git rev-parse HEAD) || exit 96
    conclusion=success
    case "\${RELEASE_READY_FIXTURE_CI:-green}" in
      green) ;;
      red) conclusion=failure ;;
      missing) printf '[]\\n'; exit 0 ;;
      wrong-sha) sha=$(git rev-parse HEAD^) || exit 96 ;;
      unavailable) exit 97 ;;
      *) exit 98 ;;
    esac
    printf '[{"databaseId":42,"headSha":"%s","status":"completed","conclusion":"%s","event":"push"}]\\n' "$sha" "$conclusion"
    ;;
  *) exit 97 ;;
esac
`);
	chmodSync(join(bin, "gh"), 0o755);
	env.PATH = `${bin}:${process.env.PATH}`;
	const closure = runFixture(["python3", "-B", join(ROOT, "scripts/suite-metrics.py"), "judging-files"], { cwd: ROOT, env, floor_s: 30 });
	expect(closure.rc, text(closure.stderr)).toBe(0);
	const paths = [...text(closure.stdout).trim().split("\n"), "scripts/release-train.sh"];
	for (const path of paths) {
		if (!path || !existsSync(join(ROOT, path))) continue;
		mkdirSync(dirname(join(repo, path)), { recursive: true });
		copyFileSync(join(ROOT, path), join(repo, path));
	}
	file("package.json", JSON.stringify({ version: "0.2.99", omp: { version: "0.2.99" }, source_revision: "$Format:%H$" }));
	file(".gitattributes", "package.json export-subst\n");
	file(".bun-version", ok(["bun", "--version"]) + "\n");
	file("README.md", "<!-- kit-release:start -->\nCurrent release: v0.2.99\n<!-- kit-release:end -->\n");
	file("scripts/release-signing.json", '{"schema_version":1,"darwin_signing":"developer-id"}\n');
	file(".github/workflows/release.yml", "jobs:\n  attest-local:\n    runs-on: ubuntu-latest\n");
	// Use two short, local-required slots from the real release manifest. This
	// synthetic history still earns its own real verdict without nested worker admission.
	file("tests/cli/br-create-guard-lockfd.test.sh", "#!/bin/sh\n[ -f package.json ] && printf 'fixture package present\\n'\n");
	file("tests/cli/operator-snapshot.test.ts", 'import { expect, test } from "bun:test"; test("candidate version", () => expect(JSON.parse(require("fs").readFileSync("package.json", "utf8")).version).toBe("0.2.99"));\n');
	copyFileSync(join(ROOT, "scripts/gate-ci-only.tsv"), join(repo, "scripts/gate-ci-only.tsv"));
	git("add", "--", "."); git("commit", "-qm", "fixture [test]");
	git("tag", "v0.2.98");
	// A bead that changes only tests is not a product bead.
	file("tests/cli/ready-note.txt", "test-only change\n");
	git("add", "--", "tests/cli/ready-note.txt");
	git("commit", "-qm", "test-only fixture change", "-m", "Bead: ompkit-ready0");
	belowFloor = git("rev-parse", "HEAD");
	for (let index = 1; index <= 10; index++) {
		const path = `src/product-${index}.ts`;
		const fragment = `changelog.d/ompkit-ready${index}.md`;
		file(path, `export const behavior = ${index};\n`);
		file(fragment, `### Added\n- Fixture ${index}.\n`);
		git("add", "--", path, fragment);
		git("commit", "-qm", `deliver fixture ${index}`, "-m", `Bead: ompkit-ready${index}`);
	}
	const candidate = git("rev-parse", "HEAD");
	git("update-ref", "refs/remotes/origin/main", candidate);
	const verdict = run(["sh", join(repo, "scripts/full-suite-verdict.sh"), "--repo", repo, "--commit", candidate, "--judge-role", "main"],
		{ FULL_SUITE_REMOTE: "0" });
	expect(verdict.rc, text(verdict.stdout) + text(verdict.stderr)).toBe(0);
	expect(text(verdict.stdout)).toContain("FULL-SUITE: VERDICT PASS");
	source = candidate;
}
function readiness(extra: Record<string, string> = {}) {
	const result = run(["bun", join(ROOT, "src/release-ready.ts"), "--repo", repo, "--json"], extra);
	return { rc: result.rc, out: text(result.stdout), err: text(result.stderr) };
}

const baseTagRef = "refs/tags/v0.2.98";

function advertisedOrigin(name: string): string {
	const remote = join(work.path, name);
	git("init", "--bare", "-q", "--template=", remote);
	git("-C", remote, "fetch", "-q", "--no-tags", repo, "refs/heads/main:refs/heads/main");
	return remote;
}

function exactFloor(out: string, expectedSource: string): { ok: boolean; detail: string } {
	const report = JSON.parse(out);
	expect(report.commit).toBe(expectedSource);
	const floors = report.checks.filter((row: { name: string }) => row.name === "product-bead-floor");
	expect(floors).toHaveLength(1);
	return floors[0];
}

function legacyGitEnv(): Record<string, string> {
	const realGit = Bun.which("git");
	if (!realGit) throw new Error("Git required for the legacy option fixture");
	const bin = join(work.path, "legacy-git-options");
	mkdirSync(bin, { recursive: true });
	writeFileSync(join(bin, "git"), `#!/bin/sh
# Exercise only the portable protocol guard even when the test host uses modern Git.
if [ "$1" = --no-lazy-fetch ]; then
    printf 'unknown option: --no-lazy-fetch\\n' >&2
    exit 129
fi
export GIT_NO_LAZY_FETCH=0
exec "$RELEASE_READY_REAL_GIT" "$@"
`, { mode: 0o755 });
	return { PATH: `${bin}:${env.PATH}`, RELEASE_READY_REAL_GIT: realGit };
}

test("DOCTORFLOORTAG1 hosted annotated base works without a local tag and ignores a stale local tag", () => {
	setup();
	const base = git("rev-parse", baseTagRef);
	const remote = advertisedOrigin("hosted-release.git");
	git("-C", remote, "tag", "-am", "published base", "v0.2.98", base);
	git("remote", "set-url", "origin", remote);
	git("update-ref", "-d", baseTagRef, base);
	try {
		for (const shadow of [null, source]) {
			if (shadow !== null) git("update-ref", baseTagRef, shadow);
			const refs = git("show-ref");
			const index = readFileSync(join(repo, ".git", "index"));
			const result = readiness(shadow === null ? legacyGitEnv() : {});
			expect(result.rc, result.out + result.err).toBe(0);
			const floor = exactFloor(result.out, source);
			expect(floor.ok).toBe(true);
			expect(JSON.parse(floor.detail)).toMatchObject({ base_tag: "v0.2.98", base_sha: base, source_sha: source, count: 10, remaining: 0 });
			expect(git("show-ref")).toBe(refs);
			expect(readFileSync(join(repo, ".git", "index")).equals(index)).toBe(true);
		}
	} finally {
		git("update-ref", baseTagRef, base);
		git("remote", "set-url", "origin", repo);
	}
}, fixtureDeadlineS(90) * 1000);

test("DOCTORFLOORTAG1 refuses missing, malformed, ambiguous or non-ancestor hosted base despite a good local tag", () => {
	setup();
	const remote = advertisedOrigin("refusing-release.git");
	const base = git("rev-parse", baseTagRef);
	const realGit = Bun.which("git");
	expect(realGit).not.toBeNull();
	const bin = join(work.path, "tag-advertisement");
	mkdirSync(bin);
	const adapter = join(bin, "git");
	writeFileSync(adapter, `#!/bin/sh
if [ "$1" = ls-remote ] && [ "$2" = --tags ]; then
    printf '%s\\n' "$RELEASE_READY_TAG_ROWS"
else
    exec "$RELEASE_READY_REAL_GIT" "$@"
fi
`, { mode: 0o755 });
	git("remote", "set-url", "origin", remote);
	try {
		const refs = git("show-ref");
		const index = readFileSync(join(repo, ".git", "index"));
		const badTagRows = [
			`wrong\t${baseTagRef}`,
			`${base}\t${baseTagRef}\n${source}\t${baseTagRef}`,
			`${"0".repeat(40)}\t${baseTagRef}`,
		];
		for (const advertisement of [null, ...badTagRows]) {
			const result = readiness(advertisement === null ? {} : {
				PATH: `${bin}:${env.PATH}`, RELEASE_READY_REAL_GIT: realGit!, RELEASE_READY_TAG_ROWS: advertisement,
			});
			expect(result.rc, result.out + result.err).toBe(1);
			expect(exactFloor(result.out, source)).toMatchObject({ ok: false, detail: expect.stringContaining("RELEASE_BASE_UNVERIFIED") });
		}
		// Keep the unrelated commit readable locally: failure must be ancestry, not object lookup.
		const notAncestor = git("commit-tree", `${source}^{tree}`, "-m", "unrelated archived fixture");
		git("update-ref", "refs/heads/floor-fixture-detached", notAncestor);
		try {
			git("-C", remote, "fetch", "-q", "--no-tags", repo, "refs/heads/floor-fixture-detached:refs/tags/v0.2.98");
			const result = readiness();
			expect(result.rc, result.out + result.err).toBe(1);
			expect(exactFloor(result.out, source)).toMatchObject({ ok: false, detail: expect.stringContaining(`RELEASE_BASE_UNVERIFIED: v0.2.98 at ${notAncestor}`) });
		} finally {
			git("update-ref", "-d", "refs/heads/floor-fixture-detached", notAncestor);
		}
		// A real local promisor can supply this object on demand. A read-only
		// diagnostic must refuse without populating the consumer object store.
		const promised = git("-C", remote, "commit-tree", `${source}^{tree}`, "-m", "object only on fixture origin");
		git("-C", remote, "update-ref", baseTagRef, promised, notAncestor);
		git("-C", remote, "config", "uploadpack.allowAnySHA1InWant", "true");
		git("config", "remote.origin.promisor", "true");
		try {
			const legacy = legacyGitEnv();
			const checkObject = ["git", "cat-file", "-e", promised];
			const localOnly = { ...legacy, GIT_ALLOW_PROTOCOL: "" };
			expect(run(checkObject, localOnly).rc).not.toBe(0);
			for (const gitEnv of [{}, legacy]) {
				const result = readiness(gitEnv);
				expect(result.rc, result.out + result.err).toBe(1);
				const missing = `RELEASE_BASE_UNVERIFIED: v0.2.98 at ${promised}`;
				expect(exactFloor(result.out, source)).toMatchObject({ ok: false, detail: expect.stringContaining(missing) });
				expect(run(checkObject, localOnly).rc, "readiness fetched and wrote a promised object").not.toBe(0);
				const counter = run(["sh", join(ROOT, "scripts/release-notes.sh"), "product-beads", "--base-tag",
					"v0.2.98", "--base-commit", promised, "--head", source], { ...gitEnv, GIT_ALLOW_PROTOCOL: "file", GIT_NO_LAZY_FETCH: "0" });
				expect(counter.rc).not.toBe(0);
				expect(text(counter.stderr)).toContain(missing);
				expect(run(checkObject, localOnly).rc, "direct counter fetched and wrote a promised object").not.toBe(0);
			}
			const fetched = run(["git", "cat-file", "-t", promised], { GIT_NO_LAZY_FETCH: "0" });
			expect({ rc: fetched.rc, type: text(fetched.stdout).trim() }).toEqual({ rc: 0, type: "commit" });
		} finally {
			git("config", "--unset", "remote.origin.promisor");
		}
		expect(git("show-ref")).toBe(refs);
		expect(readFileSync(join(repo, ".git", "index")).equals(index)).toBe(true);
	} finally {
		git("remote", "set-url", "origin", repo);
	}
}, fixtureDeadlineS(120) * 1000);

test("ready exact origin/main fixture reports READY; runtime-id mismatch is NOT-READY", () => {
	setup();
	const index = join(repo, ".git", "index");
	const readme = join(repo, "README.md");
	const { atimeMs, mtimeMs } = statSync(readme);
	utimesSync(readme, atimeMs / 1000, mtimeMs / 1000 - 7);
	const before = readFileSync(index);
	const control = readiness({ GIT_OPTIONAL_LOCKS: "1" });
	expect(control.rc, control.out + control.err).toBe(0);
	const ready = JSON.parse(control.out);
	expect(ready.status).toBe("READY");
	expect(ready.commit).toBe(source);
	expect(readFileSync(index).equals(before), "readiness probe refreshed a shared index").toBe(true);
	expect(ready.checks).toContainEqual({ name: "hosted-ci", ok: true, detail: `CI_GREEN sha=${source} run=42 conclusion=success` });
	const floor = ready.checks.find((row: { name: string }) => row.name === "product-bead-floor");
	expect(JSON.parse(floor.detail)).toMatchObject({ count: 10, remaining: 0, source_sha: source });
	const doctor = run(["bun", join(ROOT, "src/cli.ts"), "doctor", "--scope", "release", "--project", repo, "--json"]);
	expect(doctor.rc, text(doctor.stdout) + text(doctor.stderr)).toBe(0);
	const diagnosed = JSON.parse(text(doctor.stdout)).data;
	expect(diagnosed.overall).toBe("OK");
	expect(diagnosed.findings.find((row: { component: string }) => row.component === "release").evidence.commit).toBe(source);
	const negative = readiness({ FULL_SUITE_RUNTIME_ID: "planted-runtime-change" });
	expect(negative.rc, negative.out + negative.err).toBe(1);
	expect(JSON.parse(negative.out).line).toContain("NOT-READY");
	expect(JSON.parse(negative.out).line).toContain("RUNTIME_MISMATCH");
	file("README.md", readFileSync(join(repo, "README.md"), "utf8") + "uncommitted peer edit\n");
	const dirty = JSON.parse(readiness().out);
	expect(dirty.status).toBe("NOT-READY");
	expect(dirty.line).toContain("metadata-clean: M README.md");
	file("README.md", git("show", "HEAD:README.md") + "\n");
}, fixtureDeadlineS(180) * 1000);

test("CIGATE1: release doctor names red, missing, wrong-SHA and unavailable hosted CI", () => {
	setup();
	for (const [mode, reason] of [
		["red", "run=42 status=completed conclusion=failure"],
		["missing", "reason=no-readable-push-or-scheduled-run"],
		["wrong-sha", "reason=no-readable-push-or-scheduled-run"],
		["unavailable", "reason=lookup-failed"],
	] as const) {
		const doctor = run(["bun", join(ROOT, "src/cli.ts"), "doctor", "--scope", "release", "--project", repo, "--json"],
			{ RELEASE_READY_FIXTURE_CI: mode });
		// A doctor command completing is not the release verdict.
		expect(doctor.rc, text(doctor.stdout) + text(doctor.stderr)).toBe(0);
		const diagnosed = JSON.parse(text(doctor.stdout)).data;
		const release = diagnosed.findings.find((row: { component: string }) => row.component === "release");
		expect(release, mode).toMatchObject({ status: "FAIL", evidence: { status: "NOT-READY", commit: source } });
		expect(release.evidence.checks.filter((row: { ok: boolean }) => !row.ok)).toEqual([
			{ name: "hosted-ci", ok: false, detail: `CI_NOT_GREEN sha=${source} ${reason}` },
		]);
	}
}, fixtureDeadlineS(180) * 1000);

test("release readiness names the exact product deficit on a source with no product bead", () => {
	setup();
	// The local origin advertises this exact older commit; neither revision changes release metadata.
	git("update-ref", "refs/heads/main", belowFloor, source);
	try {
		const result = readiness();
		expect(result.rc, result.out + result.err).toBe(1);
		expect(JSON.parse(result.out).commit).toBe(belowFloor);
		expect(JSON.parse(result.out).line).toContain("RELEASE_PRODUCT_FLOOR: 0/1 product beads");
	} finally {
		git("update-ref", "refs/heads/main", source, belowFloor);
	}
}, fixtureDeadlineS(60) * 1000);

test("an unqualified source without ship signing remains NOT-READY", () => {
	setup();
	file("scripts/release-signing.json", '{"schema_version":1,"darwin_signing":"none"}\n');
	git("add", "--", "scripts/release-signing.json");
	git("commit", "-qm", "plant unsigned source [test]");
	git("update-ref", "refs/remotes/origin/main", git("rev-parse", "HEAD"));
	const result = readiness();
	expect(result.rc, result.out + result.err).toBe(1);
	const report = JSON.parse(result.out);
	expect(report.line).toContain("NOT-READY");
	const failed = report.checks.filter((row: { ok: boolean }) => !row.ok).map((row: { name: string }) => row.name);
	expect(failed).toContain("ship-signing");
	expect(failed).toContain("main-verdict");
}, fixtureDeadlineS(180) * 1000);

test("an already tagged main version requires the next version rather than re-cutting the published version", () => {
	setup();
	git("tag", "v0.2.99");
	const result = readiness();
	expect(result.rc, result.out + result.err).toBe(1);
	const report = JSON.parse(result.out);
	expect(report.version).toBe("0.2.100");
	expect(report.line).toContain("version: version-match: package.json states 0.2.99");
}, fixtureDeadlineS(60) * 1000);
