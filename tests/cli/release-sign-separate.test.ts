// SIGNSEPARATE1 (ompkit-lsw06): the sign stage owns the keychain. A cut builds and records a PREPARED
// artifact before any signing secret is opened, refuses at the sign stage when the keychain cannot be
// unlocked, never dispatches publication of bytes no recorded signature and notarization readback covers,
// and resumes the sign stage from the recorded digest without rebuilding or resubmitting to Apple.
import { afterAll, expect, test } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";
import { releaseStage, stagePrelude } from "./release-local-fixture.ts";
afterAll(cleanupAllOwnedTmp);

const ROOT = join(import.meta.dir, "..", "..");
const SOURCE = "0123456789abcdef0123456789abcdef01234567";
const VERSION = "0.0.0";
const SHA1 = "A".repeat(40);
const platforms = ["darwin-arm64-none", "linux-arm64-gnu", "linux-x64-gnu"];
const darwin = `omp-kit-v${VERSION}-darwin-arm64-none.tar.gz`;

// The production prepare-to-sign stage run and the publication gate.
const prepareToSign = releaseStage("stage build\n", "# ----------------------------------------------------------------------------------------------- 4. checksum");
const attestStage = releaseStage("# SIGNSEPARATE1: dispatch publishes, so gate it", "# -------------------------------------------------------------------------------------------------- 8. verify");

const digest = (bytes: string | Uint8Array) => new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
const shaFile = (path: string) => digest(readFileSync(path));

const devidWrapper = (real: string) => `import hashlib, importlib.util, json, os, sys
def sha(path):
    hashed = hashlib.sha256()
    with open(path, "rb") as stream:
        for chunk in iter(lambda: stream.read(1 << 20), b""):
            hashed.update(chunk)
    return hashed.hexdigest()
command, args = sys.argv[1], sys.argv[2:]
def value(flag):
    return args[args.index(flag) + 1]
if command != "signing-identity" and command != "prepare" and command != "repack" and command != "verify":
    spec = importlib.util.spec_from_file_location("real_devid", ${JSON.stringify(real)})
    real_module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(real_module)
    if command == "signature-restore":
        real_module.verify = lambda namespace: {"verified": "developer-id"}
    sys.exit(real_module.main(sys.argv[1:]))
if command == "signing-identity":
    if os.environ.get("FIXTURE_KEYCHAIN_FAIL"):
        print("devid-release: refused: could not unlock %s (OSStatus -25293)" % value("--keychain"), file=sys.stderr)
        sys.exit(4)
    identity = value("--identity") if "--identity" in args else ""
    print(json.dumps({"identity": identity or os.environ["FIXTURE_SHA1"]}))
    sys.exit(0)
if command == "prepare":
    out = value("--out")
    os.makedirs(os.path.join(out, "bin"), exist_ok=True)
    with open(os.path.join(out, "bin", "omp-kit"), "w") as stream:
        stream.write("signed binary\\n")
    print(json.dumps({"members": [{"path": "bin/omp-kit", "identifier": "ai.zeststream.omp-kit", "sha256": "0" * 64}]}))
    sys.exit(0)
if command == "repack":
    archive, index = value("--out-archive"), value("--out-index")
    with open(archive, "w") as stream:
        stream.write("signed archive for %s\\n" % value("--version"))
    with open(index, "w") as stream:
        stream.write("signed index for %s\\n" % value("--version"))
    with open(archive + ".index-path", "w") as stream:
        stream.write(index)
    print("{}")
    sys.exit(0)
if command == "verify":
    archive = value("--signed-archive")
    index = value("--index-out") if "--index-out" in args else ""
    if index:
        with open(archive + ".index-path") as stream:
            recorded = stream.read()
        with open(recorded, "rb") as stream:
            body = stream.read()
        with open(index, "wb") as stream:
            stream.write(body)
    print(json.dumps({"archive_sha256": sha(archive), "index_sha256": sha(recorded) if index else ""}))
    sys.exit(0)
sys.exit(0)
`;

const packageStub = `#!/bin/sh
set -eu
[ "$1" = --version ] && [ "$3" = --platform ] && [ "$5" = --out ] || exit 12
version=$2; platform=$4; out=$6
printf '%s\\n' "$platform" >>"$FIXTURE_PACKAGE_CALLS"
filename="omp-kit-v$version-$platform.tar.gz"
printf 'unsigned %s %s\\n' "$version" "$platform" >"$out/$filename"
sha=$(shasum -a 256 "$out/$filename"); sha=\${sha%% *}
printf '{"filename":"%s","sha256":"%s"}\\n' "$filename" "$sha"
`;

