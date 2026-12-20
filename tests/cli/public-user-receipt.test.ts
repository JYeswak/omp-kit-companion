import { expect, test } from "bun:test";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";

const root = new URL("../../", import.meta.url).pathname;

async function replay(fixture: string) {
	const result = await runFixtureAsync(["bun", "scripts/public-user-receipt.ts", "--fixture", fixture, "--json"], {
		cwd: root, deadline_s: fixtureDeadlineS(10), label: fixture,
	});
	expect(new TextDecoder().decode(result.stderr)).toBe("");
	return { rc: result.rc, ...JSON.parse(new TextDecoder().decode(result.stdout)) };
}

test("PUBLICUSER1 intact release binds all observed steps to an independently readable signature", async () => {
	const result = await replay("intact");
	expect(result).toMatchObject({ rc: 0, status: "PASS", install_executed: true, receipt_signature_verified: true });
	const record = JSON.parse(Buffer.from(result.receipt.payload, "base64").toString());
	expect(record.steps.map(({ id }: { id: string }) => id)).toEqual([
		"prerequisites", "attest-index", "attest-asset", "install-dry-run", "install", "kit-version",
		"first-rule-check", "public-test", "public-test-full", "public-test-integrations",
	]);
	expect(record.steps.every(({ rc }: { rc: number }) => rc === 0)).toBe(true);
}, fixtureDeadlineS(15) * 1000);

for (const [fixture, code, signed, installed] of [
	["changed-release-byte", "RELEASE_ASSET_MISMATCH", true, false],
	["broken-readme", "JOURNEY_STEP_FAILED", true, true],
	["untrusted-signature", "RECEIPT_SIGNATURE_UNTRUSTED", false, true],
	["skipped-public-test", "RECEIPT_JOURNEY_INCOMPLETE", true, true],
	["foreign-subject", "RECEIPT_SUBJECT_MISMATCH", true, true],
] as const) {
	test(`PUBLICUSER1 refuses ${fixture}`, async () => {
		expect(await replay(fixture)).toMatchObject({ rc: 1, status: "FAIL", code,
			receipt_signature_verified: signed, install_executed: installed });
	}, fixtureDeadlineS(15) * 1000);
}
