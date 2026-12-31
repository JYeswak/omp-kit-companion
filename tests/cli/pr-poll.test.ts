// PRPOLL1 (ompkit-pr-poll-xfoo96): one GraphQL poll covers all open PRs and runs, then wakes author, reviewer and lander once per event.
import { expect, test } from "bun:test";
import { emptyPollState, pollPrsOnce, type PollPr, type PollState, type PollWake } from "../../src/pr-poll.ts";

const HEAD = "a".repeat(40);

function pr(number: number, body: string, checks: Array<{ name: string; status: string; conclusion: string | null }>): PollPr {
	return { number, head: HEAD, url: `https://example.test/pull/${String(number)}`, body, author: "JYeswak", checks };
}

function graphqlResponse(prs: PollPr[]): string {
	return JSON.stringify({ data: { repository: {
		pullRequests: { nodes: prs.map((row) => ({
			number: row.number, title: `PR ${String(row.number)}`, url: row.url, headRefOid: row.head, body: row.body,
			author: { login: "JYeswak" },
			commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { nodes: (row.checks ?? []).map((check) => ({
				__typename: "CheckRun", name: check.name, status: check.status === "completed" ? "COMPLETED" : "IN_PROGRESS", conclusion: check.conclusion,
			})) } } } }] },
		})) },
		workflowRuns: { nodes: [{ databaseId: 9001, name: "ci", headSha: HEAD, status: "completed", conclusion: "success", displayTitle: "PR 1" }] },
	} } });
}

function fixture(): { body: string } {
	const body = `Bead: ompkit-poll\nReviewer: ReviewerSeat for semantics; LanderSeat for merge\nAgent: AuthorSeat`;
	const prs: PollPr[] = [pr(1, body, [{ name: "fast", status: "completed", conclusion: "SUCCESS" }])];
	for (let n = 2; n <= 10; n++) prs.push(pr(n, `Bead: ompkit-pending-${String(n)}\nReviewer: ReviewerSeat\nAgent: AuthorSeat`, [{ name: "fast", status: "in_progress", conclusion: null }]));
	return { body: graphqlResponse(prs) };
}

test("PRPOLL1: ten open PRs and runs cost at most two GitHub requests per poll and wake author, reviewer and lander once", async () => {
	const { body } = fixture();
	let requests = 0;
	let state: PollState = emptyPollState();
	const wakes: PollWake[] = [];
	const deps = {
		query: async () => { requests += 1; return body; },
		createWake: (wake: PollWake) => { wakes.push(wake); return { ok: true, taskId: `task-${String(wakes.length)}` }; },
		approvals: (bead: string) => bead === "ompkit-poll" ? { export: HEAD } : null,
		readState: () => state,
		writeState: (next: PollState) => { state = next; },
	};
	const first = await pollPrsOnce(deps);
	expect(requests).toBeLessThanOrEqual(2);
	expect(first.prs).toBe(10);
	expect(first.runs).toBe(1);
	expect(first.errors).toEqual([]);
	expect(wakes.map((wake) => wake.event).sort()).toEqual(["author-ci-success", "lander-ready", "reviewer-ready"]);
	expect(wakes.find((wake) => wake.event === "author-ci-success")?.seat).toBe("AuthorSeat");
	expect(wakes.find((wake) => wake.event === "reviewer-ready")?.seat).toBe("ReviewerSeat");
	expect(wakes.find((wake) => wake.event === "lander-ready")?.seat).toBe("LanderSeat");
	for (const wake of wakes) {
		expect(wake.text).toContain("PR: 1");
		expect(wake.text).toContain("Bead: ompkit-poll");
		expect(wake.text).toContain(HEAD);
	}
});

test("PRPOLL1 duplicate poll for the same head creates no duplicate wake", async () => {
	const { body } = fixture();
	let state: PollState = emptyPollState();
	const wakes: PollWake[] = [];
	let requests = 0;
	const deps = {
		query: async () => { requests += 1; return body; },
		createWake: (wake: PollWake) => { wakes.push(wake); return { ok: true, taskId: `task-${String(wakes.length)}` }; },
		approvals: () => ({ export: HEAD }),
		readState: () => state,
		writeState: (next: PollState) => { state = next; },
	};
	await pollPrsOnce(deps);
	const afterFirst = wakes.length;
	expect(afterFirst).toBe(3);
	await pollPrsOnce(deps);
	expect(wakes.length).toBe(afterFirst);
	expect(requests).toBeLessThanOrEqual(2);
});
