import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";

type Step = { name?: string; if?: string; run?: string; uses?: string; env?: Record<string, string>; with?: Record<string, unknown> };
type Job = { if?: string; environment?: string; needs?: string | string[]; "continue-on-error"?: boolean; permissions?: Record<string, string>; steps?: Step[]; uses?: string };
type Workflow = {
	"run-name"?: string;
	on: Record<string, { inputs?: Record<string, { default?: unknown; options?: string[] }> } | null>;
	permissions?: Record<string, string>;
	jobs: Record<string, Job>;
};
const root = resolve(import.meta.dir, "../..");
const workflow = (name: string) => Bun.YAML.parse(readFileSync(join(root, ".github/workflows", name), "utf8")) as Workflow;
const repository = "JYeswak/omp-kit-companion";
const sha = "a".repeat(40);
const version = "0.2.227-rehearsal.73.1";
const archive = `omp-kit-v${version}-darwin-arm64-none.tar.gz`;
const output = new TextDecoder();

test("same-repo reusable workflow token ceilings cover every callee job", () => {
	const files = readdirSync(join(root, ".github/workflows")).filter(name => /\.ya?ml$/.test(name)).sort();
	const workflows = new Map(files.map(name => [name, workflow(name)]));
	const failures: string[] = [];
	const levels: Readonly<Record<string, number>> = { none: 0, read: 1, write: 2 };
	const localPrefix = "./.github/workflows/";
	const mainPrefix = `${repository}/.github/workflows/`;
	let calls = 0;
	for (const [name, caller] of workflows) {
		for (const [jobName, job] of Object.entries(caller.jobs)) {
			const uses = job.uses;
			if (!uses) continue;
			const target = uses.startsWith(localPrefix) ? uses.slice(localPrefix.length)
				: uses.startsWith(mainPrefix) && uses.endsWith("@main") ? uses.slice(mainPrefix.length, -"@main".length)
				: undefined;
			if (!target) continue;
			calls++;
			const edge = `${name}:${jobName} -> ${target}`;
			const callee = workflows.get(target);
			const ceiling = job.permissions ?? caller.permissions;
			if (!callee || !Object.hasOwn(callee.on ?? {}, "workflow_call") || !ceiling) {
				failures.push(`${edge}: missing local reusable workflow or explicit token ceiling`);
				continue;
			}
			// GitHub checks the entire reusable graph before it considers a job's `if`.
			// Validate scope attenuation here; the existing actionlint gate validates inputs and secrets.
			for (const [nestedName, nested] of Object.entries(callee.jobs)) {
				for (const [scope, requested] of Object.entries(nested.permissions ?? callee.permissions ?? {})) {
					const allowed = ceiling[scope] ?? "none";
					if (!(requested in levels && allowed in levels) || levels[allowed]! < levels[requested]!) {
						failures.push(`${edge}:${nestedName} requests ${scope}: ${requested}, only allowed ${scope}: ${allowed}`);
					}
				}
			}
		}
	}
	expect(calls).toBeGreaterThan(0);
	expect(failures).toEqual([]);
});

// Stub the external Apple and packaging commands only. Bash executes the real signer,
// including flag checks, input handling, the command argument contracts and cleanup.
const tools = `#!/usr/bin/env bun
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
const [tool, ...args] = process.argv.slice(2);
const arg = flag => args[args.indexOf(flag) + 1];
const fixture = process.env.SIGNING_FIXTURE;
if (tool === "uname") { console.log(args[0] === "-s" ? "Darwin" : "arm64"); process.exit(0); }
appendFileSync(join(fixture, "argv"), JSON.stringify([tool, ...args]) + "\\n");
switch (tool) {
  case "base64": {
    if (args[0] !== "-D") process.exit(2);
    const encoded = await new Response(Bun.stdin.stream()).text();
    process.stdout.write(Buffer.from(encoded.trim(), "base64"));
    break;
  }
  case "openssl": console.log("f".repeat(64)); break;
  case "security":
    if (args[0] === "create-keychain") writeFileSync(args.at(-1), "disposable test keychain");
    // The runner's existing user search list; the space proves the save and restore keep whole paths.
    if (args[0] === "list-keychains" && !args.includes("-s")) console.log('    "/fixture/login keychain.keychain-db"');
    if (args[0] === "import" && readFileSync(args[1], "utf8") !== "fixture identity") process.exit(3);
    if (args[0] === "find-identity") console.log('  1) ' + 'b'.repeat(40) + ' "Developer ID Application: Joshua Nowak (XGL9CXRCT5)"');
    break;
  case "python3":
    if (args[1] === "prepare") {
      const member = join(arg("--out"), "bin/omp-kit");
      mkdirSync(dirname(member), { recursive: true });
      writeFileSync(member, "fixture executable");
      console.log(JSON.stringify({ members: [{ path: "bin/omp-kit", identifier: "ai.zeststream.omp-kit" }] }));
    } else if (args[1] === "repack") writeFileSync(arg("--out-archive"), "signed fixture");
    else if (args[1] !== "verify") process.exit(2);
    break;
  case "codesign": break;
  case "ditto": writeFileSync(args.at(-1), "fixture zip"); break;
  case "xcrun":
    if (readFileSync(arg("--key"), "utf8").trim() !== "fixture notary credential") process.exit(3);
    console.log(JSON.stringify({ id: "submission-fixture", status: process.env.NOTARY_STATUS }));
    break;
  default: process.exit(2);
}
`;

