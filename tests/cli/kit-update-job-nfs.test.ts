import { afterEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createJobFixture, updaterStateEntries } from "./kit-update-job-fixture.ts";
const fixture = createJobFixture();
const config = fixture.config;
afterEach(() => fixture.cleanup());

test("published poll defers: updater state filter ignores only .nfs. silly-rename leftovers", () => {
	const value = config();
	mkdirSync(value.stateRoot, { recursive: true, mode: 0o700 });
	writeFileSync(join(value.stateRoot, ".nfs.2007b1ac.375a"), "");
	writeFileSync(join(value.stateRoot, ".nfs.deadbeef.1"), "");
	writeFileSync(join(value.stateRoot, ".nfs"), "");
	writeFileSync(join(value.stateRoot, "stray-entry"), "");
	expect(updaterStateEntries(value.stateRoot).sort()).toEqual([".nfs", "stray-entry"]);
});
