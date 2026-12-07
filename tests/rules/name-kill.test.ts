import { afterAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { resolveOmpIdentity } from "../../src/paths.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { runFixture } from "../cli/fixture-process.ts";

// NAME_KILL_RULE names the rule file under test; plant-parent.sh points it at the parent's copy of the same rule,
// which only reminds (interruptMode never) and does not know the kill-by-substitution forms.
const repo = resolve(import.meta.dir, "../..");
const ruleFile = process.env.NAME_KILL_RULE ?? join(repo, "rules-fleet", "kit-no-pattern-kill.md");
// omp runs from an owned scratch dir, not the checkout: a checkout's bunfig.toml can make omp-trust-guard refuse to start.
const scratch = ownedTmp("name-kill");
afterAll(() => scratch.cleanup());

const cases: readonly (readonly [string, boolean])[] = [
	["pkill -f \"pipeline run\"", true],
	["killall omp", true],
	["kill $(pgrep -f x)", true],
	["pgrep -f x | xargs kill", true],
	["pkill -f \"playwright test\"; pkill -f chrome-headless-shell", true],
	["cd /tmp && pkill -9 -f worker", true],
	["sudo killall node", true],
	["kill -9 `pgrep -f x`", true],
	["kill $(pidof omp)", true],
	["pgrep -f x | xargs -r kill -9", true],
	["pgrep -f \"pipeline run\" | xargs kill", true],
	["kill 12345", false],
	["kill $PID", false],
	["echo 'never pkill -f shared runners'", false],
	["kill -9 12345", false],
	["pt", false],
	["printf 'pkill'", false],
	["pgrep -f x", false],
	["echo pkill later", false],
	["grep pkill notes.txt", false],
	["git commit -m 'stop pkill use'", false],
	["cat pids.txt | xargs kill", false],
];

test.each(cases)("name-kill: %s -> %j", (command, fires) => {
	const { launcher } = resolveOmpIdentity(process.env);
	const result = runFixture([launcher, "ttsr", "test", "--rule", ruleFile, "--source", "tool", "--tool", "bash",
		"--json", JSON.stringify({ i: "Running shell command", command })], { cwd: scratch.path });
	expect(result.rc, Buffer.from(result.stderr).toString()).toBe(0);
	const report = JSON.parse(Buffer.from(result.stdout).toString()) as { triggered: unknown[]; evaluated: number };
	expect(report.evaluated).toBe(1);
	expect(report.triggered.length > 0).toBe(fires);
});

// omp's `ttsr test` reports a match, not an interrupt. The stop is the rule's own interruptMode: TtsrCoordinator
// #shouldInterrupt aborts a tool-call argument match for tool-only and always, and a "never" rule only injects.
test("name-kill: the rule interrupts a bash tool call before it runs", () => {
	const head = readFileSync(ruleFile, "utf8").split("\n---\n")[0] ?? "";
	expect(/^interruptMode:\s*(tool-only|always)\s*$/m.test(head), head.split("\n").filter((line) => line.startsWith("interruptMode")).join()).toBe(true);
	expect(/^scope:\s*tool:bash\s*$/m.test(head)).toBe(true);
});
