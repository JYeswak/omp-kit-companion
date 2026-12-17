import { afterAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

/**
 * PRNUM1's planted negative (ompkit-y6j5k.2.1).
 *
 * `omp-kit pr open` reads the created pull request's number from the URL gh prints. The shipped test
 * asserts number 116, so this file removes the extraction and requires that assertion to fail: the
 * number read is proved load-bearing rather than assumed.
 */
const root = join(import.meta.dir, "../../var/agent-tmp");
const scratch = ownedTmp("pr-number-planted", { root }).path;
const helperPath = join(import.meta.dir, "..", "..", "src", "pr.ts");
const shippedTest = join(import.meta.dir, "pr.test.ts");

afterAll(() => {
	rmSync(scratch, { recursive: true, force: true });
});

test("planted: dropping the URL read makes the created-number assertion fail", () => {
	const needle = '\tconst created = /\\/(?:pull|pulls)\\/(\\d+)\\b/.exec(printed ?? "");';
	const source = readFileSync(helperPath, "utf8");
	if (!source.includes(needle)) throw new Error(`number read changed; the planted negative cannot name it: ${needle}`);

	mkdirSync(scratch, { recursive: true });
	const marker = join(scratch, "mutant-loaded");
	const preload = join(scratch, "drop-number.ts");
	writeFileSync(preload, `
import { readFileSync, writeFileSync } from "node:fs";
const helperPath = ${JSON.stringify(helperPath)};
const needle = ${JSON.stringify(needle)};
const marker = ${JSON.stringify(marker)};
Bun.plugin({
	name: "pr-number-mutation",
	setup(builder) {
		builder.onLoad({ filter: /src\\/pr\\.ts$/ }, () => {
			const source = readFileSync(helperPath, "utf8");
			if (!source.includes(needle)) throw new Error("number read changed");
			writeFileSync(marker, "number-read-removed");
			return { contents: source.replace(needle, "\\tconst created = null;"), loader: "ts" };
		});
	},
});
`);

	const mutant = runFixture(["bun", "test", "--timeout", "60000", "--preload", preload,
		"--test-name-pattern", "pr open pushes the exact HEAD", shippedTest], {
		cwd: join(import.meta.dir, "..", ".."), floor_s: 45, label: "pr-number-plant",
	});
	const decode = new TextDecoder();
	const output = `${decode.decode(mutant.stdout)}\n${decode.decode(mutant.stderr)}`;
	// The mutant must actually load, or a red run proves nothing about the number read.
	expect(readFileSync(marker, "utf8")).toBe("number-read-removed");
	expect(mutant.rc).toBe(1);
	expect(output).toContain("1 fail");
	expect(output).toContain("Expected: 116");
	expect(output).not.toContain("SyntaxError");
}, fixtureDeadlineS(90) * 1_000);
