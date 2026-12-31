import { afterAll, expect, test } from "bun:test";
import { join, resolve } from "node:path";
import { runFixture } from "../cli/fixture-process.ts";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { checkOutsiderDocs, completeFixture, readPublicDocs } from "../../src/commit-help.ts";

afterAll(cleanupAllOwnedTmp);

const REPO_ROOT = resolve(import.meta.dir, "../..");
const decoder = new TextDecoder();

test("public clean-room workflow docs pass the outsider checker", () => {
	const home = ownedTmp("outsider-docs-home").path;
	const result = runFixture([process.execPath, join(REPO_ROOT, "src/cli.ts"), "help", "commit", "--json"], {
		cwd: REPO_ROOT,
		env: { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, ".config"), XDG_STATE_HOME: join(home, ".local/state") },
		floor_s: fixtureDeadlineS(30),
	});
	expect(result.rc ?? 1, decoder.decode(result.stderr)).toBe(0);
	const envelope = JSON.parse(decoder.decode(result.stdout));
	expect(envelope.ok).toBe(true);
	expect(envelope.data.text).toContain("git commit");
	const findings = checkOutsiderDocs(readPublicDocs(), envelope.data.text);
	expect(findings).toEqual([]);
});

test("complete-public-workflow: checker accepts documented prerequisites, checksum verification and pinned installer", () => {
	const fixture = completeFixture();
	expect(checkOutsiderDocs(fixture.docs, fixture.commitHelp)).toEqual([]);
});
