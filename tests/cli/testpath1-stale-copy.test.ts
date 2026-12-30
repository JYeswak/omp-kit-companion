/** TESTPATH1: a bare relative `bun test` path can replay a stale sibling; `./` cannot. */
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../../src/kitlib/run.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

afterAll(cleanupAllOwnedTmp);

const root = ownedTmp("testpath1-stale-copy").path;
const decode = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);
const passing = 'import { expect, test } from "bun:test";\ntest("passing fixture", () => { expect(1).toBe(1); });\n';

test("bare relative bun test path replays a stale sibling while ./ stays on cwd", async () => {
	mkdirSync(join(root, "parent", "tests", "cli"), { recursive: true });
	writeFileSync(join(root, "parent", "tests", "cli", "land-verdict.test.ts"), passing);
	const bare = await run(["bun", "test", "tests/cli/land-verdict.test.ts"], { cwd: root, deadline_s: fixtureDeadlineS(30) });
	expect(bare.rc).toBe(0);
	expect(decode(bare.stdout) + decode(bare.stderr)).toContain("1 pass");
	const missing = await run(["bun", "test", "./tests/cli/land-verdict.test.ts"], { cwd: root, deadline_s: fixtureDeadlineS(30) });
	expect(missing.rc).toBe(1);
	expect(decode(missing.stdout) + decode(missing.stderr)).toContain("had no matches");
	mkdirSync(join(root, "tests", "cli"), { recursive: true });
	writeFileSync(join(root, "tests", "cli", "land-verdict.test.ts"), passing);
	const direct = await run(["bun", "test", "./tests/cli/land-verdict.test.ts"], { cwd: root, deadline_s: fixtureDeadlineS(30) });
	expect(direct.rc).toBe(0);
	expect(decode(direct.stdout) + decode(direct.stderr)).toContain("1 pass");
});
