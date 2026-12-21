import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { lineCount, moduleSizeFinding } from "../../scripts/module-size-check.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { qualifyReleaseRepro } from "../../src/pipeline-release-receipt.ts";
import type * as KitUpdateJob from "../../src/kit-update-job.ts";

const kitUpdatePath = "src/kit-update-job.ts";
const checkout = resolve(import.meta.dir, "../..");
const modulePath = process.env["CONVEYOR_PARENT_MODULE"] ?? join(checkout, kitUpdatePath);
// The plant selects the parent's existing pollPublishedRelease at runtime.
const { pollPublishedRelease } = (await import(modulePath)) as typeof KitUpdateJob;

const version = "1.2.4";
const repo = "fixture/kit";
const platform = "darwin-arm64-none";
const asset = `omp-kit-v${version}-${platform}.tar.gz`;
const sourceSha = "a".repeat(40);
const artifactBytes = "identical signed artifact bytes";
const sha = (bytes: string | Uint8Array) => createHash("sha256").update(bytes).digest("hex");

/** A release-cut receipt as scripts/release-local.sh writes it for one published version. */
function writeReceipt(path: string, overrides: Record<string, unknown> = {}): void {
	writeFileSync(path, JSON.stringify({
		schema_version: 1, phase: "released", installed: false, version,
		source_sha: sourceSha, release_url: `https://github.com/${repo}/releases/tag/v${version}`,
		attest_run_id: "123", sha256: { [asset]: sha(artifactBytes) }, ...overrides,
	}));
}

function installSymlink(prefix: string, installed: string): void {
	mkdirSync(join(prefix, "bin"), { recursive: true });
	mkdirSync(join(prefix, "releases", installed, "bin"), { recursive: true });
	symlinkSync(`../releases/${installed}/bin/omp-kit`, join(prefix, "bin", "omp-kit"));
}

function withPollEnv(run: () => Promise<void>): Promise<void> {
	const savedPoll = process.env.OMP_KIT_UPDATE_POLL, savedRepo = process.env.OMP_KIT_UPDATE_REPO;
	process.env.OMP_KIT_UPDATE_POLL = "github";
	process.env.OMP_KIT_UPDATE_REPO = repo;
	return run().finally(() => {
		if (savedPoll === undefined) delete process.env.OMP_KIT_UPDATE_POLL; else process.env.OMP_KIT_UPDATE_POLL = savedPoll;
		if (savedRepo === undefined) delete process.env.OMP_KIT_UPDATE_REPO; else process.env.OMP_KIT_UPDATE_REPO = savedRepo;
	});
}

/** Drive pollPublishedRelease over the fixture release; a callback path controls the downloaded bytes and receipt. */
async function pollRelease(prefix: string, stateRoot: string, receiptPath: string | undefined,
	options: { archive?: string; indexDigest?: string } = {}) {
	const archive = options.archive ?? artifactBytes;
	const calls: string[][] = [];
	let bundleFetches = 0;
	const tuple = await pollPublishedRelease(prefix, stateRoot, { os: "darwin", arch: "arm64", libc: "none" }, {
		releaseReceiptPath: receiptPath,
		exec: async argv => {
			calls.push([...argv]);
			if (argv[2] === "view") return { exit: 0, stdout: `v${version}\n`, stderr: "" };
			const dir = argv[argv.indexOf("--dir") + 1]!;
			const pattern = argv[argv.indexOf("--pattern") + 1]!;
			mkdirSync(dir, { recursive: true });
			if (pattern === "release-index.json") {
				writeFileSync(join(dir, "release-index.json"), JSON.stringify({ schema_version: 1, version, source_tag: `v${version}`, assets: {
					[platform]: { os: "darwin", arch: "arm64", libc: "none", filename: asset,
						sha256: options.indexDigest ?? sha(archive), manifest_sha256: "b".repeat(64) },
				} }));
			} else {
				writeFileSync(join(dir, pattern), archive);
			}
			return { exit: 0, stdout: "", stderr: "" };
		},
		fetchBundle: async () => { bundleFetches++; return Buffer.from('{"fixture":true}\n'); },
	});
	return { tuple, calls, bundleFetches };
}

