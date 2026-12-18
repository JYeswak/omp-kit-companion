import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";

const root = resolve(import.meta.dir, "../..");
const version = "1.2.3";
const repo = "JYeswak/omp-kit-companion";
const ship = ["darwin-arm64-none", "linux-arm64-gnu", "linux-x64-gnu"];
const archives = ship.map(platform => `omp-kit-v${version}-${platform}.tar.gz`);
const siblings = archives.map(name => name + ".sigstore.json");
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const baseNames = ["SHA256SUMS", "release-index.json", ...archives];
const source = "a".repeat(40);

async function releaseFixture(wrongExisting: boolean, earlier?: "workflow" | "ref", retry?: "exact" | "wrong-ref", wrongSpdx = false) {
	const scratch = ownedTmp("outsider-bundle-release");
	try {
		const work = scratch.path;
		const home = join(work, "home");
		const dist = join(work, "dist"), sboms = join(work, "sbom"), retainedSboms = join(work, "retained");
		for (const dir of [home, dist, sboms, retainedSboms]) mkdirSync(dir);
		symlinkSync(join(root, "scripts"), join(work, "scripts"));
		if (retry) symlinkSync(join(root, "installer"), join(work, "installer"));
		const digestByName: Record<string, string> = {};
		const bundles: Record<string, string> = {};
		for (const name of baseNames) {
			const bytes = Buffer.from(`fixture component ${name}\n`);
			writeFileSync(join(dist, name), bytes);
			digestByName[name] = `sha256:${sha(bytes)}`;
			if (archives.includes(name))
				bundles[digestByName[name]] = JSON.stringify({ source, sourceRef: `refs/tags/v${version}`, subject: sha(bytes),
					verificationMaterial: { tlogEntries: [{ logIndex: "100" }] }, workflow: `${repo}/.github/workflows/release.yml` }) + "\n";
		}
		const desired = { ...digestByName };
		for (let i = 0; i < archives.length; i++) desired[siblings[i]!] = `sha256:${sha(Buffer.from(bundles[digestByName[archives[i]!]!]!))}`;
		const sbomNames = ship.map(platform => `sbom-${platform}.spdx.json`);
		const sbomBytes = (name: string, created: string) => Buffer.from(JSON.stringify({
			spdxVersion: "SPDX-2.3", SPDXID: "SPDXRef-DOCUMENT", name, creationInfo: { created },
		}));
		for (const name of sbomNames) {
			const raw = sbomBytes(name, "2000-01-01T00:00:00Z");
			writeFileSync(join(sboms, name), raw);
			desired[name] = `sha256:${sha(raw)}`;
		}
		if (wrongSpdx) {
			const name = sbomNames[0]!, raw = sbomBytes("different-inventory", "2000-01-01T00:00:00Z");
			writeFileSync(join(retainedSboms, name), raw);
			digestByName[name] = `sha256:${sha(raw)}`;
		}
		// Exact existing bytes are a resumable draft; differing bytes cannot be silently replaced.
		if (wrongExisting) digestByName[siblings[0]!] = `sha256:${"9".repeat(64)}`;
		const state = join(work, "draft.json");
		const log = join(work, "uploads.json");
		writeFileSync(state, JSON.stringify(digestByName));
		const python = Bun.which("python3");
		if (!python) throw new Error("release producer fixture requires python3");
		writeFileSync(join(work, "gh"), `#!${python}
import hashlib, json, sys
from pathlib import Path
args = sys.argv[1:]
state = Path(${JSON.stringify(state)})
if args[:2] == ["release", "view"]:
    assert args[2:5] == ["v${version}", "--repo", "${repo}"]
    is_public = state.with_name("published").exists()
    print(json.dumps({"tagName":"v${version}", "isDraft":not is_public, "databaseId":32, "isImmutable":is_public,
        "assets":[{"name":n,"digest":d} for n,d in json.loads(state.read_text()).items()]}))
elif args[:2] == ["release", "download"]:
    assert args[2:6] == ["v${version}", "--repo", "${repo}", "--pattern"]
    assert args[7] == "--output"
    raw = (Path(${JSON.stringify(retainedSboms)}) / args[6]).read_bytes()
    if args[8] == "-":
        sys.stdout.buffer.write(raw)
    else:
        assert args[8] == "retained.spdx.json" and state.with_name("published").exists()
        Path(args[8]).write_bytes(raw)
elif args[:2] == ["release", "upload"]:
    assert args[2:5] == ["v${version}", "--repo", "${repo}"] and "--clobber" not in args
    assets = json.loads(state.read_text())
    uploads = {}
    for name in args[5:]:
        assert not state.with_name("publish-intent").exists()
        path = Path(name)
        assert path.name not in assets
        raw = path.read_bytes()
        uploads[path.name] = "sha256:" + hashlib.sha256(raw).hexdigest()
        if path.name.endswith(".spdx.json"):
            (Path(${JSON.stringify(retainedSboms)}) / path.name).write_bytes(raw)
    Path(${JSON.stringify(log)}).write_text(json.dumps(uploads))
    state.write_text(json.dumps({**assets, **uploads}))
elif args[:2] == ["release", "edit"]:
    assert args[2:] == ["v${version}", "--repo", "${repo}", "--draft=false", "--latest=false"]
    state.with_name("publish-intent").write_text("PUBLISH_INTENT v${version}")
    print("PUBLISH_INTENT v${version}")
elif args[0] == "api":
    endpoint = next(arg for arg in args if arg.startswith("repos/${repo}/attestations/"))
    release = json.loads(${JSON.stringify(bundles)}[endpoint.split("/")[-1].split("?")[0]])
    other = {**release, "verificationMaterial":{"tlogEntries":[{"logIndex":"200"}]}}
    if ${JSON.stringify(earlier ?? "")}:
        other = {**release, "verificationMaterial":{"tlogEntries":[{"logIndex":"98"}]}}
        if ${JSON.stringify(earlier ?? "")} == "workflow":
            other["workflow"] = "${repo}/.github/workflows/ci.yml"
        else:
            other["sourceRef"] = "refs/heads/main"
    if "--slurp" in args:
        assert "--paginate" in args and "--jq" not in args
        assert endpoint.endswith("?predicate_type=provenance&per_page=100")
        print(json.dumps([{"attestations":[{"bundle":other}]}, {"attestations":[{"bundle":release}]}]))
    else:
        assert args[args.index("--jq") + 1] == ".attestations[].bundle | tojson"
        for bundle in (other, release):
            print(json.dumps(bundle))
elif args[:2] == ["attestation", "verify"]:
    if Path(args[2]).name == "release-index.json":
        assert args[args.index("--source-ref") + 1] == "refs/tags/v${version}"
        signed = [{"subject": ${JSON.stringify(digestByName["release-index.json"]!.slice(7))}, "source": "${source}",
                   "workflow": "${repo}/.github/workflows/release.yml",
                   "sourceRef": ${JSON.stringify(retry === "wrong-ref" ? "refs/heads/main" : `refs/tags/v${version}`)}}]
    else:
        signed = [json.loads(row) for row in Path(args[args.index("--bundle") + 1]).read_text().splitlines()]
    expected = hashlib.sha256(Path(args[2]).read_bytes()).hexdigest()
    assert args[args.index("--repo") + 1] == "${repo}"
    signer = args[args.index("--signer-workflow") + 1]
    assert signer == "${repo}/.github/workflows/release.yml"
    assert args[args.index("--cert-oidc-issuer") + 1] == "https://token.actions.githubusercontent.com"
    assert args[args.index("--predicate-type") + 1] == "https://slsa.dev/provenance/v1"
    source = args[args.index("--source-digest") + 1]
    ref = args[args.index("--source-ref") + 1] if "--source-ref" in args else None
    verified = [b for b in signed if b["subject"] == expected and b["source"] == source
                and b["workflow"] == signer and (ref is None or b["sourceRef"] == ref)]
    if not verified:
        sys.exit("no attestation satisfies required workflow/source/ref policy")
    if "--format" in args:
        assert ref == "refs/tags/v${version}"
        assert args[args.index("--format") + 1] == "json" and args[args.index("--jq") + 1] == "map(.attestation.bundle)"
        print(json.dumps(verified))
else:
    raise AssertionError(args)
`, { mode: 0o700 });
		writeFileSync(join(work, "git"), `#!${python}
import sys
assert sys.argv[-2:] == ["refs/tags/v${version}", "refs/tags/v${version}^{}"]
print("${source}\\trefs/tags/v${version}")
`, { mode: 0o700 });
		const authority = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
			expect(new URL(request.url).pathname).toBe(`/repos/${repo}/commits/v${version}`);
			expect(request.headers.get("authorization")).toBeNull();
			return new Response(source);
		} });
		try {
			const env = { HOME: home, TMPDIR: work, PATH: `${work}:/usr/bin:/bin`,
				OMP_KIT_GITHUB_API: `http://127.0.0.1:${authority.port}` };
			if (retry) {
				const workflow = Bun.YAML.parse(readFileSync(join(root, ".github/workflows/release.yml"), "utf8")) as {
					jobs: Record<string, { steps: { id?: string; run?: string }[] }>;
				};
				const verifier = workflow.jobs["attest-local"]!.steps.find(step => step.id === "reuse-provenance")?.run;
				if (!verifier) throw new Error("a signing retry must verify retained provenance before attempting a new signature");
				const result = await runFixtureAsync(["/bin/bash", "-c", verifier], {
					cwd: work, env: { ...env, VERSION: version, GITHUB_REPOSITORY: repo, GITHUB_SHA: source }, floor_s: 20,
				});
				expect(result.rc, result.stderr.toString()).toBe(retry === "exact" ? 0 : 1);
				expect(existsSync(log)).toBe(false);
				expect(existsSync(join(work, "publish-intent"))).toBe(false);
				expect(existsSync(join(dist, ".verified-release-siblings.json"))).toBe(retry === "exact");
				if (retry === "exact") {
					for (const name of siblings) expect(`sha256:${sha(readFileSync(join(dist, name)))}`).toBe(desired[name]!);
				} else {
					expect(result.stderr.toString()).toContain("no attestation satisfies required workflow/source/ref policy");
				}
				return;
			}
			const args = [python, join(root, "scripts/release-public-verify.py"), "--public", dist,
				"--source", root, "--version", version, "--repo", repo, "--attach-draft-siblings", ...ship];
			const prepare = [...args.slice(0, -4), "--prepare-draft-siblings", ...ship];
			if (earlier) {
				const legacy = await runFixtureAsync([...args.slice(0, -4), ...ship], { cwd: work, env, floor_s: 20 });
				expect(legacy.rc, legacy.stderr.toString()).toBe(0);
				console.log(`legacy (${earlier}) rc=${legacy.rc}`);
			}
			const prepared = await runFixtureAsync(prepare, { cwd: work, env, floor_s: 20 });
			console.log(`verification rc=${prepared.rc}\n${prepared.stdout}${prepared.stderr}`);
			expect(prepared.rc, prepared.stderr.toString()).toBe(0);
			if (earlier) {
				for (const name of siblings) expect(`sha256:${sha(readFileSync(join(dist, name)))}`).toBe(desired[name]!);
				expect(existsSync(log)).toBe(false);
				return;
			}
			const workflow = Bun.YAML.parse(readFileSync(join(root, ".github/workflows/release.yml"), "utf8")) as {
				jobs: Record<string, { steps: { run?: string }[] }>;
			};
			const publish = workflow.jobs["attest-local"]!.steps.find(step => step.run?.includes("--draft=false"))!.run!;
			const gate = publish.match(/^set -euo pipefail$/m)?.[0];
			const attach = publish.match(/^python3 scripts\/release-public-verify\.py --public dist[^\n]*\n[^\n]*--attach-draft-siblings[^\n]*\n[^\n]+$/m);
			const intent = publish.match(/^gh release edit .*--draft=false.*$/m);
			if (!gate || !attach || !intent || attach.index! >= intent.index!) throw new Error("release.yml must gate publication on verified signature upload");
			const outcome = await runFixtureAsync(["/bin/bash", "-c", `${gate}\n${attach[0]}\n${intent[0]}`], {
				cwd: work, env: { ...env, VERSION: version, GITHUB_REPOSITORY: repo, latest_flag: "--latest=false" }, floor_s: 20,
			});
			const stdout = outcome.stdout.toString();
			const stderr = outcome.stderr.toString();
			console.log(`producer rc=${outcome.rc}\n${stdout}${stderr}`);
			expect(outcome.truncated).toBe(false);
			if (wrongExisting || wrongSpdx) {
				expect(outcome.rc).toBe(4);
				const conflict = wrongSpdx ? `existing draft SPDX differs (not replaced): ${sbomNames[0]}` :
					`existing draft signature differs (not replaced): ${siblings[0]}`;
				expect(stderr).toContain(`RELEASE_SIBLING_REFUSED: ${conflict}`);
				expect(stdout).not.toContain("RELEASE_SIBLINGS_VERIFIED");
				expect(stdout).not.toContain("PUBLISH_INTENT");
				expect(existsSync(join(work, "publish-intent"))).toBe(false);
				expect(existsSync(log)).toBe(false);
				expect(JSON.parse(readFileSync(state, "utf8"))).toEqual(digestByName);
			} else {
				expect(outcome.rc, stderr).toBe(0);
				expect(stdout).toContain(`RELEASE_SIBLINGS_VERIFIED ${siblings.join(" ")}`);
				expect(stdout).toContain(`PUBLISH_INTENT v${version}`);
				expect(readFileSync(join(work, "publish-intent"), "utf8")).toBe(`PUBLISH_INTENT v${version}`);
				expect(JSON.parse(readFileSync(log, "utf8"))).toEqual(Object.fromEntries([...siblings, ...sbomNames].map(name => [name, desired[name]])));
				expect(JSON.parse(readFileSync(state, "utf8"))).toEqual(desired);
				for (const name of [...baseNames, ...siblings]) expect(`sha256:${sha(readFileSync(join(dist, name)))}`).toBe(desired[name]!);
				const subjectReceipt = JSON.stringify(ship.map((platform, index) => ({
					platform, archive: archives[index], archive_digest: desired[archives[index]!], sbom_digest: desired[sbomNames[index]!],
				})));
				expect(stdout).toContain(`DRAFT_SPDX_RETAINED ${subjectReceipt}`);
				for (const name of sbomNames) writeFileSync(join(sboms, name), sbomBytes(name, "2000-01-01T00:00:01Z"));
				const resumed = await runFixtureAsync([...args.slice(0, -3), "--retain-spdx", sboms, ...ship], { cwd: work, env, floor_s: 20 });
				expect(resumed.rc, resumed.stderr.toString()).toBe(0); // the GH fixture refuses uploads over existing keys
				expect(resumed.stdout.toString()).toContain(`DRAFT_SPDX_RETAINED ${subjectReceipt}`);
				for (const name of sbomNames) expect(`sha256:${sha(readFileSync(join(retainedSboms, name)))}`).toBe(desired[name]!);
				writeFileSync(join(work, "published"), "");
				const verify = [...args.slice(0, -4), "--verify-siblings", ...ship];
				const first = join(dist, siblings[0]!);
				const retained = first + ".fixture";
				renameSync(first, retained);
				const missing = await runFixtureAsync(verify, { cwd: work, env, floor_s: 20 });
				expect(missing.rc).toBe(4);
				expect(missing.stderr.toString()).toContain("KIT_ATTESTATION_BUNDLE_MISSING");
				console.log(`public readback (missing sibling) rc=${missing.rc}\n${missing.stdout}${missing.stderr}`);
				writeFileSync(first, readFileSync(join(dist, siblings[1]!)));
				const wrong = await runFixtureAsync(verify, { cwd: work, env, floor_s: 20 });
				expect(wrong.rc).toBe(4);
				expect(wrong.stderr.toString()).toContain("KIT_ATTESTATION_UNVERIFIED");
				console.log(`public readback (wrong sibling) rc=${wrong.rc}\n${wrong.stdout}${wrong.stderr}`);
				renameSync(retained, first);
				const publicControl = await runFixtureAsync(verify, { cwd: work, env, floor_s: 20 });
				expect(publicControl.rc, publicControl.stderr.toString()).toBe(0);
				console.log(`public readback (verified set) rc=${publicControl.rc}\n${publicControl.stdout}${publicControl.stderr}`);
				const readRetained = workflow.jobs["attest-spdx"]?.steps[0]?.run;
				if (!readRetained) throw new Error("a separate hosted job must read the retained SPDX by exact release identity");
				const name = sbomNames[0]!;
				const jq = Bun.which("jq"), sha256sum = Bun.which("sha256sum");
				if (!jq || !sha256sum) throw new Error("hosted SPDX fixture requires jq and sha256sum");
				symlinkSync(jq, join(work, "jq"));
				symlinkSync(sha256sum, join(work, "sha256sum"));
				const spdxEnv = { ...env, VERSION: version, GITHUB_REF: `refs/tags/v${version}`, GITHUB_REPOSITORY: repo,
					ARCHIVE: archives[0]!, ARCHIVE_DIGEST: desired[archives[0]!]!, SBOM: name, SBOM_DIGEST: desired[name]!, RELEASE_ID: "32" };
				const wrongRelease = await runFixtureAsync(["/bin/bash", "-c", readRetained], {
					cwd: work, env: { ...spdxEnv, RELEASE_ID: "31" }, floor_s: 20,
				});
				expect(wrongRelease.rc).toBe(1);
				expect(existsSync(join(work, "retained.spdx.json"))).toBe(false);
				const exactRead = await runFixtureAsync(["/bin/bash", "-c", readRetained], { cwd: work, env: spdxEnv, floor_s: 20 });
				expect(exactRead.rc, exactRead.stderr.toString()).toBe(0);
				expect(`sha256:${sha(readFileSync(join(work, "retained.spdx.json")))}`).toBe(desired[name]!);
				writeFileSync(join(retainedSboms, name), "mismatched download");
				const corruptRead = await runFixtureAsync(["/bin/bash", "-c", readRetained], { cwd: work, env: spdxEnv, floor_s: 20 });
				expect(corruptRead.rc).toBe(1);
				expect(corruptRead.stdout.toString()).toContain("retained.spdx.json: FAILED");
			}
		} finally { authority.stop(true); }
	} finally { scratch.cleanup(); }
}

