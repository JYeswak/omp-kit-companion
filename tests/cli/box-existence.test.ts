// BOXEXISTS1 (ompkit-rhy9.44): static acceptance-box existence checks against a candidate commit tree.
// No box command is executed here: the fixture is a real temporary git repository and every check reads objects.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { candidateBoxExistenceRefusal } from "../../src/box-existence.ts";
import { runSync } from "../../src/kitlib/run.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

afterAll(cleanupAllOwnedTmp);

const BEAD = "ompkit-rhy9.44";

/** A candidate commit with the files the control cases name and a few deliberate near names. */
function candidateFixture(): { repo: string; commit: string } {
	const root = ownedTmp("box-existence").path;
	const repo = join(root, "repo");
	mkdirSync(join(repo, "tests", "cli"), { recursive: true });
	mkdirSync(join(repo, "src"), { recursive: true });
	mkdirSync(join(repo, "scripts"), { recursive: true });
	writeFileSync(
		join(repo, "tests", "cli", "existing.test.ts"),
		[
			'import { test } from "bun:test";',
			'test("healthy box naming existing file", () => {});',
			'test("count check target", () => {});',
			'test("other declared test", () => {});',
			"",
		].join("\n"),
	);
	writeFileSync(
		join(repo, "tests", "cli", "preflightremote.test.ts"),
		'import { test } from "bun:test";\ntest("PRBRANCHBASE1 remote preflight", () => {});\n',
	);
	writeFileSync(join(repo, "tests", "cli", "autocut-other.test.sh"), "#!/bin/sh\nexit 0\n");
	writeFileSync(join(repo, "scripts", "plant-parent.sh"), "#!/bin/sh\nexit 0\n");
	writeFileSync(join(repo, "scripts", "existing.sh"), "#!/bin/sh\nexit 0\n");
	writeFileSync(join(repo, "src", "plantable.ts"), "export const mod = process.env.READ_MODULE;\n");
	const env = {
		...process.env,
		HOME: root,
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_CONFIG_GLOBAL: "/dev/null",
		GIT_CEILING_DIRECTORIES: root,
	};
	const git = (args: string[]): string => {
		const result = runSync(["git", "-C", repo, ...args], { deadline_s: fixtureDeadlineS(30), max_output_bytes: 1 << 20, env });
		if (result.rc !== 0) throw new Error(`git ${args.join(" ")} -> ${String(result.rc)}: ${new TextDecoder().decode(result.stderr)}`);
		return new TextDecoder().decode(result.stdout);
	};
	git(["init", "-q", "-b", "main"]);
	git(["config", "user.email", "fixture@example.test"]);
	git(["config", "user.name", "Fixture"]);
	git(["add", "-A"]);
	git(["commit", "-q", "-m", `Bead: ${BEAD} candidate [test]`]);
	return { repo, commit: git(["rev-parse", "HEAD"]).trim() };
}

test("healthy box naming existing file is admitted unchanged", () => {
	const f = candidateFixture();
	const acceptance = `- [ ] [a] [build] control: healthy box names an existing test and a matching filter: \`bun test ./tests/cli/existing.test.ts -t 'healthy box naming existing file'\` -> rc 0\n`;
	expect(candidateBoxExistenceRefusal(f.repo, BEAD, acceptance, f.commit)).toBeNull();
});

test("planted negative: missing test file and empty -t filter are refused naming the file and near names", () => {
	const f = candidateFixture();
	const acceptance = `- [ ] [a] [build] planted: a missing test file and empty filter are refused: \`bun test ./tests/cli/ghost.test.ts -t ''\` -> rc 0\n`;
	const refusal = candidateBoxExistenceRefusal(f.repo, BEAD, acceptance, f.commit);
	expect(refusal).not.toBeNull();
	expect(refusal?.code).toBe("BOX_EXISTENCE_REFUSED");
	expect(refusal?.message).toContain(BEAD);
	expect(refusal?.message).toContain("box [a]");
	expect(refusal?.message).toContain("tests/cli/ghost.test.ts");
	expect(refusal?.message).toContain("tests/cli/existing.test.ts");
	expect(refusal?.message).toContain("empty -t filter");
});

