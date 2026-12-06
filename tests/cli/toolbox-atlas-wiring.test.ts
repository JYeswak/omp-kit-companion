import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { resolveOmpIdentity } from "../../src/paths.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

// TOOL_ROUTE_MODULE names the rule file under test; plant-parent.sh points it at the parent's copy.
const repo = resolve(import.meta.dir, "../..");
const ruleFile = process.env.TOOL_ROUTE_MODULE ?? join(repo, "rules", "kit-tool-route.md");
const atlas = join(repo, "skills", "toolbox-atlas", "scripts", "atlas.py");
setDefaultTimeout(Math.round(fixtureDeadlineS(60) * 1000));
const scratch = ownedTmp("toolbox-atlas-wiring");
afterAll(() => scratch.cleanup());

const text = (bytes: Uint8Array) => Buffer.from(bytes).toString();
const body = readFileSync(ruleFile, "utf8").split("\n---\n").slice(1).join("\n---\n");

function fires(command: string): boolean {
	const { launcher } = resolveOmpIdentity(process.env);
	const result = runFixture([launcher, "ttsr", "test", "--rule", ruleFile, "--source", "tool", "--tool", "bash",
		"--json", JSON.stringify({ i: "Running shell command", command })], { cwd: scratch.path });
	expect(result.rc, text(result.stderr)).toBe(0);
	const report: { triggered: unknown[]; evaluated: number } = JSON.parse(text(result.stdout));
	expect(report.evaluated).toBe(1);
	return report.triggered.length > 0;
}

// `atlas instead` refuses to route to a tool that is not on PATH (rc 1), and a Linux test worker has none of the
// operator's tools. The routing under test does not depend on the install, so give every routed binary a stub.
const stubBin = join(scratch.path, "stub-bin");
mkdirSync(stubBin, { recursive: true });
for (const name of ["fsw", "pt", "ovnfs"]) {
	writeFileSync(join(stubBin, name), "#!/bin/sh\nexit 0\n");
	chmodSync(join(stubBin, name), 0o755);
}

function atlasInstead(command: string): { rc: number; tool?: string } {
	const result = runFixture(["python3", "-B", atlas, "instead", "--json", command],
		{ cwd: scratch.path, env: { ...process.env, PATH: `${stubBin}:${process.env.PATH ?? ""}` } });
	if (result.rc !== 0) return { rc: result.rc ?? -1 };
	const report: { route: { tool: string } } = JSON.parse(text(result.stdout));
	return { rc: 0, tool: report.route.tool };
}

// Weak commands a stronger installed tool owns. None of these is a pattern the pre-atlas rule carried
// except the read case, which keeps working.
const WEAK: readonly string[] = [
	"du -sh ~/Library/Caches",
	"cd src && du -h --max-depth=1 .",
	"pkill -f worker",
	"killall node",
	"git worktree add ../wt feature",
	"strings build/app",
	"cat README.md",
];

// Commands no stronger tool owns: the rule and the atlas must both stay quiet.
const KEEP: readonly string[] = [
	"grep -n timeout notes.txt",
	"rg -n pattern src",
	"git worktree list",
	"git clone https://github.com/a/b.git",
	"df -h",
	"ls -la",
	"printf '%s\\n' 'du -sh .'",
	"echo pkill later",
	"cat a.txt b.txt | wc -l",
];

test.each(WEAK)("weak command %s fires and the hint names the atlas route", command => {
	expect(fires(command)).toBe(true);
	const route = atlasInstead(command);
	expect(route.rc).toBe(0);
	expect(body).toContain(`\`${route.tool}`);
});

test.each(KEEP)("no stronger tool owns %s: quiet in the rule and the atlas", command => {
	expect(fires(command)).toBe(false);
	expect(atlasInstead(command).rc).toBe(1);
});

test("the rule file is exactly what the atlas generates from its routes", () => {
	const check = runFixture(["python3", "-B", atlas, "hints", "--check", ruleFile], { cwd: scratch.path });
	expect(check.rc, text(check.stderr)).toBe(0);
});

// runFixture throws TIMEOUT_UNDER_LOAD when the matcher backtracks past its load-scaled deadline.
test("a long near-miss is evaluated within the fixture deadline", () => {
	expect(fires(`${"x;".repeat(60)}du -${"z".repeat(4000)}`)).toBe(false);
});
