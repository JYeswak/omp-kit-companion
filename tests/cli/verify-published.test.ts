import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { PublishedReleaseError, type ReleaseSnapshot, verifyPublishedBytes } from "../../scripts/verify-published.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";

const bytes = new TextEncoder().encode("published bytes");
const digest = createHash("sha256").update(bytes).digest("hex");
const snapshot: ReleaseSnapshot = {
	tag: "v1.0.0",
	tagSha: "a".repeat(40),
	releaseId: 7,
	assets: [{ name: "omp-kit-v1.0.0-linux-x64-gnu.tar", size: bytes.length, sha256: digest }],
};
const run = (candidate: ReleaseSnapshot, data = new Map([[snapshot.assets[0]!.name, bytes]])) => {
	try {
		verifyPublishedBytes(candidate, snapshot, data, true);
		return null;
	} catch (error) {
		return error as PublishedReleaseError;
	}
};

describe("published release verification", () => {
	test("control accepts exact bytes and unchanged tag/release", () => expect(run(snapshot)).toBeNull());
	test("planted missing asset fails with typed reason", () => expect(run(snapshot, new Map())).toMatchObject({ reason: "ASSET_MISSING" }));
	test("planted digest mismatch fails with typed reason", () => expect(run(snapshot, new Map([[snapshot.assets[0]!.name, new Uint8Array(bytes.length).fill(0)]]))).toMatchObject({ reason: "ASSET_DIGEST_MISMATCH" }));
	test("planted moved tag fails with typed reason", () => expect(run({ ...snapshot, tagSha: "b".repeat(40) })).toMatchObject({ reason: "TAG_MOVED" }));
	test("an invalid signature refuses otherwise exact bytes", () => {
		expect(() => verifyPublishedBytes(snapshot, snapshot, new Map([[snapshot.assets[0]!.name, bytes]]), false)).toThrow(/SIGNATURE_INVALID/);
	});
});

const verifier = resolve(import.meta.dir, "../../scripts/verify-published.ts");
const sourceSha = "a".repeat(40);
const utf8 = new TextDecoder();
const fixtureGh = `#!/usr/bin/env bun
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
const [verb, command, ...args] = process.argv.slice(2);
const root = process.env.FIXTURE_ROOT;
const variant = process.env.FIXTURE_VARIANT;
const flag = name => args[args.indexOf(name) + 1];
if (verb === "api") {
  if (command === "repos/fixture/kit/git/ref/tags/v1.2.3") {
    const sha = (variant === "wrong-source" ? "b" : "a").repeat(40);
    console.log(JSON.stringify({ object: {type: "commit", sha} }));
  } else if (command === "repos/fixture/kit/releases/tags/v1.2.3" || command === "repos/fixture/kit/releases/42") {
    const release = JSON.parse(readFileSync(join(root, "release.json"), "utf8"));
    const latch = join(root, "read");
    if (existsSync(latch) && variant === "replaced-asset") release.assets[1].id += 100;
    writeFileSync(latch, "");
    console.log(JSON.stringify(release));
  } else process.exit(2);
} else if (verb === "release" && command === "download") {
  copyFileSync(join(root, flag("--pattern")), join(flag("--dir"), flag("--pattern")));
} else if (verb === "attestation" && command === "verify") {
  if (flag("--signer-workflow") !== "fixture/kit/.github/workflows/release.yml" ||
      flag("--source-ref") !== "refs/tags/v1.2.3" ||
      flag("--source-digest") !== "a".repeat(40) ||
      flag("--predicate-type") !== "https://slsa.dev/provenance/v1" ||
      variant === "wrong-attestation") process.exit(1);
} else process.exit(2);
`;

test("manifest ordering uses the exact Linux executable and rereads the producer identity", async () => {
	for (const [variant, reason] of [["control", ""], ["wrong-source", "TAG_SOURCE_MISMATCH"],
		["replaced-asset", "RELEASE_MUTATED"], ["wrong-attestation", "SIGNATURE_INVALID"],
		["wrong-version", "OFFLINE_SMOKE_FAILED"]] as const) {
		const work = ownedTmp(`publish-${variant}`, { autoCleanup: false });
		try {
			const dir = work.path;
			const bin = join(dir, "bin");
			const archiveRoot = join(dir, "archive");
			mkdirSync(bin);
			mkdirSync(join(archiveRoot, "bin"), { recursive: true });
			writeFileSync(join(bin, "gh"), fixtureGh, { mode: 0o700 });
			// Wrong layouts and wrong-platform selection both fail the real process smoke.
			writeFileSync(join(archiveRoot, "omp-kit"), "#!/bin/sh\nexit 19\n", { mode: 0o700 });
			const reported = variant === "wrong-version" ? "1.2.4" : "1.2.3";
			writeFileSync(join(archiveRoot, "bin/omp-kit"),
				`#!/bin/sh\ncase "$1" in --version) echo 'omp-kit ${reported}';; --help) exit 0;; *) exit 2;; esac\n`, { mode: 0o700 });
			const darwin = "omp-kit-v1.2.3-darwin-arm64-none.tar.gz";
			const linux = "omp-kit-v1.2.3-linux-x64-gnu.tar.gz";
			writeFileSync(join(dir, darwin), "Darwin-only bytes that cannot execute on this runner");
			const tar = await runFixtureAsync(["tar", "-czf", join(dir, linux), "-C", archiveRoot, "."], { cwd: dir, floor_s: 10 });
			expect(tar.rc, utf8.decode(tar.stderr)).toBe(0);
			const asset = (name: string, id: number) => {
				const content = readFileSync(join(dir, name));
				return { name, id, size: content.byteLength, digest: `sha256:${createHash("sha256").update(content).digest("hex")}` };
			};
			const mac = asset(darwin, 1);
			const native = asset(linux, 2);
			const index = join(dir, "release-index.json");
			writeFileSync(index, JSON.stringify({ version: "1.2.3", assets: {
				"darwin-arm64-none": { filename: darwin, sha256: mac.digest.slice(7) },
				"linux-x64-gnu": { filename: linux, sha256: native.digest.slice(7) },
			} }));
			writeFileSync(join(dir, "release.json"), JSON.stringify({
				id: 42, tag_name: "v1.2.3", draft: false, assets: [mac, native, asset("release-index.json", 3)],
			}));
			const entry = join(dir, "probe.ts");
			writeFileSync(entry, `import { verifyFromGithub } from ${JSON.stringify(verifier)};
try { process.stdout.write(JSON.stringify(await verifyFromGithub("fixture/kit", "v1.2.3", ${JSON.stringify(index)}, ${JSON.stringify(sourceSha)})) + "\\n"); }
catch (error) { console.error(error.message); process.exitCode = 1; }
`);
			const result = await runFixtureAsync([process.execPath, "--no-env-file", entry], {
				cwd: dir, floor_s: 20, env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
					FIXTURE_ROOT: dir, FIXTURE_VARIANT: variant, FORCE_COLOR: "1" },
			});
			expect(result.rc, `${variant}: ${utf8.decode(result.stderr)}`).toBe(reason ? 1 : 0);
			if (reason) expect(utf8.decode(result.stderr)).toContain(reason);
			else expect(utf8.decode(result.stdout).trim()).toBe("42");
		} finally { work.cleanup(); }
	}
}, fixtureDeadlineS(60) * 1000);
