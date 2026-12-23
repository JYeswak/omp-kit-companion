import { expect, test } from "bun:test";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

for (const mode of ["control", "planted"] as const) {
	test(`autocut preflight bounds a hung product-bead check (${mode})`, () => {
		const work = ownedTmp(`autocut-preflight-${mode}`);
		try {
			const result = runFixture(["sh", join(import.meta.dir, "autocut-preflight-bound.fixture.sh"), mode], {
				cwd: work.path, env: { ...process.env, HOME: work.path, TMPDIR: work.path }, floor_s: 40,
			});
			const output = new TextDecoder().decode(result.stdout) + new TextDecoder().decode(result.stderr);
			expect(result.rc, output).toBe(0);
			expect(output).toContain(`PASS ${mode}:`);
		} finally {
			work.cleanup();
		}
	}, fixtureDeadlineS(50) * 1000);
}
