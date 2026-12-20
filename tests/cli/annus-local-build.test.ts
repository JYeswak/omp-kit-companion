import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
	ANNUS_PINNED_SOURCE,
	AnnusBuildRefusal,
	EMPTY_DIST,
	UNPINNED_SOURCE,
	buildAnnusLocal,
	type AnnusCommandResult,
	type AnnusCommandRunner,
} from "../../src/annus-local-build.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { runFixture } from "./fixture-process.ts";

function writeGitHead(sourceDir: string, commit: string): void {
	mkdirSync(join(sourceDir, ".git", "refs", "heads"), { recursive: true });
	writeFileSync(join(sourceDir, ".git", "HEAD"), "ref: refs/heads/main\n");
	writeFileSync(join(sourceDir, ".git", "refs", "heads", "main"), `${commit}\n`);
}

function gitInitFixture(sourceDir: string): void {
	const initialized = runFixture(["git", "init", "-q"], {
		cwd: sourceDir,
		env: { GIT_CEILING_DIRECTORIES: dirname(sourceDir) },
		floor_s: 5,
		label: "annus-local-build-git-init",
	});
	expect(initialized.rc).toBe(0);
}

function mixedCommands(sourceDir: string, produce: (outDir: string) => void, seen: string[][]): AnnusCommandRunner {
	const bunCommands = fixtureCommands(produce, seen);
	return (argv, options) => {
		if (argv[0] === "git") {
			return runFixture(argv, {
				cwd: options.cwd,
				env: { GIT_CEILING_DIRECTORIES: dirname(sourceDir) },
				floor_s: 5,
				label: "annus-local-build-git",
			});
		}
		return bunCommands(argv, options);
	};
}

function fixtureCommands(produce: (outDir: string) => void, seen: string[][]): AnnusCommandRunner {
	return (argv, options) => {
		seen.push([...argv]);
		if (argv[0] === "bun" && argv[1] === "install") return { rc: 0 };
		if (argv[0] === "bun" && argv[1] === "run" && argv[2] === "build") {
			produce(join(options.cwd, "out"));
			return { rc: 0 };
		}
		return { rc: 1, stderr: `unexpected command: ${argv.join(" ")}` } satisfies AnnusCommandResult;
	};
}

function writeStaticTree(outDir: string): void {
	mkdirSync(join(outDir, "papers", "special-relativity"), { recursive: true });
	writeFileSync(join(outDir, "index.html"), "<!doctype html><html><body>Annus Mirabilis</body></html>\n");
	writeFileSync(join(outDir, "papers", "special-relativity", "index.html"), "<!doctype html><title>1905</title>\n");
}

test("annus-local-build-assertion builds the pinned source locally into a nonempty dist with a root entry page", () => {
	const source = ownedTmp("annus-local-source");
	const work = ownedTmp("annus-local-work");
	try {
		const seen: string[][] = [];
		const result = buildAnnusLocal({
			sourceDir: source.path,
			sourceCommit: ANNUS_PINNED_SOURCE,
			distDir: join(work.path, "dist"),
			runCommand: fixtureCommands(writeStaticTree, seen),
		});
		expect(result.sourceCommit).toBe(ANNUS_PINNED_SOURCE);
		expect(result.entry).toBe(join(work.path, "dist", "index.html"));
		expect(existsSync(result.entry)).toBe(true);
		expect(readFileSync(result.entry, "utf8")).toContain("Annus Mirabilis");
		expect(seen).toEqual([
			["bun", "install", "--frozen-lockfile"],
			["bun", "run", "build"],
		]);
		expect(result.files).toEqual([
			"index.html",
			"papers/special-relativity/index.html",
		]);
	} finally {
		work.cleanup();
		source.cleanup();
	}
});

test("UNPINNED_SOURCE refuses an unpinned source before the build consumer runs any command", () => {
	const source = ownedTmp("annus-unpinned-source");
	const work = ownedTmp("annus-unpinned-work");
	try {
		const seen: string[][] = [];
		let refusal: unknown;
		try {
			buildAnnusLocal({
				sourceDir: source.path,
				sourceCommit: "0123456789abcdef0123456789abcdef01234567",
				distDir: join(work.path, "dist"),
				runCommand: fixtureCommands(writeStaticTree, seen),
			});
		} catch (error) {
			refusal = error;
		}
		expect(refusal).toBeInstanceOf(AnnusBuildRefusal);
		if (!(refusal instanceof AnnusBuildRefusal)) throw new Error("unpinned source must be refused with AnnusBuildRefusal");
		expect(refusal.code).toBe(UNPINNED_SOURCE);
		expect(refusal.message).toContain(UNPINNED_SOURCE);
		expect(refusal.message).toContain(ANNUS_PINNED_SOURCE);
		expect(seen).toEqual([]);
	} finally {
		work.cleanup();
		source.cleanup();
	}
});

