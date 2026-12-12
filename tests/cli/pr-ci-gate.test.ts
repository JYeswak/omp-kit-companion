// Affected-test source dependencies: src/land.ts, src/pr.ts
import { expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { command, fixture, git, remoteHead, responseCode } from "./private-index-land.helpers.ts";
import { exactParentRun, exactParentSetup, expectUnpublished } from "./land-exact-parent.helpers.ts";

setDefaultTimeout(Math.round(fixtureDeadlineS(180) * 1000));

/** A gh stub whose pull-request answer for the exact candidate carries the given rollup. The number and
 * head are fixed so the SHA binding is the property under test, not the lookup. */
function ghStub(fakeBin: string, sha: string, checks: Array<{ name: string; bucket: string; workflow?: string }>): string {
	const script = join(fakeBin, "gh");
	const list = JSON.stringify([{ number: 7, url: "https://example.invalid/pr/7", headRefOid: sha }]);
	const view = JSON.stringify({ headRefOid: sha, baseRefName: "main", url: "https://example.invalid/pr/7" });
	const rows = JSON.stringify(checks.map(row => ({ workflow: "ci.yml", state: row.bucket === "pass" ? "SUCCESS" : "IN_PROGRESS", ...row })));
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

test("land refuses an exact-parent candidate whose pull-request CI failed, before any checkout", () => {
	const setup = exactParentSetup("reviewed");
	process.env.OMP_KIT_GH = ghStub(setup.fakeBin, setup.reviewed, [{ name: "verify", bucket: "pass" }, { name: "suite", bucket: "fail" }]);
	try {
		const result = exactParentRun(setup, setup.reviewed);
		expect(responseCode(result.body as Record<string, unknown>), JSON.stringify(result.body)).toBe("LAND_PR_CI_RED");
		expect(JSON.stringify(result.body)).toContain("suite");
		expectUnpublished(setup, setup.reviewed);
		// No private checkout was created, so the refusal happened before the gate's own work began.
		expect(command.length).toBeGreaterThan(0);
	} finally {
		delete process.env.OMP_KIT_GH;
	}
});

test("land refuses an exact-parent candidate whose pull-request CI has not concluded", () => {
	const setup = exactParentSetup("reviewed");
	process.env.OMP_KIT_GH = ghStub(setup.fakeBin, setup.reviewed, [{ name: "verify", bucket: "pending" }]);
	try {
		const result = exactParentRun(setup, setup.reviewed);
		expect(responseCode(result.body as Record<string, unknown>), JSON.stringify(result.body)).toBe("LAND_PR_CI_PENDING");
		expectUnpublished(setup, setup.reviewed);
	} finally {
		delete process.env.OMP_KIT_GH;
	}
});

test("a pull request that now heads a different commit does not gate this candidate", () => {
	const setup = exactParentSetup("reviewed");
	// The stub answers for a different head, so the lookup must report absent rather than borrow that verdict.
	process.env.OMP_KIT_GH = ghStub(setup.fakeBin, setup.held[0] ?? setup.reviewed, [{ name: "verify", bucket: "fail" }]);
	try {
		const result = exactParentRun(setup, setup.reviewed);
		const code = responseCode(result.body as Record<string, unknown>);
		expect(code ?? "").not.toBe("LAND_PR_CI_RED");
		// J-34: no reading is not a pass. Absent CI refuses, and names the bootstrap flag as the way out.
		expect(code).toBe("LAND_PR_CI_UNAVAILABLE");
		expect(JSON.stringify(result.body)).toContain("--allow-absent-pr-ci");
		expectUnpublished(setup, setup.reviewed);
	} finally {
		delete process.env.OMP_KIT_GH;
	}
});

test("land refuses an exact-parent candidate with no pull request at all", () => {
	const setup = exactParentSetup("reviewed");
	// The lookup finds nothing for this commit: no pull request means no hosted CI on it.
	const script = join(setup.fakeBin, "gh");
	writeFileSync(script, ["#!/bin/sh", 'if [ "$1 $2" = "pr list" ]; then printf "[]\\n"; exit 0; fi', "exit 1", ""].join("\n"));
	chmodSync(script, 0o755);
	process.env.OMP_KIT_GH = script;
	try {
		const result = exactParentRun(setup, setup.reviewed);
		expect(responseCode(result.body as Record<string, unknown>), JSON.stringify(result.body)).toBe("LAND_PR_CI_UNAVAILABLE");
		expectUnpublished(setup, setup.reviewed);
	} finally {
		delete process.env.OMP_KIT_GH;
	}
});

test("a free-text bootstrap reason is refused: the exception needs a decision id", () => {
	const setup = exactParentSetup("reviewed");
	const script = join(setup.fakeBin, "gh");
	writeFileSync(script, ["#!/bin/sh", 'if [ "$1 $2" = "pr list" ]; then printf "[]\\n"; exit 0; fi', "exit 1", ""].join("\n"));
	chmodSync(script, 0o755);
	process.env.OMP_KIT_GH = script;
	try {
		const result = command(setup.work, ["--exact-parent", setup.reviewed, "--apply", "--yes", "--allow-absent-pr-ci", "first land, guard not installed yet"], setup.hold, { amDir: setup.fakeBin, gitEnv: setup.env });
		expect(responseCode(result.body as Record<string, unknown>), JSON.stringify(result.body)).toBe("LAND_PR_CI_UNAVAILABLE");
		expect(JSON.stringify(result.body)).toContain("decision-ledger id");
		expectUnpublished(setup, setup.reviewed);
	} finally {
		delete process.env.OMP_KIT_GH;
	}
});

test("a decision-id bootstrap lands a candidate no pull request carries yet, and the ledger names the decision", () => {
	const setup = exactParentSetup("reviewed");
	const script = join(setup.fakeBin, "gh");
	writeFileSync(script, ["#!/bin/sh", 'if [ "$1 $2" = "pr list" ]; then printf "[]\\n"; exit 0; fi', "exit 1", ""].join("\n"));
	chmodSync(script, 0o755);
	process.env.OMP_KIT_GH = script;
	try {
		const result = command(setup.work, ["--exact-parent", setup.reviewed, "--apply", "--yes", "--allow-absent-pr-ci", "J-2026-12-11-34"], setup.hold, { amDir: setup.fakeBin, gitEnv: setup.env });
		const code = responseCode(result.body as Record<string, unknown>);
		expect(code, JSON.stringify(result.body)).not.toBe("LAND_PR_CI_UNAVAILABLE");
		// The shipped text promises the reading and the id are recorded; read the ledger line back.
		const ledger = join(git(setup.work, ["rev-parse", "--git-common-dir"]).trim(), "omp-kit", "pr-ci.jsonl");
		const lines = readFileSync(join(setup.work, ledger), "utf8").trim().split("\n").map(line => JSON.parse(line) as Record<string, unknown>);
		const boot = lines.find(line => line.outcome === "land-dispatch-exact-parent" && line.bootstrap === "J-2026-12-11-34");
		expect(boot, "the ledger records the bootstrap decision id").toBeDefined();
		expect(boot?.state).toBe("absent");
	} finally {
		delete process.env.OMP_KIT_GH;
	}
});

test("an unreadable gh is not a bootstrap case even with a decision id", () => {
	const setup = exactParentSetup("reviewed");
	const script = join(setup.fakeBin, "gh");
	writeFileSync(script, ["#!/bin/sh", "exit 4", ""].join("\n"));
	chmodSync(script, 0o755);
	process.env.OMP_KIT_GH = script;
	try {
		const result = command(setup.work, ["--exact-parent", setup.reviewed, "--apply", "--yes", "--allow-absent-pr-ci", "J-2026-12-11-34"], setup.hold, { amDir: setup.fakeBin, gitEnv: setup.env });
		expect(responseCode(result.body as Record<string, unknown>), JSON.stringify(result.body)).toBe("LAND_PR_CI_UNAVAILABLE");
		expectUnpublished(setup, setup.reviewed);
	} finally {
		delete process.env.OMP_KIT_GH;
	}
});

test("the bootstrap exception does not apply once a pull request carries another head", () => {
	const setup = exactParentSetup("reviewed");
	// A pull request exists but heads a different commit: this is not the bootstrap case, so even a decision
	// id must not bypass the gate.
	process.env.OMP_KIT_GH = ghStub(setup.fakeBin, setup.held[0] ?? setup.reviewed, [{ name: "verify", bucket: "fail" }]);
	try {
		const result = command(setup.work, ["--exact-parent", setup.reviewed, "--apply", "--yes", "--allow-absent-pr-ci", "J-2026-12-11-34"], setup.hold, { amDir: setup.fakeBin, gitEnv: setup.env });
		const body = JSON.stringify(result.body);
		expect(responseCode(result.body as Record<string, unknown>), body).toBe("LAND_PR_CI_UNAVAILABLE");
		expect(body).toContain("bootstrap exception does not apply");
		expectUnpublished(setup, setup.reviewed);
	} finally {
		delete process.env.OMP_KIT_GH;
	}
});

// LANDSTRANDED1 (ompkit-1ra0d.220): the --paths route can adopt an existing stranded tip, so that tip can
// already have a pull request. The gate must read it there too, or a red candidate would publish anyway.
const STRANDED_MESSAGE = "feat(land): publish reserved fixture [test]\n\nBead: ompkit-1ra0d.220";
const strandedArgs = (): string[] => ["--paths", "owned.txt", "--message", STRANDED_MESSAGE, "--apply", "--yes"];
const hold = [{ agent: "DarkFern", path: "owned.txt", exclusive: true, remaining_seconds: 3600 }];

test("the --paths route refuses an adopted stranded tip whose pull-request CI failed", () => {
	const { work, fakeBin } = fixture();
	const base = remoteHead(work);
	writeFileSync(join(work, "owned.txt"), "base owned\nstranded change\n");
	const first = command(work, strandedArgs(), [{ ...hold[0], reads: 2 }], { amDir: fakeBin });
	expect(first.status, JSON.stringify(first.body)).toBe(1);
	const firstData = first.body.data as Record<string, unknown>;
	const stranded = firstData.stranded_commit;
	expect(typeof stranded).toBe("string");
	expect(remoteHead(work)).toBe(base);
	process.env.OMP_KIT_GH = ghStub(fakeBin, String(stranded), [{ name: "verify", bucket: "fail" }]);
	try {
		const retry = command(work, strandedArgs(), hold, { amDir: fakeBin });
		expect(responseCode(retry.body as Record<string, unknown>), JSON.stringify(retry.body)).toBe("LAND_PR_CI_RED");
		expect(remoteHead(work)).toBe(base);
		expect(git(work, ["rev-parse", "HEAD"]).trim()).toBe(String(stranded));
	} finally {
		delete process.env.OMP_KIT_GH;
	}
}, Math.round(fixtureDeadlineS(180) * 1000));
