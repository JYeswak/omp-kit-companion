import { afterAll, expect, test } from "bun:test";
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { run } from "../../src/kitlib/run.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture, runFixtureAsync } from "./fixture-process.ts";
afterAll(cleanupAllOwnedTmp);
import { attestStage, catchUpPackage, catchUpRepo, downloadStage, helperScript, hostPreflight, release, releaseStage, stagePrelude } from "./release-local-fixture.ts";
import { fixture as releaseFixture, gitFixtureEnv, legacyReleaseReadme, originMain, publishEvidence, showMain } from "./release-fixture.ts";

// LOCAL-RELEASE-V1 (ompkit-v66l.27.11, docs/release-signing.md): enabling release.yml must never start the
// expensive pipeline. Its default mode publishes with attest-local, then may dispatch the advisory long tier.
const ROOT = join(import.meta.dir, "..", "..");

test("release.yml has only a manual trigger and defaults to local-attest", () => {
	expect(Object.keys(release.on)).toEqual(["workflow_dispatch"]);
	const mode = release.on.workflow_dispatch!.inputs!.mode!;
	expect(mode.default).toBe("local-attest");
	expect(mode.options).toEqual(["local-attest", "ci-pipeline"]);
});

test("every pipeline job requires the explicit ci-pipeline mode; attest-local requires local-attest", () => {
	const jobs = Object.entries(release.jobs);
	expect(jobs.length).toBeGreaterThan(5);
	for (const [name, job] of jobs) {
		if (name === "attest-local") expect(job.if).toStartWith("inputs.mode == 'local-attest' &&");
		else if (name === "dispatch-long") {
			expect(job.if).toStartWith("inputs.mode == 'local-attest' && needs.attest-local.result == 'success'");
			expect(job.needs).toBe("attest-local");
			expect(job["continue-on-error"]).toBe(true);
			expect(job.permissions).toEqual({ contents: "read", actions: "write" });
		} else if (name === "attest-spdx") {
			// SPDX attestation signs what attest-local verified, so it is local-attest gated and cannot run ungated.
			expect(job.if ?? "").toContain("inputs.mode == 'local-attest' && needs.attest-local.result == 'success'");
			expect(job.needs).toBe("attest-local");
		} else if (name === "plan-spdx-backfill" || name === "attest-spdx-backfill") {
			expect(job.if ?? "").toContain("inputs.mode == 'local-attest' && inputs.spdx_backfill != ''");
		} else expect(job.if ?? "").toContain("inputs.mode == 'ci-pipeline' &&");
	}
	// The negative control: a job without the gate fails the same check.
	expect("github.event.repository.private == false").not.toContain("inputs.mode == 'ci-pipeline' &&");
});

test("attest-local verifies the draft and the consumer policy before it publishes", () => {
	const steps = release.jobs["attest-local"]!.steps!;
	const scripts = steps.map(step => step.run ?? "").join("\n");
	expect(scripts).toContain('[[ "$GITHUB_REF" == "refs/tags/v$VERSION" ]]');
	expect(scripts).toContain("sha256sum --strict -c SHA256SUMS");
	expect(scripts).toContain("mkdir dist sbom"); // v0.2.56's attest-local died on ENOENT writing sbom/ (run 39205018538)
	expect(scripts).toContain("--signer-workflow \"$GITHUB_REPOSITORY/.github/workflows/release.yml\"");
	expect(scripts).not.toContain("--clobber");
	const order = steps.map(step => step.uses?.split("@")[0] ?? (step.run?.includes("--draft=false") ? "publish" : step.name?.startsWith("Verify every archive") ? "consumer-verify" : "run"));
	expect(order.indexOf("actions/attest-build-provenance")).toBeLessThan(order.indexOf("consumer-verify"));
	expect(order.indexOf("consumer-verify")).toBeLessThan(order.indexOf("publish"));
});