const securityStub = `#!/bin/sh
case "$1" in
find-identity) printf '1) %s "Fixture Authority"\\n' "$FIXTURE_SHA1" ;;
find-certificate) printf 'SHA-1 hash: %s\\n-----BEGIN CERTIFICATE-----\\nfixture\\n-----END CERTIFICATE-----\\n' "$FIXTURE_SHA1" ;;
*) exit 0 ;;
esac
`;

const notaryStub = `#!/bin/sh
if [ "\${1:-}" = notarytool ] && [ "\${2:-}" = submit ]; then
	printf 'submit\\n' >>"$FIXTURE_NOTARY_CALLS"
	printf '{"id":"11111111-2222-3333-4444-555555555555","status":"Accepted"}\\n'
	exit 0
fi
printf '{}\\n'
`;

function stub(dir: string, name: string, body: string, mode = 0o755) {
	writeFileSync(join(dir, name), body, { mode });
	chmodSync(join(dir, name), mode);
}

function stageFixture(work: string) {
	const src = join(work, "src"), bin = join(work, "bin"), root = join(work, "root");
	for (const dir of [join(src, "scripts"), join(src, "installer"), join(src, "packaging/macos"), join(root, "scripts"), bin, join(work, "dist")]) mkdirSync(dir, { recursive: true });
	stub(join(src, "scripts"), "package-release.sh", packageStub);
	stub(join(src, "scripts"), "devid_release.py", devidWrapper(join(ROOT, "scripts/devid_release.py")));
	stub(join(root, "scripts"), "devid_release.py", devidWrapper(join(ROOT, "scripts/devid_release.py")));
	cpSync(join(ROOT, "scripts/kitlib-proc.sh"), join(root, "scripts/kitlib-proc.sh"));
	stub(join(src, "scripts"), "release_reuse.py", "import sys\nsys.exit(0)\n");
	stub(join(src, "installer"), "install.py", "import sys\nsys.exit(0)\n");
	writeFileSync(join(src, "packaging/macos/omp-kit.entitlements.plist"), '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict/></plist>\n');
	for (const name of ["codesign", "ditto", "openssl", "plutil"]) stub(bin, name, "#!/bin/sh\nexit 0\n");
	stub(bin, "security", securityStub);
	stub(bin, "xcrun", notaryStub);
	return { src, bin, root };
}

const fixturePrelude = `${stagePrelude}
ROOT="$WORK/root"
SHIP=(${platforms.join(" ")})
SOURCE=${SOURCE}
VERSION=${VERSION}
DARWIN="omp-kit-v${VERSION}-darwin-arm64-none.tar.gz"
PREPARE_ONLY=0
USED_HANDOFF=0
HANDOFF_DIR=''
PACKAGE_PENDING=0
CHILD=''
UNLOCKED=0
KEYCHAIN="$WORK/keychain"
KEYCHAIN_PASSWORD="$WORK/missing.pw"
AUTHORITY="Fixture Authority"
NOTARY_PROFILE=fixture
OMP_KIT_DEVID_SHA1=${SHA1}
XDG_STATE_HOME="$WORK/state"
PUSH_STARTED=''
TAG_PUSH_SECONDS=''
NOTARY_ROUNDTRIP_SECONDS=''
NOTARY_ID=''
export XDG_STATE_HOME FIXTURE_PACKAGE_CALLS="$WORK/package-calls" FIXTURE_NOTARY_CALLS="$WORK/notary-calls" FIXTURE_SHA1=${SHA1}
check_packaged_config() { :; }
`;