async function signFixture(mode: string, notary: string, approved = sha, signerArgs: string[] = []) {
	const work = ownedTmp("release-signer-fixture", { autoCleanup: false });
	const dir = work.path;
	try {
		const bin = join(dir, "bin");
		const runner = join(dir, "runner");
		const dispatcher = join(dir, "external-tool.ts");
		mkdirSync(bin);
		mkdirSync(runner);
		mkdirSync(join(dir, "qualified"));
		writeFileSync(dispatcher, tools, { mode: 0o700 });
		for (const name of ["uname", "base64", "openssl", "security", "python3", "codesign", "ditto", "xcrun"]) {
			writeFileSync(join(bin, name), `#!/bin/sh\nexec "$FIXTURE_BUN" "$FIXTURE_DISPATCHER" ${name} "$@"\n`, { mode: 0o700 });
		}
		writeFileSync(join(dir, "qualified", "release-index.json"), JSON.stringify({ assets: { "darwin-arm64-none": { filename: archive } } }));
		const env = { ...process.env, PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`, SIGNING_FIXTURE: dir, NOTARY_STATUS: notary,
			FIXTURE_BUN: process.execPath, FIXTURE_DISPATCHER: dispatcher,
			GITHUB_ACTIONS: "true", RUNNER_ENVIRONMENT: "github-hosted", GITHUB_REF: "refs/heads/main", GITHUB_REPOSITORY: repository,
			GITHUB_RUN_ID: "73", GITHUB_RUN_ATTEMPT: "1", RUNNER_TEMP: runner, GITHUB_SHA: sha, APPROVED_SHA: approved,
			VERSION: version, SIGNING_MODE: mode, RELEASE_ON_GREEN: "false",
			APPLE_DEVELOPER_ID_P12_B64: Buffer.from("fixture identity").toString("base64"), APPLE_DEVELOPER_ID_P12_PASSWORD: "fixture export passphrase",
			APPLE_NOTARY_KEY: "fixture notary credential", APPLE_NOTARY_KEY_ID: "fixture-id", APPLE_NOTARY_ISSUER_ID: "fixture-owner",
		};
		const run = await runFixtureAsync(["bash", join(root, "scripts/sign-qualified-darwin.sh"), ...signerArgs], { cwd: dir, env, floor_s: 15 });
		const argv = join(dir, "argv");
		const calls: string[][] = existsSync(argv) ? readFileSync(argv, "utf8").trim().split("\n").map(row => JSON.parse(row)) : [];
		const path = join(dir, "notarization-proof", "apple-notary.json");
		const proof: unknown = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null;
		return { rc: run.rc, output: output.decode(run.stderr), calls, proof, archived: existsSync(join(dir, "notarized", archive)),
			credentialsRemain: existsSync(join(runner, "kit-developer-id-73-1")), keychain: join(runner, "kit-developer-id-73-1", "signing.keychain-db") };
	} finally { work.cleanup(); }
}

test("runner signer refuses non-Accepted notarization and cleans the isolated keychain", async () => {
	const result = await signFixture("signer-rehearsal", "Invalid");
	expect(result.rc, result.output).toBe(4);
	expect(result.output).toContain("Apple did not accept notarization");
	expect(result.calls.some(call => call[0] === "security" && call[1] === "delete-keychain")).toBe(true);
	expect(result.proof).toBeNull();
	expect(result.archived).toBe(false);
	expect(result.credentialsRemain).toBe(false);
}, fixtureDeadlineS(30) * 1000);

test("control signer argv preserves the approved identity, entitlements and Apple request", async () => {
	const result = await signFixture("signer-rehearsal", "Accepted");
	expect(result.rc, result.output).toBe(0);
	expect(result.proof).toEqual({ id: "submission-fixture", status: "Accepted" });
	expect(result.archived).toBe(true);
	expect(result.credentialsRemain).toBe(false);
	const security = result.calls.filter(call => call[0] === "security");
	expect(security.map(call => call[1])).toEqual([
		"create-keychain", "unlock-keychain", "set-keychain-settings", "list-keychains", "list-keychains", "import",
		"set-key-partition-list", "find-identity", "list-keychains", "lock-keychain", "delete-keychain",
	]);
	// Release run 51892477611: codesign could not reach the private key until the keychain is on the user
	// search list. It must be put there, ahead of the saved list, before the identity is imported or used,
	// and the saved list (a path with a space) must come back whole before the keychain is deleted.
	const listed = ["security", "list-keychains", "-d", "user", "-s", result.keychain, "/fixture/login keychain.keychain-db"];
	const restored = ["security", "list-keychains", "-d", "user", "-s", "/fixture/login keychain.keychain-db"];
	const at = (call: string[]) => result.calls.findIndex(row => JSON.stringify(row) === JSON.stringify(call));
	expect(at(listed)).toBeGreaterThan(-1);
	expect(at(listed)).toBeLessThan(result.calls.findIndex(call => call[0] === "security" && call[1] === "import"));
	expect(at(restored)).toBeGreaterThan(at(listed));
	expect(at(restored)).toBeLessThan(result.calls.findIndex(call => call[0] === "security" && call[1] === "delete-keychain"));
	const signing = result.calls.filter(call => call[0] === "codesign" && call[1] === "--force");
	expect(signing).toHaveLength(1);
	expect(signing[0]).toEqual(expect.arrayContaining(["--identifier", "ai.zeststream.omp-kit", "--entitlements", "qualified/entitlements.plist", "runtime", "--timestamp"]));
	expect(result.calls.find(call => call[0] === "xcrun")).toEqual(expect.arrayContaining(["notarytool", "submit", "--key", "--key-id", "--issuer", "--wait", "--timeout", "30m"]));
}, fixtureDeadlineS(30) * 1000);

test("signer preflight signs one copied binary and reads notary history without submitting or packaging", async () => {
	const result = await signFixture("signer-rehearsal", "Accepted", sha, ["--preflight"]);
	expect(result.rc, result.output).toBe(0);
	expect(result.output).toContain("sign-qualified-darwin: preflight: sign a copied small binary and verify the signature");
	const signing = result.calls.filter(call => call[0] === "codesign" && call[1] === "--force");
	expect(signing).toHaveLength(1);
	expect(signing[0]).toEqual(expect.arrayContaining(["--keychain", result.keychain, "--options", "runtime", "--timestamp"]));
	expect(signing[0]!.at(-1)).toEndWith("/preflight-true");
	expect(result.calls.filter(call => call[0] === "codesign" && call[1] === "--verify")).toEqual([
		["codesign", "--verify", "--strict", signing[0]!.at(-1)!],
	]);
	const notary = result.calls.filter(call => call[0] === "xcrun");
	expect(notary).toHaveLength(1);
	expect(notary[0]).toEqual(expect.arrayContaining(["notarytool", "history", "--key", "--key-id", "fixture-id", "--issuer", "fixture-owner"]));
	expect(notary[0]).not.toContain("submit");
	expect(result.calls.some(call => call[0] === "python3" || call[0] === "ditto")).toBe(false);
	expect(result.calls).toContainEqual(["security", "list-keychains", "-d", "user", "-s", "/fixture/login keychain.keychain-db"]);
	expect(result.proof).toBeNull();
	expect(result.archived).toBe(false);
	expect(result.credentialsRemain).toBe(false);
}, fixtureDeadlineS(30) * 1000);

test("release.yml has only a manual trigger and defaults to local-attest", () => {
	const { on } = workflow("release.yml");
	expect(Object.keys(on)).toEqual(["workflow_dispatch"]);
	const mode = on.workflow_dispatch!.inputs!.mode!;
	expect(mode.default).toBe("local-attest");
	expect(mode.options).toEqual(["local-attest", "ci-pipeline", "signer-rehearsal"]);
});

test("signer rehearsal can qualify and notarize but cannot invoke publication jobs", () => {
	const { jobs } = workflow("release.yml");
	const rehearsalJobs = ["validate-tag", "signer-preflight", "native-candidate", "notarize-qualified"];
	expect(Object.entries(jobs).filter(([, job]) => job.if?.includes("inputs.mode == 'signer-rehearsal'")).map(([name]) => name))
		.toEqual(rehearsalJobs);
	for (const [name, job] of Object.entries(jobs)) {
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
		} else if (rehearsalJobs.includes(name)) {
			expect(Object.values(job.permissions ?? {})).not.toContain("write");
			expect(job.environment).toBe(name === "notarize-qualified" || name === "signer-preflight" ? "release-signing" : undefined);
		} else expect(job.if ?? "").toContain("inputs.mode == 'ci-pipeline' &&");
	}
	const signer = jobs["notarize-qualified"]!;
	expect(signer.if).toContain("github.ref_protected");
	expect(signer.if).toContain("inputs.sha == github.sha");
	const uploads = signer.steps!.filter(step => step.uses?.startsWith("actions/upload-artifact@"));
	expect(uploads.map(step => [step.if, step.with?.path])).toEqual([
		["inputs.mode == 'ci-pipeline'", "notarized/"],
		["inputs.mode == 'ci-pipeline'", "notarization-proof/notarization.json"],
		["inputs.mode == 'signer-rehearsal'", "notarization-proof/"],
	]);
});

test("attestation tag ref keeps Apple access separate from tag signing and attestation", () => {
	const jobs = workflow("release.yml").jobs;
	expect(Object.entries(jobs).filter(([, job]) => job.environment === "release-signing").map(([name]) => name)).toEqual(["signer-preflight", "notarize-qualified"]);
	expect(jobs["validate-tag"]?.steps?.find(step => step.name?.includes("execution authority"))?.run).toContain('"$GITHUB_REF" == "refs/tags/v$VERSION" && "$GITHUB_SHA" == "$SOURCE_SHA"');
	expect(jobs["attest-local"]?.if).toStartWith("inputs.mode == 'local-attest' &&");
	for (const name of ["attest", "attest-index"]) {
		expect(jobs[name]?.permissions?.attestations).toBe("write");
		expect(jobs[name]?.if).toContain("inputs.mode == 'ci-pipeline'");
	}
});

test("control attestation verifier admits only the exact rehearsal and never uploads signed bytes", () => {
	const release = workflow("release.yml");
	const signer = release.jobs["notarize-qualified"]!;
	expect(release["run-name"]).toContain("inputs.mode == 'signer-rehearsal' && 'signer-rehearsal'");
	expect(Object.entries(release.jobs).filter(([, job]) => job.if?.includes("inputs.mode == 'signer-rehearsal'")).map(([name]) => name)).toEqual([
		"validate-tag", "signer-preflight", "native-candidate", "notarize-qualified",
	]);
	expect(signer.needs).toEqual(["validate-tag", "native-candidate"]);
	// The preflight holds Apple credentials under the same main-only gate, uploads nothing, always cleans up,
	// and the long qualification waits for it whenever it runs.
	const preflight = release.jobs["signer-preflight"]!;
	expect(preflight.needs).toBe("validate-tag");
	expect(preflight.if).toBe(signer.if);
	expect(preflight.steps!.some(step => step.uses?.startsWith("actions/upload-artifact@"))).toBe(false);
	const check = preflight.steps!.find(step => step.run === "bash scripts/sign-qualified-darwin.sh --preflight")!;
	expect(Object.values(check.env!).filter(value => value.includes("secrets.")).sort()).toEqual([
		"${{ secrets.APPLE_DEVELOPER_ID_P12_B64 }}", "${{ secrets.APPLE_DEVELOPER_ID_P12_PASSWORD }}", "${{ secrets.APPLE_NOTARY_KEY }}",
	]);
	expect(preflight.steps!.find(step => step.run?.endsWith("--cleanup"))?.if).toBe("always()");
	const candidate = release.jobs["native-candidate"]!;
	expect(candidate.needs).toEqual(["validate-tag", "signer-preflight"]);
	expect(candidate.if).toContain("needs.signer-preflight.result == 'success' || needs.signer-preflight.result == 'skipped'");
	expect(signer.if).toContain("github.ref_protected");
	expect(signer.if).toContain("inputs.sha == github.sha");
	const sign = signer.steps!.find(step => step.name?.startsWith("Sign and notarize"))!;
	expect(Object.values(sign.env!).filter(value => value.includes("secrets.")).sort()).toEqual([
		"${{ secrets.APPLE_DEVELOPER_ID_P12_B64 }}", "${{ secrets.APPLE_DEVELOPER_ID_P12_PASSWORD }}", "${{ secrets.APPLE_NOTARY_KEY }}",
	]);
	expect(signer.steps!.find(step => step.run?.endsWith("--cleanup"))?.if).toBe("always()");
	expect(signer.steps!.find(step => step.with?.path === "notarized/")?.if).toBe("inputs.mode == 'ci-pipeline'");
	expect(signer.steps!.find(step => step.with?.path === "notarization-proof/")?.if).toBe("inputs.mode == 'signer-rehearsal'");
	expect(signer.steps!.find(step => step.name?.startsWith("Independently verify"))?.run).toContain("Notarized Developer ID");
});

test("publish status ordering makes immutable readback, not dispatch, the producer", () => {
	const jobs = workflow("release-train.yml").jobs;
	const writes = Object.entries(jobs).flatMap(([name, job]) => (job.steps ?? []).filter(step => step.run?.includes("context=release-published")).map(step => ({ name, step })));
	expect(writes.map(write => write.name)).toEqual(["verify-published"]);
	const verify = jobs["verify-published"]!;
	expect(verify.needs).toBe("publish");
	const readback = verify.steps!.findIndex(step => step.run?.includes("scripts/verify-published.ts"));
	expect(readback).toBeGreaterThanOrEqual(0);
	expect(verify.steps!.indexOf(writes[0]!.step)).toBeGreaterThan(readback);
	expect(writes[0]?.step.if).toContain("steps.publication.outcome == 'success'");
});

test("control publish status permissions derives authority from the immutable product source and a verified release ID", () => {
	const jobs = workflow("release-train.yml").jobs;
	const verify = jobs["verify-published"]!;
	const producer = verify.steps!.find(step => step.run?.includes("scripts/verify-published.ts"))!;
	const status = verify.steps!.find(step => step.run?.includes("context=release-published"))!;
	expect(verify.permissions?.statuses).toBe("write");
	expect(verify.steps![0]?.with?.ref).toBe("${{ github.sha }}");
	expect(producer.env?.SOURCE_SHA).toBe("${{ needs.publish.outputs.sha }}");
	expect(status.env?.RELEASE_ID).toBe("${{ steps.publication.outputs.release_id }}");
	expect(status.if?.split(" && ")).toEqual([
		"vars.OMP_KIT_RELEASE_ON_GREEN == 'true'", "needs.publish.outputs.hosted_signing == 'true'", "steps.publication.outcome == 'success'",
	]);
	const notes = workflow("release.yml").jobs["validate-tag"]?.steps?.find(step => step.with?.path === "selection/");
	expect(notes?.if).toBe("inputs.mode == 'ci-pipeline' && inputs.certified_run_id == '' && !inputs.rehearsal");
});

test("signing off refuses credentials and rehearsal rejects an unapproved SHA before using them", async () => {
	for (const [mode, approved, reason] of [["ci-pipeline", sha, "hosted production signing is off"],
		["signer-rehearsal", "b".repeat(40), "rehearsal requires the exact approved main SHA"]] as const) {
		const result = await signFixture(mode, "Accepted", approved);
		expect(result.rc, result.output).toBe(4);
		expect(result.output).toContain(reason);
		expect(result.calls).toEqual([]);
		expect(result.archived).toBe(false);
		expect(result.credentialsRemain).toBe(false);
	}
}, fixtureDeadlineS(20) * 1000);