test("conveyor release_repro CONTROL", async () => {
	const tmp = ownedTmp("release-repro-control");
	try {
		const receiptPath = join(tmp.path, `release-local-v${version}-released.json`);
		writeReceipt(receiptPath);
		const exact = qualifyReleaseRepro({ receiptPath, version, repo, platform, archiveFilename: asset, archive: Buffer.from(artifactBytes) });
		expect(exact).toEqual({ ok: true, version, sourceSha, platform, artifact: { filename: asset, sha256: sha(artifactBytes) } });
		// Missing receipt refuses.
		expect(qualifyReleaseRepro({ receiptPath: join(tmp.path, "absent.json"), version, repo, platform, archiveFilename: asset,
			archive: Buffer.from(artifactBytes) })).toMatchObject({ ok: false, code: "RELEASE_RECEIPT_MISSING" });
		// An interrupted signing/notary stage leaves a draft or unattested receipt; it refuses.
		const draftPath = join(tmp.path, "draft.json");
		writeReceipt(draftPath, { phase: "draft" });
		expect(qualifyReleaseRepro({ receiptPath: draftPath, version, repo, platform, archiveFilename: asset,
			archive: Buffer.from(artifactBytes) })).toMatchObject({ ok: false, code: "RELEASE_RECEIPT_UNSIGNED" });
		const unattestedPath = join(tmp.path, "unattested.json");
		writeReceipt(unattestedPath, { attest_run_id: "" });
		expect(qualifyReleaseRepro({ receiptPath: unattestedPath, version, repo, platform, archiveFilename: asset,
			archive: Buffer.from(artifactBytes) })).toMatchObject({ ok: false, code: "RELEASE_RECEIPT_UNSIGNED" });
		// A stale version or commit refuses.
		const stalePath = join(tmp.path, "stale.json");
		writeReceipt(stalePath, { version: "1.2.3" });
		expect(qualifyReleaseRepro({ receiptPath: stalePath, version, repo, platform, archiveFilename: asset,
			archive: Buffer.from(artifactBytes) })).toMatchObject({ ok: false, code: "RELEASE_RECEIPT_STALE" });
		expect(qualifyReleaseRepro({ receiptPath, version, repo, platform, archiveFilename: asset,
			archive: Buffer.from(artifactBytes), expectedSourceSha: "c".repeat(40) })).toMatchObject({ ok: false, code: "RELEASE_RECEIPT_STALE" });
		// One mutated host-specific byte refuses before any activation.
		expect(qualifyReleaseRepro({ receiptPath, version, repo, platform, archiveFilename: asset,
			archive: Buffer.from("mutated signed artifact bytes!") })).toMatchObject({ ok: false, code: "RELEASE_REPRO_MISMATCH" });
		// A different platform artifact or missing digest refuses.
		expect(qualifyReleaseRepro({ receiptPath, version, repo, platform: "linux-x64-gnu", archiveFilename: asset,
			archive: Buffer.from(artifactBytes) })).toMatchObject({ ok: false, code: "RELEASE_REPRO_PLATFORM" });
		// The same manifest replays without another download or duplicate tag.
		const prefix = join(tmp.path, "prefix"), stateRoot = join(tmp.path, "state");
		installSymlink(prefix, "1.2.3");
		await withPollEnv(async () => {
			const first = await pollRelease(prefix, stateRoot, receiptPath);
			expect(first.tuple).toMatchObject({ version, sourceTag: `v${version}` });
			expect(first.bundleFetches).toBe(1);
			const downloads = first.calls.filter(argv => argv[2] === "download").length;
			expect(downloads).toBe(2);
			const replay = await pollRelease(prefix, stateRoot, receiptPath);
			expect(replay.tuple).toMatchObject({ version, sourceTag: `v${version}` });
			expect(replay.calls.filter(argv => argv[2] === "download").length).toBe(0);
		});
	} finally {
		tmp.cleanup();
	}
});

test("conveyor release_repro P_H20", async () => {
	const tmp = ownedTmp("release-repro-p-h20");
	try {
		const receiptPath = join(tmp.path, `release-local-v${version}-released.json`);
		writeReceipt(receiptPath);
		// A matching receipt qualifies.
		expect(qualifyReleaseRepro({ receiptPath, version, repo, platform, archiveFilename: asset,
			archive: Buffer.from(artifactBytes) })).toMatchObject({ ok: true, sourceSha });
		// A different source_sha refuses.
		expect(qualifyReleaseRepro({ receiptPath, version, repo, platform, archiveFilename: asset,
			archive: Buffer.from(artifactBytes), expectedSourceSha: "f".repeat(40) })).toMatchObject({ ok: false, code: "RELEASE_RECEIPT_STALE" });
		const prefix = join(tmp.path, "prefix"), stateRoot = join(tmp.path, "state");
		installSymlink(prefix, "1.2.3");
		await withPollEnv(async () => {
			const good = await pollRelease(prefix, stateRoot, receiptPath);
			expect(good.tuple).toMatchObject({ version, sourceTag: `v${version}` });
			expect(good.bundleFetches).toBe(1);
			// A host-specific artifact byte mutation keeps the index matching the bytes
			// but differs from the signed release-cut receipt, so it refuses.
			rmSync(join(stateRoot, `poll-${version}`), { recursive: true, force: true });
			const mutated = await pollRelease(prefix, stateRoot, receiptPath, { archive: "mutated signed artifact bytes!" })
				.then(result => ({ refused: false as const, result }), (error: unknown) => ({ refused: true as const, error }));
			if (!mutated.refused || !/RELEASE_REPRO_MISMATCH/.test(String(mutated.error))) {
				process.stderr.write("not ok P_H20\n");
				throw new Error("P_H20: a mutated artifact byte did not refuse qualification against the release receipt");
			}
			// A missing receipt refuses when the receipt was requested.
			rmSync(join(stateRoot, `poll-${version}`), { recursive: true, force: true });
			const missing = await pollRelease(prefix, stateRoot, join(tmp.path, "absent-released.json"))
				.then(result => ({ refused: false as const, result }), (error: unknown) => ({ refused: true as const, error }));
			if (!missing.refused || !/RELEASE_RECEIPT_MISSING/.test(String(missing.error))) {
				process.stderr.write("not ok P_H20\n");
				throw new Error("P_H20: a missing release-cut receipt did not refuse qualification");
			}
		});
	} finally {
		tmp.cleanup();
	}
});

test("module ceiling release_repro", () => {
	// The immediate parent was already over cap: no growth, not a blanket exemption.
	const parentLines = 963;
	expect(moduleSizeFinding(kitUpdatePath, lineCount(readFileSync(modulePath, "utf8")), parentLines)).toBeNull();
	expect(moduleSizeFinding(kitUpdatePath, parentLines + 1, parentLines)).toContain("grew");
});
