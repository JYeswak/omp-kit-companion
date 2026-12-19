import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { compareBuilds, firstByteDifference, hashTree, localReproBuilder, remoteBuildPlan, runReproCheck, type ReproBuild, type ReproBuilder } from "../../src/repro-check.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";
import { gitFixtureEnv } from "./release-fixture.ts";

const ROOT = join(import.meta.dir, "..", "..");
afterAll(cleanupAllOwnedTmp);

/** A one-commit repository whose exact commit is what the check exports. */
function commitRepo(label: string): { work: string; repo: string; commit: string; env: Record<string, string> } {
	const work = realpathSync(ownedTmp(label, { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
	const repo = join(work, "repo");
	mkdirSync(repo);
	const env = { ...gitFixtureEnv(work), GIT_AUTHOR_NAME: "Fixture", GIT_AUTHOR_EMAIL: "fixture@example.invalid",
		GIT_COMMITTER_NAME: "Fixture", GIT_COMMITTER_EMAIL: "fixture@example.invalid" };
	const git = (...args: string[]): string => {
		const result = runFixture(["git", "-C", repo, ...args], { cwd: repo, env, floor_s: 30 });
		if (result.rc !== 0) throw new Error(`git ${args.join(" ")}: ${new TextDecoder().decode(result.stderr)}`);
		return new TextDecoder().decode(result.stdout).trim();
	};
	git("init", "-q", "-b", "main");
	writeFileSync(join(repo, "README.md"), "fixture\n");
	git("add", "README.md");
	git("commit", "-qm", "fixture commit", "-m", "Bead: ompkit-hyrqf2");
	return { work, repo, commit: git("rev-parse", "HEAD"), env };
}

describe("REPROXM1 cross-machine byte identity", () => {
	test("REPROXM1-planted a host-embedding build fails with REPRO_MISMATCH naming the file and byte", async () => {
		const fixture = commitRepo("repro-planted");
		// The first host writes a fixed value; the second embeds this machine's hostname into the same
		// output file, exactly the class of leak the check exists to catch.
		const builder: ReproBuilder = async (input) => localReproBuilder({
			...input,
			artifact: input.remote
				? 'hostname > "$REPRO_OUT/host.txt"; printf "same\\n" > "$REPRO_OUT/stable.txt"'
				: 'printf "fixed\\n" > "$REPRO_OUT/host.txt"; printf "same\\n" > "$REPRO_OUT/stable.txt"',
		});
		const result = await runReproCheck({ artifact: "fixture", hosts: ["studio", "contabo-3"], repo: fixture.repo, commit: fixture.commit }, builder);
		expect(result.overall).toBe("REPRO_MISMATCH");
		expect(result.class).toBe("REPRO_MISMATCH");
		expect(result.text.startsWith("REPRO_MISMATCH:")).toBe(true);
		expect(result.mismatch?.file).toBe("host.txt");
		expect(result.mismatch?.offset).toBe(0);
		expect(result.mismatch?.left).toBe("0x66 'f'");
		expect(result.mismatch?.right).toMatch(/^0x[0-9a-f]{2}/);
		expect(result.mismatch?.detail).toContain("host.txt differs between studio and contabo-3 at byte offset 0");
	}, fixtureDeadlineS(60) * 1_000);

	test("REPROXM1-control two builds of the same commit with identical bytes pass", async () => {
		const fixture = commitRepo("repro-control");
		const result = await runReproCheck({
			artifact: 'printf "%s\\n" "$SOURCE_DATE_EPOCH" > "$REPRO_OUT/epoch.txt"; printf "same\\n" > "$REPRO_OUT/stable.txt"',
			hosts: ["studio", "contabo-3"], repo: fixture.repo, commit: fixture.commit,
		}, localReproBuilder);
		expect(result.overall).toBe("MATCH");
		expect(result.class).toBe("REPRO_MATCH");
		expect(result.commit).toBe(fixture.commit);
		expect(result.files).toBe(2);
		expect(result.builds.map(build => build.host)).toEqual(["studio", "contabo-3"]);
		expect(result.text).toContain(`REPRO_MATCH: 2 output file(s) identical across studio, contabo-3 at ${fixture.commit}`);
	}, fixtureDeadlineS(90) * 1_000);

	test("REPROXM1-remote the rch route builds from its own exact-commit export", () => {
		const commit = "a".repeat(40);
		const { argv, script } = remoteBuildPlan({ host: "contabo-3", outRel: ".repro-out", commit, epoch: "1700000000", artifact: "printf 'x\\n' > \"$REPRO_OUT/stable.txt\"" });
		// rch's --job mode is the only one that returns a --result-dir, and its own grammar refuses
		// --base/--clean-overlay/--overlay-path beside it. Exact-commit provenance is therefore the
		// script's own `git archive $COMMIT`, which excludes every dirty working-tree file.
		expect(argv).toContain("--job");
		for (const flag of ["--base", "--clean-overlay", "--overlay-path", "--no-overlay"]) expect(argv).not.toContain(flag);
		const at = (flag: string): string[] => argv.slice(argv.indexOf(flag), argv.indexOf(flag) + 2);
		expect(at("--worker")).toEqual(["--worker", "contabo-3"]);
		expect(at("--result-dir")).toEqual(["--result-dir", ".repro-out"]);
		expect(argv.slice(argv.indexOf("--"))).toEqual(["--", "sh", ".repro-build.sh"]);
		expect(script).toContain(`COMMIT='${commit}'`);
		expect(script).toContain('git archive "$COMMIT" | tar -x -C .repro-src');
		expect(script.indexOf("git archive")).toBeLessThan(script.indexOf("REPRO_OUT="));
		expect(script).toContain("mv .repro-src/.repro-out .repro-out");
	});

	test("REPROXM1 hashing and comparison report the first differing byte with both values", () => {
		const work = realpathSync(ownedTmp("repro-compare", { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
		mkdirSync(join(work, "a/build"), { recursive: true });
		mkdirSync(join(work, "b/build"), { recursive: true });
		writeFileSync(join(work, "a/build/same.txt"), "same\n");
		writeFileSync(join(work, "b/build/same.txt"), "same\n");
		writeFileSync(join(work, "a/build/differ.txt"), "host=alpha\n");
		writeFileSync(join(work, "b/build/differ.txt"), "host=beta\n");
		const comparison = compareBuilds([
			{ host: "studio", root: join(work, "a"), files: hashTree(join(work, "a")) },
			{ host: "contabo-3", root: join(work, "b"), files: hashTree(join(work, "b")) },
		] satisfies ReproBuild[]);
		expect(comparison.overall).toBe("REPRO_MISMATCH");
		expect(comparison.mismatch).toMatchObject({ file: "build/differ.txt", offset: 5, left: "0x61 'a'", right: "0x62 'b'" });
		expect(firstByteDifference(Buffer.from("abc"), Buffer.from("abc"))).toBeNull();
		expect(firstByteDifference(Buffer.from("abc"), Buffer.from("ab"))).toEqual({ offset: 2, left: 99, right: null });
	});
});
