// Affected-test source dependencies: src/land.ts
import { expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ParsedCommand } from "../../src/cli.ts";
import { COMMANDS } from "../../src/commands.ts";
import type * as LandModule from "../../src/land.ts";
import { exactParentSetup, writeExactParentGate, type ExactParentSetup } from "./land-exact-parent.helpers.ts";
import { LAND_DEFAULT_TIMEOUT_MS, commandEnvironment, git, remoteHead } from "./private-index-land.helpers.ts";

// The planted replay selects the parent's land module at runtime.
const { landCommand } = (await import(process.env.LAND_MODULE ?? "../../src/land.ts")) as typeof LandModule;
setDefaultTimeout(LAND_DEFAULT_TIMEOUT_MS);

type ReviewedChainFixture = ExactParentSetup & { tip: string; current: string; gateLog: string };
function reviewedChain(): ReviewedChainFixture {
	const setup = exactParentSetup();
	git(setup.work, ["switch", "-q", "reviewed"]);
	writeFileSync(join(setup.work, "next.bin"), Buffer.from([0, 1, 255, 2]));
	git(setup.work, ["add", "--", "next.bin"]);
	git(setup.work, ["commit", "-m", "feat(land): second reviewed commit [test]"]);
	const tip = git(setup.work, ["rev-parse", "HEAD"]).trim();
	git(setup.work, ["switch", "-q", "main"]);
	git(setup.work, ["-c", "core.hooksPath=/dev/null", "push", "-q", "origin", "HEAD:refs/heads/main"]);
	const gateLog = `${setup.calls}.gate`;
	// The stub enforces bounded admission the way scripts/fresh-gate.sh does:
	// the admitted commit's sole parent must equal the passed base, so a
	// member gated against the outer base instead of its own parent refuses.
	writeExactParentGate(setup.work, [
		`COMMIT=""; BASE=""`,
		`while [ "$#" -gt 0 ]; do case "$1" in --commit) COMMIT="$2"; shift 2;; --base) BASE="$2"; shift 2;; *) shift;; esac; done`,
		`PARENTS=$(git -C "\${FRESH_GATE_REPO:-.}" show -s --format=%P "$COMMIT") || exit 1`,
		`[ "$PARENTS" = "$BASE" ] || { printf 'FRESH-GATE: REFUSED commit=%s\\n' "$COMMIT"; exit 1; }`,
		`printf 'FRESH-GATE: GREEN commit=%s\\n' "$COMMIT"`,
	].join("\n"), gateLog);
	return { ...setup, tip, current: remoteHead(setup.work), gateLog, hold: [...setup.hold,
		{ agent: "DarkFern", path: "next.bin", exclusive: true, remaining_seconds: 3600 }] };
}

function approval(work: string, base: string, tip: string): string {
	const patches = git(work, ["log", "--reverse", "--format=%H", "--patch", "--binary", "--full-index", "--no-renames", "--no-ext-diff", "--no-textconv", "--no-color", "--no-notes", `${base}..${tip}`, "--"]);
	return createHash("sha256").update(patches).digest("hex");
}

const patch = (work: string, from: string, to: string) => git(work, ["diff", "--full-index", "--binary", "--no-renames", "--no-ext-diff", "--no-textconv", "--no-color", from, to, "--"]);

async function land(setup: ReviewedChainFixture, approved: string, tip = setup.tip) {
	const command = COMMANDS.find((entry) => entry.name === "land");
	if (command === undefined) throw new Error("land is not registered");
	const flags: ParsedCommand["flags"] = new Map<string, string | true>([
		["--exact-parent", `${setup.base}..${tip}`], ["--queue", true], ["--approved-diff", approved], ["--apply", true], ["--yes", true],
	]);
	const cwd = process.cwd();
	const previous = { ...process.env };
	try {
		const env = commandEnvironment(setup.work, setup.hold, { amDir: setup.fakeBin, gitEnv: setup.env });
		delete env.OMP_KIT_GH;
		delete env.OMP_KIT_DISK_BURST_BYTES;
		env.OMP_KIT_TEST_DISK_FREE_BYTES = "1000000000000000";
		for (const key of Object.keys(process.env)) delete process.env[key];
		Object.assign(process.env, env);
		process.chdir(setup.work);
		return await landCommand({ command, flags, json: true, robot: false });
	} finally {
		process.chdir(cwd);
		for (const key of Object.keys(process.env)) delete process.env[key];
		Object.assign(process.env, previous);
	}
}

test("LANDCHAIN1 publishes both reviewed patches in order on moved main", async () => {
	const setup = reviewedChain();
	const approved = approval(setup.work, setup.base, setup.tip);
	const result = await land(setup, approved);
	expect(result.code, JSON.stringify(result)).toBe(0);
	const head = remoteHead(setup.work);
	const commits = git(setup.bare, ["rev-list", "--reverse", `${setup.current}..${head}`]).trim().split("\n");
	expect(commits).toHaveLength(2);
	const [first, second] = commits as [string, string];
	const firstPatch = patch(setup.bare, setup.current, first);
	const secondPatch = patch(setup.bare, first, second);
	expect(firstPatch).toBe(patch(setup.work, setup.base, setup.reviewed));
	expect(secondPatch).toBe(patch(setup.work, setup.reviewed, setup.tip));
	expect(result.data).toMatchObject({ overall: "PUSHED", pushed_sha: second, exact_parent_chain: {
		reviewed_base: setup.base, reviewed_tip: setup.tip, approved_diff_sha256: approved, base: setup.current,
		commits: [
			{ reviewed_sha: setup.reviewed, published_sha: first, diff_sha256: createHash("sha256").update(firstPatch).digest("hex") },
			{ reviewed_sha: setup.tip, published_sha: second, diff_sha256: createHash("sha256").update(secondPatch).digest("hex") },
		],
	} });
	expect(git(setup.work, ["rev-parse", "refs/heads/main"]).trim()).toBe(second);
	// Each member is admitted against its own sole parent, not the outer base.
	expect(readFileSync(setup.gateLog, "utf8").trim().split("\n")).toEqual([
		`--commit ${first} --base ${setup.current}`, `--commit ${second} --base ${first}`,
	]);
});

test("LANDCHAIN1 planted: approval must cover both patches and their exact tip", async () => {
	const setup = reviewedChain();
	const result = await land(setup, approval(setup.work, setup.reviewed, setup.tip));
	expect(remoteHead(setup.work)).toBe(setup.current);
	expect(readFileSync(setup.calls, "utf8")).toBe("");
	expect(result.errors?.[0]?.code, JSON.stringify(result)).toBe("LAND_QUEUE_DIFF_CHANGED");

	const approved = approval(setup.work, setup.base, setup.tip);
	git(setup.work, ["switch", "-q", "reviewed"]);
	git(setup.work, ["commit", "--amend", "-m", "feat(land): unapproved commit identity [test]"]);
	const otherTip = git(setup.work, ["rev-parse", "HEAD"]).trim();
	git(setup.work, ["switch", "-q", "main"]);
	expect(patch(setup.work, setup.reviewed, otherTip)).toBe(patch(setup.work, setup.reviewed, setup.tip));
	const changedTip = await land(setup, approved, otherTip);
	expect(changedTip.errors?.[0]?.code, JSON.stringify(changedTip)).toBe("LAND_QUEUE_DIFF_CHANGED");
	expect(remoteHead(setup.work)).toBe(setup.current);
});
