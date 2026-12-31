// OUTSIDERRUN1 (ompkit-6wdr6.8): release gate on the clean-room lifecycle.
// The fixture candidate is a small executable installed into the clean HOME; the gate creates the
// fresh project, clean environment and local origin/Board fixtures and runs every lifecycle step.
import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import {
	evaluateOutsiderLifecycleGate,
	OUTSIDER_LIFECYCLE_PLATFORMS,
	OUTSIDER_LIFECYCLE_STEPS,
	runOutsiderLifecycleGate,
	type LifecycleInstallHook,
	type OutsiderLifecyclePlatform,
	type PlatformLifecycleReceipt,
} from "../../scripts/outsider-lifecycle.ts";

afterAll(cleanupAllOwnedTmp);

const root = resolve(import.meta.dir, "../..");
const VERSION = "1.2.3";
const assetFor: Record<OutsiderLifecyclePlatform, { key: string; filename: string; os: string; arch: string; libc: string }> = {
	"darwin-arm64": { key: "darwin-arm64-none", filename: `omp-kit-v${VERSION}-darwin-arm64-none.tar.gz`, os: "darwin", arch: "arm64", libc: "none" },
	"linux-x64": { key: "linux-x64-gnu", filename: `omp-kit-v${VERSION}-linux-x64-gnu.tar.gz`, os: "linux", arch: "x64", libc: "gnu" },
};
const digest = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function candidateIndex(dir: string): { index: string; digests: Record<OutsiderLifecyclePlatform, string> } {
	mkdirSync(dir, { recursive: true });
	const assets: Record<string, unknown> = {};
	const digests = {} as Record<OutsiderLifecyclePlatform, string>;
	for (const platform of OUTSIDER_LIFECYCLE_PLATFORMS) {
		const asset = assetFor[platform];
		const archive = Buffer.from(`fixture ${platform} archive ${VERSION}\n`);
		const archivePath = join(dir, asset.filename);
		writeFileSync(archivePath, archive);
		digests[platform] = digest(archive);
		assets[asset.key] = {
			os: asset.os, arch: asset.arch, libc: asset.libc, filename: asset.filename,
			sha256: digests[platform], manifest_sha256: "a".repeat(64),
		};
	}
	const index = join(dir, "release-index.json");
	writeFileSync(index, JSON.stringify({ schema_version: 1, version: VERSION, source_tag: `v${VERSION}`, assets }) + "\n");
	return { index, digests };
}

const shellQuote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

function fixtureBinary(input: { platform: OutsiderLifecyclePlatform; log: string; fail: { command: string; rc: number; marker: string } | null }): string {
	const failure = (match: string, command: string) => {
		if (input.fail?.command !== command) return "";
		return `if ${match}; then printf '%s\\n' ${shellQuote(input.fail.marker)} >&2; exit ${input.fail.rc}; fi`;
	};
	return [
		"#!/bin/sh",
		`printf 'platform=${input.platform} home=%s pwd=%s args=%s\\n' "$HOME" "$PWD" "$*" >> ${shellQuote(input.log)}`,
		`if [ "$1" = "--version" ]; then printf 'omp-kit ${VERSION}\\n'; exit 0; fi`,
		failure('[ "$1" = "status" ]', "status"),
		failure('[ "$1" = "doctor" ]', "doctor"),
		failure('[ "$1" = "project" ] && [ "$2" = "add" ]', "project-add"),
		failure('[ "$1" = "preflight" ]', "preflight"),
		failure('[ "$1" = "land" ]', "land"),
		failure('[ "$1" = "verify" ]', "verify"),
		failure('[ "$1" = "update" ]', "update"),
		"exit 0",
		"",
	].join("\n");
}

