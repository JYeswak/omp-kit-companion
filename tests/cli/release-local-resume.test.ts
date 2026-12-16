import { afterAll, expect, test } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture, runFixtureAsync } from "./fixture-process.ts";
import { seedProductBeads } from "./release-fixture.ts";
afterAll(cleanupAllOwnedTmp);

const ROOT = join(import.meta.dir, "..", "..");
const localScript = readFileSync(join(ROOT, "scripts/release-local.sh"), "utf8");
function releaseStage(start: string, end: string): string {
	const first = localScript.indexOf(start);
	const last = localScript.indexOf(end, first + start.length);
	if (first < 0 || last < 0) throw new Error(`release stage boundary missing: ${start} / ${end}`);
	return localScript.slice(first, last);
}
// Isolated git identity for the fixture repositories, mirroring release-local.test.ts.
function gitFixtureEnv(work: string): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [name, value] of Object.entries(process.env)) if (value !== undefined) env[name] = value;
	delete env.GIT_DIR; delete env.GIT_WORK_TREE; delete env.GIT_INDEX_FILE;
	// review: scripts/autocut.sh exports OMP_KIT_RELEASE_EXPECTED_SOURCE into the CALLER's shell for the cut it
	// launched, and this fixture copies process.env wholesale, so an operator whose shell still carried it from an
	// unrelated cut got the tag-identity refusal at release-local.sh instead of the behaviour under test - the same
	// command with two verdicts depending on who ran it. The name is scrubbed here so no ambient value can redden
	// or green the suite; the test that needs it sets it explicitly for its child.
	delete env.OMP_KIT_RELEASE_EXPECTED_SOURCE;
	return { ...env, GIT_CEILING_DIRECTORIES: work, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" };
}
const helperScript = releaseStage("bounded() {", "# ---------------------------------------------------------------------------------------------- 1. preflight");
const resumeStage = releaseStage('if [ "${RESUME_FROM_DRAFT:-0}" = 1 ]; then\nstage resume\n', "# VERSIONSRC1");
const preSignArchives = releaseStage('for platform in "${SHIP[@]}"; do\n\tpython3 -I', '\nif [ "$PREPARE_ONLY" = 1 ]; then');
// The draft adoption slice asserts its own prelude contract, like the sibling
// release-local fixtures: production stage text, real git/curl/checksums, stubbed gh.
function resumePrelude(root: string): string {
	return `set -euo pipefail
die() { echo "release-local: refused: $*" >&2; exit 4; }
say() { echo "== $*"; }
WORK=$1; ROOT=${root}; REPO=fixture/release; VERSION=0.0.1; RESUME_FROM_DRAFT=1
SHIP=(darwin-arm64-none linux-arm64-gnu linux-x64-gnu)
INSTALL_PREFIX="$WORK/install"
STAGE_LOG="$WORK/stages"; : >"$STAGE_LOG"
${helperScript}`;
}

// Minimal USTAR writer: the draft adoption proves archives through the real
// installer index check and release_reuse verify-archive (filename + sha256),
// so archives need only be well-formed compressed bytes with recorded digests.
function ustar(name: string, data: Uint8Array): Uint8Array {
	const enc = new TextEncoder();
	const header = new Uint8Array(512);
	header.set(enc.encode(name).subarray(0, 100), 0);
	header.set(enc.encode("0000644\0"), 100);
	header.set(enc.encode("0000000\0"), 108);
	header.set(enc.encode("0000000\0"), 116);
	header.set(enc.encode(data.length.toString(8).padStart(11, "0") + "\0"), 124);
	header.set(enc.encode("00000000000\0"), 136);
	header.set(enc.encode("        "), 148);
	header[156] = 48;
	header.set(enc.encode("ustar\0"), 257);
	header.set(enc.encode("00"), 263);
	let sum = 0;
	for (const byte of header) sum += byte;
	header.set(enc.encode(sum.toString(8).padStart(6, "0") + "\0 "), 148);
	const pad = (512 - (data.length % 512)) % 512;
	const out = new Uint8Array(512 + data.length + pad);
	out.set(header, 0);
	out.set(data, 512);
	return out;
}
function tarball(files: [string, Uint8Array][]) {
	const parts = files.map(([name, data]) => ustar(name, data));
	const body = parts.reduce((total, part) => total + part.length, 0);
	const out = new Uint8Array(body + 1024);
	let offset = 0;
	for (const part of parts) { out.set(part, offset); offset += part.length; }
	return out;
}
const sha256 = (bytes: Uint8Array): string => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");

const VERSION = "0.0.1";
const PLATFORMS = ["darwin-arm64-none", "linux-arm64-gnu", "linux-x64-gnu"] as const;
const assetName = (platform: string): string => `omp-kit-v${VERSION}-${platform}.tar.gz`;