test("annus-dist-assertion requires a nonempty dist and a root entry page from the static export", () => {
	const source = ownedTmp("annus-dist-source");
	const work = ownedTmp("annus-dist-work");
	try {
		const seen: string[][] = [];
		const result = buildAnnusLocal({
			sourceDir: source.path,
			sourceCommit: ANNUS_PINNED_SOURCE,
			distDir: join(work.path, "dist"),
			runCommand: fixtureCommands(writeStaticTree, seen),
		});
		expect(result.files.length).toBeGreaterThan(0);
		expect(result.files).toContain("index.html");
		const rootEntry = join(result.distDir, "index.html");
		expect(existsSync(rootEntry)).toBe(true);
		expect(readFileSync(rootEntry, "utf8").length).toBeGreaterThan(0);
	} finally {
		work.cleanup();
		source.cleanup();
	}
});

test("annus-local-build-head-assertion reads the pinned commit from a real git checkout HEAD", () => {
	const source = ownedTmp("annus-git-head-source");
	const work = ownedTmp("annus-git-head-work");
	try {
		gitInitFixture(source.path);
		writeGitHead(source.path, ANNUS_PINNED_SOURCE);
		const seen: string[][] = [];
		const result = buildAnnusLocal({
			sourceDir: source.path,
			distDir: join(work.path, "dist"),
			runCommand: mixedCommands(source.path, writeStaticTree, seen),
		});
		expect(result.sourceCommit).toBe(ANNUS_PINNED_SOURCE);
		expect(readFileSync(result.entry, "utf8")).toContain("Annus Mirabilis");
		expect(seen).toEqual([
			["bun", "install", "--frozen-lockfile"],
			["bun", "run", "build"],
		]);
	} finally {
		work.cleanup();
		source.cleanup();
	}
});

test("UNPINNED_SOURCE refuses a real git checkout whose HEAD is not the pinned commit", () => {
	const source = ownedTmp("annus-git-unpinned-source");
	const work = ownedTmp("annus-git-unpinned-work");
	try {
		gitInitFixture(source.path);
		writeGitHead(source.path, "0123456789abcdef0123456789abcdef01234567");
		const seen: string[][] = [];
		let refusal: unknown;
		try {
			buildAnnusLocal({
				sourceDir: source.path,
				distDir: join(work.path, "dist"),
				runCommand: mixedCommands(source.path, writeStaticTree, seen),
			});
		} catch (error) {
			refusal = error;
		}
		expect(refusal).toBeInstanceOf(AnnusBuildRefusal);
		if (!(refusal instanceof AnnusBuildRefusal)) throw new Error("HEAD mismatch must be refused with AnnusBuildRefusal");
		expect(refusal.code).toBe(UNPINNED_SOURCE);
		expect(seen).toEqual([]);
	} finally {
		work.cleanup();
		source.cleanup();
	}
});

test("EMPTY_DIST refuses a successful build that produced an empty dist", () => {
	const source = ownedTmp("annus-empty-source");
	const work = ownedTmp("annus-empty-work");
	try {
		const seen: string[][] = [];
		let refusal: unknown;
		try {
			buildAnnusLocal({
				sourceDir: source.path,
				sourceCommit: ANNUS_PINNED_SOURCE,
				distDir: join(work.path, "dist"),
				runCommand: fixtureCommands((outDir) => mkdirSync(outDir, { recursive: true }), seen),
			});
		} catch (error) {
			refusal = error;
		}
		expect(refusal).toBeInstanceOf(AnnusBuildRefusal);
		if (!(refusal instanceof AnnusBuildRefusal)) throw new Error("an empty dist must be refused with AnnusBuildRefusal");
		expect(refusal.code).toBe(EMPTY_DIST);
		expect(refusal.message).toContain(EMPTY_DIST);
		expect(seen).toEqual([
			["bun", "install", "--frozen-lockfile"],
			["bun", "run", "build"],
		]);
	} finally {
		work.cleanup();
		source.cleanup();
	}
});
