import { afterAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { resolveOmpIdentity } from "../../src/paths.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { runFixture } from "../cli/fixture-process.ts";

const repo = resolve(import.meta.dir, "../..");
// MOUNTWALK_RULE names the rule file under test; plant-parent.sh points it at a path that does not exist at the parent.
const ruleFile = process.env.MOUNTWALK_RULE ?? join(repo, "rules-fleet", "kit-no-mount-walk.md");
const ruleName = basename(ruleFile, ".md");
// omp runs from an owned scratch dir, not the checkout: a checkout's bunfig.toml can make omp-trust-guard refuse to start.
const scratch = ownedTmp("mount-walk");
afterAll(() => scratch.cleanup());

const fires: readonly (readonly [string, RegExp])[] = [
	["fd -HI x /Users/josh/checkouts", /fd|find|search/i],
	["find ~ -name x", /fd|find|search/i],
	["rg x /Users/josh/checkouts/", /rg|search/i],
	["grep -rn x ~", /grep|search/i],
	["du -sh /Users/josh/checkouts", /du|search/i],
	["ls -R /Users/josh/checkouts", /ls|search/i],
	["rg x $HOME", /rg|search/i],
	["cd /tmp && fd -HI x /Users/josh/checkouts", /fd|search/i],
];

const quiet: readonly string[] = [
	"fd x /Users/josh/checkouts/one-checkout",
	"find /Users/josh/checkouts/one-checkout -type f",
	"rg x /Users/josh/Developer/omp-kit/src",
	"grep -rn x ~/Developer/omp-kit/src",
	"du -sh /Users/josh/checkouts/one-checkout",
	"ls /Users/josh/checkouts",
	"grep x /Users/josh/checkouts",
	"printf '%s\\n' 'fd -HI x /Users/josh/checkouts'",
	"echo 'find ~ -name x'",
	"bash -c 'true' && printf '%s' \"rg x /Users/josh/checkouts\"",
];

function ttsr(command: string) {
	const { launcher } = resolveOmpIdentity(process.env);
	const result = runFixture([launcher, "ttsr", "test", "--rule", ruleFile, "--source", "tool", "--tool", "bash",
		"--json", JSON.stringify({ i: "Searching files", command })], { cwd: scratch.path });
	const stderr = Buffer.from(result.stderr).toString();
	expect(result.rc, stderr).toBe(0);
	return JSON.parse(Buffer.from(result.stdout).toString()) as { triggered: { name: string }[]; evaluated: number };
}

test("mount-walk fires: the reminder names a narrower path or an ovnfs daemon search", () => {
	const reminder = readFileSync(ruleFile, "utf8").split("\n---\n").slice(1).join("\n---\n");
	expect(reminder).toMatch(/one checkout/i);
	expect(reminder).toMatch(/ovnfs grep/);
	expect(reminder).toMatch(/ovnfs glob/);
});

test.each(fires)("mount-walk fires: %s", (command, narrower) => {
	const report = ttsr(command);
	expect(report.evaluated).toBe(1);
	expect(report.triggered.map(row => row.name)).toEqual([ruleName]);
	expect(reminderText(narrower)).toBe(true);
});

test.each(quiet)("mount-walk quiet: %s", command => {
	const report = ttsr(command);
	expect(report.evaluated).toBe(1);
	expect(report.triggered).toEqual([]);
});

function reminderText(narrower: RegExp): boolean {
	const reminder = readFileSync(ruleFile, "utf8").split("\n---\n").slice(1).join("\n---\n");
	return narrower.test(reminder) && /ovnfs grep/.test(reminder);
}