test("missing shell script refused with bead, box, and existing names", () => {
	const f = candidateFixture();
	const acceptance = `- [ ] [b] [build] control: a missing shell script is refused: \`sh ./tests/cli/autocut-qualify.test.sh\` -> rc 0\n`;
	const refusal = candidateBoxExistenceRefusal(f.repo, BEAD, acceptance, f.commit);
	expect(refusal).not.toBeNull();
	expect(refusal?.message).toContain(BEAD);
	expect(refusal?.message).toContain("box [b]");
	expect(refusal?.message).toContain("tests/cli/autocut-qualify.test.sh");
	expect(refusal?.message).toContain("tests/cli/autocut-other.test.sh");
});

test("dpr3x regression: missing preflight-remote test is refused with the existing name", () => {
	const f = candidateFixture();
	const acceptance = `- [ ] [a] [build] control: dpr3x typo names the missing hyphenated test: \`bun test ./tests/cli/preflight-remote.test.ts -t PRBRANCHBASE1\` -> rc 0\n`;
	const refusal = candidateBoxExistenceRefusal(f.repo, BEAD, acceptance, f.commit);
	expect(refusal).not.toBeNull();
	expect(refusal?.message).toContain(BEAD);
	expect(refusal?.message).toContain("box [a]");
	expect(refusal?.message).toContain("tests/cli/preflight-remote.test.ts");
	expect(refusal?.message).toContain("tests/cli/preflightremote.test.ts");
});

test("filter matching no declared test is refused naming existing names", () => {
	const f = candidateFixture();
	const acceptance = `- [ ] [c] [build] control: a filter that matches no declared test is refused: \`bun test ./tests/cli/existing.test.ts -t 'no such declared case'\` -> rc 0\n`;
	const refusal = candidateBoxExistenceRefusal(f.repo, BEAD, acceptance, f.commit);
	expect(refusal).not.toBeNull();
	expect(refusal?.message).toContain(BEAD);
	expect(refusal?.message).toContain("box [c]");
	expect(refusal?.message).toContain("no such declared case");
	expect(refusal?.message).toContain("healthy box naming existing file");
});

test("count check: two pass when the filter matches one test is refused naming the matching test", () => {
	const f = candidateFixture();
	const acceptance = `- [ ] [d] [build] planted: two pass while the filter matches one test: \`bun test ./tests/cli/existing.test.ts -t 'count check target'\` -> 2 pass 0 fail\n`;
	const refusal = candidateBoxExistenceRefusal(f.repo, BEAD, acceptance, f.commit);
	expect(refusal).not.toBeNull();
	expect(refusal?.message).toContain(BEAD);
	expect(refusal?.message).toContain("box [d]");
	expect(refusal?.message).toContain("states 2 pass");
	expect(refusal?.message).toContain("matches 1");
	expect(refusal?.message).toContain("count check target");
});

test("plant-parent env var unread is refused while a read variable is admitted", () => {
	const f = candidateFixture();
	const read = `- [ ] [a] [build] control: the planted module reads the variable: \`sh scripts/plant-parent.sh src/plantable.ts READ_MODULE -- bun test ./tests/cli/existing.test.ts -t 'healthy box naming existing file'\` -> rc 0\n`;
	expect(candidateBoxExistenceRefusal(f.repo, BEAD, read, f.commit)).toBeNull();
	const unread = `- [ ] [b] [build] planted: the named file never mentions the variable: \`sh scripts/plant-parent.sh src/plantable.ts UNREAD_MODULE -- bun test ./tests/cli/existing.test.ts -t 'healthy box naming existing file'\` -> rc 1\n`;
	const refusal = candidateBoxExistenceRefusal(f.repo, BEAD, unread, f.commit);
	expect(refusal).not.toBeNull();
	expect(refusal?.message).toContain(BEAD);
	expect(refusal?.message).toContain("box [b]");
	expect(refusal?.message).toContain("UNREAD_MODULE");
	expect(refusal?.message).toContain("src/plantable.ts");
	expect(refusal?.message).toContain("READ_MODULE");
});