test("HB-P1 exact-spdx-asset attaches verified siblings and retains original SPDX bytes on retry", async () => {
	await releaseFixture(false);
}, fixtureDeadlineS(25) * 1000);

test("HB-N1 wrong existing bundle blocks publish without replacement", async () => {
	await releaseFixture(true);
}, fixtureDeadlineS(25) * 1000);

test("exact-spdx-asset refuses same-name different inventory before publication without replacement", async () => {
	await releaseFixture(false, undefined, undefined, true);
}, fixtureDeadlineS(25) * 1000);

test("HB-MIXED selects only verified exact-tag release-workflow bundles", async () => {
	await releaseFixture(false, "workflow");
	await releaseFixture(false, "ref");
}, fixtureDeadlineS(30) * 1000);

test("draft provenance retry reuses an exact signed index and all archive bundles without uploading", async () => {
	await releaseFixture(false, undefined, "exact");
}, fixtureDeadlineS(25) * 1000);

test("draft provenance retry refuses an otherwise valid index signed from the wrong ref", async () => {
	await releaseFixture(false, undefined, "wrong-ref");
}, fixtureDeadlineS(25) * 1000);

test("exact-spdx-asset: a valid signature does not bless different same-name hosted bytes", async () => {
	const scratch = ownedTmp("exact-spdx-attachment");
	try {
		const home = join(scratch.path, "home"), dist = join(scratch.path, "dist"), sboms = join(scratch.path, "sbom");
		for (const dir of [home, dist, sboms]) mkdirSync(dir);
		const attest = "https://spdx.dev/Document/v2.3";
		const assets: Record<string, string> = {};
		const statements: Record<string, object> = {};
		for (const [index, platform] of ship.entries()) {
			const archive = archives[index]!;
			writeFileSync(join(dist, archive), `archive:${platform}\n`);
			const archiveSha = sha(readFileSync(join(dist, archive)));
			const doc = { spdxVersion: "SPDX-2.3", SPDXID: "SPDXRef-DOCUMENT", name: platform };
			const name = `sbom-${platform}.spdx.json`;
			writeFileSync(join(sboms, name), `${JSON.stringify(doc, null, 2)}\n`);
			assets[archive] = `sha256:${archiveSha}`;
			assets[name] = `sha256:${sha(readFileSync(join(sboms, name)))}`;
			statements[archive] = { predicateType: attest, predicate: doc, subject: [{ name: archive, digest: { sha256: archiveSha } }] };
		}
		const state = join(scratch.path, "fixture.json");
		writeFileSync(state, JSON.stringify({ assets, statements }));
		writeFileSync(join(scratch.path, "gh"), `#!/usr/bin/env python3
import json,os,sys
from pathlib import Path
args = sys.argv[1:]
fixture = json.loads(Path(os.environ["FIXTURE_JSON"]).read_text())
case = os.environ["BAD_SPDX"]
assert args[args.index("--repo") + 1] == "${repo}"
if args[:2] == ["release", "view"]:
    assert args[2] == "v${version}"
    is_public = case in ("exact-public", "wrong-release-id", "mutable-public")
    assert ("databaseId" in args[args.index("--json") + 1]) == is_public
    if case == "hosted-digest":
        fixture["assets"]["sbom-darwin-arm64-none.spdx.json"] = "sha256:" + "f" * 64
    print(json.dumps({"tagName":"v${version}", "isDraft":not is_public,
        "databaseId":31 if case == "wrong-release-id" else 32, "isImmutable":case != "mutable-public",
        "assets":[{"name": name, "digest": digest} for name, digest in fixture["assets"].items()]}))
elif args[:2] == ["attestation", "verify"]:
    if case == "provider-unavailable":
        sys.exit(1)
    for flag, value in {
        "--source-digest":"${source}", "--source-ref":"refs/tags/v${version}",
        "--signer-workflow":"${repo}/.github/workflows/release.yml",
        "--hostname":"github.com",
        "--cert-oidc-issuer":"https://token.actions.githubusercontent.com",
        "--predicate-type":"${attest}", "--format":"json",
        "--jq":"map(.verificationResult.statement)",
    }.items():
        assert args[args.index(flag) + 1] == value, flag
    statement = fixture["statements"][Path(args[2]).name]
    if case == "predicate-content":
        statement["predicate"]["name"] = "different-document"
    if case == "subject-digest":
        statement["subject"][0]["digest"]["sha256"] = "f" * 64
    if case == "subject-name":
        statement["subject"][0]["name"] = "unrelated-archive.tar.gz"
    print(json.dumps([statement]))
else:
    raise AssertionError("verification must not upload or publish")
`, { mode: 0o700 });
		const args = [Bun.which("python3")!, join(root, "scripts/release-public-verify.py"), "--public", dist,
			"--source", root, "--version", version, "--repo", repo, "--source-digest", source];
		for (const [caseName, publicRelease, rc, text] of [
			["exact", false, 0, "DRAFT_SPDX_VERIFIED"], ["exact-public", true, 0, "PUBLIC_SPDX_VERIFIED"],
			["hosted-digest", false, 4, "hosted SPDX digest differs"],
			["wrong-release-id", true, 4, "public release ID or immutability differs"],
			["mutable-public", true, 4, "public release ID or immutability differs"],
			["predicate-content", false, 4, "no exact signed SPDX predicate"],
			["subject-digest", false, 4, "no exact signed SPDX predicate"],
			["subject-name", false, 4, "no exact signed SPDX predicate"],
			["provider-unavailable", false, 3, "DRAFT_SPDX_UNKNOWN"],
		] as const) {
			const mode = publicRelease ? ["--verify-public-spdx", sboms, "--release-id", "32"] : ["--verify-draft-spdx", sboms];
			const result = await runFixtureAsync([...args, ...mode, ...ship], { cwd: scratch.path, env: {
				HOME: home, TMPDIR: scratch.path, PATH: `${scratch.path}:/usr/bin:/bin`, FIXTURE_JSON: state, BAD_SPDX: caseName,
			}, floor_s: 20 });
			expect(result.rc, result.stderr.toString()).toBe(rc);
			expect(result.stdout.toString() + result.stderr.toString()).toContain(text);
			if (rc === 0) expect(JSON.parse(result.stdout.toString().slice(text.length + 1)))
				.toEqual(Object.fromEntries(Object.entries(assets).filter(([name]) => name.endsWith(".spdx.json"))));
		}
		const legacy = await runFixtureAsync([...args, ...ship], {
			cwd: scratch.path, env: { HOME: home, TMPDIR: scratch.path }, floor_s: 20,
		});
		expect(legacy.rc).toBe(2);
		expect(legacy.stderr.toString()).toContain("--source-digest is only accepted with --verify-draft-spdx");
	} finally { scratch.cleanup(); }
}, fixtureDeadlineS(25) * 1000);