test("SBOMFALLBACK1: optional SPDX outage still publishes once and records a typed backfill obligation", async () => {
	const scratch = ownedTmp("sbomfallback-publisher");
	try {
		const work = realpathSync(scratch.path);
		const bin = join(work, "bin"), dist = join(work, "dist"), sbom = join(work, "sbom");
		const version = "1.2.3", repo = "JYeswak/omp-kit-companion", source = "a".repeat(40);
		const platforms = ["darwin-arm64-none", "linux-arm64-gnu", "linux-x64-gnu"];
		const archiveNames = platforms.map(platform => `omp-kit-v${version}-${platform}.tar.gz`);
		const siblingNames = archiveNames.map(name => `${name}.sigstore.json`);
		for (const dir of [bin, dist, sbom]) mkdirSync(dir, { recursive: true });
		symlinkSync(join(ROOT, "scripts"), join(work, "scripts"));
		for (const name of archiveNames) writeFileSync(join(dist, name), `archive bytes ${name}\n`);
		writeFileSync(join(dist, "SHA256SUMS"), "fixture checksums\n");
		writeFileSync(join(dist, "release-index.json"), JSON.stringify({ version, source_tag: `v${version}`, assets: {} }));
		for (const name of siblingNames) writeFileSync(join(dist, name), `bundle bytes ${name}\n`);
		const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
		const baseAssets: Record<string, string> = {};
		for (const name of ["SHA256SUMS", "release-index.json", ...archiveNames]) baseAssets[name] = `sha256:${sha(readFileSync(join(dist, name)))}`;
		const siblingAssets: Record<string, string> = {};
		for (const name of siblingNames) siblingAssets[name] = `sha256:${sha(readFileSync(join(dist, name)))}`;
		const state = join(work, "assets.json"), log = join(work, "gh.log"), summary = join(work, "summary.md");
		writeFileSync(state, JSON.stringify(baseAssets));
		writeFileSync(join(bin, "bun"), `#!/bin/sh
archive="$3"; output="$5"
case "$archive" in
  *"$FAIL_PLATFORM"*) echo "SPDX generator refused $archive" >&2; exit 7;;
esac
printf '{"spdxVersion":"SPDX-2.3","SPDXID":"SPDXRef-DOCUMENT","name":"fixture","creationInfo":{"created":"2000-01-01T00:00:00Z"}}\\n' > "$output"
`, { mode: 0o755 });
		writeFileSync(join(bin, "gh"), `#!${Bun.which("python3")}
import hashlib, json, os, sys
from pathlib import Path
work = Path(os.environ["FIXTURE_WORK"]); state = Path(os.environ["FIXTURE_STATE"]); log = Path(os.environ["FIXTURE_LOG"])
args = sys.argv[1:]
with log.open("a") as stream: stream.write(" ".join(args) + "\\n")
assets = json.loads(state.read_text())
if args[:2] == ["release", "view"]:
    published = (work / "published").exists()
    print(json.dumps({"tagName":"v${version}","isDraft":not published,"databaseId":77,"isImmutable":published,
        "assets":[{"name":name,"digest":digest} for name,digest in assets.items()]}))
elif args[:2] == ["release", "upload"]:
    for path in args[5:]:
        raw = Path(path).read_bytes(); assets[Path(path).name] = "sha256:" + hashlib.sha256(raw).hexdigest()
    state.write_text(json.dumps(assets))
elif args[:2] == ["release", "edit"]:
    assert "--draft=false" in args and not (work / "published").exists()
    (work / "published").write_text("published\\n")
else:
    raise SystemExit(97)
`, { mode: 0o755 });
		const env = { ...process.env, PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`, HOME: work, TMPDIR: work,
			FIXTURE_WORK: work, FIXTURE_STATE: state, FIXTURE_LOG: log, VERSION: version, GITHUB_REPOSITORY: repo,
			GITHUB_SHA: source, GITHUB_OUTPUT: join(work, "output"), FAIL_PLATFORM: platforms[0]! };
		const steps = release.jobs["attest-local"]!.steps!;
		const generate = steps.find(step => step.id === "sboms")!.run!;
		const generated = await runFixtureAsync(["/bin/bash", "-c", generate], { cwd: work, env, floor_s: 30 });
		expect(generated.rc, new TextDecoder().decode(generated.stderr)).toBe(0);
		expect(readFileSync(join(work, "output"), "utf8")).toContain("ready=false");
		const missing = readFileSync(join(sbom, "backfill-required.tsv"), "utf8").trim().split("\n");
		expect(missing).toHaveLength(3);
		expect(missing.find(line => line.startsWith(platforms[0]!))).toContain("SPDX generator refused");
		expect(missing.filter(line => line.includes("not-attached: optional SPDX set incomplete"))).toHaveLength(2);
		const publish = steps.find(step => step.id === "publication")!.run!;
		const gate = publish.match(/^set -euo pipefail$/m)![0];
		const attaches = [...publish.matchAll(/python3 scripts\/release-public-verify\.py --public dist[^\n]*\\\n[^\n]*--attach-draft-siblings[^\n]*\\\n[^\n]+/g)].map(match => match[0]);
		const intent = publish.match(/^gh release edit .*--draft=false.*$/m)![0];
		expect(attaches).toHaveLength(2);
		expect(attaches[0]).toContain("--retain-spdx sbom");
		expect(attaches[1]).not.toContain("--retain-spdx");
		const receipt = join(dist, ".verified-release-siblings.json");
		writeFileSync(receipt, JSON.stringify({ repo, version, assets: { ...baseAssets, ...siblingAssets } }));
		const published = await runFixtureAsync(["/bin/bash", "-c", `${gate}\nlatest_flag="--latest=false"\n${attaches[1]}\n${intent}`], { cwd: work, env, floor_s: 30 });
		const publishedOut = new TextDecoder().decode(published.stdout), publishedErr = new TextDecoder().decode(published.stderr);
		expect(published.rc, publishedOut + publishedErr).toBe(0);
		expect(publishedOut).toContain("RELEASE_SIBLINGS_VERIFIED");
		expect(publishedOut).not.toContain("DRAFT_SPDX_RETAINED");
		expect(existsSync(join(work, "published"))).toBe(true);
		expect(JSON.parse(readFileSync(state, "utf8"))).toEqual({ ...baseAssets, ...siblingAssets });
		const calls = readFileSync(log, "utf8").trim().split("\n");
		expect(calls.filter(line => line.startsWith("release edit ")).length).toBe(1);
		expect(calls.filter(line => line.startsWith("release upload ")).length).toBe(1);
		expect(calls.some(line => line.includes(".spdx.json"))).toBe(false);
		const obligationStep = steps.find(step => step.name === "Record typed SPDX backfill obligation when optional SPDX is absent")!.run!;
		const obligation = await runFixtureAsync(["/bin/bash", "-c", obligationStep], {
			cwd: work, env: { ...env, RELEASE_ID: "77", GITHUB_STEP_SUMMARY: summary }, floor_s: 30,
		});
		expect(obligation.rc, new TextDecoder().decode(obligation.stderr)).toBe(0);
		const obligationOut = new TextDecoder().decode(obligation.stdout);
		expect(obligationOut).toContain("SPDX_BACKFILL_REQUIRED ");
		const record = JSON.parse(readFileSync(join(work, "spdx-backfill.json"), "utf8"));
		expect(record).toMatchObject({ schema_version: 1, kind: "spdx-backfill-required", repository: repo,
			version, source_sha: source, release_id: 77 });
		expect(record.subjects.map((row: { platform: string }) => row.platform)).toEqual(platforms);
		for (const row of record.subjects) expect(row.archive_digest).toBe(baseAssets[row.archive]);
		expect(readFileSync(summary, "utf8")).toContain("SPDX_BACKFILL_REQUIRED ");
		rmSync(join(work, "published"), { force: true }); writeFileSync(state, JSON.stringify(baseAssets)); rmSync(log, { force: true });
		writeFileSync(receipt, JSON.stringify({ repo, version, assets: { ...baseAssets, ...siblingAssets, SHA256SUMS: "sha256:" + "0".repeat(64) } }));
		const provenance = await runFixtureAsync(["/bin/bash", "-c", `${gate}\nlatest_flag="--latest=false"\n${attaches[1]}\n${intent}`], { cwd: work, env, floor_s: 30 });
		expect(provenance.rc).not.toBe(0);
		expect(existsSync(join(work, "published"))).toBe(false);
		expect(existsSync(log) ? readFileSync(log, "utf8") : "").not.toContain("release edit ");
		writeFileSync(receipt, JSON.stringify({ repo, version, assets: { ...baseAssets, ...siblingAssets } }));
		const legacy = await runFixtureAsync(["/bin/bash", "-c", `${gate}\nlatest_flag="--latest=false"\n${attaches[0]}\n${intent}`], { cwd: work, env, floor_s: 30 });
		expect(legacy.rc).toBe(4);
		expect(existsSync(join(work, "published"))).toBe(false);
	} finally {
		scratch.cleanup();
	}
}, fixtureDeadlineS(60) * 1000);

test("the train's release.yml dispatches pass mode=ci-pipeline", () => {
	const reuse = readFileSync(join(ROOT, "scripts/release_reuse.py"), "utf8");
	expect(reuse).toContain('RELEASE_PIPELINE_MODE = "ci-pipeline"');
	const dispatches = reuse.split("\n").filter(line => line.includes("_native_dispatch(") && line.includes('"release.yml"'));
	expect(dispatches.length).toBe(3);
	expect(reuse.split('"mode": RELEASE_PIPELINE_MODE').length - 1).toBe(3);
	const train = readFileSync(join(ROOT, ".github/workflows/release-train.yml"), "utf8");
	for (const line of train.split("\n").filter(line => line.includes("gh workflow run release.yml"))) expect(line).toContain("-f mode=ci-pipeline");
});

test("release-local.sh dry run never pushes or reaches a GitHub write", () => {
	const script = readFileSync(join(ROOT, "scripts/release-local.sh"), "utf8");
	const dryExit = script.search(/if \[ "\$DRY_RUN" = 1 \]; then\n(?:\t#[^\n]*\n)*\tsay "dry run/);
	expect(dryExit).toBeGreaterThan(0);
	for (const write of ["push --porcelain origin", "gh release create", "gh workflow run release.yml"])
		expect(script.indexOf(write)).toBeGreaterThan(dryExit);
	expect(script.split("\n").filter(line => line.includes(" push ") && line.includes("--force"))).toEqual([]);
	expect(script).not.toContain("-f mode=ci-pipeline");
	expect(Bun.spawnSync(["bash", "-n", join(ROOT, "scripts/release-local.sh")]).exitCode).toBe(0);
});

test("NOTARYCLOCK1 reports the only Apple submission, including refusal and timeout", () => {
	const stage = releaseStage('ditto -c -k --keepParent "$WORK/signed"', 'bounded 600 python3 "$SRC/scripts/devid_release.py" verify --qualified-archive');
	const receipt = releaseStage("receipt() {", 'if [ "$DRY_RUN" = 1 ]; then');
	const id = "93c3b1c0-65df-4ce1-ad55-565c39cb924b";
	function observe(status: string | null, vendorExit: number, script = stage) {
		const work = ownedTmp("notary-clock");
		try {
			const report = status === null ? "" : JSON.stringify({ id, status });
			const result = runFixture(["bash", "-c", `${stagePrelude}
NOTARY_PROFILE=fixture-profile; KEYCHAIN=fixture-keychain
SOURCE=fixture-source; BASE_TAG=v0.0.0; STARTED=100; TAG_PUSH_SECONDS=''; INSTALLED=0
printf '100\\n' >"$WORK/clock"
date() {
	read -r tick <"$WORK/clock"
	printf '%s\\n' "$((tick + 1))" >"$WORK/clock"
	printf '%s\\n' "$tick"
}
ditto() { :; }
bounded() {
	printf '%s\\n' "$*" >>"$WORK/calls"
	if [ "$3" = notarytool ] && [ "$4" = submit ]; then
		printf '%s' "$FIXTURE_VENDOR_REPORT"
		return "$FIXTURE_VENDOR_EXIT"
	fi
	[ "$3" = notarytool ] && [ "$4" = log ]
}
kitlib_tmp() { printf -v "$1" '%s' "$WORK"; }
mkdir -p "$DIST"; printf 'abc  fake.tar.gz\\n' >"$DIST/SHA256SUMS"
${script}
${receipt}
receipt dry-run
`, "notary-fixture", work.path], {
				cwd: work.path,
				env: { ...process.env, FIXTURE_VENDOR_REPORT: report, FIXTURE_VENDOR_EXIT: String(vendorExit) },
				floor_s: 15,
			});
			const calls = readFileSync(join(work.path, "calls"), "utf8").trimEnd().split("\n");
			expect(calls.filter(call => call.includes(" notarytool submit "))).toEqual([
				`2100 xcrun notarytool submit ${join(work.path, "notarize.zip")} --keychain-profile fixture-profile --keychain fixture-keychain --wait --timeout 30m --output-format json`,
			]);
			expect(calls.some(call => call.includes(" notarytool log "))).toBe(status === "Invalid");
			const stdout = new TextDecoder().decode(result.stdout);
			const line = stdout.split("\n").find(value => value.startsWith("== notary-roundtrip "));
			const outcome = line ? JSON.parse(line.slice("== notary-roundtrip ".length)) : null;
			const receiptPath = join(work.path, "release-local-v0.0.0-dry-run.json");
			expect(existsSync(receiptPath)).toBe(status === "Accepted");
			if (status === "Accepted") {
				const actual = JSON.parse(readFileSync(receiptPath, "utf8"));
				expect(actual.notarization_roundtrip_seconds).toBe(outcome?.elapsed_s);
				expect(actual.notarization_submission).toBe(id);
			}
			return { rc: result.rc, outcome, stdout };
		} finally {
			work.cleanup();
		}
	}
	for (const [status, vendorExit] of [["Accepted", 0], ["Invalid", 1], [null, 124]] as const) {
		const result = observe(status, vendorExit);
		expect(result.rc).toBe(status === "Accepted" ? 0 : 4);
		expect(result.outcome).toEqual({ submission: status === null ? null : id, status, rc: vendorExit, elapsed_s: 1 });
		expect(result.stdout).toContain("substep sign.notary-roundtrip took 1s start=100 end=101");
	}
	const plant = observe("Accepted", 0, stage.replace("substep sign.notary-roundtrip\n", ""));
	expect(plant.outcome?.elapsed_s).toBe(0);
	expect(plant.stdout).not.toContain("substep sign.notary-roundtrip took 1s");
}, fixtureDeadlineS(15) * 1_000);

test("release-local runs the bundled TTSR selftest after coverage, and its removal is RED", () => {
	const script = readFileSync(join(ROOT, "scripts/release-local.sh"), "utf8");
	const gate = script.indexOf('stage rule-gate');
	const selftest = script.indexOf('ttsr-harness.ts" --selftest', gate);
	expect(gate).toBeGreaterThanOrEqual(0);
	expect(selftest).toBeGreaterThan(gate);
	expect(script.slice(gate, selftest)).toContain('ttsr-harness.ts" --gate-json');
	expect(script.slice(selftest)).toContain('die "ttsr-harness --selftest failed');

	// Planted negative: removing the selftest invocation must fail this contract.
	const mutant = script.replace(/\nbounded 600 bun "\$SRC\/scripts\/ttsr-harness\.ts" --selftest[^]*?say "rule selftest PASS"\n/, "\n");
	// RELEASEPREP1: the prepare-only stage runs the same selftest before sign, so this contract is the rule-gate one.
	expect(mutant.slice(gate)).not.toContain('ttsr-harness.ts" --selftest');
	expect(mutant.slice(gate)).not.toContain('die "ttsr-harness --selftest failed');
});

 // RELPENDINGLOOP1: preflight reconciles a proven pending receipt via `update --reconcile`; an unproven one keeps RELPENDING1. Never a real release: the stubbed fetch fails.
 test.skipIf(process.platform !== "darwin")("RELPENDINGLOOP1 preflight reconciles a proven pending receipt, refuses an unproven one", async () => {
 	const work = realpathSync(ownedTmp("relpending", { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
 	const bin = join(work, "bin");
 	const home = join(work, "home");
 	const prefix = join(work, "prefix");
 	const stateRoot = join(home, ".local/state/omp-kit");
 	const pending = join(stateRoot, "kit-update.pending.json");
 	const id = "4f2daa9e-2326-4d40-be66-6d9f65b1df5e";
 	mkdirSync(bin); mkdirSync(join(prefix, "bin"), { recursive: true }); mkdirSync(stateRoot, { recursive: true });
 	const executable = hostPreflight(work);
 	const stub = (path: string, body: string) => { writeFileSync(path, `#!/bin/sh\n${body}\n`); chmodSync(path, 0o755); };
 	stub(join(bin, "gh"), "exit 0");
 	stub(join(bin, "omp-kit"), "exit 0");
 	stub(join(prefix, "bin/omp-kit"), `echo "called $*" >> "${join(work, "kit-called")}"
 if [ "$1" = "update" ] && [ "$2" = "--reconcile" ]; then
 	if [ -e "${join(work, "reconcile-refuse")}" ]; then
 		echo '{"ok":false,"data":{"overall":"FAIL","scope":"kit","action":"REFUSED","receipt_id":"'"$3"'"}}'
 		exit 1
 	fi
 	rm -f "${pending}"
 	echo '{"ok":true,"data":{"overall":"OK","scope":"kit","action":"RECONCILED","receipt_id":"'"$3"'","active_version":"0.2.88"}}'
 	exit 0
 fi
 exit 0`);
 	stub(join(bin, "git"), `echo called >> "${join(work, "git-called")}"; exit 1`);
	const attempt = async (...args: string[]) => {
 		rmSync(join(work, "git-called"), { force: true });
 		rmSync(join(work, "kit-called"), { force: true });
 		const env: Record<string, string> = {};
 		for (const [name, value] of Object.entries(process.env)) if (value !== undefined && name !== "XDG_STATE_HOME") env[name] = value;
 		const started = Date.now();
		const result = await run(["bash", executable, "--version", "9.9.9", ...args], {
 			deadline_s: fixtureDeadlineS(60), cwd: ROOT,
 			env: { ...env, HOME: home, RELEASE_TEST_BIN: bin, TMPDIR: work, OMP_KIT_INSTALL_PREFIX: prefix },
 		});
 		return { rc: result.rc, out: new TextDecoder().decode(result.stdout), err: new TextDecoder().decode(result.stderr),
 			ms: Date.now() - started, gitCalled: existsSync(join(work, "git-called")),
 			kitCalled: existsSync(join(work, "kit-called")) ? readFileSync(join(work, "kit-called"), "utf8") : "" };
 	};
 	const receipt = JSON.stringify({ scope: "kit", identitySha256: "0".repeat(64), kitVersion: "0.2.88", ompVersion: null, channel: null, id, state: "PENDING" });
 	try {
 		writeFileSync(pending, receipt, { mode: 0o600 });
 		const proven = await attempt();
 		expect(proven.rc, proven.err).toBe(4);
 		expect(proven.out).toContain(`reconciled pending kit update receipt ${id}; its postimages verify`);
 		expect(proven.err).not.toContain("RELPENDING1");
 		expect(proven.kitCalled).toContain(`update --reconcile ${id} --yes --json`);
 		expect(existsSync(pending)).toBe(false);
 		expect(proven.err).toContain("git fetch origin main failed");
 		expect(proven.gitCalled).toBe(true);
 		expect(proven.out).not.toContain("stage source");
 		expect(proven.out).not.toContain("stage build");
		writeFileSync(pending, receipt, { mode: 0o600 });
		const prepare = ["--prepare-only", "--handoff", join(work, "handoff")];
		for (const flags of [prepare, [...prepare, "--install"]]) {
			const unsigned = await attempt(...flags);
			expect(unsigned.rc, unsigned.err).toBe(4);
			expect(unsigned.err).toContain("git fetch origin main failed");
			expect(unsigned.kitCalled).toBe("");
			expect(readFileSync(pending, "utf8")).toBe(receipt);
		}
		const wake = await attempt(...prepare, "--no-install", "--wake-installer");
		expect(wake.rc, wake.err).toBe(2);
		expect(wake.err).toContain("--wake-installer requires --no-install on an actual publishing run");
		expect(wake.kitCalled).toBe("");
		expect(readFileSync(pending, "utf8")).toBe(receipt);
 		writeFileSync(pending, receipt, { mode: 0o600 });
 		writeFileSync(join(work, "reconcile-refuse"), "refuse\n");
 		const held = await attempt();
 		expect(held.rc, held.err).toBe(4);
 		expect(held.err).toContain(`RELPENDING1: a previous kit update left pending recovery receipt ${id}`);
 		expect(held.err).toContain(`omp-kit update --reconcile ${id} --yes`);
 		expect(held.err).toContain("reconcile only a false PARTIAL whose postimages verify");
 		expect(held.out).not.toContain("stage source");
 		expect(held.out).not.toContain("stage build");
 		expect(held.gitCalled).toBe(false);
 		expect(held.kitCalled).toContain(`update --reconcile ${id} --yes --json`);
 		expect(readFileSync(pending, "utf8")).toBe(receipt);
 		expect(held.ms).toBeLessThan(fixtureDeadlineS(10) * 1_000);
 		rmSync(join(work, "reconcile-refuse"));
 		writeFileSync(pending, "{ truncated", { mode: 0o600 });
 		const unreadable = await attempt();
 		expect(unreadable.rc, unreadable.err).toBe(4);
 		expect(unreadable.err).toContain(`RELPENDING1: pending kit update receipt ${pending} is unreadable`);
 		expect(unreadable.err).toContain("omp-kit update --reconcile <id> --yes");
 		expect(unreadable.gitCalled).toBe(false);
 		expect(unreadable.kitCalled).not.toContain("--reconcile");
 		rmSync(pending);
 		const clear = await attempt();
 		expect(clear.rc, clear.err).toBe(4);
 		expect(clear.err).not.toContain("RELPENDING1");
 		expect(clear.err).toContain("git fetch origin main failed");
 		expect(clear.gitCalled).toBe(true);
 	} finally {
 		rmSync(work, { recursive: true, force: true });
 	}
 }, fixtureDeadlineS(60) * 1_000);

function initFixtureRepo(work: string, env: Record<string, string>): string {
	const repo = join(work, "repo");
	const result = runFixture(["git", "init", "-q", repo], { cwd: work, env, floor_s: 30 });
	if (result.rc !== 0) throw new Error(new TextDecoder().decode(result.stderr));
	return repo;
}
const qualification = releaseStage('if [ "$PREPARE_ONLY" = 1 ]; then\n\t# A preparation never locks', "substep source.spawn-smoke");

function expectSubstepTiming(output: string, name: string): void {
	const prefix = `== substep ${name}`;
	const start = output.split("\n").find(line => line.startsWith(`${prefix} start=`));
	const end = output.split("\n").find(line => line.startsWith(`${prefix} took `));
	expect(start, output).toBeDefined();
	expect(end, output).toBeDefined();
	const fields = end!.split(" ");
	const started = Number(fields[5]!.slice("start=".length));
	const ended = Number(fields[6]!.slice("end=".length));
	expect(Number.isInteger(started)).toBe(true);
	expect(Number.isInteger(ended)).toBe(true);
	expect(ended - started).toBe(Number(fields[4]!.slice(0, -1)));
	expect(start).toBe(`${prefix} start=${started}`);
}

test("release source archive reports its wall-clock interval around the exact commit export", async () => {
	const work = realpathSync(ownedTmp("release-export-timing", { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
	const env = gitFixtureEnv(work);
	const repo = initFixtureRepo(work, env);
	writeFileSync(join(repo, "payload"), "committed release bytes\n");
	try {
		for (const args of [["add", "payload"], ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid",
			"commit", "-qm", "fixture release"]]) {
			const result = runFixture(["git", "-C", repo, ...args], { cwd: repo, env, floor_s: 10 });
			expect(result.rc, new TextDecoder().decode(result.stderr)).toBe(0);
		}
		const result = await runFixtureAsync(["bash", "-c", `${stagePrelude}
ROOT="$WORK/repo"; SRC="$WORK/export"; SOURCE=HEAD
mkdir "$SRC"
${releaseStage("substep source.archive", 'bounded 30 sh "$ROOT/scripts/release-preflight.sh" export')}
`, "release-export-timing", work], { cwd: ROOT, env, floor_s: 10 });
		expect(result.rc, new TextDecoder().decode(result.stderr)).toBe(0);
		expect(readFileSync(join(work, "export/payload"), "utf8")).toBe("committed release bytes\n");
		expectSubstepTiming(new TextDecoder().decode(result.stdout), "source.archive");
	} finally { rmSync(work, { recursive: true, force: true }); }
}, fixtureDeadlineS(30) * 1_000);

test("release signing preflight reports its wall-clock interval without exposing keychain inputs", async () => {
	const work = realpathSync(ownedTmp("release-signing-timing", { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
	const bin = join(work, "bin");
	mkdirSync(bin);
	const sha = "A".repeat(40);
	const stub = (name: string, body: string) => {
		writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`); chmodSync(join(bin, name), 0o755);
	};
	stub("python3", "exit 0");
	stub("openssl", "exit 0");
	stub("xcrun", "printf '{}\\n'");
	stub("security", `case "$1" in
find-identity) printf '1) ${sha} "Fixture Authority"\\n' ;;
find-certificate) printf 'SHA-1 hash: ${sha}\\n-----BEGIN CERTIFICATE-----\\nfixture\\n-----END CERTIFICATE-----\\n' ;;
*) exit 2 ;;
esac`);
	writeFileSync(join(work, "keychain"), "");
	try {
		const result = await runFixtureAsync(["bash", "-c", `${stagePrelude}
ROOT="$WORK"; KEYCHAIN="$WORK/keychain"; KEYCHAIN_PASSWORD="$WORK/private-password-input"
AUTHORITY="Fixture Authority"; NOTARY_PROFILE=fixture; OMP_KIT_DEVID_SHA1=${sha}
${releaseStage("substep verdict.signing-preflight", "# -------------------------------------------------------------------------------------------------- 2. build")}
`, "release-signing-timing", work], {
			cwd: ROOT, env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}` }, floor_s: 10,
		});
		expect(result.rc, new TextDecoder().decode(result.stderr)).toBe(0);
		const stdout = new TextDecoder().decode(result.stdout);
		expectSubstepTiming(stdout, "verdict.signing-preflight");
		expect(stdout + new TextDecoder().decode(result.stderr)).not.toContain("private-password-input");
	} finally { rmSync(work, { recursive: true, force: true }); }
}, fixtureDeadlineS(30) * 1_000);
const packageTargets = ["darwin-arm64-none", "linux-arm64-gnu", "linux-x64-gnu"];
const unsignedBuild = releaseStage("stage build\n", 'for platform in "${SHIP[@]}"; do\n\tpython3 -I');
const packageAdmission = releaseStage("substep source.spawn-smoke", "substep verdict.signing-preflight");
const buildFixtureScript = `${stagePrelude}
ROOT=$2; SRC="$WORK/src"
export WORK ROOT
SHIP=(${packageTargets.join(" ")})
PACKAGE_PENDING=0
CHILD=''
UNLOCKED=0
. "$ROOT/scripts/release-local-process.sh"
trap cleanup EXIT
trap 'exit 143' TERM
${packageAdmission}
${unsignedBuild}
printf 'PACKAGES_JOINED\\n'
`;

function packageFanoutFixture(mode: "overlap" | "refusal" | "cancel" | "disk") {
	const tmp = ownedTmp("release-pack-fanout", { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") });
	const work = realpathSync(tmp.path);
	for (const dir of ["bin", "ready", "terminated", "src/scripts", "tmp"]) mkdirSync(join(work, dir), { recursive: true });
	expect(runFixture(["mkfifo", join(work, "await-term")], { cwd: work }).rc).toBe(0);
	writeFileSync(join(work, "bin/bun"), `#!/bin/sh
[ "$*" != "$WORK/src/scripts/spawn-smoke.ts" ] || exit 0
[ "$*" = "run --no-env-file --config=/dev/null $ROOT/src/cli.ts disk-admit --bytes 3221225472 --path $WORK" ] || exit 12
[ "$PACK_MODE" != disk ] || exit 10
`, { mode: 0o755 });
	writeFileSync(join(work, "src/scripts/package-release.sh"), `#!/bin/sh
set -eu
[ "$1" = --version ] && [ "$3" = --platform ] && [ "$5" = --out ]
target=$4; out=$6
trap 'printf "TERM\\n" >"$WORK/terminated/$target"; exit 143' TERM
printf '%s\\n' "$$" >"$WORK/ready/$target"
i=0
while ! [ -s "$WORK/ready/darwin-arm64-none" ] || ! [ -s "$WORK/ready/linux-arm64-gnu" ] || ! [ -s "$WORK/ready/linux-x64-gnu" ]; do
	i=$((i + 1)); [ "$i" -lt 100 ] || { echo 'package peers never reached the overlap barrier' >&2; exit 8; }
	sleep .02
done
[ "$TMPDIR" = "$WORK/tmp/$target" ]
if [ "$PACK_MODE" = refusal ] && [ "$target" = darwin-arm64-none ]; then
	echo "fixture refused $target" >&2; exit 9
fi
# The driver never writes this FIFO: only TERM may unblock these live siblings.
if [ "$PACK_MODE" != overlap ]; then read -r _ <"$WORK/await-term"; exit 10; fi
filename="omp-kit-v$2-$target.tar.gz"
printf 'unsigned %s %s\\n' "$2" "$target" >"$out/$filename"
sha=$(shasum -a 256 "$out/$filename"); sha=\${sha%% *}
printf '{"filename":"%s","sha256":"%s"}\\n' "$filename" "$sha"
`);
	const env = { ...process.env, PATH: `${join(work, "bin")}:${process.env.PATH ?? ""}`, PACK_MODE: mode };
	return { tmp, work, native: ["/bin/bash", "-c", buildFixtureScript, "release-pack", work, ROOT], env };
}

test("RELPACKFANOUT1-overlap starts every platform before the join and writes one ordered index", async () => {
	const { tmp, work, native, env } = packageFanoutFixture("overlap");
	try {
		const result = await runFixtureAsync(native, { cwd: work, env, floor_s: 10 });
		const stdout = new TextDecoder().decode(result.stdout), stderr = new TextDecoder().decode(result.stderr);
		expect(result.rc, stderr).toBe(0);
		const assets: Record<string, { filename: string; sha256: string }> = {};
		for (const platform of packageTargets) {
			const filename = `omp-kit-v0.0.0-${platform}.tar.gz`;
			const bytes = `unsigned 0.0.0 ${platform}\n`;
			expect(readFileSync(join(work, "build", platform, filename), "utf8")).toBe(bytes);
			assets[platform] = { filename, sha256: new Bun.CryptoHasher("sha256").update(bytes).digest("hex") };
		}
		expect(readFileSync(join(work, "unsigned/release-index.json"), "utf8")).toBe(
			JSON.stringify({ assets, schema_version: 1, source_tag: "v0.0.0", version: "0.0.0" }) + "\n");
		expect(stdout.split("\n").filter(line => line.startsWith("== built ")).map(line => line.split(" ")[2])).toEqual(packageTargets);
		expect(stdout).toContain("PACKAGES_JOINED");
	} finally { tmp.cleanup(); }
}, fixtureDeadlineS(20) * 1_000);

test("RELPACKFANOUT1-refusal refuses a failed target and drains owned workers on TERM", async () => {
	for (const mode of ["refusal", "cancel", "disk"] as const) {
		const { tmp, work, native, env } = packageFanoutFixture(mode);
		try {
			const argv = mode !== "cancel" ? native : ["/bin/bash", "-c", `
"$@" &
publisher=$!
i=0
while ! [ -s "$5/ready/darwin-arm64-none" ] || ! [ -s "$5/ready/linux-arm64-gnu" ] || ! [ -s "$5/ready/linux-x64-gnu" ]; do
	i=$((i + 1)); if [ "$i" -ge 100 ]; then wait "$publisher"; exit 8; fi
	sleep .02
done
kill -TERM "$publisher"
wait "$publisher"
`, "release-pack-cancel", ...native];
			const result = await runFixtureAsync(argv, { cwd: work, env, floor_s: 10 });
			const stdout = new TextDecoder().decode(result.stdout), stderr = new TextDecoder().decode(result.stderr);
			expect(result.rc, `${mode}: ${stderr}`).toBe(mode === "cancel" ? 143 : 4);
			if (mode === "refusal") {
				expect(stderr).toContain("fixture refused darwin-arm64-none");
				expect(stderr).toContain("package-release failed for darwin-arm64-none (rc=9)");
			}
			expect(stdout).not.toContain("PACKAGES_JOINED");
			expect(existsSync(join(work, "unsigned/release-index.json"))).toBe(false);
			if (mode === "disk") {
				expect(stderr).toContain("disk admission refused for unsigned packages");
				expect(readdirSync(join(work, "ready"))).toEqual([]);
				continue;
			}
			for (const platform of packageTargets) {
				const pid = Number(readFileSync(join(work, "ready", platform), "utf8"));
				expect(pid).toBeGreaterThan(1);
				expect(() => process.kill(pid, 0)).toThrow("ESRCH");
				if (mode === "cancel" || platform !== packageTargets[0])
					expect(readFileSync(join(work, "terminated", platform), "utf8")).toBe("TERM\n");
			}
		} finally { tmp.cleanup(); }
	}
}, fixtureDeadlineS(25) * 1_000);

for (const verdict of ["PASS", "flakes", "MISS", "FAIL", "RUNTIME_MISMATCH", "rc0-not-pass"] as const) {
	test(`release qualification ${verdict} reads the exact-source main verdict without starting a suite`, async () => {
		const work = realpathSync(ownedTmp("release-verdict-read", { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
		const env = gitFixtureEnv(work);
		const repo = initFixtureRepo(work, env);
		const scriptDir = join(repo, "scripts"), judge = join(work, "export"), bin = join(work, "bin");
		for (const dir of [scriptDir, join(judge, "scripts"), bin]) mkdirSync(dir, { recursive: true });
		cpSync(join(ROOT, "scripts/release-preflight.sh"), join(scriptDir, "release-preflight.sh"));
		writeFileSync(join(judge, "scripts/fixed-env.sh"), ":\n");
		writeFileSync(join(scriptDir, "release-verdict.sh"), 'printf "suite started\\n" >"$RELEASE_TEST_WORK/producer"\nexit 4\n');
		const mismatch = "RUNTIME_MISMATCH stored env-aaaa current env-bbbb (stored PASS)";
		writeFileSync(join(bin, "python3"), `#!/bin/sh
case "$1" in -B) shift 2 ;; esac
printf '%s\\n' "$*" >>"$RELEASE_TEST_WORK/reads"
if [ "$2" = flakes ]; then
  [ "$RELEASE_TEST_VERDICT" != flakes ] || printf 'tests/cli/once_test.py\\n'
  exit 0
fi
case "$RELEASE_TEST_VERDICT" in
  PASS|flakes) echo PASS ;;
  rc0-not-pass) echo MISS ;;
  RUNTIME_MISMATCH) echo ${JSON.stringify(mismatch)}; exit 1 ;;
  *) echo "$RELEASE_TEST_VERDICT"; exit 1 ;;
esac
`);
		chmodSync(join(bin, "python3"), 0o755);
		try {
			const source = "0123456789012345678901234567890123456789";
			const result = await runFixtureAsync(["bash", "-c", `${stagePrelude}
ROOT="$WORK/repo"; SRC="$WORK/export"; SOURCE=${source}; source_tree=exact-tree; PREPARE_ONLY=0
${qualification}
substep ''`, "release-verdict-test", work], {
				cwd: ROOT, env: { ...env, PATH: `${bin}:${env.PATH ?? ""}`, RELEASE_TEST_WORK: work, RELEASE_TEST_VERDICT: verdict }, floor_s: 10,
			});
			const stdout = new TextDecoder().decode(result.stdout);
			const stderr = new TextDecoder().decode(result.stderr);
			expect(existsSync(join(work, "producer")), stderr).toBe(false);
			const reads = readFileSync(join(work, "reads"), "utf8").trim().split("\n");
			const pass = verdict === "PASS" || verdict === "flakes";
			expect(result.rc, stderr).toBe(pass ? 0 : 4);
			expect(reads.map(line => line.split(" ")[1])).toEqual(pass ? ["require-pass", "flakes"] : ["require-pass"]);
			for (const read of reads) {
				expect(read).toContain(`--repo ${repo} --tree exact-tree --role main`);
				expect(read).toContain(`--judge-root ${judge} --suite-root ${judge}`);
			}
			if (pass) {
				expect(stdout).toContain("full-suite verdict exact-tree: PASS (main role)");
				expectSubstepTiming(stdout, "verdict.readback");
			} else {
				expect(stderr).toContain(`NOT_QUALIFIED: source ${source}`);
				expect(stderr).toContain(verdict === "RUNTIME_MISMATCH" ? mismatch : verdict === "rc0-not-pass" ? "MISS" : verdict);
			}
			if (verdict === "flakes") expect(stdout).toContain("== full-suite flake: tests/cli/once_test.py (passed on single rerun)");
			else expect(stdout).not.toContain("full-suite flake:");
		} finally { rmSync(work, { recursive: true, force: true }); }
	}, fixtureDeadlineS(30) * 1_000);
}

for (const failure of ["none", "http", "bytes"] as const) {
	test(`public release downloads ${failure === "none" ? "overlap without rejecting valid bytes" : "refuse " + failure + " failures"}`, async () => {
		const work = realpathSync(ownedTmp("release-download", { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
		const dist = join(work, "dist");
		const bin = join(work, "bin");
		mkdirSync(dist); mkdirSync(bin);
		const names = ["release-index.json", ...["darwin-arm64-none", "linux-arm64-gnu", "linux-x64-gnu"].map(platform => `omp-kit-v0.0.0-${platform}.tar.gz`)];
		const payloads = new Map(names.map(name => [name, `published bytes for ${name}\n`]));
		payloads.set("SHA256SUMS", names.map(name => `${new Bun.CryptoHasher("sha256").update(payloads.get(name)!).digest("hex")}  ${name}\n`).join(""));
		for (const [name, bytes] of payloads) writeFileSync(join(dist, name), bytes);
		const broken = names[2]!;
		const archives = new Set<string>();
		const { promise: allArchivesStarted, resolve: releaseDownloads } = Promise.withResolvers<void>();
		const server = Bun.serve({
			hostname: "127.0.0.1", port: Number(process.env.KIT_TEST_LOOPBACK_PORT ?? 0),
			async fetch(request) {
				const name = new URL(request.url).pathname.split("/").at(-1)!;
				if (name.endsWith(".tar.gz")) {
					archives.add(name);
					if (archives.size === 3) releaseDownloads();
					// A serial implementation cannot pass this control: all three archive requests must coexist.
					if (failure === "none") await allArchivesStarted;
				}
				if (failure === "http" && name === broken) return new Response("missing", { status: 404 });
				return new Response(failure === "bytes" && name === broken ? "tampered" : payloads.get(name));
			},
		});
		const curl = Bun.which("curl");
		if (!curl) throw new Error("curl is required for the release download contract");
		writeFileSync(join(bin, "curl"), `#!/bin/bash
args=()
for arg do
	case "$arg" in
		https://github.com/*) args+=("$RELEASE_TEST_URL/\${arg#https://github.com/}") ;;
		*) args+=("$arg") ;;
	esac
done
exec ${JSON.stringify(curl)} "\${args[@]}"
`);
		chmodSync(join(bin, "curl"), 0o755);
		try {
			const result = await runFixtureAsync(["bash", "-c", stagePrelude + downloadStage, "release-download-test", work], {
				cwd: ROOT, env: { ...process.env, TMPDIR: work, PATH: `${bin}:${process.env.PATH ?? ""}`, RELEASE_TEST_URL: server.url.origin }, floor_s: 10,
			});
			const stdout = new TextDecoder().decode(result.stdout);
			const stderr = new TextDecoder().decode(result.stderr);
			if (failure === "none") {
				expect(result.rc, stderr).toBe(0);
				expect(archives.size).toBe(3);
				for (const [name, bytes] of payloads) expect(readFileSync(join(work, "public", name), "utf8"), name).toBe(bytes);
				for (const name of payloads.keys()) expect(stdout).toContain(`public download ${name} took `);
			} else {
				expect(result.rc, stderr).toBe(4);
				expect(stderr).toContain(failure === "http" ? `public download of ${broken} failed (curl 22)` : `public ${broken} differs from the locally signed bytes`);
			}
		} finally {
			releaseDownloads();
			server.stop(true);
			rmSync(work, { recursive: true, force: true });
		}
	}, fixtureDeadlineS(20) * 1_000);
}

for (const mode of ["advisory-pending", "advisory-cancelled", "publisher-failed", "publisher-missing", "foreign-source"]) {
	test(`attestation completion waits only for the correct publisher: ${mode}`, async () => {
		const work = realpathSync(ownedTmp("release-poll", { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
		const bin = join(work, "bin");
		mkdirSync(bin);
		writeFileSync(join(bin, "gh"), `#!/bin/sh
case "$*" in
	"workflow run release.yml --repo fixture/release --ref v0.0.0 -f version=0.0.0 -f mode=local-attest -f base_tag=v0.0.1") exit 0 ;;
	"run list "*) echo 123 ;;
	*"--log-failed"*) echo "runner failed" ;;
	*"--job 321 --log"*) echo "PUBLISHED draft=false" ;;
	"run view "*)
		if [ ! -f "$RELEASE_TEST_WORK/polled" ]; then
			touch "$RELEASE_TEST_WORK/polled"
			job_status=in_progress; job_conclusion=''; run_status=in_progress; run_conclusion=''
		else
			job_status=completed; job_conclusion=success; run_status=completed; run_conclusion=cancelled
			case "$RELEASE_TEST_MODE" in
				advisory-pending) run_status=in_progress; run_conclusion='' ;;
				publisher-failed) job_conclusion=failure; run_status=in_progress; run_conclusion='' ;;
				publisher-missing) run_conclusion=success ;;
			esac
		fi
		name=attest-local; head="$RELEASE_TEST_SOURCE"
		case "$RELEASE_TEST_MODE:$job_status" in
			publisher-missing:completed) name=dispatch-long ;;
			foreign-source:completed) head=foreign ;;
		esac
		printf '{"headBranch":"v0.0.0","headSha":"%s","status":"%s","conclusion":"%s","jobs":[{"name":"%s","databaseId":321,"status":"%s","conclusion":"%s"}]}\\n' "$head" "$run_status" "$run_conclusion" "$name" "$job_status" "$job_conclusion" ;;
	*) exit 99 ;;
esac
`);
		writeFileSync(join(bin, "sleep"), '#!/bin/sh\nprintf "%s\\n" "$1" >>"$RELEASE_TEST_WORK/sleeps"\n');
		chmodSync(join(bin, "gh"), 0o755); chmodSync(join(bin, "sleep"), 0o755);
		try {
			const source = "a".repeat(40);
			const result = await runFixtureAsync(["bash", "-c", stagePrelude + "BASE_TAG=v0.0.1\nSOURCE=$RELEASE_TEST_SOURCE\n" + attestStage, "release-poll-test", work], {
				cwd: ROOT, env: { ...process.env, TMPDIR: work, PATH: `${bin}:${process.env.PATH ?? ""}`, RELEASE_TEST_WORK: work, RELEASE_TEST_MODE: mode, RELEASE_TEST_SOURCE: source }, floor_s: 10,
			});
			const stderr = new TextDecoder().decode(result.stderr);
			expect(readFileSync(join(work, "sleeps"), "utf8")).toBe("3\n");
			expect(result.rc, stderr).toBe(mode.startsWith("advisory-") ? 0 : 4);
			if (mode === "publisher-failed") expect(stderr).toContain("attest-local run 123 ended: completed failure");
			if (mode === "publisher-missing") expect(stderr).toContain("without an authoritative attest-local job");
			if (mode === "foreign-source") expect(stderr).toContain("wrong publication source");
			if (mode.startsWith("advisory-")) expect(new TextDecoder().decode(result.stdout)).toContain("PUBLISHED draft=false");
		} finally {
			rmSync(work, { recursive: true, force: true });
		}
	}, fixtureDeadlineS(20) * 1_000);
}

test("local-attest rejects an unbound published base before GitHub access", () => {
	const preflight = release.jobs["attest-local"]!.steps!.find(step => step.name?.startsWith("Require the tag ref"))!.run!;
	const command = 'gh() { printf "unexpected GitHub access\\n"; return 99; }\n' + preflight;
	const result = runFixture(["bash", "-c", command], { cwd: ROOT, env: { ...process.env,
		VERSION: "0.2.162", GITHUB_REF: "refs/tags/v0.2.162", BASE_TAG: "" }, floor_s: 10 });
	const output = new TextDecoder().decode(result.stdout) + new TextDecoder().decode(result.stderr);
	expect(result.rc, output).toBe(4);
	expect(output).toContain("allocated base_tag");
	expect(output).not.toContain("unexpected GitHub access");
});

// CHANGELOGCATCHUP1: releases cut without a promote get notes back one tag at a time from each tag's own bytes.
test("CHANGELOGCATCHUP1 catch-up gives each tag its own section, holding exactly its own fragments at cut-time bytes", () => {
	const { work, env, repo, git } = catchUpRepo("catchup-sections");
	mkdirSync(join(repo, "changelog.d"), { recursive: true });
	const fragment = (name: string, text: string) => writeFileSync(join(repo, "changelog.d", name), text);
	const release = (version: string, date: string) => {
		writeFileSync(join(repo, "package.json"), catchUpPackage(version));
		git(repo, ["add", "-A"]);
		git(repo, ["commit", "-qm", `release ${version}`], { GIT_COMMITTER_DATE: `${date}T12:00:00Z`, GIT_AUTHOR_DATE: `${date}T12:00:00Z` });
		git(repo, ["tag", `v${version}`]);
	};
	try {
		git(work, ["init", "-q", "-b", "main", repo]);
		writeFileSync(join(repo, "CHANGELOG.md"), "# Changelog\n\n## [Unreleased]\n\n## [1.0.0] - 2026-01-01\n\n### Changed\n\n- Base release.\n");
		release("1.0.0", "2026-01-01");
		fragment("a.md", "- A one.\n");
		fragment("gone.md", "- Shipped in 1.0.1, then deleted.\n");
		release("1.0.1", "2026-01-02");
		fragment("a.md", "- A one.\n- A two, appended for 1.0.2.\n");
		fragment("b.md", "### Fixed\n\n- B one.\n  - B detail.\n");
		rmSync(join(repo, "changelog.d/gone.md"));
		release("1.0.2", "2026-01-03");
		fragment("c.md", "### Removed\n\n- C one.\n");
		release("1.0.3", "2026-01-05");
		fragment("a.md", "- A one, edited after its cut.\n- A two, appended for 1.0.2.\n");
		fragment("b.md", "### Fixed\n\n- B one.\n  - B detail, rewritten after the 1.0.3 cut.\n");
		fragment("later.md", "- Landed after 1.0.3.\n");
		git(repo, ["add", "-A"]); git(repo, ["commit", "-qm", "later work"]);
		const peerC = "### Removed\n\n- C one, a peer's uncommitted edit.\n";
		fragment("c.md", peerC);
		fragment("peer.md", "- A peer's untracked fragment.\n");
		const head = git(repo, ["rev-parse", "HEAD"]);
		const out = join(work, "out");
		mkdirSync(out);
		const catchUp = (...args: string[]) => runFixture(["sh", join(ROOT, "scripts/release-notes.sh"), "catch-up", ...args], { cwd: repo, env, floor_s: 60 });
		const result = catchUp("--base-tag", "v1.0.0", "--through-tag", "v1.0.3", "--next-version", "1.0.4", "--output", out);
		const stdout = new TextDecoder().decode(result.stdout);
		expect(result.rc, new TextDecoder().decode(result.stderr)).toBe(0);
		const changelog = readFileSync(join(out, "CHANGELOG.md"), "utf8");
		expect(changelog).toBe(`# Changelog

## [Unreleased]

## [1.0.3] - 2026-01-05

### Removed

- C one.

## [1.0.2] - 2026-01-03

### Changed

- A two, appended for 1.0.2.

### Fixed

- B one.
  - B detail.

## [1.0.1] - 2026-01-02

### Changed

- A one.
- Shipped in 1.0.1, then deleted.

## [1.0.0] - 2026-01-01

### Changed

- Base release.
`);
		// Fully released head fragments are listed for deletion; a fragment with an entry edited after its cut, or
		// added after the last tag, or with a line rewritten after its cut, keeps them for the next release.
		expect(readFileSync(join(out, "delete.txt"), "utf8")).toBe("changelog.d/c.md\n");
		expect(readFileSync(join(out, "keep.txt"), "utf8")).toBe("changelog.d/a.md\t1 unreleased entry\nchangelog.d/b.md\t1 unreleased entry\nchangelog.d/later.md\t1 unreleased entry\n");
		expect(JSON.parse(readFileSync(join(out, "package.json"), "utf8")).version).toBe("1.0.4");
		expect(stdout).toContain("CATCHUP version=1.0.2 date=2026-01-03");
		expect(stdout).toContain("fragments=2 new_fragments=1 extended_fragments=1 entries=2");
		expect(stdout).toContain(`CATCHUP_TOTAL head=${head} versions=3 sections=3 entries=5 folded_fragments=4 folded_absent_at_head=1 delete=1 keep=3 package_version=1.0.3->1.0.4`);
		expect(readFileSync(join(repo, "changelog.d/c.md"), "utf8")).toBe(peerC);
		expect(readFileSync(join(repo, "CHANGELOG.md"), "utf8")).toContain("## [Unreleased]\n\n## [1.0.0]");
		expect(git(repo, ["status", "--porcelain"])).toBe("M changelog.d/c.md\n?? changelog.d/peer.md");
		expect(catchUp("--base-tag", "v1.0.0", "--through-tag", "v1.0.3").rc).toBe(0);
		expect(catchUp("--base-tag", "v1.0.0", "--through-tag", "v1.0.3", "--output", out).rc).not.toBe(0);
		const rebase = catchUp("--base-tag", "v1.0.1", "--through-tag", "v1.0.3");
		expect(rebase.rc).not.toBe(0);
		expect(new TextDecoder().decode(rebase.stderr)).toContain("must end at ## [1.0.1] (its newest released section is 1.0.0)");
	} finally { rmSync(work, { recursive: true, force: true }); }
}, fixtureDeadlineS(90) * 1_000);

for (const scenario of ["advance-ok", "advance-failed", "install-partial"] as const) {
	test(`verified release ${scenario} keeps install and guarded hosted-main advance independent`, () => {
		const f = releaseFixture(`nextver-${scenario}`, "1.2.4");
		const { work, repo } = f;
		const source = originMain(f);
		f.git(repo, "tag", "v1.2.4", source);
		f.git(repo, "push", "-q", "origin", "v1.2.4");
		writeFileSync(join(repo, "changelog.d/later.md"), "### Added\n\n- Landed after the tag.\n");
		publishEvidence(f);
		const prefix = join(work, "kit"), installMark = join(work, "installed");
		const trace = join(work, "hooks-ran");
		for (const name of ["pysafe.py", "kitlib_io.py"])
			cpSync(join(ROOT, "scripts", name), join(repo, "scripts", name));
		cpSync(process.env.RELEASE_LOCAL_MODULE ?? join(ROOT, "scripts", "release-local.sh"), join(repo, "scripts", "release-local.sh"));
		const hookFile = join(work, "pre-commit");
		writeFileSync(hookFile, `#!/bin/sh\ngit rev-parse HEAD >>${JSON.stringify(trace)}\n`);
		chmodSync(hookFile, 0o755);
		writeFileSync(join(repo, "scripts/install-commit-msg-bead.sh"), `#!/bin/sh\ncp -p ${JSON.stringify(hookFile)} "$1/.git/hooks/pre-commit"\n`);
		writeFileSync(join(repo, "scripts/install-pre-push-gate.sh"), "#!/bin/sh\nexit 0\n");
		// ADVANCEPR1: the advance opens its PR through RELEASE_PR_CMD only once install starts; the stub logs checkout and HEAD.
		const prLog = join(work, "pr.log");
		const prStub = join(work, "pr-stub");
		writeFileSync(prStub, `#!/bin/sh
[ "$1" = --bead ] && [ "$2" = ompkit-d8qic ] && [ "$3" = --slug ] && [ "$5" = --json ] || exit 97
for _ in $(seq ${Math.ceil(fixtureDeadlineS(5) * 10)}); do
  if [ -f ${JSON.stringify(installMark)} ]; then
    printf '%s\\t%s\\t%s\\n' "$PWD" "$(git rev-parse HEAD)" "$*" >>${JSON.stringify(prLog)}
    ${scenario === "advance-failed"
		? `echo '{"ok":false,"errors":[{"code":"PR_PUSH_REFUSED","message":"fixture refusal"}]}'; exit 2`
		: `echo '{"ok":true,"data":{"pr":{"number":1,"url":"https://example.invalid/pr/1"}}}'; exit 0`}
  fi
  sleep 0.1
done
echo "advance deadlocked with install" >&2
exit 9
`);
		chmodSync(prStub, 0o755);
		f.git(repo, "add", "changelog.d/later.md", "scripts/install-commit-msg-bead.sh", "scripts/install-pre-push-gate.sh");
		f.git(repo, "commit", "-qm", "land fixture hook providers after the tagged source");
		f.git(repo, "push", "-q", "origin", "main");
		const before = originMain(f);
		mkdirSync(join(prefix, "bin"), { recursive: true });
		writeFileSync(join(prefix, "bin/omp-kit"), `#!/bin/sh
case "$1" in
update)
  [ "$(git -C ${JSON.stringify(f.origin)} rev-parse main)" = ${before} ] || exit 7
  [ "$5" = 1.2.4 ] || exit 8
  : >${JSON.stringify(installMark)}
  ${scenario === "install-partial"
		? `echo '{"ok":false,"data":{"action":"PARTIAL","overall":"FAIL"},"errors":[{"code":"PENDING_RECOVERY"}]}'; exit 1`
		: `echo '{"ok":true,"data":{"action":"UPDATED","active_version":"1.2.4"}}'`} ;;
apply) echo '{"ok":true}' ;;
--version) echo 'omp-kit 1.2.4' ;;
*) exit 99 ;;
esac
`);
		chmodSync(join(prefix, "bin/omp-kit"), 0o755);
		const align = join(prefix, "releases/1.2.4/skills/fleet-restart/scripts");
		mkdirSync(align, { recursive: true });
		writeFileSync(join(align, "fleet_restart.py"), `print('{"ok":true,"version":"1.2.4","stale":[],"links":[{"ok":true}]}')\n`);
		const fixture = join(work, "verified.sh");
		writeFileSync(fixture, `set -euo pipefail
if [ "\${1:-}" = --advance-only ]; then exec /bin/bash "$FIXTURE_CUTTER" "$@"; fi
${releaseStage("ADVANCE_PENDING=0\n", "\nDRY_RUN=0")}
ROOT=$1; WORK=$2; STAGE_LOG="$WORK/stages"; : >"$STAGE_LOG"; CHILD=''
. "$ROOT/scripts/kitlib-tmp.sh"
${helperScript}
receipt() { printf 'fixture receipt: %s\\n' "$1"; }
VERSION=1.2.4; SOURCE=${source}; INSTALL=1; INSTALLED=0; INSTALL_PREFIX=${JSON.stringify(prefix)}
URL=fixture; RUN_ID=fixture
PUB="$WORK/public"; mkdir "$PUB"; DARWIN="omp-kit-v$VERSION-darwin-arm64-none.tar.gz"; : >"$PUB/release-index.json"; : >"$PUB/$DARWIN"
${releaseStage("RELEASED_AT=$(date +%s)\n", '\nif [ "$INSTALLED" = 1 ]; then\n')}
if [ "$INSTALLED" = 1 ]; then receipt installed "$URL" "$RUN_ID"; else receipt released "$URL" "$RUN_ID"; fi
`);
		const result = runFixture(["bash", fixture, repo, work], { cwd: repo, env: { ...f.env, TMPDIR: work,
			AGENT_NAME: "ReleaseFixture", RELEASE_PR_CMD: prStub, FIXTURE_CUTTER: join(repo, "scripts/release-local.sh") }, floor_s: 60 });
		const stdout = new TextDecoder().decode(result.stdout), stderr = new TextDecoder().decode(result.stderr);
		expect(result.rc, stdout + stderr).toBe(scenario === "install-partial" ? 4 : 0);
		expect(existsSync(installMark)).toBe(true);
		expect(f.git(repo, "rev-parse", "HEAD")).toBe(before);
		if (scenario === "install-partial") {
			expect(stderr).toContain("install update failed (rc 1)");
			const remedy = /not installed \(refusal above\); install it with: (\S+) update --apply --yes --version 1\.2\.4 --index (\/\S+) --archive (\/\S+)$/m.exec(stderr);
			expect(remedy?.[1]).toBe(`${prefix}/bin/omp-kit`);
			for (const asset of [remedy![2]!, remedy![3]!]) expect(existsSync(asset)).toBe(true);
			expect(stdout).not.toContain("fixture receipt: installed");
		} else {
			expect(stdout).toContain("installed 1.2.4; every profile link aligned");
			expect(stdout).toContain("fixture receipt: installed");
		}
		const pkg = JSON.parse(showMain(f, "package.json"));
		const receiptPath = /ADVANCE_RECEIPT: (\S+)/.exec(stderr)?.[1];
		expect(receiptPath, stderr).toBeDefined();
		const receipt = JSON.parse(readFileSync(receiptPath!, "utf8"));
		if (scenario === "advance-failed") {
			expect(stderr).toContain("ADVANCE_FAILED: v1.2.4 (rc 5)");
			expect(stderr).toContain("NEXT_VERSION_PR_REFUSED");
			expect(stderr).not.toContain("advance deadlocked with install");
			expect(originMain(f)).toBe(before);
			expect([pkg.version, pkg.omp.version]).toEqual(["1.2.4", "1.2.4"]);
			expect(showMain(f, "CHANGELOG.md")).not.toContain("## [1.2.4]");
			expect(receipt).toMatchObject({ phase: "advance", version: "1.2.4", source_sha: source, advanced: false, advance_rc: 5, next_version: null, advance_sha: null, failure_code: "NEXT_VERSION_PR_REFUSED", installed: true });
		} else {
			expect(stderr).toContain("NEXT_VERSION_PR_PENDING https://example.invalid/pr/1");
			expect(stderr).toContain("ADVANCE_FAILED: v1.2.4 (rc 3)");
			expect(stderr).not.toContain("advance deadlocked with install");
			expect(originMain(f)).toBe(before);
			expect([pkg.version, pkg.omp.version]).toEqual(["1.2.4", "1.2.4"]);
			expect(showMain(f, "CHANGELOG.md")).not.toContain("## [1.2.4]");
			const calls = readFileSync(prLog, "utf8").split("\n").filter(Boolean);
			expect(calls).toHaveLength(1);
			const [where, head, args] = calls[0]!.split("\t") as [string, string, string];
			expect(where).not.toBe(repo);
			expect(head).toMatch(/^[0-9a-f]{40}$/);
			expect(args).toContain("--bead ompkit-d8qic");
			expect(receipt).toMatchObject({ phase: "advance", version: "1.2.4", source_sha: source, advanced: false, advance_rc: 3, next_version: null, advance_sha: null, failure_code: "ADVANCE_FAILED", installed: scenario !== "install-partial" });
		}
	}, fixtureDeadlineS(90) * 1_000);
}

// ADVANCEREF1: the advance promotes SOURCE's fragment bytes; an unchanged one is deleted.
test("ADVANCEREF1 the advance promotes SOURCE's fragment bytes and keeps only post-cut entries", () => {
	const { work, env, repo, git } = catchUpRepo("advanceref");
	const origin = join(work, "origin.git");
	try {
		git(work, ["init", "-q", "--bare", "-b", "main", origin]);
		git(work, ["init", "-q", "-b", "main", repo]);
		for (const dir of ["scripts", "changelog.d"]) mkdirSync(join(repo, dir), { recursive: true });
		for (const name of ["release-notes.sh", "release-notes.ts", "stamp-release-line.sh", "kitlib-tmp.sh"]) cpSync(join(ROOT, "scripts", name), join(repo, "scripts", name));
		writeFileSync(join(repo, "README.md"), legacyReleaseReadme("1.2.4"));
		writeFileSync(join(repo, ".gitattributes"), "package.json export-subst\n");
		writeFileSync(join(repo, "package.json"), catchUpPackage("1.2.4").replace('"name": "fixture",', '"name": "fixture",\n  "source_revision": "$Format:%H$",'));
		writeFileSync(join(repo, "CHANGELOG.md"), "# Changelog\n\n## [Unreleased]\n\n## [1.2.3] - 2026-01-01\n\n### Changed\n\n- Base release.\n");
		writeFileSync(join(repo, "changelog.d/same.md"), "### Fixed\n\n- Unchanged since the cut.\n");
		writeFileSync(join(repo, "changelog.d/edited.md"), "### Changed\n\n- Shipped text.\n  - Shipped detail.\n- Also shipped.\n");
		git(repo, ["add", "."]); git(repo, ["commit", "-qm", "release 1.2.4"]);
		git(repo, ["remote", "add", "origin", origin]);
		git(repo, ["push", "-q", "origin", "main"]);
		const source = git(repo, ["rev-parse", "HEAD"]);
		git(repo, ["tag", "v1.2.4"]); git(repo, ["push", "-q", "origin", "v1.2.4"]);
		writeFileSync(join(repo, "changelog.d/edited.md"), "### Changed\n\n- Shipped text.\n  - Shipped detail, rewritten after the cut.\n- Also shipped.\n- Added after the cut.\n");
		git(repo, ["add", "."]); git(repo, ["commit", "-qm", "post-cut edit"]); git(repo, ["push", "-q", "origin", "main"]);
		const fixture = join(work, "advance.sh");
		writeFileSync(fixture, `set -euo pipefail
die() { echo "release-local: refused: $*" >&2; exit 4; }
say() { echo "== $*"; }
ROOT=$1; WORK=$2; STAGE_LOG="$WORK/stages"; : >"$STAGE_LOG"; CHILD=''
${helperScript}
${releaseStage("# NEXTVERSION1 (ompkit-d8qic", "\n# VERSIONSRC1")}
VERSION=1.2.4; SOURCE=${source}; INSTALLED=1; INSTALL_PREFIX=${JSON.stringify(join(work, "kit"))}
advance_next_version
`);
		const result = runFixture(["bash", fixture, repo, work], { cwd: repo, env: { ...env, TMPDIR: work, README_GATE: join(work, "no-readme-update-gate") }, floor_s: 180 });
		expect(result.rc, new TextDecoder().decode(result.stderr)).toBe(0);
		const show = (path: string) => git(origin, ["show", `refs/heads/main:${path}`]);
		expect(JSON.parse(show("package.json")).version).toBe("1.2.5");
		expect(show("package.json")).toContain('"source_revision": "$Format:%H$",');
		const changelog = show("CHANGELOG.md");
		const section = changelog.slice(changelog.indexOf("## [1.2.4] - "), changelog.indexOf("## [1.2.3]"));
		expect(section.slice(section.indexOf("\n"))).toBe("\n\n### Changed\n\n- Shipped text.\n  - Shipped detail.\n- Also shipped.\n\n### Fixed\n\n- Unchanged since the cut.\n\n");
		expect(changelog).not.toContain("after the cut");
		expect(git(origin, ["ls-tree", "-r", "--name-only", "refs/heads/main", "--", "changelog.d"])).toBe("changelog.d/edited.md");
		expect(show("changelog.d/edited.md")).toBe("### Changed\n\n- Shipped text.\n  - Shipped detail, rewritten after the cut.\n- Added after the cut.");
		expect(git(repo, ["status", "--porcelain"])).toBe("");
		expect(git(repo, ["rev-parse", "HEAD"])).toBe(git(origin, ["rev-parse", "refs/heads/main"]));
	} finally { rmSync(work, { recursive: true, force: true }); }
}, fixtureDeadlineS(180) * 1_000);

const handoffHelpers = releaseStage("HANDOFF_REFUSAL=''", "# Shared with the normal post-push readback.");
const handoffCiGate = releaseStage('if [ "$PREPARE_ONLY" = 1 ]; then\n\tci_out=', 'sh "$ROOT/scripts/release-preflight.sh" version');
const handoffVerdict = releaseStage('if [ "$PREPARE_ONLY" = 1 ]; then\n\t# A preparation never locks', "substep source.spawn-smoke");
const handoffEnv = `SHIP=(${packageTargets.join(" ")})
SOURCE=${"a".repeat(40)}; source_tree=${"b".repeat(40)}; VERSION=0.2.99; BASE_TAG=v0.2.98; CI_STATE=pending; VERDICT_STATE=pending
HANDOFF_DIR="$WORK/handoff"`;

test("RELEASEPREP1 a staged handoff is consumed byte-identically once and every changed package, rule or tag refuses reuse", async () => {
	const work = realpathSync(ownedTmp("releaseprep-handoff", { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
	const env = gitFixtureEnv(work);
	const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
	try {
		const script = `${stagePrelude}
${handoffHelpers}
${handoffEnv}
mkdir -p "$WORK/build/darwin-arm64-none" "$WORK/build/linux-arm64-gnu" "$WORK/build/linux-x64-gnu" "$WORK/unsigned"
for p in "\${SHIP[@]}"; do printf 'unsigned %s\\n' "$p" > "$WORK/build/$p/omp-kit-v$VERSION-$p.tar.gz"; done
printf '{"schema_version":1}\\n' > "$WORK/unsigned/release-index.json"
printf 'notes\\n' > "$WORK/release-notes.md"
printf '{"status":"PASS","counts":{}}\\n' > "$WORK/rule-gate.json"
printf 'selftest\\n' > "$WORK/rule-selftest.stdout"
handoff_write
handoff_check "$HANDOFF_DIR" || { echo "WRITE_REFUSED:$HANDOFF_REFUSAL"; exit 9; }
handoff_materialize
for p in "\${SHIP[@]}"; do cmp "$HANDOFF_DIR/omp-kit-v$VERSION-$p.tar.gz" "$WORK/build/$p/omp-kit-v$VERSION-$p.tar.gz" || exit 8; done
cmp "$HANDOFF_DIR/release-notes.md" "$WORK/release-notes.md" || exit 8
printf 'CONSUMED\\n'`;
		const result = await runFixtureAsync(["bash", "-c", script, "releaseprep-handoff", work], { cwd: ROOT, env, floor_s: 30 });
		expect(result.rc, decode(result.stderr)).toBe(0);
		expect(decode(result.stdout)).toContain("CONSUMED");
		const identityPath = join(work, "handoff/identity.json");
		const identity = JSON.parse(readFileSync(identityPath, "utf8"));
		expect(identity.source_sha).toBe("a".repeat(40));
		expect(identity.rule_gate_status).toBe("PASS");
		for (const platform of packageTargets) expect(identity.packages[platform].sha256).toMatch(/^[0-9a-f]{64}$/);

		const check = () => decode(runFixture(["bash", "-c", `${stagePrelude}
${handoffHelpers}
${handoffEnv}
if handoff_check "$HANDOFF_DIR"; then echo "ACCEPTED"; else echo "REFUSED:$HANDOFF_REFUSAL"; fi`, "releaseprep-check", work], { cwd: ROOT, env, floor_s: 30 }).stdout);
		expect(check()).toContain("ACCEPTED");
		const pkg = join(work, "handoff/omp-kit-v0.2.99-linux-arm64-gnu.tar.gz");
		const original = readFileSync(pkg);
		writeFileSync(pkg, Buffer.concat([original, Buffer.from("tampered\n")]));
		expect(check()).toContain("REFUSED:linux-arm64-gnu package digest differs");
		writeFileSync(pkg, original);
		expect(check()).toContain("ACCEPTED");
		const rulePath = join(work, "handoff/rule-gate.json");
		const rule = readFileSync(rulePath);
		writeFileSync(rulePath, '{"status":"PASS","counts":{"changed":true}}\n');
		expect(check()).toContain("REFUSED:rule-gate.json digest differs");
		writeFileSync(rulePath, rule);
		const failGate = '{"status":"FAIL","failures":["planted"]}\n';
		writeFileSync(rulePath, failGate);
		const digest = createHash("sha256").update(failGate).digest("hex");
		const withFail = { ...identity, rule_gate_status: "FAIL", files: { ...identity.files, "rule-gate.json": digest } };
		writeFileSync(identityPath, JSON.stringify(withFail));
		expect(check()).toContain("REFUSED:rule gate is not PASS");
		writeFileSync(rulePath, rule);
		writeFileSync(identityPath, JSON.stringify(identity));
		writeFileSync(identityPath, JSON.stringify({ ...identity, base_tag: "v0.2.101" }));
		expect(check()).toContain("REFUSED:base tag changed");
		writeFileSync(identityPath, JSON.stringify(identity));
		expect(check()).toContain("ACCEPTED");
	} finally { rmSync(work, { recursive: true, force: true }); }
}, fixtureDeadlineS(60) * 1_000);

test("RELEASEPREP1 prepare-only admits a pending CI and a denied CI refuses before any sign, tag or publish", async () => {
	const work = realpathSync(ownedTmp("releaseprep-gate", { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
	const env = gitFixtureEnv(work);
	const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
	const source = "c".repeat(40);
	try {
		mkdirSync(join(work, "root/scripts"), { recursive: true });
		const stub = (ciBody: string, verdictOut: string) => writeFileSync(join(work, "root/scripts/release-preflight.sh"), `#!/bin/sh
case "$1" in
ci) ${ciBody} ;;
verdict) printf '%s\\n' "${verdictOut}" ;;
*) printf 'unexpected check %s\\n' "$1" >&2; exit 2 ;;
esac
`);
		const run = (prepareOnly: number, body: string) => runFixture(["bash", "-c", `${stagePrelude}
${handoffHelpers}
ROOT="$WORK/root"; REPO=fixture/release; PREPARE_ONLY=${prepareOnly}; SOURCE=${source}; source_tree=${"d".repeat(40)}; CI_STATE=green; VERDICT_STATE=pass; SRC="$WORK/src"
${body}`, "releaseprep-gate", work], { cwd: ROOT, env, floor_s: 30 });
		const decoded = (result: { stdout: Uint8Array; stderr: Uint8Array }) => decode(result.stdout) + decode(result.stderr);

		stub('printf "CI_NOT_GREEN sha=%s run=1 status=in_progress conclusion=none\\n" "$3"; exit 1', "MISS");
		const pending = run(1, `${handoffCiGate}
echo "AFTER_GATE CI_STATE=$CI_STATE"`);
		expect(pending.rc, decoded(pending)).toBe(0);
		expect(decoded(pending)).toContain("prepare-only: hosted CI");
		expect(decoded(pending)).toContain("AFTER_GATE CI_STATE=pending");

		stub('printf "CI_NOT_GREEN sha=%s run=1 status=completed conclusion=failure\\n" "$3"; exit 1', "MISS");
		const denied = run(1, handoffCiGate);
		expect(denied.rc).toBe(4);
		expect(decoded(denied)).toContain("CI_NOT_GREEN");

		stub('printf "CI_NOT_GREEN sha=%s run=1 status=in_progress conclusion=none\\n" "$3"; exit 1', "MISS");
		const normalPending = run(0, handoffCiGate);
		expect(normalPending.rc).toBe(4);
		expect(decoded(normalPending)).toContain("CI_NOT_GREEN");

		stub('printf "CI_GREEN sha=%s run=1 conclusion=success\\n" "$3"; exit 0', "MISS");
		const prepareVerdict = run(1, handoffVerdict);
		expect(prepareVerdict.rc, decoded(prepareVerdict)).toBe(0);
		expect(decoded(prepareVerdict)).toContain("is pending");
		const normalVerdict = run(0, handoffVerdict);
		expect(normalVerdict.rc).toBe(4);
		expect(decoded(normalVerdict)).toContain("NOT_QUALIFIED");
	} finally { rmSync(work, { recursive: true, force: true }); }
}, fixtureDeadlineS(60) * 1_000);

test("RELEASEPREP1 prepare-only completes beside a pending CI and exits before sign with a complete handoff", async () => {
	const work = realpathSync(ownedTmp("releaseprep-stage", { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
	const env = gitFixtureEnv(work);
	try {
		// A stand-in source export carrying only the two scripts the prepare stage calls.
		const src = join(work, "src");
		mkdirSync(join(src, "scripts"), { recursive: true });
		writeFileSync(join(src, "scripts/release-notes.sh"), `#!/bin/sh
out=''
while [ "$#" -gt 0 ]; do [ "$1" = --output ] && out=$2; shift; done
printf 'notes for fixture\\n' >"$out"
`);
		writeFileSync(join(src, "scripts/ttsr-harness.ts"), `const args = process.argv.slice(2);
console.log(args.includes("--selftest") ? "selftest ok" : JSON.stringify({ status: "PASS", counts: {} }));
`);
		const script = `${stagePrelude}
${handoffHelpers}
ROOT="$WORK/root"; SRC="$WORK/src"; mkdir -p "$ROOT"
VERSION=0.2.99; BASE_TAG=v0.2.98; SOURCE=${"e".repeat(40)}; source_tree=${"f".repeat(40)}
SHIP=(${packageTargets.join(" ")}); CI_STATE=pending; VERDICT_STATE=pending; PREPARE_ONLY=1
HANDOFF_DIR="$WORK/handoff"
mkdir -p "$WORK/unsigned"
for p in "\${SHIP[@]}"; do mkdir -p "$WORK/build/$p"; printf 'unsigned %s\\n' "$p" > "$WORK/build/$p/omp-kit-v$VERSION-$p.tar.gz"; done
printf '{"schema_version":1}\\n' > "$WORK/unsigned/release-index.json"
${releaseStage('if [ "$PREPARE_ONLY" = 1 ]; then\n\tstage prepare-handoff', "# --------------------------------------------------------------------------------------------------- 3. sign")}
echo "REACHED_SIGN"`;
		const result = await runFixtureAsync(["bash", "-c", script, "releaseprep-stage", work], { cwd: ROOT, env, floor_s: 60 });
		const stdout = new TextDecoder().decode(result.stdout), stderr = new TextDecoder().decode(result.stderr);
		expect(result.rc, stderr).toBe(0);
		expect(stdout).toContain("prepared unsigned handoff at ");
		expect(stdout).toContain("(CI pending, verdict pending); stopping before sign, tag, draft and install");
		// The preparation stops before sign: the stage after it never runs.
		expect(stdout).not.toContain("REACHED_SIGN");
		expect(stdout).not.toContain("stage sign");
		const identity = JSON.parse(readFileSync(join(work, "handoff/identity.json"), "utf8"));
		expect(identity).toMatchObject({ ci_state: "pending", verdict_state: "pending", rule_gate_status: "PASS", base_tag: "v0.2.98" });
		for (const platform of packageTargets) expect(existsSync(join(work, "handoff", `omp-kit-v0.2.99-${platform}.tar.gz`))).toBe(true);
		expect(readFileSync(join(work, "handoff/release-notes.md"), "utf8")).toBe("notes for fixture\n");
	} finally { rmSync(work, { recursive: true, force: true }); }
}, fixtureDeadlineS(60) * 1_000);

test("REPROXM1-release release cut refuses to publish on REPRO_MISMATCH and publishes IDENTICAL", () => {
	const script = readFileSync(process.env.RELEASE_LOCAL_SCRIPT ?? join(ROOT, "scripts/release-local.sh"), "utf8");
	const from = script.indexOf("# ----------------------------------------------------------------- 4b. rule gate");
	const to = script.indexOf("# -------------------------------------------------------------------------------------------------- 7. attest", from), cut = script.slice(from, to);
	expect(from, "rule-gate marker").toBeGreaterThan(-1); expect(to).toBeGreaterThan(from);
	const run = (mode: "mismatch-json" | "nonzero" | "identical") => {
		const work = realpathSync(ownedTmp(`reproxm1-release-${mode}`, { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
		try {
			const bin = join(work, "bin"), root = join(work, "root"), dist = join(work, "dist"), assets = join(work, "assets"), source = "a".repeat(40), version = "0.0.0";
			for (const dir of [bin, root, dist, assets, join(work, "state"), join(root, "scripts")]) mkdirSync(dir, { recursive: true });
			const put = (name: string, body: string) => { const path = join(bin, name); writeFileSync(path, `#!/bin/sh\n${body}\n`); chmodSync(path, 0o755); return path; };
			const repro = put("repro-stub", `printf '%s\\n' "$*" >>"$FIXTURE_REPRO_LOG"; case "$FIXTURE_REPRO_MODE" in mismatch-json) printf '{"ok":false,"data":{"result":"REPRO_MISMATCH","class":"REPRO_MISMATCH"}}\\n' ;; nonzero) echo boom >&2; exit 7 ;; identical) printf '{"ok":true,"data":{"result":"IDENTICAL"}}\\n' ;; esac`);
			put("git", `printf '%s\\n' "$*" >>"$FIXTURE_GIT_LOG"; case " $* " in *" ls-remote --tags origin "*) exit 0 ;; *" push --porcelain origin "*) : >"$FIXTURE_PUSHED"; exit 0 ;; *" fetch --quiet origin "*) exit 0 ;; *) exit 97 ;; esac`);
			put("gh", `printf '%s\\n' "$*" >>"$FIXTURE_GH_LOG"; case "$1 $2" in
 "api repos/fixture/release/git/ref/tags/v$FIXTURE_VERSION") printf '{"object":{"type":"commit","sha":"%s"}}\\n' "$FIXTURE_SOURCE" ;;
 "release create") : ;; "release upload") cp "$4" "$FIXTURE_ASSETS/$(basename "$4")" ;;
 "release view") printf '{"isDraft":true,"assets":['; sep=''; for f in "$FIXTURE_ASSETS"/*; do [ -e "$f" ] || continue; printf '%s{"name":"%s","digest":"sha256:%s"}' "$sep" "$(basename "$f")" "$(shasum -a 256 "$f" | cut -d' ' -f1)"; sep=,; done; printf ']}\\n' ;;
 *) echo "unexpected gh $*" >&2; exit 97 ;; esac`);
			for (const name of ["release-preflight.sh", "release-train.sh"]) writeFileSync(join(root, "scripts", name), "#!/bin/sh\nexit 0\n");
			for (const name of ["SHA256SUMS","release-index.json","omp-kit-v0.0.0-darwin-arm64-none.tar.gz","omp-kit-v0.0.0-linux-arm64-gnu.tar.gz","omp-kit-v0.0.0-linux-x64-gnu.tar.gz"]) writeFileSync(join(dist, name), `fixture bytes for ${name}\n`);
			writeFileSync(join(work, "rule-gate.json"), '{"status":"PASS","counts":{}}\n'); writeFileSync(join(work, "release-notes.md"), "Fixture notes\n");
			const fixture = join(work, "cut.sh"), ghLog = join(work, "gh.log"), reproLog = join(work, "repro.log");
			writeFileSync(fixture, `${stagePrelude}
ROOT="$WORK/root"; SOURCE=${source}; BASE_TAG=v0.0.0; SHIP=(darwin-arm64-none linux-arm64-gnu linux-x64-gnu)
ADVANCE_ONLY=0; RESUME_FROM_DRAFT=0; RESUME_FROM_TAG=0; DRY_RUN=0; PREPARE_ONLY=0; EMERGENCY=0; INSTALL=0; USED_HANDOFF=1
STARTED=$(date +%s); NOTARY_ID=''; TAG_PUSH_SECONDS=''; PUSH_STARTED=''; INSTALLED=0; RELEASED_AT=''; NOTARY_ROUNDTRIP_SECONDS=''; HOTFIX_DECISION=''; EMERGENCY_MARKER=''; FLOOR_OUT=''; URL=''; RUN_ID=''
if [ "$ADVANCE_ONLY" = 0 ]; then
if [ "\${RESUME_FROM_DRAFT:-0}" = 0 ]; then
${cut}
echo PUBLISHED_FIXTURE
`);
			const env = { ...process.env, HOME: work, TMPDIR: work, XDG_STATE_HOME: join(work, "state"), PATH: `${bin}:${process.env.PATH ?? ""}`, FIXTURE_VERSION: version, FIXTURE_SOURCE: source,
				FIXTURE_ASSETS: assets, FIXTURE_GH_LOG: ghLog, FIXTURE_GIT_LOG: join(work, "git.log"), FIXTURE_PUSHED: join(work, "pushed"), FIXTURE_REPRO_LOG: reproLog, FIXTURE_REPRO_MODE: mode, OMP_KIT_REPRO_CHECK_CMD: repro };
			const result = runFixture(["bash", fixture, work], { cwd: work, env, floor_s: 30 });
			return { rc: result.rc, out: new TextDecoder().decode(result.stdout), err: new TextDecoder().decode(result.stderr), gh: existsSync(ghLog) ? readFileSync(ghLog, "utf8") : "",
				pushed: existsSync(join(work, "pushed")), repro: existsSync(reproLog) ? readFileSync(reproLog, "utf8") : "" };
		} finally { rmSync(work, { recursive: true, force: true }); }
	};
	for (const mode of ["mismatch-json", "nonzero"] as const) {
		const refused = run(mode);
		expect(refused.rc, refused.out + refused.err).toBe(4); expect(refused.err).toContain("REPRO_MISMATCH"); expect(refused.pushed).toBe(false); expect(refused.gh).toBe("");
		expect(refused.out).not.toContain("PUBLISHED_FIXTURE");
	}
	const control = run("identical");
	expect(control.rc, control.out + control.err).toBe(0); expect(control.err).not.toContain("REPRO_MISMATCH"); expect(control.pushed).toBe(true);
	expect(control.gh).toContain("release create"); expect(control.gh).toContain("release upload");
	expect(control.repro).toContain("--hosts studio,contabo-3 --json"); expect(control.out).toContain("repro check IDENTICAL");
}, fixtureDeadlineS(60) * 1_000);
