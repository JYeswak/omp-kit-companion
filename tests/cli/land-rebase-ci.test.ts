// FS8VO (ompkit-fs8vo): a re-parented successor has no pull request of its own, so land may inherit the
// reviewed commit's green PR CI ONLY when the in-flight re-parent pair is range-diff IDENTICAL; the local
// gate still runs on the merged tree. A changed patch or missing original CI is refused.
// Affected-test source dependencies: src/land.ts, src/pr.ts
import { expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { git, remoteHead, responseCode } from "./private-index-land.helpers.ts";
import { exactParentRun, exactParentSetup, writeExactParentGate } from "./land-exact-parent.helpers.ts";

setDefaultTimeout(Math.round(fixtureDeadlineS(180) * 1000));

function ghStub(fakeBin: string, sha: string, checks: Array<{ name: string; bucket: string }>, baseRefOid?: string): string {
	const script = join(fakeBin, "gh");
	const list = JSON.stringify([{ number: 7, url: "https://example.invalid/pr/7", headRefOid: sha }]);
	const view = JSON.stringify({ headRefOid: sha, baseRefName: "main", ...(baseRefOid === undefined ? {} : { baseRefOid }), url: "https://example.invalid/pr/7" });
	const rows = JSON.stringify(checks.map((row) => ({ workflow: "ci.yml", state: row.bucket === "pass" ? "SUCCESS" : "IN_PROGRESS", ...row })));
	writeFileSync(script, [
		"#!/bin/sh",
		`if [ "$1 $2" = "pr list" ]; then cat <<'JSON'\n${list}\nJSON\nexit 0; fi`,
		`if [ "$1 $2" = "pr view" ]; then cat <<'JSON'\n${view}\nJSON\nexit 0; fi`,
		`if [ "$1 $2" = "pr checks" ]; then cat <<'JSON'\n${rows}\nJSON\nexit 0; fi`,
		"exit 1",
		"",
	].join("\n"));
	chmodSync(script, 0o755);
	return script;
}

test("FS8VO inherits the reviewed commit's green PR CI for an IDENTICAL re-parented successor", () => {
	const setup = exactParentSetup();
	const { work, bare, base, reviewed, fakeBin, copyRoot } = setup;
	git(work, ["switch", "-q", "-c", "peer", base]);
	writeFileSync(join(work, "peer.txt"), "unreviewed peer changes\n");
	git(work, ["add", "peer.txt"]);
	git(work, ["commit", "-m", "feat: advance disposable main before land [test]"]);
	const peer = git(work, ["rev-parse", "HEAD"]).trim();
	git(work, ["switch", "-q", "main"]);
	git(bare, ["fetch", "--no-tags", work, "refs/heads/peer"]);
	git(bare, ["update-ref", "refs/heads/main", peer, base]);
	const gateLog = join(copyRoot, "gate.log");
	writeExactParentGate(work, `printf 'FRESH-GATE: GREEN commit=%s\\n' "$2"`, gateLog);
	const env = { ...setup.env, OMP_KIT_GH: ghStub(fakeBin, reviewed, [{ name: "verify", bucket: "pass" }], base) };
	const result = exactParentRun({ ...setup, env }, reviewed);
	expect(result.status, JSON.stringify(result.body)).toBe(0);
	const tip = remoteHead(work);
	expect(tip).not.toBe(reviewed);
	expect(git(work, ["diff", `${tip}^`, tip, "--"])).toBe(git(work, ["diff", `${reviewed}^`, reviewed, "--"]));
	expect(readFileSync(gateLog, "utf8").trim().split("\n").filter(Boolean)).toHaveLength(1);
	const data = result.body.data as Record<string, unknown>;
	const inherited = data.pr_ci_inherited as Record<string, unknown>;
	expect(inherited).toMatchObject({ reviewed, successor: tip, range_diff: "IDENTICAL" });
	expect(String(inherited.reason)).toContain(reviewed.slice(0, 12));
	expect(String(inherited.reason)).toMatch(/range-diff/);
});

test("FS8VO refuses a changed re-parented patch and refuses a missing original PR CI reading", () => {
	const setup = exactParentSetup();
	const { work, bare, base, reviewed, fakeBin } = setup;
	git(work, ["switch", "-q", "-c", "peer", base]);
	writeFileSync(join(work, "reviewed.txt"), "trunk changed the reviewed path\n");
	git(work, ["add", "reviewed.txt"]);
	git(work, ["commit", "-m", "feat: change reviewed path on trunk [test]"]);
	const peer = git(work, ["rev-parse", "HEAD"]).trim();
	git(work, ["switch", "-q", "main"]);
	git(bare, ["fetch", "--no-tags", work, "refs/heads/peer"]);
	git(bare, ["update-ref", "refs/heads/main", peer, base]);
	writeExactParentGate(work, `printf 'FRESH-GATE: GREEN commit=%s\\n' "$2"`);
	const env = { ...setup.env, OMP_KIT_GH: ghStub(fakeBin, reviewed, [{ name: "verify", bucket: "pass" }], base) };
	const changed = exactParentRun({ ...setup, env }, reviewed);
	expect(changed.status).not.toBe(0);
	expect(["LAND_EXACT_PARENT_REBASE_CONFLICT", "LAND_EXACT_PARENT_REBASE_CHANGED"].includes(responseCode(changed.body as Record<string, unknown>) ?? "")).toBe(true);
	expect(remoteHead(work)).toBe(peer);

	const missing = exactParentSetup();
	const noPr = join(missing.fakeBin, "gh");
	writeFileSync(noPr, "#!/bin/sh\nif [ \"$1 $2\" = \"pr list\" ]; then echo '[]'; exit 0; fi\nexit 1\n");
	chmodSync(noPr, 0o755);
	const noCi = exactParentRun({ ...missing, env: { ...missing.env, OMP_KIT_GH: noPr } }, missing.reviewed);
	expect(noCi.status).not.toBe(0);
	expect(responseCode(noCi.body as Record<string, unknown>)).toBe("LAND_PR_CI_UNAVAILABLE");
	expect(remoteHead(missing.work)).not.toBe(missing.reviewed);
});