test("SBOMFALLBACK1: published-release SPDX backfill is exact, idempotent and refuses wrong subjects without writes", async () => {
	const scratch = ownedTmp("sbomfallback-backfill");
	try {
		const work = scratch.path, home = join(work, "home"), publicDir = join(work, "public");
		const sbomDir = join(work, "sbom"), bin = join(work, "bin");
		for (const dir of [home, publicDir, sbomDir, bin]) mkdirSync(dir, { recursive: true });
		const tag = `v${version}`, sbomNames = ship.map(platform => `sbom-${platform}.spdx.json`);
		const archiveDigest: Record<string, string> = {}, sbomDigest: Record<string, string> = {};
		const indexAssets: Record<string, { filename: string; sha256: string }> = {};
		for (const [i, platform] of ship.entries()) {
			const archive = archives[i]!, digest = `sha256:${sha(Buffer.from(`archive bytes ${platform}\n`))}`;
			writeFileSync(join(publicDir, archive), `archive bytes ${platform}\n`);
			archiveDigest[archive] = digest;
			indexAssets[platform] = { filename: archive, sha256: digest.slice(7) };
			const doc = { spdxVersion: "SPDX-2.3", SPDXID: "SPDXRef-DOCUMENT", name: sbomNames[i],
				creationInfo: { created: "2000-01-01T00:00:00Z" } };
			const raw = Buffer.from(`${JSON.stringify(doc)}\n`);
			writeFileSync(join(sbomDir, sbomNames[i]!), raw);
			sbomDigest[sbomNames[i]!] = `sha256:${sha(raw)}`;
		}
		writeFileSync(join(publicDir, "release-index.json"), JSON.stringify({ schema_version: 1, version,
			source_tag: tag, assets: indexAssets }));
		writeFileSync(join(publicDir, "SHA256SUMS"), `${ship.map((platform, i) => `${archiveDigest[archives[i]!]!.slice(7)}  ${archives[i]}`).join("\n")}\n`);
		const gh = join(bin, "gh"), log = join(work, "writes.log");
		writeFileSync(gh, `#!${Bun.which("python3")}
import hashlib, json, os, sys
from pathlib import Path
args = sys.argv[1:]
log = Path(os.environ["FIXTURE_LOG"])
if args[:2] in (["release", "upload"], ["release", "edit"]) or args[:2] == ["api", "--method"]:
    with log.open("a") as stream: stream.write("WRITE " + " ".join(args) + "\\n")
    raise SystemExit(99)
platforms = ${JSON.stringify(ship)}
archives = ${JSON.stringify(archives)}
sboms = ${JSON.stringify(sbomNames)}
digests = ${JSON.stringify({ ...archiveDigest, ...sbomDigest })}
if args[:2] == ["release", "view"]:
    visible = {name: digest for name, digest in digests.items()
        if not (os.environ.get("MISSING_SBOM") == "1" and name.endswith(".spdx.json"))}
    print(json.dumps({"tagName":"${tag}","isDraft":False,"isImmutable":True,
        "databaseId": 42 if os.environ.get("WRONG_ID") != "1" else 43,
        "assets":[{"name":name,"digest":digest} for name,digest in visible.items()]}))
elif args[:1] == ["api"] and args[1].endswith("/commits/${tag}"):
    print(json.dumps({"sha": "${source}"}))
elif args[:2] == ["attestation", "verify"]:
    if os.environ.get("NO_ATTEST") == "1":
        raise SystemExit(1)
    target = Path(args[2])
    name = target.name
    index = archives.index(name)
    sbom = sboms[index]
    doc = json.loads((Path(os.environ["FIXTURE_SBOM_DIR"]) / sbom).read_text())
    if os.environ.get("WRONG_PREDICATE") == "1":
        doc["name"] = "wrong predicate document"
    archive_sha = hashlib.sha256(target.read_bytes()).hexdigest()
    statement = {"predicateType":"https://spdx.dev/Document/v2.3", "predicate":doc,
        "subject":[{"name":name,"digest":{"sha256":archive_sha}}]}
    print(json.dumps([statement]))
else:
    raise SystemExit(97)
`, { mode: 0o700 });
		const env = { ...process.env, PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`, HOME: home,
			TMPDIR: work, FIXTURE_LOG: log, FIXTURE_SBOM_DIR: sbomDir };
		const python = Bun.which("python3");
		if (!python) throw new Error("SBOM backfill fixture requires python3");
		const product = join(root, "scripts/release_reuse.py");
		const obligationPath = join(work, "obligation.json"), matrixPath = join(work, "matrix.json");
		const subjects = ship.map((platform, i) =>
			`${platform}|${archives[i]}|${archiveDigest[archives[i]!]}|${sbomNames[i]}|${sbomDigest[sbomNames[i]!]}|attest-spdx provider failed`);
		const obligationArgs = [python, "-B", product, "spdx-obligation", "--repository", repo, "--version", version,
			"--source-sha", source, "--release-id", "42", "--failure", "attest-spdx provider failed",
			"--output", obligationPath];
		for (const subject of subjects) obligationArgs.push("--subject", subject);
		const obligation = await runFixtureAsync(obligationArgs, { cwd: work, env, floor_s: 20 });
		expect(obligation.rc, obligation.stderr.toString()).toBe(0);
		expect(obligation.stdout.toString()).toContain("SPDX_BACKFILL_REQUIRED ");
		const plan = await runFixtureAsync([python, "-B", product, "spdx-backfill-plan", "--repository", repo,
			"--version", version, "--source-sha", source, "--obligation", join(work, "plan.json"),
			"--matrix-output", matrixPath], { cwd: work, env, floor_s: 20 });
		expect(plan.rc, plan.stderr.toString()).toBe(0);
		expect(JSON.parse(readFileSync(matrixPath, "utf8"))).toHaveLength(3);
		const backfillArgs = [python, "-B", product, "spdx-backfill", "--repository", repo, "--version", version,
			"--source-sha", source, "--release-id", "42", "--obligation", obligationPath,
			"--public", publicDir, "--sboms", sbomDir];
		const receipt = join(work, "receipt.json");
		const noAttest = await runFixtureAsync([...backfillArgs, "--receipt", receipt], {
			cwd: work, env: { ...env, NO_ATTEST: "1" }, floor_s: 20,
		});
		expect(noAttest.rc).toBe(3);
		expect(noAttest.stderr.toString()).toContain("SPDX_BACKFILL_REQUIRED");
		expect(existsSync(receipt)).toBe(false);
		expect(existsSync(log)).toBe(false);
		const verified = await runFixtureAsync([...backfillArgs, "--receipt", receipt], { cwd: work, env, floor_s: 20 });
		expect(verified.rc, verified.stderr.toString()).toBe(0);
		expect(verified.stdout.toString()).toContain("SPDX_BACKFILL_VERIFIED ");
		const firstReceipt = readFileSync(receipt, "utf8");
		const parsed = JSON.parse(firstReceipt);
		expect(parsed).toMatchObject({ schema_version: 1, kind: "spdx-backfill-receipt", repository: repo,
			version, source_sha: source, release_id: 42, verified: true });
		expect(parsed.subjects.map((row: { archive: string }) => row.archive)).toEqual(archives);
		for (const row of parsed.subjects) expect(row.archive_digest).toBe(archiveDigest[row.archive]);
		expect(existsSync(log)).toBe(false);
		const rerun = await runFixtureAsync([...backfillArgs, "--receipt", receipt], { cwd: work, env, floor_s: 20 });
		expect(rerun.rc, rerun.stderr.toString()).toBe(0);
		expect(rerun.stdout.toString()).toContain("SPDX_BACKFILL=already-verified");
		expect(readFileSync(receipt, "utf8")).toBe(firstReceipt);
		expect(existsSync(log)).toBe(false);
		const wrong = JSON.parse(readFileSync(obligationPath, "utf8"));
		wrong.subjects[0].archive_digest = `sha256:${"f".repeat(64)}`;
		const wrongObligation = join(work, "wrong-obligation.json");
		writeFileSync(wrongObligation, JSON.stringify(wrong));
		const wrongReceipt = join(work, "wrong-receipt.json");
		const refused = await runFixtureAsync([...backfillArgs.slice(0, 12), "--obligation", wrongObligation,
			"--public", publicDir, "--sboms", sbomDir, "--receipt", wrongReceipt], { cwd: work, env, floor_s: 20 });
		expect(refused.rc).toBe(4);
		expect(existsSync(wrongReceipt)).toBe(false);
		expect(existsSync(log)).toBe(false);
		const missingReceipt = join(work, "missing-receipt.json");
		const missing = await runFixtureAsync([...backfillArgs, "--receipt", missingReceipt], {
			cwd: work, env: { ...env, MISSING_SBOM: "1" }, floor_s: 20,
		});
		expect(missing.rc).toBe(4);
		expect(missing.stderr.toString()).toContain("published release lacks the SPDX asset");
		expect(existsSync(missingReceipt)).toBe(false);
		const wrongPredicateReceipt = join(work, "wrong-predicate-receipt.json");
		const wrongPredicate = await runFixtureAsync([...backfillArgs, "--receipt", wrongPredicateReceipt], {
			cwd: work, env: { ...env, WRONG_PREDICATE: "1" }, floor_s: 20,
		});
		expect(wrongPredicate.rc).toBe(4);
		expect(wrongPredicate.stderr.toString()).toContain("no exact signed SPDX predicate");
		expect(existsSync(wrongPredicateReceipt)).toBe(false);
		expect(existsSync(log)).toBe(false);
	} finally { scratch.cleanup(); }
}, fixtureDeadlineS(60) * 1000);
