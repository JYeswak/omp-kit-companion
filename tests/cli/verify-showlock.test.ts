import { afterAll, beforeAll, expect, jest, test } from "bun:test";

import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import type { VerifyInput, VerifyResult } from "../../src/verify.ts";
import { fakeBr, inReview, installFixtureIdentity, repo, restoreFixtureIdentity } from "./verify-fixture.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

// VERIFYSHOWLOCK1 (ompkit-4k9y3j): verify's showBead read must avoid the tracker write lock
// (`--no-auto-import --no-auto-flush`) and retry a locked or non-zero read rather than reading the
// error object as a bead with no acceptance boxes.
jest.setTimeout(fixtureDeadlineS(30) * 1_000);
beforeAll(installFixtureIdentity);
afterAll(restoreFixtureIdentity);

// Exception to ts-no-dynamic-import: the specifier is runtime-selected — plant-parent points
// VERIFY_MODULE at the parent commit's copy of src/verify.ts.
const modPath = process.env.VERIFY_MODULE ?? "../../src/verify.ts";
const mod = (await import(modPath)) as { verifyBead: (input: VerifyInput) => Promise<VerifyResult> };

const PASSING = "- [ ] [a] [landed] `sh scripts/t.sh` -> 16 pass 0 fail";
const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

/** A PATH wrapper in front of fakeBr whose first `show` returns DATABASE_LOCKED rc 2. */
function lockFirstShow(brEnv: Record<string, string>): { env: Record<string, string>; showLog: () => string[] } {
	const owned = ownedTmp("verify-showlock");
	const bin = join(owned.path, "bin");
	mkdirSync(bin, { recursive: true });
	const realBin = (brEnv.PATH ?? "").split(":")[0]!;
	const marker = join(owned.path, "locked-once");
	const log = join(owned.path, "show.log");
	writeFileSync(join(bin, "br"), [
		"#!/bin/sh",
		`printf '%s\\n' "$*" >> ${quote(log)}`,
		`if [ "$1" = "show" ] && [ ! -f ${quote(marker)} ]; then`,
		`  touch ${quote(marker)}`,
		`  printf '%s\\n' '{"error":{"code":"DATABASE_LOCKED","message":"Timed out after 30000ms waiting for write lock"}}'`,
		`  printf '%s\\n' 'DATABASE_LOCKED: Timed out after 30000ms waiting for write lock' >&2`,
		"  exit 2",
		"fi",
		`exec ${quote(join(realBin, "br"))} "$@"`,
		"",
	].join("\n"));
	chmodSync(join(bin, "br"), 0o755);
	return {
		env: { ...brEnv, PATH: `${bin}:${brEnv.PATH ?? ""}` },
		showLog: () => {
			try {
				return readFileSync(log, "utf8").split("\n").filter(line => line.startsWith("show "));
			} catch {
				return [];
			}
		},
	};
}

test("VERIFYSHOWLOCK1 control: a DATABASE_LOCKED show read is retried with the no-write flags and verify replays the real boxes", async () => {
	const { dir, sha } = await repo("verify-showlock-control");
	const br = fakeBr({ ...inReview(PASSING), status: "in_progress" });
	const locked = lockFirstShow(br.env);
	const res = await mod.verifyBead({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Author", env: locked.env, selfReplay: true });
	expect(res.code, res.log).toBe("SELF_REPLAY");
	expect(res.ok).toBe(true);
	expect(res.replays.map(r => [r.letter, r.pass])).toEqual([["a", true]]);
	const shows = locked.showLog();
	expect(shows.length).toBeGreaterThanOrEqual(2);
	expect(shows[0]).toContain("--no-auto-import");
	expect(shows[0]).toContain("--no-auto-flush");
	expect(br.state().status).toBe("in_progress");
});