function fixtureInstall(input: {
	rootLogs: string;
	failOn: OutsiderLifecyclePlatform | null;
	fail: { command: string; rc: number; marker: string } | null;
}): LifecycleInstallHook {
	return async context => {
		const fail = context.platform === input.failOn ? input.fail : null;
		const binary = fixtureBinary({ platform: context.platform, log: join(input.rootLogs, `${context.platform}.log`), fail });
		const releaseBin = join(context.prefix, "releases", context.version, "bin");
		const prefixBin = join(context.prefix, "bin");
		mkdirSync(releaseBin, { recursive: true });
		mkdirSync(prefixBin, { recursive: true });
		writeFileSync(join(releaseBin, "omp-kit"), binary, { mode: 0o755 });
		chmodSync(join(releaseBin, "omp-kit"), 0o755);
		// Symlink like the real installer's active release layout.
		symlinkSync(`../releases/${context.version}/bin/omp-kit`, join(prefixBin, "omp-kit"));
		writeFileSync(join(prefixBin, "br"), "#!/bin/sh\nif [ \"$1\" = \"create\" ]; then printf 'kit-1\\n'; fi\nexit 0\n", { mode: 0o755 });
		if (fail?.command === "commit") {
			const hook = join(context.project, ".git", "hooks", "pre-commit");
			mkdirSync(join(context.project, ".git", "hooks"), { recursive: true });
			writeFileSync(hook, `#!/bin/sh\nprintf '%s\\n' ${shellQuote(fail.marker)} >&2\nexit ${fail.rc}\n`, { mode: 0o755 });
			chmodSync(hook, 0o755);
		}
		return { rc: 0 };
	};
}

test("both platform controls (both-platform-controls; both-platforms-controls): valid candidate lifecycle passes on both platforms and retained result binds exact release version and digest", async () => {
	const owned = ownedTmp("outsider-release-control");
	try {
		const { index, digests } = candidateIndex(join(owned.path, "candidate"));
		const logs = join(owned.path, "logs");
		mkdirSync(logs);
		const workDir = join(owned.path, "gate-run");
		const out = join(owned.path, "retained.json");
		const result = await runOutsiderLifecycleGate({
			root, version: VERSION, index, workDir, out,
			deps: { install: fixtureInstall({ rootLogs: logs, failOn: null, fail: null }) },
		});
		expect(result.status, result.line).toBe("PASS");
		expect(result.failures).toEqual([]);
		expect(result.version).toBe(VERSION);
		expect(result.digests).toEqual(digests);
		const retained = JSON.parse(readFileSync(out, "utf8"));
		expect(retained).toMatchObject({ schema: "omp-kit.outsider-lifecycle-gate.v1", status: "PASS", version: VERSION, digests });
		expect(result.line).toContain(`version=${VERSION}`);
		for (const platform of OUTSIDER_LIFECYCLE_PLATFORMS) {
			const receipt = result.platforms[platform]!;
			expect(receipt.ok).toBe(true);
			expect(receipt.version).toBe(VERSION);
			expect(receipt.digest).toBe(digests[platform]);
			expect(receipt.install).toMatchObject({ ok: true, rc: 0, binary_version: `omp-kit ${VERSION}` });
			expect(receipt.steps.map(step => step.id)).toEqual([...OUTSIDER_LIFECYCLE_STEPS]);
			expect(receipt.steps.every(step => step.ok && step.rc === 0)).toBe(true);
			const log = readFileSync(join(logs, `${platform}.log`), "utf8");
			const home = join(workDir, platform, "home");
			const project = join(workDir, platform, "project");
			expect(log).toContain(`platform=${platform} home=${home} pwd=${project}`);
			expect(log).toContain("args=status --json");
			expect(log).toContain("args=doctor --json");
			expect(log).toContain("args=project add");
			expect(log).toContain("args=preflight commit --json");
			expect(log).toContain("args=land --paths index.ts");
			expect(log).toContain("args=verify kit-1 --export");
			expect(log).toContain(`args=update --plan --version ${VERSION}`);
			expect(log).not.toContain(`home=${process.env.HOME} `);
		}
	} finally {
		owned.cleanup();
	}
}, fixtureDeadlineS(120) * 1000);

const FAILURES = [
	{ command: "status", rc: 3, marker: "OMP_UNAVAILABLE: OMP executable not found on PATH" },
	{ command: "doctor", rc: 3, marker: "overall: FAIL" },
	{ command: "project-add", rc: 2, marker: "PROJECT_TURN_ON_UNCONFIGURED: no turn-on script configured" },
	{ command: "preflight", rc: 1, marker: "NOTHING_STAGED: the index has no staged change" },
	{ command: "commit", rc: 1, marker: "planted commit failure" },
	{ command: "land", rc: 1, marker: "SOURCE_ACT_REFUSED: SOURCE_AUTHORITY_INVALID" },
	{ command: "verify", rc: 2, marker: "VERIFY_REFUSED: planted lifecycle failure" },
	{ command: "update", rc: 2, marker: "LOCAL_SOURCE_REQUIRED: planted lifecycle failure" },
] as const;

