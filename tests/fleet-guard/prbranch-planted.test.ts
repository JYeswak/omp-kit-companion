import { afterAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "../cli/fixture-process.ts";

/**
 * PRBRANCH1's planted negative (ompkit-y6j5k.2 box [b]).
 *
 * The permit in pushVerdict is what admits `HEAD:refs/heads/wip/<own agent>/<slug>`; the shipped
 * suite locks it with a control (four admitted spellings) and with the no-AGENT_NAME refusal, but
 * a control only shows the permit works today. This test removes the permit from the source and
 * requires the shipped PRBRANCH1 test to fail, so the assertion is proved load-bearing rather than
 * assumed to be.
 */
const root = join(import.meta.dir, "../../var/agent-tmp");
const scratch = ownedTmp("prbranch-planted", { root }).path;
const helperPath = join(import.meta.dir, "..", "..", "src", "fleet-guard", "git.ts");
const shippedTest = join(import.meta.dir, "git.test.ts");

afterAll(() => {
	rmSync(scratch, { recursive: true, force: true });
});

test("planted: removing the own-prefix permit makes the shipped PRBRANCH1 admission fail", () => {
	const needle = '\treturn refspec === `HEAD:${expected}` ? "permit" : "refuse";';
	const source = readFileSync(helperPath, "utf8");
	if (!source.includes(needle)) throw new Error(`permit line changed; the planted negative cannot name it: ${needle}`);

	mkdirSync(scratch, { recursive: true });
	const marker = join(scratch, "mutant-loaded");
	const preload = join(scratch, "drop-permit.ts");
	writeFileSync(preload, `
import { readFileSync, writeFileSync } from "node:fs";
const helperPath = ${JSON.stringify(helperPath)};
const needle = ${JSON.stringify(needle)};
const marker = ${JSON.stringify(marker)};
Bun.plugin({
	name: "prbranch-permit-mutation",
	setup(builder) {
		builder.onLoad({ filter: /fleet-guard\\/git\\.ts$/ }, () => {
			const source = readFileSync(helperPath, "utf8");
			if (!source.includes(needle)) throw new Error("permit line changed");
			writeFileSync(marker, "permit-removed");
			return { contents: source.replace(needle, '\\treturn "refuse";'), loader: "ts" };
		});
	},
});
`);

	const mutant = runFixture(["bun", "test", "--timeout", "60000", "--preload", preload,
		"--test-name-pattern", "PRBRANCH1", shippedTest], {
		cwd: join(import.meta.dir, "..", ".."), floor_s: 30, label: "prbranch-permit-plant",
	});
	const decode = new TextDecoder();
	const output = `${decode.decode(mutant.stdout)}\n${decode.decode(mutant.stderr)}`;
	// The mutant must actually load, or a green run proves nothing about the permit.
	expect(readFileSync(marker, "utf8")).toBe("permit-removed");
	expect(mutant.rc).toBe(1);
	expect(output).toContain("PRBRANCH1");
	// The failure is the admission assertion itself: the own-prefix push comes back blocked, not an
	// import or compile error in the mutated module.
	expect(output).toContain("wip/foggyvalley/ompkit-y6j5k.2");
	expect(output).toContain("block: true");
	expect(output).not.toContain("SyntaxError");
}, fixtureDeadlineS(60) * 1_000);
