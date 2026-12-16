// RELTIMEOUT1 (ompkit-oy36d, 2026-12-16): releasing a claim verifies the bead first, and that read used
// the guard's 3 s exec ceiling (FLYWHEEL_EXEC_TIMEOUT_MS). Measured on this host at load average ~71: a
// direct `br show` completes in 5.5 s, so the guard reported "cannot verify <bead> before parking" and
// refused the release while the bead was perfectly readable. The release read now has its own deadline
// (RELEASE_READ_TIMEOUT_MS), retries once, and names RELEASE_READ_TIMEOUT when it still gets no answer.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { createFlywheelHost, toolCall } from "./kit-flywheel-host.ts";
import type { ExecCall, FakeHost } from "./kit-flywheel-host.ts";

const base = ownedTmp("release-timeout").path;
afterAll(() => {
	rmSync(base, { recursive: true, force: true });
});

const REV = "2026-12-16T07:00:00.000Z";
const SHOW_OK = JSON.stringify([{ id: "k-oy1", title: "t", status: "in_progress", assignee: "Holder", updated_at: REV }]);
const RELEASE = 'br update k-oy1 --status open --assignee "" --if-unchanged 2026-12-16T07:00:00.000Z --actor Holder';

/** A host whose `br show` is scripted: each entry is one answer, the last one repeats. */
async function hostWithShow(answers: { killed: boolean; code?: number; stdout?: string }[]): Promise<{ h: FakeHost; project: string; shows: () => ExecCall[] }> {
	const project = join(base, `proj-${Math.random().toString(36).slice(2, 8)}`);
	mkdirSync(project, { recursive: true });
	let n = 0;
	const h = await createFlywheelHost(base, {
		env: { AGENT_NAME: "Holder" },
		respond: call => {
			if (call.command === "tmux") return { stdout: "", stderr: "no server", code: 1 };
			if (call.command === "env") return { stdout: "", stderr: "", code: 0 };
			if (call.args[0] === "show") {
				const answer = answers[Math.min(n, answers.length - 1)]!;
				n += 1;
				return { killed: answer.killed, code: answer.code ?? 0, stdout: answer.stdout ?? "", stderr: "" };
			}
			if (call.args[0] === "update" || call.args[0] === "comments") return { killed: false, code: 0, stdout: "{}", stderr: "" };
			return { killed: false, code: 0, stdout: "", stderr: "" };
		},
	});
	return { h, project, shows: () => h.execs.filter(call => call.args[0] === "show") };
}

test("control: a read that times out once and answers on the retry admits the release", async () => {
	const { h, project, shows } = await hostWithShow([{ killed: true }, { killed: false, stdout: SHOW_OK }]);
	const result = await toolCall(h, project, RELEASE);
	expect(result?.block).not.toBe(true);
	expect(shows().length).toBe(2);
	// The retry is the release deadline, not the short general read ceiling.
	expect(shows()[0]?.options?.timeout).toBeGreaterThan(3000);
});

test("planted: a read that never answers is refused by its own name and writes nothing", async () => {
	const { h, project, shows } = await hostWithShow([{ killed: true }]);
	const result = await toolCall(h, project, RELEASE);
	expect(result?.block).toBe(true);
	expect(result?.reason ?? "").toContain("RELEASE_READ_TIMEOUT");
	expect(shows().length).toBe(2);
	// Nothing was written to the tracker: no update reached the bead.
	expect(h.execs.filter(call => call.args[0] === "update").length).toBe(0);
});

test("mutant: a definite answer is not retried, so the retry cannot mask a real refusal", async () => {
	const { h, project, shows } = await hostWithShow([{ killed: false, code: 3, stdout: JSON.stringify({ error: { message: "Issue not found: k-oy1" } }) }]);
	const result = await toolCall(h, project, RELEASE);
	expect(result?.block).toBe(true);
	expect(result?.reason ?? "").toContain("PARTIAL_RELEASE_REFUSED");
	expect(result?.reason ?? "").not.toContain("RELEASE_READ_TIMEOUT");
	expect(shows().length).toBe(1);
});