test("lifecycle failure blocks (lifecycle-failure-blocks): planted clean-room failures identify the failing command and platform", async () => {
	const owned = ownedTmp("outsider-release-planted");
	try {
		for (const [index, failure] of FAILURES.entries()) {
			const failOn: OutsiderLifecyclePlatform = index % 2 === 0 ? "linux-x64" : "darwin-arm64";
			const caseDir = join(owned.path, `case-${index}`);
			const { index: releaseIndex } = candidateIndex(join(caseDir, "candidate"));
			const logs = join(caseDir, "logs");
			mkdirSync(logs, { recursive: true });
			const workDir = join(caseDir, "gate-run");
			const out = join(caseDir, "retained.json");
			const result = await runOutsiderLifecycleGate({
				root, version: VERSION, index: releaseIndex, workDir, out,
				deps: { install: fixtureInstall({ rootLogs: logs, failOn, fail: failure }) },
			});
			expect(result.status).toBe("FAIL");
			expect(result.line).toContain(`platform=${failOn}`);
			expect(result.line).toContain(`command=${failure.command}`);
			const match = result.failures.find(entry => entry.platform === failOn && entry.command === failure.command);
			expect(match, JSON.stringify(result.failures)).toBeDefined();
			expect(match!.rc).toBe(failure.rc);
			expect(match!.detail).toContain(failure.marker);
			const retained = JSON.parse(readFileSync(out, "utf8"));
			expect(retained.status).toBe("FAIL");
			expect(retained.failures[0]).toMatchObject({ platform: failOn, command: failure.command, rc: failure.rc });
			expect(JSON.stringify(retained.failures[0])).toContain(failure.marker);
			const failedReceipt = result.platforms[failOn]!;
			expect(failedReceipt.ok).toBe(false);
			expect(failedReceipt.failure).toMatchObject({ platform: failOn, command: failure.command, rc: failure.rc });
			expect(failedReceipt.steps.length).toBeLessThanOrEqual(OUTSIDER_LIFECYCLE_STEPS.length);
			const passedPlatform = OUTSIDER_LIFECYCLE_PLATFORMS.find(platform => platform !== failOn)!;
			expect(result.platforms[passedPlatform]!.ok).toBe(true);
		}
	} finally {
		owned.cleanup();
	}
}, fixtureDeadlineS(180) * 1000);

function syntheticReceipt(platform: OutsiderLifecyclePlatform, overrides: Partial<PlatformLifecycleReceipt> = {}): PlatformLifecycleReceipt {
	const steps = OUTSIDER_LIFECYCLE_STEPS.map(id => ({ id, argv: [id], rc: 0, ok: true, stdout_tail: "ok", stderr_tail: "" }));
	return {
		schema: "omp-kit.outsider-lifecycle.v1", platform, version: VERSION,
		asset: assetFor[platform].filename, digest: `${platform === "darwin-arm64" ? "1" : "2"}`.repeat(64),
		index_sha256: "3".repeat(64),
		install: { rc: 0, ok: true, binary_version: `omp-kit ${VERSION}`, detail: "" },
		steps, ok: true, failure: null, ...overrides,
	};
}

test("release gate refuses a missing platform, a wrong version and a wrong digest", () => {
	const darwin = syntheticReceipt("darwin-arm64");
	const linux = syntheticReceipt("linux-x64");
	const digests = { "darwin-arm64": darwin.digest, "linux-x64": linux.digest };
	const base = { version: VERSION, indexSha256: "3".repeat(64), digests, receipts: [darwin, linux] };
	expect(evaluateOutsiderLifecycleGate(base).status).toBe("PASS");
	expect(evaluateOutsiderLifecycleGate({ ...base, receipts: [darwin] })).toMatchObject({ status: "FAIL" });
	const wrongVersion = evaluateOutsiderLifecycleGate({ ...base, version: "1.2.4" });
	expect(wrongVersion.status).toBe("FAIL");
	expect(wrongVersion.failures.some(entry => entry.command === "receipt")).toBe(true);
	const wrongDigest = evaluateOutsiderLifecycleGate({ ...base, receipts: [darwin, syntheticReceipt("linux-x64", { digest: "f".repeat(64) })] });
	expect(wrongDigest.status).toBe("FAIL");
	expect(wrongDigest.line).toContain("platform=linux-x64");
});
