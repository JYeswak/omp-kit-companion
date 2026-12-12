// CIPREPPAR1 (ompkit-vsg6s.3): the hosted fast lane runs its two independent provisioning branches
// (pinned npm/TS/OMP + verified br, and signed Ubuntu bubblewrap) through one join. These cases run that
// same production join with harmless commands: the control shows both branches overlap and the gate line
// comes only after both pass; each plant fails one side and must end provisioning with that side named,
// no gate line, and no leaked child.
import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp, type OwnedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";

const root = resolve(import.meta.dir, "../..");
const scratch = join(root, "var", "agent-tmp");
mkdirSync(scratch, { recursive: true, mode: 0o700 });
const created: OwnedTmp[] = [];

function work(label: string): string {
	const owned = ownedTmp(`ciprep1-${label}`, { root: scratch });
	created.push(owned);
	return owned.path;
}

function branch(path: string, body: string): string {
	writeFileSync(path, `#!/bin/bash\nset -euo pipefail\n${body}\n`);
	return path;
}

async function runJoin(workspace: string, left: string, right: string) {
	const result = await runFixtureAsync(["sh", join(root, "scripts", "ci-prep-parallel.sh")], {
		cwd: root,
		env: {
			...process.env,
			PREP_LEFT: left,
			PREP_RIGHT: right,
			PREP_LEFT_NAME: "pinned tools (npm, br)",
			PREP_RIGHT_NAME: "bubblewrap (apt)",
			PREP_LOG_DIR: join(workspace, "logs"),
		},
		floor_s: 60,
	});
	const decoder = new TextDecoder();
	return { rc: result.rc, out: decoder.decode(result.stdout) + decoder.decode(result.stderr) };
}

test("CIPREPPAR1 the join overlaps both branches and gates after both pass", async () => {
	const workspace = work("control");
	const both = join(workspace, "both-ran");
	const left = branch(join(workspace, "left.sh"), `sleep 1\nprintf 'left done\\n' >>"${both}"`);
	// A slower right branch proves the gate waits for the later finish, not just the first.
	const right = branch(join(workspace, "right.sh"), `sleep 2\nprintf 'right done\\n' >>"${both}"`);
	const run = await runJoin(workspace, left, right);
	expect(run.rc, run.out).toBe(0);
	const lines = run.out.split("\n");
	const startLeft = lines.indexOf("CIPREPPAR1 start pinned tools (npm, br)");
	const startRight = lines.indexOf("CIPREPPAR1 start bubblewrap (apt)");
	const finishAt = lines.findIndex(line => line.startsWith("CIPREPPAR1 finish "));
	expect(startLeft).toBeGreaterThanOrEqual(0);
	expect(startRight).toBeGreaterThanOrEqual(0);
	// Both childhood start markers precede either finish marker: the branches really overlapped.
	expect(finishAt).toBeGreaterThan(startLeft);
	expect(finishAt).toBeGreaterThan(startRight);
	expect(run.out).toContain("CIPREPPAR1 both branches passed");
	expect(readFileSync(both, "utf8").trim().split("\n").sort()).toEqual(["left done", "right done"]);

	const workflow = readFileSync(join(root, ".github", "workflows", "ci.yml"), "utf8");
	expect(workflow).toContain("sh scripts/ci-prep-parallel.sh");
	expect(workflow).not.toContain("name: Install the probed TypeScript servers, br and the certified OMP");
	expect(workflow).not.toContain("name: Install bubblewrap for containment contracts");
}, fixtureDeadlineS(120) * 1000);

test("CIPREPPAR1 a failing pinned-tools branch names that side, gates nothing and leaks no child", async () => {
	const workspace = work("plant-left");
	const rightRan = join(workspace, "right-ran");
	const left = branch(join(workspace, "left.sh"), "echo 'br sha256 mismatch' >&2\nexit 1");
	const right = branch(join(workspace, "right.sh"), `sleep 1\nprintf 'right done\\n' >>"${rightRan}"`);
	const run = await runJoin(workspace, left, right);
	expect(run.rc).not.toBe(0);
	expect(run.out).toContain("CIPREPPAR1 FAILED pinned tools (npm, br) rc=1");
	expect(run.out).toContain("br sha256 mismatch");
	expect(run.out).not.toContain("CIPREPPAR1 both branches passed");
	// The join waited for the sibling branch: its marker exists, so nothing was leaked as an orphan.
	expect(existsSync(rightRan)).toBe(true);
}, fixtureDeadlineS(120) * 1000);

test("CIPREPPAR1 a failing apt branch names that side, gates nothing and leaks no child", async () => {
	const workspace = work("plant-right");
	const leftRan = join(workspace, "left-ran");
	const left = branch(join(workspace, "left.sh"), `sleep 1\nprintf 'left done\\n' >>"${leftRan}"`);
	const right = branch(join(workspace, "right.sh"), "echo 'E: Unable to locate package bubblewrap' >&2\nexit 100");
	const run = await runJoin(workspace, left, right);
	expect(run.rc).not.toBe(0);
	expect(run.out).toContain("CIPREPPAR1 FAILED bubblewrap (apt) rc=100");
	expect(run.out).toContain("Unable to locate package bubblewrap");
	expect(run.out).not.toContain("CIPREPPAR1 both branches passed");
	expect(existsSync(leftRan)).toBe(true);
}, fixtureDeadlineS(120) * 1000);
