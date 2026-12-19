// REVIEWSTATE1 (ompkit-o9i8g6.2): a bead with an open candidate pull request cannot move
// back to open. Positive: a fixture bead with no open candidate PR can still move back to open.
// Planted negative: the move with an open candidate PR is refused REVIEW_CANDIDATE_OPEN naming it.
// Affected-test source dependencies: extensions/kit-flywheel-guard.ts, src/pr.ts
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { join, resolve } from "node:path";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { reclaimCommand } from "../../src/drain.ts";
import { createFlywheelHost, toolCall, type Responder } from "../fleet-guard/kit-flywheel-host";

setDefaultTimeout(Math.round(fixtureDeadlineS(120) * 1000));

const REPO_ROOT = resolve(import.meta.dir, "../..");
const scopes: { cleanup: () => void }[] = [];
afterEach(() => {
	for (const scope of scopes.splice(0)) scope.cleanup();
});

const REVISION = "2026-01-01T00:00:00Z";
const CANDIDATE = "CANDIDATE_PR #116 https://github.com/example/repo/pull/116 (candidate abc123)";

function respondWith(comments: { author: string; text: string; created_at: string }[]): Responder {
	return (call) => {
		if (call.command === "br" && call.args[0] === "show") {
			return { stdout: JSON.stringify([{ id: "reviewstate-9", title: "fixture", status: "in_review", assignee: null, updated_at: REVISION, comments }]), stderr: "", code: 0 };
		}
		if (call.command === "br" && call.args[0] === "comments") {
			return { stdout: "[]", stderr: "", code: 0 };
		}
		return { stdout: "", stderr: "not stubbed", code: 127 };
	};
}

async function hostFor(comments: { author: string; text: string; created_at: string }[]) {
	const base = ownedTmp("reviewstate-refuse", { root: join(REPO_ROOT, "var", "agent-tmp") });
	scopes.push(base);
	const host = await createFlywheelHost(base.path, { env: { BR_ACTOR: "Lead" }, respond: respondWith(comments) });
	return { host, project: join(base.path, "project") };
}

async function release(comments: { author: string; text: string; created_at: string }[]) {
	const { host, project } = await hostFor(comments);
	return toolCall(host, project, reclaimCommand("reviewstate-9", REVISION, Date.parse(REVISION)));
}

async function reopen(comments: { author: string; text: string; created_at: string }[]) {
	const { host, project } = await hostFor(comments);
	return toolCall(host, project, `br reopen reviewstate-9 --reason "test reopen"`);
}

const stamp = (text: string) => ({ author: "Test", text, created_at: REVISION });

test("a fixture bead with no open candidate PR can still move back to open", async () => {
	expect(await release([])).toBeUndefined();
});

test("planted negative: moving a bead with an open candidate PR back to open is refused", async () => {
	const refused = await release([stamp(CANDIDATE)]);
	expect(refused?.block).toBe(true);
	expect(refused?.reason).toContain("REVIEW_CANDIDATE_OPEN");
	expect(refused?.reason).toContain("#116");
	expect(refused?.reason).toContain("https://github.com/example/repo/pull/116");
	expect(refused?.reason).toContain("Review and land");
	expect(refused?.reason).toContain("Nothing was changed");
});

test("a closed candidate record clears the refusal", async () => {
	expect(await release([stamp(CANDIDATE), stamp("CANDIDATE_PR_CLOSED #116")])).toBeUndefined();
});

test("planted negative: reopening a bead with an open candidate PR is refused", async () => {
	const refused = await reopen([stamp(CANDIDATE)]);
	expect(refused?.block).toBe(true);
	expect(refused?.reason).toContain("REVIEW_CANDIDATE_OPEN");
	expect(refused?.reason).toContain("#116");
});
