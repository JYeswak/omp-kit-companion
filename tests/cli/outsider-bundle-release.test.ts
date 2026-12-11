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

async function releaseFixture(wrongExisting: boolean, earlier?: "workflow" | "ref", retry?: "exact" | "wrong-ref") {
	const scratch = ownedTmp("outsider-bundle-release");
	try {
		const work = scratch.path;
		const home = join(work, "home");
		const dist = join(work, "dist");
		mkdirSync(home);
		mkdirSync(dist);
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
    print(json.dumps({"tagName":"v${version}", "isDraft":not state.with_name("published").exists(),
        "assets":[{"name":n,"digest":d} for n,d in json.loads(state.read_text()).items()]}))
elif args[:2] == ["release", "upload"]:
    assert args[2:5] == ["v${version}", "--repo", "${repo}"] and "--clobber" not in args
    assets = json.loads(state.read_text())
    uploads = {}
    for name in args[5:]:
        assert not state.with_name("publish-intent").exists()
        path = Path(name)
        assert path.name not in assets
        uploads[path.name] = "sha256:" + hashlib.sha256(path.read_bytes()).hexdigest()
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
			if (wrongExisting) {
				expect(outcome.rc).toBe(4);
				expect(stderr).toContain(`RELEASE_SIBLING_REFUSED: existing draft signature differs (not replaced): ${siblings[0]}`);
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
				expect(JSON.parse(readFileSync(log, "utf8"))).toEqual(Object.fromEntries(siblings.map(name => [name, desired[name]])));
				expect(JSON.parse(readFileSync(state, "utf8"))).toEqual(desired);
				for (const name of [...baseNames, ...siblings]) expect(`sha256:${sha(readFileSync(join(dist, name)))}`).toBe(desired[name]!);
				const resumed = await runFixtureAsync(args, { cwd: work, env, floor_s: 20 });
				expect(resumed.rc, resumed.stderr.toString()).toBe(0); // the GH fixture refuses uploads over existing keys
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
			}
		} finally { authority.stop(true); }
	} finally { scratch.cleanup(); }
}

test("HB-P1 attaches only verified archive siblings before publish", async () => {
	await releaseFixture(false);
}, fixtureDeadlineS(25) * 1000);

test("HB-N1 wrong existing bundle blocks publish without replacement", async () => {
	await releaseFixture(true);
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