test("SIGNSEPARATE1 prepares-locked: a locked keychain and no password file reach PREPARED, then refuse only at sign", async () => {
	const tmp = ownedTmp("signseparate-planted", { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") });
	const work = realpathSync(tmp.path);
	try {
		const { bin } = stageFixture(work);
		writeFileSync(join(work, "keychain"), "");
		const result = await runFixtureAsync(["bash", "-c", `${fixturePrelude}
SRC="$WORK/src"
${prepareToSign}
`, "signseparate-planted", work], {
			cwd: ROOT, env: { ...process.env, TMPDIR: work, PATH: `${bin}:${process.env.PATH ?? ""}`, FIXTURE_KEYCHAIN_FAIL: "1" },
			floor_s: fixtureDeadlineS(20),
		});
		const stdout = new TextDecoder().decode(result.stdout), stderr = new TextDecoder().decode(result.stderr);
		expect(result.rc, stdout + stderr).toBe(4);
		// The cut built every platform and recorded the prepared artifact before it touched the key.
		for (const platform of platforms) expect(stdout).toContain(`== built ${platform} `);
		const preparedLine = stdout.split("\n").find(line => line.startsWith("== PREPARED: "));
		expect(preparedLine, stdout).toBeDefined();
		expect(stdout.indexOf("== PREPARED: ")).toBeLessThan(stdout.indexOf("== stage sign"));
		// It refused at the sign stage only: the unlock failure is named, and nothing after sign ran.
		expect(stderr).toContain(`could not unlock ${join(work, "keychain")}`);
		expect(stderr).toContain("OSStatus -25293");
		expect(stdout).not.toContain("== stage checksum");
		expect(stdout).not.toContain("sign reused");
		// The prepared record persists the exact artifact and its digests where a resume finds them.
		const dir = join(work, "state/omp-kit/omp-kit-release-prepared", `v${VERSION}-${SOURCE}`);
		const prepared = JSON.parse(readFileSync(join(dir, "prepared.json"), "utf8"));
		expect(prepared).toMatchObject({ schema_version: 1, version: VERSION, source_sha: SOURCE });
		expect(prepared.index.sha256).toBe(shaFile(join(dir, "unsigned/release-index.json")));
		for (const platform of platforms) {
			const archive = join(dir, `unsigned/build/${platform}/omp-kit-v${VERSION}-${platform}.tar.gz`);
			expect(existsSync(archive), platform).toBe(true);
			expect(prepared.build[platform]).toEqual({ filename: `omp-kit-v${VERSION}-${platform}.tar.gz`, sha256: shaFile(archive) });
		}
		expect(existsSync(join(work, "state/omp-kit/omp-kit-release-signature"))).toBe(false);
	} finally {
		tmp.cleanup();
	}
}, fixtureDeadlineS(40) * 1_000);

test("SIGNSEPARATE1 refuses-unsigned: publication is never dispatched without a recorded signature and notarization readback for the exact digest", async () => {
	const tmp = ownedTmp("signseparate-control", { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") });
	const work = realpathSync(tmp.path);
	try {
		const bin = join(work, "bin"), state = join(work, "state"), dist = join(work, "dist");
		for (const dir of [bin, state, dist]) mkdirSync(dir, { recursive: true });
		const ghLog = join(work, "gh-calls");
		stub(bin, "gh", `#!/bin/sh
printf '%s\\n' "$*" >>"$FIXTURE_GH_LOG"
case "$1 $2" in
 "workflow run") : ;;
 "run list") printf '777\\n' ;;
 "run view")
   case "$*" in
     *--job*) printf 'CONSUMER_VERIFY=fixture\\nPUBLISHED fixture\\n' ;;
     *) printf '{"headBranch":"v%s","headSha":"%s","status":"completed","conclusion":"success","jobs":[{"name":"attest-local","status":"completed","conclusion":"success","databaseId":456}]}\\n' "$FIXTURE_VERSION" "$FIXTURE_SOURCE" ;;
   esac ;;
 *) echo "unexpected gh $*" >&2; exit 97 ;;
esac
`);
		const distBytes: Record<string, string> = {
			[darwin]: "signed darwin archive\n",
			"release-index.json": "signed release index\n",
		};
		for (const [name, bytes] of Object.entries(distBytes)) writeFileSync(join(dist, name), bytes);
		const recordDir = join(state, "omp-kit/omp-kit-release-signature", `v${VERSION}-${SOURCE}`);
		const record = (overrides: Record<string, unknown> = {}) => {
			mkdirSync(recordDir, { recursive: true });
			writeFileSync(join(recordDir, "signed.json"), JSON.stringify({
				schema_version: 1, version: VERSION, source_sha: SOURCE,
				notarization: { submission: "11111111-2222-3333-4444-555555555555", status: "Accepted" },
				signed: { [darwin]: digest(distBytes[darwin]!), "release-index.json": digest(distBytes["release-index.json"]!) },
				verified: { archive_sha256: digest(distBytes[darwin]!), index_sha256: digest(distBytes["release-index.json"]!) },
				...overrides,
			}));
		};
		const publish = async (label: string) => {
			rmSync(ghLog, { force: true });
			const result = await runFixtureAsync(["bash", "-c", `${fixturePrelude}
SRC=${JSON.stringify(join(ROOT))}
DIST="$WORK/dist"
BASE_TAG=v0.0.0
${attestStage}
`, label, work], {
				cwd: ROOT, env: { ...process.env, TMPDIR: work, PATH: `${bin}:${process.env.PATH ?? ""}`,
					FIXTURE_GH_LOG: ghLog, FIXTURE_VERSION: VERSION, FIXTURE_SOURCE: SOURCE },
				floor_s: fixtureDeadlineS(20),
			});
			const calls = existsSync(ghLog) ? readFileSync(ghLog, "utf8") : "";
			return { rc: result.rc, stdout: new TextDecoder().decode(result.stdout), stderr: new TextDecoder().decode(result.stderr),
				calls, dispatched: calls.includes("workflow run release.yml") };
		};
		// No record: publication is never dispatched.
		const missing = await publish("signseparate-control-missing");
		expect(missing.rc, missing.stdout + missing.stderr).toBe(4);
		expect(missing.stderr).toContain("SIGNATURE_RECORD_MISSING");
		expect(missing.dispatched).toBe(false);
		// A record for other bytes is not this artifact's record.
		record({ signed: { [darwin]: "0".repeat(64), "release-index.json": digest(distBytes["release-index.json"]!) } });
		const swapped = await publish("signseparate-control-swapped");
		expect(swapped.rc, swapped.stdout + swapped.stderr).toBe(4);
		expect(swapped.stderr).toContain("SIGNATURE_RECORD_MISMATCH");
		expect(swapped.dispatched).toBe(false);
		// A notarization that did not end Accepted is never a readback that admits publication.
		record({ notarization: { submission: "11111111-2222-3333-4444-555555555555", status: "Invalid" } });
		const rejected = await publish("signseparate-control-rejected");
		expect(rejected.rc, rejected.stdout + rejected.stderr).toBe(4);
		expect(rejected.stderr).toContain("SIGNATURE_RECORD_NOT_NOTARIZED");
		expect(rejected.dispatched).toBe(false);
		// A record whose verified digests do not cover the published index is refused too.
		record({ verified: { archive_sha256: digest(distBytes[darwin]!), index_sha256: "f".repeat(64) } });
		const unverified = await publish("signseparate-control-unverified");
		expect(unverified.rc, unverified.stdout + unverified.stderr).toBe(4);
		expect(unverified.stderr).toContain("SIGNATURE_RECORD_UNVERIFIED");
		expect(unverified.dispatched).toBe(false);
		// The exact recorded digest dispatches publication.
		record();
		const admitted = await publish("signseparate-control-admitted");
		expect(admitted.rc, admitted.stdout + admitted.stderr).toBe(0);
		expect(admitted.dispatched).toBe(true);
		expect(admitted.stdout).toContain("attest-local run https://github.com/fixture/release/actions/runs/777");
	} finally {
		tmp.cleanup();
	}
}, fixtureDeadlineS(40) * 1_000);

test("SIGNSEPARATE1 resumable: a second sign run on the same prepared digest neither rebuilds nor resubmits", async () => {
	const tmp = ownedTmp("signseparate-resume", { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") });
	const work = realpathSync(tmp.path);
	try {
		const state = join(work, "state");
		const run = async (label: string) => {
			const runWork = join(work, label);
			mkdirSync(runWork);
			const { bin } = stageFixture(runWork);
			writeFileSync(join(runWork, "keychain"), "");
			writeFileSync(join(runWork, "missing.pw"), "pw\n", { mode: 0o600 });
			const env: Record<string, string | undefined> = { ...process.env, TMPDIR: runWork, PATH: `${bin}:${process.env.PATH ?? ""}` };
			delete env.FIXTURE_KEYCHAIN_FAIL;
			const result = await runFixtureAsync(["bash", "-c", `${fixturePrelude.replace('"$WORK/state"', JSON.stringify(state))}
SRC="$WORK/src"
${prepareToSign}
`, label, runWork], { cwd: ROOT, env, floor_s: fixtureDeadlineS(30) });
			const calls = (name: string) => existsSync(join(runWork, name)) ? readFileSync(join(runWork, name), "utf8").trim().split("\n").filter(Boolean) : [];
			return { rc: result.rc, stdout: new TextDecoder().decode(result.stdout), stderr: new TextDecoder().decode(result.stderr),
				packages: calls("package-calls"), notary: calls("notary-calls"), runWork };
		};
		const first = await run("first");
		expect(first.rc, first.stdout + first.stderr).toBe(0);
		expect(first.stdout).toContain("== PREPARED: ");
		expect(first.stdout).toContain("recorded signature and notarization");
		expect([...first.packages].sort()).toEqual([...platforms].sort());
		expect(first.notary).toHaveLength(1);
		const second = await run("second");
		expect(second.rc, second.stdout + second.stderr).toBe(0);
		expect(second.stdout).toContain("PREPARED: reused");
		expect(second.stdout).toContain("sign reused: recorded signature and notarization");
		expect(second.packages).toEqual([]);
		expect(second.notary).toEqual([]);
		// The resumed stage publishes the same signed bytes the first run recorded.
		expect(shaFile(join(second.runWork, `out/${darwin}`))).toBe(shaFile(join(first.runWork, `out/${darwin}`)));
		const record = JSON.parse(readFileSync(join(state, "omp-kit/omp-kit-release-signature", `v${VERSION}-${SOURCE}/signed.json`), "utf8"));
		expect(record).toMatchObject({ version: VERSION, source_sha: SOURCE, notarization: { status: "Accepted" } });
		expect(record.signed[darwin]).toBe(shaFile(join(second.runWork, `out/${darwin}`)));
	} finally {
		tmp.cleanup();
	}
}, fixtureDeadlineS(60) * 1_000);