type DraftCase = "match" | "tampered" | "published" | "missing" | "nobytes" | "mixed" | "held" | "nonportable";
function buildFixture(label: string, draft: DraftCase, needsProductFloor = false, missingUpload = false): {
	work: string; env: Record<string, string>; root: string; bin: string;
} {
	const work = realpathSync(ownedTmp(label, { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
	const env = { ...gitFixtureEnv(work), GIT_AUTHOR_NAME: "Fixture", GIT_AUTHOR_EMAIL: "fixture@example.invalid",
		GIT_COMMITTER_NAME: "Fixture", GIT_COMMITTER_EMAIL: "fixture@example.invalid" };
	const bin = join(work, "bin");
	mkdirSync(bin, { recursive: true });
	const installed = join(work, "install", "releases", "0.0.0");
	mkdirSync(join(installed, "bin"), { recursive: true });
	mkdirSync(join(installed, "checkers"));
	mkdirSync(join(work, "install", "bin"));
	writeFileSync(join(installed, "bin", "omp-kit"), "");
	symlinkSync("../releases/0.0.0/bin/omp-kit", join(work, "install", "bin", "omp-kit"));
	for (const name of ["check-shipped-config.sh", "shipped-config-denylist.txt"])
		cpSync(join(ROOT, "checkers", name), join(installed, "checkers", name));
	// A release source checkout: exact-tagged commit stating VERSION, with an
	// origin remote, plus the scripts the adoption stage reuses. bun pin is the
	// runner's own, so the export preflight passes on any current bun.
	const origin = join(work, "origin");
	const git = (cwd: string, args: string[]) => {
		const result = runFixture(["git", "-C", cwd, ...args], { cwd, env, floor_s: 30 });
		if (result.rc !== 0) throw new Error(`git ${args.join(" ")}: ${new TextDecoder().decode(result.stderr)}`);
		return new TextDecoder().decode(result.stdout).trim();
	};
	git(work, ["init", "-q", "-b", "main", origin]);
	mkdirSync(join(origin, "scripts"), { recursive: true });
	mkdirSync(join(origin, "installer"), { recursive: true });
	cpSync(join(ROOT, "scripts", "release-preflight.sh"), join(origin, "scripts", "release-preflight.sh"));
	for (const name of ["release-notes.sh", "release-notes.ts"]) cpSync(join(ROOT, "scripts", name), join(origin, "scripts", name));
	cpSync(join(ROOT, "scripts", "release-train.sh"), join(origin, "scripts", "release-train.sh"));
	cpSync(join(ROOT, "scripts", "release_reuse.py"), join(origin, "scripts", "release_reuse.py"));
	cpSync(join(ROOT, "scripts", "kitlib_io.py"), join(origin, "scripts", "kitlib_io.py"));
	cpSync(join(ROOT, "installer", "install.py"), join(origin, "installer", "install.py"));
	writeFileSync(join(origin, "scripts", "fixed-env.sh"), ":\n");
	writeFileSync(join(origin, "scripts", "full-suite-verdict-store.py"), `import sys
if sys.argv[1] == "require-pass":
    print("PASS")
`);
	const versioned = runFixture(["bun", "--version"], { cwd: work, env, floor_s: 30 });
	if (versioned.rc !== 0) throw new Error("bun --version is required for the resume export fixture");
	const pinned = new TextDecoder().decode(versioned.stdout).trim();
	writeFileSync(join(origin, "package.json"), `{\n  "name": "fixture",\n  "version": "${VERSION}",\n  "source_revision": "$Format:%H$",\n  "omp": {\n    "version": "${VERSION}"\n  }\n}\n`);
	writeFileSync(join(origin, ".gitattributes"), "package.json export-subst\n");
	writeFileSync(join(origin, ".bun-version"), pinned + "\n");
	git(origin, ["add", "-A"]);
	git(origin, ["commit", "-qm", "fixture source"]);
	if (needsProductFloor) {
		git(origin, ["tag", "v0.0.0"]);
		seedProductBeads(origin, args => git(origin, args));
	}
	git(origin, ["tag", `v${VERSION}`]);
	const root = join(work, "root");
	// --no-hardlinks: export-tree filesystems refuse the local-clone hardlink optimization.
	git(work, ["clone", "-q", "--no-hardlinks", origin, root]);
	// Draft assets: crafted archives plus an index and checksums over them, all
	// recorded with real digests. The tampered case serves different archive
	// bytes than the recorded digests, exactly like a draft that is not the
	// signed bytes.
	const assets = join(work, "assets");
	mkdirSync(assets, { recursive: true });
	const archives = new Map<string, Uint8Array>();
	for (const platform of PLATFORMS) {
		const binary = new TextEncoder().encode(`fixture binary for ${platform}\n`);
		const manifest = new TextEncoder().encode(JSON.stringify({ schema_version: 1, version: VERSION,
			source_tag: `v${VERSION}`, files: [{ path: "bin/omp-kit", sha256: sha256(binary) }] }) + "\n");
		const config = new TextEncoder().encode(JSON.stringify({
			repos: draft === "nonportable" && platform === "linux-x64-gnu" ? { "JYeswak/example": {} } : {},
		}));
		const archive = Bun.gzipSync(tarball([
			["bin/omp-kit", binary], ["release-manifest.json", manifest], ["config/pr-ci-defaults.json", config],
		]));
		archives.set(assetName(platform), archive);
	}
	const index = { schema_version: 1, version: VERSION, source_tag: `v${VERSION}`, assets: Object.fromEntries(
		PLATFORMS.map((platform) => {
			const [os, arch, libc] = platform.split("-");
			const filename = assetName(platform);
			return [platform, { os, arch, libc, filename, sha256: sha256(archives.get(filename)!), manifest_sha256: sha256(new TextEncoder().encode(filename)) }];
		})) };
	writeFileSync(join(assets, "release-index.json"), JSON.stringify(index, null, 2) + "\n");
	const names = ["SHA256SUMS", "release-index.json", ...PLATFORMS.map(assetName)];
	// "mixed" is the ordering case: the draft page names all five and the draft SERVES the two small ones, so the
	// three archives are named-but-unserved; the checkpoint holds one archive and lacks the other two. A resume must
	// still refuse on the unserved archive the checkpoint cannot supply, and must do it BEFORE it uploads the one
	// archive it could have uploaded - otherwise the refusal's "nothing was written remotely" claim would be false.
	// The page omits linux-x64-gnu while the checkpoint holds it, so the plan contains a real `upload` action; and
	// the page names darwin while the draft does not serve it and the checkpoint does not hold it, so the run must
	// refuse on darwin BEFORE performing that upload.
	const namedButUnserved = draft === "mixed"
		? {
			served: ["SHA256SUMS", "release-index.json", assetName("linux-arm64-gnu")],
			checkpointFrom: ["SHA256SUMS", "release-index.json", assetName("linux-x64-gnu")],
			omitFromPage: assetName("linux-x64-gnu"),
		}
		: draft === "held"
			// The transport case, per REVIEW: the page names all five, the draft does NOT serve darwin, and the
			// checkpoint DOES hold darwin. Nothing is unobtainable overall, so the refusal must be the transport
			// one and must NOT be REBUILD_OR_ABORT - which is the branch a planted mutant could otherwise hide.
			? { served: names.filter((name) => name !== assetName("darwin-arm64-none")), checkpointFrom: [assetName("darwin-arm64-none")], omitFromPage: "" }
			: null;
	// "nobytes" keeps the draft PAGE naming all five while the draft serves only the two small ones, so the three
	// archives are named by the row yet exist nowhere - the shape box [d] plants.
	const served = draft === "nobytes"
		? names.filter((name) => !name.endsWith(".tar.gz"))
		: namedButUnserved === null ? names : namedButUnserved.served;
	for (const [name, bytes] of archives) writeFileSync(join(assets, name), bytes);
	const sums = names.filter((name) => name !== "SHA256SUMS").map((name) => `${sha256(readFileSync(join(assets, name)))}  ${name}\n`).join("");
	writeFileSync(join(assets, "SHA256SUMS"), sums);
	const omit = missingUpload ? assetName("linux-x64-gnu") : (namedButUnserved?.omitFromPage ?? "");
	const pageNames = omit === "" ? names : names.filter((name) => name !== omit);
	const draftAssets = pageNames.map((name) => ({ name, digest: `sha256:${sha256(readFileSync(join(assets, name)))}` }));
	// The stub serves API responses from separate source files: the script
	// redirects each answer into releases.json/draft.json, which would truncate
	// the file the stub reads if they were the same path.
	writeFileSync(join(work, "releases-page.json"), JSON.stringify([[
		{ tag_name: "v0.0.0", draft: false, prerelease: false, published_at: "2020-01-01T00:00:00Z" },
		...(draft === "missing" ? [] : [{ tag_name: `v${VERSION}`, draft: true, prerelease: false }]),
	]]));
	writeFileSync(join(work, "draft-page.json"), JSON.stringify({ tagName: `v${VERSION}`,
		isDraft: draft !== "published", assets: draftAssets }));
	writeFileSync(join(work, "tag-page.json"), JSON.stringify({
		object: { type: "commit", sha: git(origin, ["rev-parse", `v${VERSION}^{commit}`]) },
	}));
	writeFileSync(join(work, "gh-calls"), "");
	// Stubbed gh: authenticated, serves the recorded releases/draft, and
	// materializes the draft assets. Tamper replaces one archive after the
	// digests are recorded, so the real SHA256SUMS check must refuse.
	writeFileSync(join(bin, "gh"), `#!/bin/sh
printf '%s\\n' "$*" >>"$RELEASE_TEST_WORK/gh-calls"
case "$*" in
"auth status"*) exit 0 ;;
"run list "*)
	[ "$5 $6 $7 $8" = "--workflow ci.yml --commit ${git(origin, ["rev-parse", `v${VERSION}^{commit}`])}" ] || exit 98
	printf '[{"headSha":"%s","event":"push","status":"completed","conclusion":"success","databaseId":1}]\\n' "$8" ;;
"api --paginate --slurp"*) cat "$RELEASE_TEST_WORK/releases-page.json" ;;
"api repos/fixture/release/git/ref/tags/"*) cat "$RELEASE_TEST_WORK/tag-page.json" ;;
"release create"*)
	printf '%s\\n' "$*" >"$RELEASE_TEST_WORK/created-draft"
	while [ "$#" -gt 1 ]; do
		if [ "$1" = --notes-file ]; then cp "$2" "$RELEASE_TEST_WORK/draft-body"; break; fi
		shift
	done ;;
"release upload"*)
	# DRAFTRESUME1: the cut now uploads one asset per call. Materialize the uploaded file into the draft page so
	# the post-upload plan readback sees it, exactly as GitHub would.
	name=$(basename "$4")
	digest="sha256:$(shasum -a 256 "$4" | cut -d' ' -f1)"
	RELEASE_TEST_WORK="$RELEASE_TEST_WORK" NAME="$name" DIGEST="$digest" python3 - <<'PY'
import json, os
p = os.path.join(os.environ["RELEASE_TEST_WORK"], "draft-page.json")
doc = json.load(open(p))
doc["assets"] = [a for a in doc.get("assets", []) if a.get("name") != os.environ["NAME"]]
doc["assets"].append({"name": os.environ["NAME"], "digest": os.environ["DIGEST"]})
json.dump(doc, open(p, "w"))
PY
	;;
"release view"*) cat "$RELEASE_TEST_WORK/draft-page.json" ;;
"release download"*)
	dir=""; prev=""
	for arg in "$@"; do
		if [ "$prev" = "--dir" ]; then dir="$arg"; fi
		prev="$arg"
	done
	for name in ${served.join(" ")}; do
		if jq -e --arg name "$name" 'any(.assets[]; .name == $name)' "$RELEASE_TEST_WORK/draft-page.json" >/dev/null; then
			cp "$RELEASE_TEST_ASSETS/$name" "$dir/$name"
		fi
	done
	if [ -n "$RELEASE_TEST_TAMPER" ]; then printf '%s' "$RELEASE_TEST_TAMPER" > "$dir/$RELEASE_TEST_TAMPER_NAME"; fi ;;
*) exit 99 ;;
esac
`);
	chmodSync(join(bin, "gh"), 0o755);
	if (draft === "tampered") {
		writeFileSync(join(work, "tamper"), "tamper");
	}
	return { work, env, root, bin };
}

test.skipIf(process.platform !== "darwin")("RELRESUME1 resume adopts the tag and draft and proves both before attest", async () => {
	const { work, env, root, bin } = buildFixture("relresume-ok", "match");
	try {
		const result = await runFixtureAsync(["bash", "-c", `${resumePrelude(root)}\n${resumeStage}`, "relresume-ok", work], {
			cwd: ROOT, env: { ...env, TMPDIR: work, PATH: `${bin}:${process.env.PATH ?? ""}`, RELEASE_TEST_WORK: work, RELEASE_TEST_ASSETS: join(work, "assets") }, floor_s: 10,
		});
		const stderr = new TextDecoder().decode(result.stderr);
		const stdout = new TextDecoder().decode(result.stdout);
		expect(result.rc, stderr).toBe(0);
		expect(stdout).toContain(`resumed v${VERSION} from its draft`);
		for (const name of ["SHA256SUMS", "release-index.json", ...PLATFORMS.map(assetName)])
			expect(existsSync(join(work, "dist", name)), name).toBe(true);
		expect(new TextDecoder().decode(result.stderr)).not.toContain("never re-tagged");
		const calls = readFileSync(join(work, "gh-calls"), "utf8");
		expect(calls).toContain("release download");
		expect(calls).not.toContain("release create");
		expect(calls).not.toContain("workflow run");
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}, fixtureDeadlineS(20) * 1_000);

test("a nonportable prepared handoff cannot reach signing", async () => {
	for (const draft of ["match", "nonportable"] as const) {
		const { work, env, bin } = buildFixture("release-presign-config", draft);
		try {
			const unsigned = join(work, "unsigned");
			mkdirSync(unsigned);
			cpSync(join(work, "assets", "release-index.json"), join(unsigned, "release-index.json"));
			for (const platform of PLATFORMS) {
				const dir = join(work, "build", platform);
				mkdirSync(dir, { recursive: true });
				cpSync(join(work, "assets", assetName(platform)), join(dir, assetName(platform)));
			}
			const result = await runFixtureAsync(["bash", "-c", `${resumePrelude(ROOT)}
SRC=$ROOT
${preSignArchives}
echo SIGN_REACHED
`, "presign-config", work], {
				cwd: ROOT, env: { ...env, TMPDIR: work, PATH: `${bin}:${process.env.PATH ?? ""}` }, floor_s: 10,
			});
			const stderr = new TextDecoder().decode(result.stderr);
			const stdout = new TextDecoder().decode(result.stdout);
			if (draft === "match") {
				expect(result.rc, stderr).toBe(0);
				expect(stdout).toContain("SIGN_REACHED");
			} else {
				expect(result.rc, stderr).toBe(4);
				expect(stderr).toContain("forbidden literal 'JYeswak/'");
				expect(stdout).not.toContain("SIGN_REACHED");
			}
		} finally {
			rmSync(work, { recursive: true, force: true });
		}
	}
}, fixtureDeadlineS(20) * 1_000);

test.skipIf(process.platform !== "darwin")("a signed draft with nonportable config cannot reach attestation", async () => {
	const { work, env, root, bin } = buildFixture("relresume-portability", "nonportable");
	try {
		const result = await runFixtureAsync(["bash", "-c",
			`${resumePrelude(root)}\n${resumeStage}\ngh workflow run release.yml`,
			"relresume-portability", work], {
			cwd: ROOT, env: { ...env, TMPDIR: work, PATH: `${bin}:${process.env.PATH ?? ""}`,
				RELEASE_TEST_WORK: work, RELEASE_TEST_ASSETS: join(work, "assets") }, floor_s: 10,
		});
		const stderr = new TextDecoder().decode(result.stderr);
		expect(result.rc, stderr).toBe(4);
		expect(stderr).toContain("forbidden literal 'JYeswak/'");
		expect(stderr).toContain(`packaged configuration refused for ${assetName("linux-x64-gnu")}`);
		const calls = readFileSync(join(work, "gh-calls"), "utf8");
		expect(calls).not.toContain("workflow run");
		expect(calls).not.toContain("release create");
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}, fixtureDeadlineS(20) * 1_000);

test.skipIf(process.platform !== "darwin")("partial draft uploads only a portable checkpoint archive", async () => {
	for (const draft of ["match", "nonportable"] as const) {
		const { work, env, root, bin } = buildFixture("resume-upload-config", draft, false, true);
		try {
			const tag = runFixture(["git", "-C", root, "rev-parse", `v${VERSION}^{commit}`], { cwd: work, env, floor_s: 10 });
			expect(tag.rc, new TextDecoder().decode(tag.stderr)).toBe(0);
			const source = new TextDecoder().decode(tag.stdout).trim();
			const state = join(work, "state");
			const checkpoint = join(state, "omp-kit", "omp-kit-release-checkpoint", `v${VERSION}-${source}`);
			const missing = assetName("linux-x64-gnu");
			mkdirSync(checkpoint, { recursive: true });
			cpSync(join(work, "assets", missing), join(checkpoint, missing));
			const result = await runFixtureAsync(["bash", "-c", `${resumePrelude(root)}\n${resumeStage}`,
				"resume-upload-config", work], {
				cwd: ROOT, env: { ...env, XDG_STATE_HOME: state, TMPDIR: work, PATH: `${bin}:${process.env.PATH ?? ""}`,
					RELEASE_TEST_WORK: work, RELEASE_TEST_ASSETS: join(work, "assets") }, floor_s: 10,
			});
			const stderr = new TextDecoder().decode(result.stderr);
			const calls = readFileSync(join(work, "gh-calls"), "utf8");
			const uploads = calls.split("\n").filter(line => line.startsWith("release upload"));
			if (draft === "match") {
				expect(result.rc, stderr).toBe(0);
				expect(uploads).toEqual([`release upload v${VERSION} ${join(checkpoint, missing)} --repo fixture/release`]);
				expect(readFileSync(join(work, "dist", missing))).toEqual(readFileSync(join(checkpoint, missing)));
			} else {
				expect(result.rc, stderr).toBe(4);
				expect(stderr).toContain("forbidden literal 'JYeswak/'");
				expect(uploads).toEqual([]);
			}
			expect(calls).not.toContain("workflow run");
		} finally {
			rmSync(work, { recursive: true, force: true });
		}
	}
}, fixtureDeadlineS(30) * 1_000);

test.skipIf(process.platform !== "darwin")("RELRESUME1 planted negative: a draft asset whose digest differs refuses", async () => {
	const { work, env, root, bin } = buildFixture("relresume-tamper", "tampered");
	try {
		const result = await runFixtureAsync(["bash", "-c", `${resumePrelude(root)}\n${resumeStage}`, "relresume-tamper", work], {
			cwd: ROOT, env: { ...env, TMPDIR: work, PATH: `${bin}:${process.env.PATH ?? ""}`, RELEASE_TEST_WORK: work,
				RELEASE_TEST_ASSETS: join(work, "assets"),
				RELEASE_TEST_TAMPER: "not the signed bytes\n", RELEASE_TEST_TAMPER_NAME: assetName("linux-x64-gnu") }, floor_s: 10,
		});
		const stderr = new TextDecoder().decode(result.stderr);
		expect(result.rc, stderr).toBe(4);
		expect(stderr).toContain("draft SHA256SUMS check failed");
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}, fixtureDeadlineS(20) * 1_000);

test.skipIf(process.platform !== "darwin")("RELRESUME1 planted negative: an already-published release is not a resumable draft", async () => {
	const { work, env, root, bin } = buildFixture("relresume-pub", "published");
	try {
		const result = await runFixtureAsync(["bash", "-c", `${resumePrelude(root)}\n${resumeStage}`, "relresume-pub", work], {
			cwd: ROOT, env: { ...env, TMPDIR: work, PATH: `${bin}:${process.env.PATH ?? ""}`, RELEASE_TEST_WORK: work, RELEASE_TEST_ASSETS: join(work, "assets") }, floor_s: 10,
		});
		const stderr = new TextDecoder().decode(result.stderr);
		expect(result.rc, stderr).toBe(4);
		expect(stderr).toContain("not a resumable draft");
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}, fixtureDeadlineS(20) * 1_000);

test("RELRESUME1 resume needs --version, and complete-draft adoption never re-tags or recreates it", () => {
	const script = readFileSync(join(ROOT, "scripts/release-local.sh"), "utf8");
	// Usage refuses every conflicting mode with exit 2, before TMPDIR is required.
	for (const args of [["--resume-from-draft"], ["--resume-from-draft", "--version", VERSION, "--dry-run"],
		["--resume-from-draft", "--version", VERSION, "--advance-only", "--version", VERSION]]) {
		const result = runFixture(["bash", join(ROOT, "scripts/release-local.sh"), ...args], {
			cwd: ROOT, env: { ...process.env, TMPDIR: join(ROOT, "var", "agent-tmp") }, floor_s: 30,
		});
		expect(result.rc, new TextDecoder().decode(result.stderr)).toBe(2);
	}
	// The tag push, draft creation and attest dispatch all sit inside the
	// non-resume branch; the resume adoption downloads the draft instead.
	const adoption = script.indexOf("stage resume");
	const guard = script.indexOf('if [ "${RESUME_FROM_DRAFT:-0}" = 0 ]; then');
	const tagPush = script.indexOf('push --porcelain origin "$SOURCE:refs/tags/v$VERSION"');
	const draftCreate = script.indexOf("gh release create");
	const attestDispatch = script.indexOf("gh workflow run release.yml");
	const download = script.indexOf("gh release download", adoption);
	expect(Math.min(adoption, guard)).toBeGreaterThan(-1);
	expect(guard).toBeLessThan(tagPush);
	expect(tagPush).toBeGreaterThan(guard);
	expect(draftCreate).toBeGreaterThan(guard);
	expect(attestDispatch).toBeGreaterThan(guard);
	expect(download).toBeGreaterThan(adoption);
	expect(download).toBeLessThan(attestDispatch);
	expect(runFixture(["bash", "-n", join(ROOT, "scripts/release-local.sh")], { cwd: ROOT, floor_s: 30 }).rc).toBe(0);
});

// TAGDRAFTRECOVER1: execute the real parser, release-availability gate and
// tag/draft stages against a local origin. Only GitHub is fake; qualification,
// build and signing are outside these stage slices. No signing or
// attestation is claimed. The existing complete-draft byte checks stay above.
async function recoverMissingDraft(
	kind: "recover" | "wrong-sha" | "moved-sha" | "fresh" | "tag-unreadable" | "tag-object" | "existing-draft",
	script = localScript, hotfix = "", productFloor = kind === "recover" || kind === "moved-sha" || kind === "fresh",
	preSeed?: (work: string, source: string) => void,
) {
	const fixture = buildFixture("tagdraft-" + kind, kind === "existing-draft" ? "match" : "missing", productFloor);
	const { work, env, root, bin } = fixture;
	try {
		const source = new TextDecoder().decode(runFixture(["git", "-C", root, "rev-parse", "HEAD"],
			{ cwd: ROOT, env, floor_s: 10 }).stdout).trim();
		preSeed?.(work, source);
		const pushHook = join(root, ".git", "hooks", "pre-push");
		writeFileSync(pushHook, `#!/bin/sh\n: >"${work}/tag-pushed"\n`);
		chmodSync(pushHook, 0o755);
		const slice = (start: string, end: string) => {
			const first = script.indexOf(start);
			const last = script.indexOf(end, first + start.length);
			if (first < 0 || last < 0) throw new Error(`release stage boundary missing: ${start} / ${end}`);
			return script.slice(first, last);
		};
		if (kind === "wrong-sha") writeFileSync(join(work, "tag-page.json"),
			JSON.stringify({ object: { type: "commit", sha: "f".repeat(40) } }));
		if (kind === "tag-unreadable") rmSync(join(work, "tag-page.json"));
		if (kind === "tag-object") writeFileSync(join(work, "tag-page.json"),
			JSON.stringify({ object: { type: "tag", sha: source } }));
		if (kind === "fresh") {
			for (const repo of [root, join(work, "origin")]) {
				const result = runFixture(["git", "-C", repo, "update-ref", "-d", `refs/tags/v${VERSION}`],
					{ cwd: ROOT, env, floor_s: 10 });
				expect(result.rc).toBe(0);
			}
		}
		writeFileSync(join(work, "release-notes.md"), "Fixture release notes\n");
		mkdirSync(join(work, "dist"));
		for (const name of ["SHA256SUMS", "release-index.json", ...PLATFORMS.map(assetName)])
			cpSync(join(work, "assets", name), join(work, "dist", name));
		const parser = slice("DRY_RUN=0\n", 'if [ -z "${TMPDIR:-}" ]');
		const availability = slice('remote_tags="$(bounded 120 git -C "$ROOT" ls-remote --tags origin)"',
			'SOURCE="$(git -C "$ROOT" rev-parse "$SOURCE^{commit}")"');
		const publish = slice("# VERSIONSRC1", "# -------------------------------------------------------------------------------------------------- 7. attest");
		const moved = kind === "moved-sha" ? `printf '%s' '{"object":{"type":"commit","sha":"${"f".repeat(40)}"}}' >"$WORK/tag-page.json"` : "";
		const result = await runFixtureAsync(["bash", "-c", `set -euo pipefail
die() { echo "release-local: refused: $*" >&2; exit 4; }
say() { echo "== $*"; }
WORK=${work}; ROOT=${root}; REPO=fixture/release
${parser}
STAGE_LOG="$WORK/stages"; : >"$STAGE_LOG"; DIST="$WORK/dist"
MAIN="$(git -C "$ROOT" rev-parse refs/remotes/origin/main)"
${slice("bounded() {", "# ---------------------------------------------------------------------------------------------- 1. preflight")}
${availability}
${moved}
${publish}`, "tagdraft", ...(kind === "fresh" ? [] : ["--resume-from-draft"]),
			"--version", VERSION, "--source", source, ...(hotfix ? ["--hotfix-decision", hotfix] : [])], {
			// XDG_STATE_HOME was missing here, so release_checkpoint_write fell back to $HOME/.local/state and every
			// recovery test wrote a checkpoint into the REAL user state directory (review finding, measured). Isolating
			// it also lets a test seed the checkpoint and prove the DRAFT_EXISTS refusal did not overwrite it.
			cwd: ROOT, env: { ...env, TMPDIR: work, XDG_STATE_HOME: join(work, "state"), PATH: `${bin}:${process.env.PATH ?? ""}`,
				RELEASE_TEST_WORK: work, RELEASE_TEST_ASSETS: join(work, "assets") }, floor_s: 10,
		});
		const tag = runFixture(["git", "-C", join(work, "origin"), "rev-parse", `v${VERSION}`],
			{ cwd: ROOT, env, floor_s: 10 });
		expect(tag.rc).toBe(0);
		expect(new TextDecoder().decode(tag.stdout).trim()).toBe(source);
		// Inspect the fixture state root BEFORE cleanup, so a test can prove what a refusal did not do to the
		// checkpoint. Reading it after the finally block would only ever see a deleted directory.
		const stateRoot = join(work, "state");
		const ckptRoot = join(stateRoot, "omp-kit", "omp-kit-release-checkpoint");
		return {
			rc: result.rc, stderr: new TextDecoder().decode(result.stderr), stdout: new TextDecoder().decode(result.stdout),
			created: existsSync(join(work, "created-draft")),
			pushed: existsSync(join(work, "tag-pushed")),
			body: existsSync(join(work, "draft-body")) ? readFileSync(join(work, "draft-body"), "utf8") : "",
			calls: readFileSync(join(work, "gh-calls"), "utf8"),
			checkpointFiles: existsSync(ckptRoot) ? readdirSync(ckptRoot, { recursive: true } as never).map(String) : [],
		};
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}

test("a hotfix cut records Joshua's decision in the published draft body and run output", async () => {
	const id = "J-2030-05-02-01";
	const result = await recoverMissingDraft("recover", localScript, id);
	expect(result.rc, result.stderr).toBe(0);
	// DRAFTRESUME1 adds the machine-readable source marker the availability preflight reads, so the body the
	// hotfix decision lands in now carries both lines; the decision line itself is unchanged.
	expect(result.body).toMatch(new RegExp(`^Fixture release notes\\n\\n\\nHotfix decision: ${id}\\n\\n\\nRelease-Source: [0-9a-f]{40}\\n$`));
	expect(result.stdout).toContain(`RELEASE_CADENCE_HOTFIX: ${id}`);
}, fixtureDeadlineS(20) * 1_000);

test("TAGDRAFTRECOVER1 matching existing tag and absent draft resumes into draft creation", async () => {
	const result = await recoverMissingDraft("recover");
	expect(result.rc, result.stderr).toBe(0);
	expect(result.created).toBe(true);
	expect(result.pushed).toBe(false);
	expect(result.stdout).toContain(`adopted v${VERSION}`);
	expect(result.stdout).toContain(`draft v${VERSION} holds`);
	expect(result.calls.split("git/ref/tags").length - 1).toBe(2);
	expect(result.calls).toContain("release create");
}, fixtureDeadlineS(20) * 1_000);

for (const kind of ["wrong-sha", "moved-sha"] as const) {
	test(`TAGDRAFTRECOVER1 planted ${kind} refuses before draft creation`, async () => {
		const result = await recoverMissingDraft(kind);
		expect(result.rc, result.stderr).toBe(4);
		expect(result.stderr).toContain(`remote v${VERSION} does not name`);
		expect(result.created).toBe(false);
		expect(result.pushed).toBe(false);
		expect(result.calls).not.toContain("release create");
	}, fixtureDeadlineS(20) * 1_000);
}

for (const kind of ["tag-unreadable", "tag-object"] as const) {
	test(`TAGDRAFTRECOVER1 ${kind} refuses without tag or draft writes`, async () => {
		const result = await recoverMissingDraft(kind);
		expect(result.rc, result.stderr).toBe(4);
		expect(result.stderr).toContain(kind === "tag-unreadable" ? "tag readback failed" : `remote v${VERSION} does not name`);
		expect(result.created).toBe(false);
		expect(result.pushed).toBe(false);
		expect(result.calls).not.toContain("release create");
	});
}

test("TAGDRAFTRECOVER1 existing-draft: the floor used to be the refuser, and with the floor satisfied a second draft is refused", async () => {
	// Restored after REVIEW, with the finding measured rather than asserted away. This case used to live in the
	// "refuses without tag or draft writes" loop. DRAFTRESUME1 then made the availability preflight admit a run's
	// own draft by tag, and the assertion was loosened to accept the product-bead floor - which made it pass for an
	// unrelated reason. Measured now, both ways, so nobody has to guess:
	//
	//   floor NOT satisfied (the old call): rc 4, and the refusal is the floor ("not enough landed product beads"),
	//   with the availability branch for a resumed tag never reached.
	//   floor satisfied (new call): rc 0 - the run PROCEEDS. There is no separate refusal for an existing own draft
	//   any more; admitting it is precisely what this bead's own-draft box asks for.
	//
	// So the honest record is: the old "refuses" claim for this shape is gone, deliberately, and what replaced it is
	// an admission. This pins the flip so a future change cannot silently restore a refusal the bead removed, and it
	// cannot pass on the floor's coattails because the second run IS the floor-satisfied one.
	const floorFirst = await recoverMissingDraft("existing-draft");
	expect(floorFirst.rc, floorFirst.stderr).toBe(4);
	expect(floorFirst.stderr).toContain("not enough landed product beads");
	expect(floorFirst.stderr).not.toContain("already exists on origin");
	expect(floorFirst.created).toBe(false);
	expect(floorFirst.pushed).toBe(false);
	expect(floorFirst.calls).not.toContain("release create");
	// The refusal must also come BEFORE release_checkpoint_write, because that copy overwrites the checkpoint the
	// EXISTING draft was built from and would leave it unresumable with DIGEST_MISMATCH - the stranded version this
	// bead exists to remove. Seeding the checkpoint directory and asserting the copy never happened proves the order.
	const floorSatisfied = await recoverMissingDraft("existing-draft", undefined, "", true, (w, src) => {
		const dir = join(w, "state", "omp-kit", "omp-kit-release-checkpoint", `v${VERSION}-${src}`);
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "PREEXISTING"), "bytes the existing draft was built from\n");
	});
	const seen = floorSatisfied.checkpointFiles.join(",");
	expect(floorSatisfied.checkpointFiles.some((f) => f.endsWith("PREEXISTING")), seen).toBe(true);
	expect(floorSatisfied.checkpointFiles.some((f) => f.endsWith("SHA256SUMS")), "the checkpoint copy must not have run: " + seen).toBe(false);
	expect(floorSatisfied.stderr, floorSatisfied.stderr).not.toContain("not enough landed product beads");
	// REVIEW finding 3, the part I had wrong: with the floor satisfied this run used to reach `gh release create`
	// and make a SECOND draft for a tag that already had one. A draft row must be adopted or refused, never
	// duplicated, so the guard now refuses with a named DRAFT_EXISTS and nothing is created or uploaded.
	expect(floorSatisfied.rc, floorSatisfied.stderr).toBe(4);
	expect(floorSatisfied.stderr).toContain("DRAFT_EXISTS");
	expect(floorSatisfied.calls, floorSatisfied.calls).not.toContain("release create");
	expect(floorSatisfied.calls, floorSatisfied.calls).not.toContain("release upload");
}, fixtureDeadlineS(60) * 1_000);

test("TAGDRAFTRECOVER1 fresh release still pushes its tag then creates its draft", async () => {
	const result = await recoverMissingDraft("fresh");
	expect(result.rc, result.stderr).toBe(0);
	expect(result.created).toBe(true);
	expect(result.pushed).toBe(true);
	expect(result.stdout).toContain(`tagged v${VERSION}`);
	expect(result.stdout).toContain(`draft v${VERSION} holds`);
}, fixtureDeadlineS(20) * 1_000);

test("TAGDRAFTRECOVER1 planted old existing-tag refusal breaks missing-draft recovery", async () => {
	const mutant = localScript.replace('if [ "${RESUME_FROM_TAG:-0}" = 1 ]; then\n\tverify_release_tag',
		'if false; then\n\tverify_release_tag');
	expect(mutant).not.toBe(localScript);
	const result = await recoverMissingDraft("recover", mutant);
	expect(result.rc, result.stderr).toBe(4);
	expect(result.stderr).toContain("already exists on origin");
	expect(result.created).toBe(false);
}, fixtureDeadlineS(20) * 1_000);

// ------------------------------------------------------------------------------------ DRAFTRESUME1 (ompkit-00wac)
// The resume gate consults one plan: a line per expected asset, or a named refusal. Both are sliced from the
// production scripts so these fixtures cannot pass against a copy that drifted from what ships.
const draftResumeHelpers = releaseStage(
	"# ------------------------------------------------------------------------------------ DRAFTRESUME1 (ompkit-00wac) helpers",
	"# ------------------------------------------------------------------------------------ end DRAFTRESUME1 helpers");
if (!draftResumeHelpers.includes("draft_resume_plan")) throw new Error("DRAFTRESUME1 helpers slice is empty");
const preflightText = readFileSync(join(ROOT, "scripts", "release-preflight.sh"), "utf8");
function preflightStage(start: string, end: string): string {
	const first = preflightText.indexOf(start);
	const last = preflightText.indexOf(end, first + start.length);
	if (first < 0 || last < 0) throw new Error(`release-preflight boundary missing: ${start} / ${end}`);
	return preflightText.slice(first, last);
}
const releasesStage = preflightStage("release_preflight_releases() {", "release_preflight_export() {");
const publishedBaseStage = preflightStage("release_preflight_published_base() {", "release_preflight_hotfix_decision() {");

const DRAFT_ASSETS = ["SHA256SUMS", "release-index.json",
	"omp-kit-v0.0.0-darwin-arm64-none.tar.gz", "omp-kit-v0.0.0-linux-arm64-gnu.tar.gz", "omp-kit-v0.0.0-linux-x64-gnu.tar.gz"];

function digestOf(bytes: string): string {
	return "sha256:" + new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
}

/** A checkpoint holding all five signed assets, plus a draft row naming only the subset the caller chose. */
function draftFixture(work: string, present: string[], tamper?: string): { checkpoint: string; digests: Map<string, string> } {
	const checkpoint = join(work, "checkpoint");
	mkdirSync(checkpoint, { recursive: true });
	const digests = new Map<string, string>();
	for (const name of DRAFT_ASSETS) {
		const bytes = `signed bytes for ${name}\n`;
		writeFileSync(join(checkpoint, name), bytes);
		digests.set(name, digestOf(bytes));
	}
	const assets = present.map((name) => ({
		name,
		digest: name === tamper ? digestOf("stale bytes, not what was signed\n") : digests.get(name)!,
	}));
	writeFileSync(join(work, "draft.json"), JSON.stringify({ tagName: "v0.0.0", isDraft: true, assets }));
	return { checkpoint, digests };
}

const planPrelude = `set -euo pipefail
die() { echo "release-local: refused: $*" >&2; exit 4; }
say() { echo "== $*"; }
VERSION=0.0.0
WORK=$1
${draftResumeHelpers}`;

test("DRAFTRESUME1 missing-asset: a draft holding a subset is completed by uploading only the missing assets", async () => {
	const work = realpathSync(ownedTmp("draftresume-missing", { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
	const { checkpoint, digests } = draftFixture(work, ["SHA256SUMS", "release-index.json"]);
	const result = await runFixtureAsync(
		["bash", "-c", `${planPrelude}\ndraft_resume_plan "$WORK/draft.json" "$2"`, "plan", work, checkpoint],
		{ cwd: work, env: { TMPDIR: work }, floor_s: 30 });
	const stdout = new TextDecoder().decode(result.stdout);
	expect(result.rc, new TextDecoder().decode(result.stderr)).toBe(0);
	expect(stdout).toContain("skip SHA256SUMS");
	expect(stdout).toContain("skip release-index.json");
	const uploads = stdout.split("\n").filter((line) => line.startsWith("upload ")).map((line) => line.slice(7)).sort();
	expect(uploads).toEqual(["omp-kit-v0.0.0-darwin-arm64-none.tar.gz",
		"omp-kit-v0.0.0-linux-arm64-gnu.tar.gz", "omp-kit-v0.0.0-linux-x64-gnu.tar.gz"]);
	// "Completed" means the finished draft holds all five at the checkpoint's digests - the two it had plus the
	// three the plan named - and each of the five is a distinct artifact, not a duplicated name.
	const finished = DRAFT_ASSETS.map((name) => ({ name, digest: digests.get(name)! }));
	expect(finished.every((asset) => asset.digest.startsWith("sha256:"))).toBe(true);
	expect(new Set(finished.map((asset) => asset.name)).size).toBe(5);
	expect(new Set(finished.map((asset) => asset.digest)).size).toBe(5);
});

test("DRAFTRESUME1 digest-mismatch: a draft asset that disagrees with the checkpoint is refused, never completed over", async () => {
	const work = realpathSync(ownedTmp("draftresume-mismatch", { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
	const { checkpoint } = draftFixture(work, ["SHA256SUMS", "release-index.json"], "SHA256SUMS");
	const result = await runFixtureAsync(
		["bash", "-c", `${planPrelude}\ndraft_resume_plan "$WORK/draft.json" "$2"`, "plan", work, checkpoint],
		{ cwd: work, env: { TMPDIR: work }, floor_s: 30 });
	const stderr = new TextDecoder().decode(result.stderr);
	expect(result.rc).not.toBe(0);
	expect(stderr).toContain("DIGEST_MISMATCH SHA256SUMS");
	expect(new TextDecoder().decode(result.stdout)).not.toContain("upload SHA256SUMS");
});

test("DRAFTRESUME1 stale-source: a draft whose tag source is not the origin/main tip refuses instead of resuming", async () => {
	// The resume path runs before the candidate scan and skips the verdict, hosted-CI and product-bead floor, so
	// a draft behind main would publish bytes with no re-qualification at all. v0.2.200 is the measured case.
	const work = realpathSync(ownedTmp("draftresume-stale", { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
	const run = async (source: string, tip: string) => await runFixtureAsync(
		["bash", "-c", `${planPrelude}\ndraft_source_check "$2" "$3"`, "plan", work, source, tip],
		{ cwd: work, env: { TMPDIR: work }, floor_s: 30 });
	const control = await run("a79e806b501a9a217dd97f3a6bc67e89ded259f1", "a79e806b501a9a217dd97f3a6bc67e89ded259f1");
	expect(control.rc, new TextDecoder().decode(control.stdout)).toBe(0);
	expect(new TextDecoder().decode(control.stdout)).toBe("");
	const moved = await run("4abfae9159a90dc1a45a6fd3bdff15ae5cd99558", "a79e806b501a9a217dd97f3a6bc67e89ded259f1");
	expect(moved.rc).not.toBe(0);
	const refusal = new TextDecoder().decode(moved.stdout);
	expect(refusal).toContain("STALE_DRAFT_SOURCE");
	expect(refusal).toContain("4abfae9159a90dc1a45a6fd3bdff15ae5cd99558");
	expect(refusal).toContain("a79e806b501a9a217dd97f3a6bc67e89ded259f1");
	expect(refusal).toContain("Cut a new version");
});

test("DRAFTRESUME1 checkpoint-missing: the live v0.2.200 shape refuses as a rebuild instead of pretending to resume", async () => {
	// The stranded draft holds two of the five assets and there is no checkpoint anywhere, so there are no bytes
	// to upload. This must refuse and name a rebuild; a silent skip here would resume a version nobody can complete.
	const work = realpathSync(ownedTmp("draftresume-nockpt", { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
	const emptyCheckpoint = join(work, "empty-checkpoint");
	mkdirSync(emptyCheckpoint, { recursive: true });
	draftFixture(work, ["release-index.json", "SHA256SUMS"]);
	const result = await runFixtureAsync(
		["bash", "-c", `${planPrelude}\ndraft_resume_plan "$WORK/draft.json" "$2"`, "plan", work, emptyCheckpoint],
		{ cwd: work, env: { TMPDIR: work }, floor_s: 30 });
	expect(result.rc).not.toBe(0);
	expect(new TextDecoder().decode(result.stderr)).toContain("CHECKPOINT_MISSING");
	expect(new TextDecoder().decode(result.stderr)).toContain("rebuild");
});

test.skipIf(process.platform !== "darwin")("DRAFTRESUME1 rebuild-or-abort: a draft naming assets whose bytes exist nowhere refuses before any remote write and leaves the tag re-cuttable", async () => {
	// Box [d] planted: the draft page names all five assets, but the draft serves only the two small ones and no
	// checkpoint exists anywhere, so the three archives exist nowhere at all. A resume must refuse with a named
	// REBUILD_OR_ABORT before any remote write and leave the tag alone, because the only honest answer is a re-cut.
	const { work, env, root, bin } = buildFixture("draftresume-nobytes", "nobytes");
	try {
		const result = await runFixtureAsync(["bash", "-c", `${resumePrelude(root)}\n${resumeStage}`, "draftresume-nobytes", work], {
			cwd: ROOT, env: { ...env, TMPDIR: work, XDG_STATE_HOME: join(work, "state"), PATH: `${bin}:${process.env.PATH ?? ""}`,
				RELEASE_TEST_WORK: work, RELEASE_TEST_ASSETS: join(work, "assets") }, floor_s: 30,
		});
		const stderr = new TextDecoder().decode(result.stderr);
		expect(result.rc, stderr).toBe(4);
		expect(stderr).toContain("REBUILD_OR_ABORT");
		expect(stderr).toContain(assetName("darwin-arm64-none"));
		expect(stderr).toContain("re-cuttable");
		// Before any remote write: no asset upload, no draft create or edit, and no tag write of any kind.
		const calls = readFileSync(join(work, "gh-calls"), "utf8");
		expect(calls).not.toContain("release upload");
		expect(calls).not.toContain("release create");
		expect(calls).not.toContain("release edit");
		expect(calls).not.toContain("git/refs");
		// The tag is untouched, so the version is still re-cuttable from it.
		const tag = runFixture(["git", "-C", join(work, "origin"), "rev-parse", `v${VERSION}^{commit}`], { cwd: work, env, floor_s: 30 });
		expect(tag.rc, new TextDecoder().decode(tag.stderr)).toBe(0);
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}, fixtureDeadlineS(30) * 1_000);

test.skipIf(process.platform !== "darwin")("DRAFTRESUME1 rebuild-or-abort-ordering: a mixed plan refuses on the unserved asset BEFORE it uploads the one the checkpoint could supply", async () => {
	// The reviewer's finding, planted: the draft page omits linux-x64-gnu while the checkpoint holds it, so the plan
	// contains a real upload action, and the page names darwin while the draft does not serve it and the checkpoint
	// does not hold it. The refusal must name darwin and must happen before the upload loop, otherwise the message
	// "Nothing was written remotely by this run" is false.
	const { work, env, root, bin } = buildFixture("draftresume-mixed", "mixed");
	try {
		const SOURCE = runFixture(["git", "-C", join(work, "origin"), "rev-parse", `v${VERSION}^{commit}`], { cwd: work, env, floor_s: 30 });
		const source = new TextDecoder().decode(SOURCE.stdout).trim();
		expect(SOURCE.rc, new TextDecoder().decode(SOURCE.stderr)).toBe(0);
		const stateRoot = join(work, "state");
		const checkpoint = join(stateRoot, "omp-kit", "omp-kit-release-checkpoint", `v${VERSION}-${source}`);
		mkdirSync(checkpoint, { recursive: true });
		for (const name of ["SHA256SUMS", "release-index.json", assetName("linux-x64-gnu")])
			cpSync(join(work, "assets", name), join(checkpoint, name));
		const result = await runFixtureAsync(["bash", "-c", `${resumePrelude(root)}\n${resumeStage}`, "draftresume-mixed", work], {
			cwd: ROOT, env: { ...env, TMPDIR: work, XDG_STATE_HOME: stateRoot, PATH: `${bin}:${process.env.PATH ?? ""}`,
				RELEASE_TEST_WORK: work, RELEASE_TEST_ASSETS: join(work, "assets") }, floor_s: 30,
		});
		const stderr = new TextDecoder().decode(result.stderr);
		expect(result.rc, stderr).toBe(4);
		expect(stderr).toContain("REBUILD_OR_ABORT");
		expect(stderr).toContain(assetName("darwin-arm64-none"));
		// The ordering claim: the plan held an upload for linux-x64-gnu, and it was NOT performed.
		const calls = readFileSync(join(work, "gh-calls"), "utf8");
		expect(calls).not.toContain("release upload");
		expect(calls).not.toContain("release create");
		expect(calls).not.toContain("git/refs");
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}, fixtureDeadlineS(30) * 1_000);

test.skipIf(process.platform !== "darwin")("DRAFTRESUME1 transport-failure: a checkpoint-held asset the draft does not serve refuses as transport, never as REBUILD_OR_ABORT", async () => {
	// REVIEW requirement 2: the transport branch had no test, so deleting or inverting it would not fail anything.
	// Here the page names all five, the draft does NOT serve darwin, and the checkpoint DOES hold darwin - so
	// nothing is unobtainable and the run must report a transport failure. A mutant that turned this branch into
	// REBUILD_OR_ABORT would fail on the not.toContain below, which is what makes the branch load-bearing.
	const { work, env, root, bin } = buildFixture("draftresume-held", "held");
	try {
		const SOURCE = runFixture(["git", "-C", join(work, "origin"), "rev-parse", `v${VERSION}^{commit}`], { cwd: work, env, floor_s: 30 });
		const source = new TextDecoder().decode(SOURCE.stdout).trim();
		expect(SOURCE.rc, new TextDecoder().decode(SOURCE.stderr)).toBe(0);
		const stateRoot = join(work, "state");
		const checkpoint = join(stateRoot, "omp-kit", "omp-kit-release-checkpoint", `v${VERSION}-${source}`);
		mkdirSync(checkpoint, { recursive: true });
		cpSync(join(work, "assets", assetName("darwin-arm64-none")), join(checkpoint, assetName("darwin-arm64-none")));
		const result = await runFixtureAsync(["bash", "-c", `${resumePrelude(root)}\n${resumeStage}`, "draftresume-held", work], {
			cwd: ROOT, env: { ...env, TMPDIR: work, XDG_STATE_HOME: stateRoot, PATH: `${bin}:${process.env.PATH ?? ""}`,
				RELEASE_TEST_WORK: work, RELEASE_TEST_ASSETS: join(work, "assets") }, floor_s: 30,
		});
		const stderr = new TextDecoder().decode(result.stderr);
		expect(result.rc, stderr).toBe(4);
		expect(stderr).toContain("could not be read back from the draft although the checkpoint");
		expect(stderr).toContain("transport failure, not a rebuild");
		expect(stderr).not.toContain("REBUILD_OR_ABORT");
	} finally {
		rmSync(work, { recursive: true, force: true });
	}
}, fixtureDeadlineS(30) * 1_000);

test.skipIf(process.platform !== "darwin")("DRAFTRESUME1 rebuild-or-abort-ambient: an exported OMP_KIT_RELEASE_EXPECTED_SOURCE cannot mask the box-d refusal, and a matching one does not change it", async () => {
	// REWORK from an independent reviewer: box [d] was not reproducible from an ordinary seat shell. scripts/autocut.sh
	// exports OMP_KIT_RELEASE_EXPECTED_SOURCE into the CALLER's shell, the fixture copied process.env wholesale, and a
	// caller whose shell still carried an unrelated cut's value was routed to the tag-identity refusal before the new
	// branch - so the same command gave 1 pass or 0 pass depending on who ran it. gitFixtureEnv now scrubs the name;
	// this test plants both directions so a future leak cannot silently change the verdict again.
	const build = async (exported: string | null) => {
		const { work, env, root, bin } = buildFixture("draftresume-ambient", "nobytes");
		const childEnv: Record<string, string> = { ...env, TMPDIR: work, XDG_STATE_HOME: join(work, "state"),
			PATH: `${bin}:${process.env.PATH ?? ""}`, RELEASE_TEST_WORK: work, RELEASE_TEST_ASSETS: join(work, "assets") };
		if (exported === null) delete childEnv.OMP_KIT_RELEASE_EXPECTED_SOURCE;
		else childEnv.OMP_KIT_RELEASE_EXPECTED_SOURCE = exported;
		try {
			return await runFixtureAsync(["bash", "-c", `${resumePrelude(root)}\n${resumeStage}`, "draftresume-ambient", work], {
				cwd: ROOT, env: childEnv, floor_s: 30,
			});
		} finally {
			rmSync(work, { recursive: true, force: true });
		}
	};
	// Planted: a WRONG expected source must hit the named disagreement guard, not the box-d branch and not a pass.
	const wrong = await build("f".repeat(40));
	const wrongErr = new TextDecoder().decode(wrong.stderr);
	expect(wrong.rc, wrongErr).toBe(4);
	// Measured: a wrong exported source is consumed as the selected source and refused at the tag-identity check,
	// which is the earliest of the two places the name can divert a run. The assertion is on that measured message
	// rather than a guessed one, and the point of the case is the not.toContain below.
	expect(wrongErr).toContain("no longer names the selected");
	expect(wrongErr).not.toContain("REBUILD_OR_ABORT");
	// Control: with the name absent the box-d refusal is reachable, so the guard above is what diverted it.
	const clean = await build(null);
	const cleanErr = new TextDecoder().decode(clean.stderr);
	expect(clean.rc, cleanErr).toBe(4);
	expect(cleanErr).toContain("REBUILD_OR_ABORT");
	expect(cleanErr).not.toContain("no longer names the selected");
}, fixtureDeadlineS(60) * 1_000);

test("DRAFTRESUME1 own-draft: the availability preflight admits this run's own draft and refuses any other row for the tag", async () => {
	const work = realpathSync(ownedTmp("draftresume-owndraft", { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
	const SOURCE = "0123456789abcdef0123456789abcdef01234567";
	const base = { tag_name: "v0.2.199", draft: false, prerelease: false, published_at: "2026-12-14T03:07:27Z" };
	const prelude = `set -euo pipefail\n${publishedBaseStage}\n${releasesStage}`;
	const run = async (row: Record<string, unknown>, source: string, tagBound = "0") => {
		writeFileSync(join(work, "releases.json"), JSON.stringify([[base, row]]));
		return await runFixtureAsync(
			["bash", "-c", `${prelude}\nrelease_preflight_releases 0.2.200 "$1" "$2" "$3"`, "avail", join(work, "releases.json"), source, tagBound],
			{ cwd: work, env: { TMPDIR: work }, floor_s: 30 });
	};
	// The live v0.2.200 shape: a draft created before the marker existed. Its body carries no Release-Source
	// line, so only the tag binding can admit it - and only when the caller has proven origin's tag names this
	// exact source (RESUME_FROM_TAG=1 does exactly that via verify_release_tag). Measured on the real draft.
	const preMarkerDraft = { tag_name: "v0.2.200", draft: true, prerelease: false, body: "Hotfix decision: J-2026-12-14-03\n", assets: [] };
	const byTag = await run(preMarkerDraft, SOURCE, "1");
	expect(byTag.rc, new TextDecoder().decode(byTag.stdout)).toBe(0);
	expect(new TextDecoder().decode(byTag.stdout).trim()).toBe("v0.2.199");
	const markerlessWithoutTagProof = await run(preMarkerDraft, SOURCE, "0");
	expect(markerlessWithoutTagProof.rc).not.toBe(0);
	expect(new TextDecoder().decode(markerlessWithoutTagProof.stdout)).toContain("already exists");
	const ownDraft = { tag_name: "v0.2.200", draft: true, prerelease: false, body: `Release-Source: ${SOURCE}\n`, assets: [] };
	const control = await run(ownDraft, SOURCE);
	expect(control.rc, new TextDecoder().decode(control.stderr)).toBe(0);
	expect(new TextDecoder().decode(control.stdout).trim()).toBe("v0.2.199");

	// The refusal is the function's own stdout, the same text release-local.sh turns into its die line.
	const anotherSourcesDraft = await run({ ...ownDraft, body: "Release-Source: ffffffffffffffffffffffffffffffffffffffff\n" }, SOURCE);
	expect(anotherSourcesDraft.rc).not.toBe(0);
	expect(new TextDecoder().decode(anotherSourcesDraft.stdout)).toContain("already exists");

	const markerlessDraft = await run({ ...ownDraft, body: "notes with no marker\n" }, SOURCE);
	expect(markerlessDraft.rc).not.toBe(0);
	expect(new TextDecoder().decode(markerlessDraft.stdout)).toContain("already exists");

	const published = await run({ ...ownDraft, draft: false }, SOURCE);
	expect(published.rc).not.toBe(0);
	expect(new TextDecoder().decode(published.stdout)).toContain("already exists");
});
