import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { changeIdentity as changeIdentityFn } from "../../src/approval-binding.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

// The planted acceptance box loads the parent's module instead of the working tree's.
const { changeIdentity }: { changeIdentity: typeof changeIdentityFn } = await import(process.env.APPROVAL_BINDING_MODULE ?? "../../src/approval-binding.ts");
const decoder = new TextDecoder();
const captureLimit = 4 << 20;

async function checkPatch(large: boolean, limit?: number): Promise<void> {
	const scratch = ownedTmp("approval-large-diff");
	try {
		const cwd = scratch.path;
		const env = {
			...Object.fromEntries(Object.entries(process.env).filter(([key, value]) => !key.startsWith("GIT_") && value !== undefined)),
			GIT_CEILING_DIRECTORIES: cwd,
			GIT_CONFIG_GLOBAL: "/dev/null",
			GIT_CONFIG_NOSYSTEM: "1",
			GIT_AUTHOR_NAME: "Fixture", GIT_AUTHOR_EMAIL: "fixture@example.test",
			GIT_COMMITTER_NAME: "Fixture", GIT_COMMITTER_EMAIL: "fixture@example.test",
		};
		const git = (...args: string[]): Uint8Array => {
			const result = runFixture(["git", ...args], { cwd, env });
			if (result.rc !== 0) throw new Error(`git ${args.join(" ")}: ${decoder.decode(result.stderr)}`);
			return result.stdout;
		};
		git("init", "-q", "--template=");
		const file = join(cwd, "fixture.txt");
		writeFileSync(file, large ? "0123456789abcde\n".repeat(6 << 16) : "Small text: café\n");
		// Git emits this non-UTF-8 byte verbatim; a decode/re-encode would change the large patch hash.
		if (large) appendFileSync(file, Uint8Array.of(0xe9, 0x0a));
		git("add", "--", "fixture.txt");
		git("commit", "-qm", "fixture");
		const sha = decoder.decode(git("rev-parse", "HEAD")).trim();
		const args = ["--no-commit-id", "--root", "-p", "-r", sha, "--"];
		if (limit !== undefined) {
			expect(() => changeIdentity(cwd, sha, env as Record<string, string>, limit))
				.toThrow(`at least ${limit} bytes; the patch spool limit is ${limit} bytes`);
			return;
		}
		const hash = createHash("sha256");
		if (large) {
			const output = join(cwd, "oracle.patch");
			git("diff-tree", `--output=${output}`, ...args);
			const patch = Bun.file(output);
			expect(patch.size).toBeGreaterThan(captureLimit);
			for await (const bytes of patch.stream()) hash.update(bytes);
		} else {
			hash.update(decoder.decode(git("diff-tree", ...args)));
		}
		const identity = changeIdentity(cwd, sha, env as Record<string, string>);
		expect(identity).not.toBeNull();
		expect(identity?.patch_sha256).toBe(hash.digest("hex"));
	} finally {
		scratch.cleanup();
	}
}

test("APPROVEBIG1 binds a patch larger than 4 MiB", () => checkPatch(true), fixtureDeadlineS(30) * 1_000);
test("APPROVEBIG1 keeps the small-patch digest", () => checkPatch(false), fixtureDeadlineS(30) * 1_000);
test("APPROVEBIG1 refuses a patch at the spool limit", () => checkPatch(true, 512 * 1024), fixtureDeadlineS(30) * 1_000);
