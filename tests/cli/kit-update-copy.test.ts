import { afterAll, expect, test } from "bun:test";
import { lstatSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp";
import { fixtureDeadlineS } from "./fixture-process.ts";
import type * as KitUpdateFixture from "./kit-update-fixture.ts";

afterAll(() => cleanupAllOwnedTmp());

// OVNFSCOPY1: scripts/plant-parent.sh points KIT_UPDATE_FIXTURE at the parent's fixture, whose
// recursive cpSync an ovnfs checkout refuses with ENOTSUP at the first nested source directory.
const { copyReleaseSource } = await import(process.env.KIT_UPDATE_FIXTURE ?? "./kit-update-fixture.ts") as typeof KitUpdateFixture;

test("copyReleaseSource copies the release source out of this checkout, nested directories included", async () => {
	const repoRoot = resolve(import.meta.dir, "../..");
	const candidate = join(ownedTmp("kit-update-copy").path, "candidate");
	await copyReleaseSource(repoRoot, candidate, { minimal: true });
	expect(lstatSync(join(candidate, "src", "fleet-guard")).isDirectory()).toBe(true);
	expect(readFileSync(join(candidate, "src", "cli.ts")).equals(readFileSync(join(repoRoot, "src", "cli.ts")))).toBe(true);
}, fixtureDeadlineS(120) * 1000);
