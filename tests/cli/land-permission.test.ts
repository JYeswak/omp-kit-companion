import { afterAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { prCiBootstrapReason } from "../../src/land-permission.ts";

afterAll(cleanupAllOwnedTmp);

function repoWithContract(contract?: string): string {
	const root = ownedTmp("land-permission").path;
	if (contract !== undefined) {
		mkdirSync(join(root, ".omp"), { recursive: true });
		writeFileSync(join(root, ".omp", "contract.toml"), contract);
	}
	return root;
}

const DATED = '[[permissions]]\ndecision = "J-2026-12-14-13"\nuntil = "2026-12-31"\n';

test("dated permission refuses after its end date in Mountain Time and names the PR route", () => {
	const repo = repoWithContract(DATED);
	const lastDay = prCiBootstrapReason("J-2026-12-14-13", repo, new Date("2027-01-01T06:59:00Z"));
	expect(lastDay).toEqual({ ok: true, id: "J-2026-12-14-13" });
	const expired = prCiBootstrapReason("J-2026-12-14-13", repo, new Date("2027-01-01T07:00:00Z"));
	expect(expired.ok).toBe(false);
	if (expired.ok) return;
	expect(expired.why).toContain("2026-12-31");
	expect(expired.why).toContain("Mountain Time");
	expect(expired.why).toContain("omp-kit pr open --bead <id>");
});

test("valid permission entry behaves as today without a missing-date warning", () => {
	const repo = repoWithContract('[[permissions]]\ndecision = "J-2026-12-14-13"\nuntil = "2999-12-31"\n');
	expect(prCiBootstrapReason("J-2026-12-14-13", repo, new Date("2027-01-01T07:00:00Z"))).toEqual({ ok: true, id: "J-2026-12-14-13" });
});

test("unquoted TOML date permission refuses after its end date and names the PR route", () => {
	const repo = repoWithContract('[[permissions]]\ndecision = "J-2026-12-14-13"\nuntil = 2026-12-31\n');
	const lastDay = prCiBootstrapReason("J-2026-12-14-13", repo, new Date("2027-01-01T06:59:00Z"));
	expect(lastDay).toEqual({ ok: true, id: "J-2026-12-14-13" });
	const expired = prCiBootstrapReason("J-2026-12-14-13", repo, new Date("2027-01-01T07:00:00Z"));
	expect(expired.ok).toBe(false);
	if (expired.ok) return;
	expect(expired.why).toContain("2026-12-31");
	expect(expired.why).toContain("Mountain Time");
	expect(expired.why).toContain("omp-kit pr open --bead <id>");
});

test("unquoted TOML future date permission behaves as today without a missing-date warning", () => {
	const repo = repoWithContract('[[permissions]]\ndecision = "J-2026-12-14-13"\nuntil = 2999-12-31\n');
	expect(prCiBootstrapReason("J-2026-12-14-13", repo, new Date("2027-01-01T07:00:00Z"))).toEqual({ ok: true, id: "J-2026-12-14-13" });
});

test("a permission entry with a decision but unreadable until refuses instead of dropping it", () => {
	const datetime = repoWithContract('[[permissions]]\ndecision = "J-2026-12-14-13"\nuntil = 2026-12-31T12:00:00\n');
	const unreadable = prCiBootstrapReason("J-2026-12-14-13", datetime, new Date("2027-01-01T07:00:00Z"));
	expect(unreadable.ok).toBe(false);
	if (unreadable.ok) return;
	expect(unreadable.why).toContain("unreadable until date");
	expect(unreadable.why).toContain("omp-kit pr open --bead <id>");

	const missing = repoWithContract('[[permissions]]\ndecision = "J-2026-12-14-13"\n');
	const missingUntil = prCiBootstrapReason("J-2026-12-14-13", missing, new Date("2027-01-01T07:00:00Z"));
	expect(missingUntil.ok).toBe(false);
	if (missingUntil.ok) return;
	expect(missingUntil.why).toContain("unreadable until date missing");
});

test("missing contract file or missing entry keeps today's behavior with one warning line", () => {
	const absent = repoWithContract();
	const noFile = prCiBootstrapReason("J-2026-12-14-13", absent, new Date("2027-01-01T07:00:00Z"));
	expect(noFile.ok).toBe(true);
	if (!noFile.ok) return;
	expect(noFile.warning).toContain("no end date is recorded");
	expect(noFile.warning).toContain("is absent");

	const other = repoWithContract('[[permissions]]\ndecision = "J-2026-12-14-24"\nuntil = "2026-12-31"\n');
	const noEntry = prCiBootstrapReason("J-2026-12-14-13", other, new Date("2027-01-01T07:00:00Z"));
	expect(noEntry.ok).toBe(true);
	if (!noEntry.ok) return;
	expect(noEntry.warning).toContain("no end date is recorded");
	expect(noEntry.warning).toContain("contract.toml");
});
