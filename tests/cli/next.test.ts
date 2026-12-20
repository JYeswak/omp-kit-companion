import { expect, test } from "bun:test";
import { changeSetAdapter, command, formatNext, next, NEXT_DATA_SCHEMA, type Adapters, type Observation } from "../../src/next.ts";
import type { RunResult } from "../../src/kitlib/run.ts";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { runFixtureAsync } from "./fixture-process.ts";

const known = (value: unknown): Observation => ({ status: "KNOWN", source: "fixture snapshot", value });
function fixtures(values: Partial<Record<keyof Adapters, unknown>> = {}): Adapters {
	const defaults = { issues: [], cycles: [], blocked: [], ready: [{ id: "ready" }], triage: { triage: { quick_wins: [], recommendations: [] } }, git: { ahead: 0 }, changes: { paths: [], diffText: "" }, acks: [], scratch: { data: { sessions: [] } }, pulse: {}, sitrep: {} };
	const adapter = (name: keyof Adapters) => async () => known(name in values ? values[name] : defaults[name]);
	return { issues: adapter("issues"), cycles: adapter("cycles"), blocked: adapter("blocked"), ready: adapter("ready"), triage: adapter("triage"),
		git: adapter("git"), changes: adapter("changes"), acks: adapter("acks"), scratch: adapter("scratch"), pulse: adapter("pulse"), sitrep: adapter("sitrep") };
}
for (const failure of ["absent", "timeout", "malformed"] as const) test(`bounded adapter ${failure} becomes UNKNOWN`, async () => {
	const adapter = command("fixture", () => [], JSON.parse, { which: () => failure === "absent" ? null : "/fixture", run: async (_argv, options) => {
		expect(options.deadline_s).toBe(10);
		return { rc: 0, timed_out: failure === "timeout", truncated: false, stdout: new TextEncoder().encode("not JSON"), stderr: new Uint8Array() } as RunResult;
	} });
	const result = await adapter({ repo: "/stock", agent: "Me" });
	expect(result.status).toBe("UNKNOWN");
	expect(result.value).toBe(null);
	if (result.status === "UNKNOWN") expect(result.reason).toContain(failure === "malformed" ? "malformed JSON" : failure);
});

test("invalid role exits usage before adapters execute", async () => {
	const adapters = fixtures();
	for (const name of Object.keys(adapters) as (keyof Adapters)[]) adapters[name] = async () => { throw Error("must not run"); };
	const result = await next({ role: "invalid" }, adapters);
	expect(result.code).toBe(2);
	expect(result.code === 2 && result.errors[0]?.code).toBe("INVALID_ROLE");
});

test("actual bounded git change set in --repo includes unpushed regex and staged bin, renders applicable_skills", async () => {
	const tmp = ownedTmp("next-skills-git");
	try {
		const git = async (...args: string[]) => {
			const result = await runFixtureAsync(["git", "-c", "user.name=Skill Station Test", "-c", "user.email=skill-station@example.invalid", ...args],
				{ cwd: tmp.path, env: { ...process.env, GIT_CEILING_DIRECTORIES: tmp.path } });
			if (result.rc !== 0 || result.timed_out || result.truncated) throw Error(new TextDecoder().decode(result.stderr));
		};
		await git("init", "--initial-branch=main");
		writeFileSync(join(tmp.path, "package.json"), '{"name":"test"}\n');
		await git("add", "package.json");
		await git("commit", "-m", "[pending] fixture baseline");
		await git("update-ref", "refs/remotes/origin/main", "HEAD");
		writeFileSync(join(tmp.path, "check.ts"), "const pattern = /^[a-z]+$/u;\n");
		await git("add", "check.ts");
		await git("commit", "-m", "[pending] fixture unpushed regex");
		writeFileSync(join(tmp.path, "package.json"), '{"name":"test","bin":{"test":"cli.js"}}\n');
		await git("add", "package.json");
		const adapters = fixtures();
		adapters.changes = changeSetAdapter();
		const result = await next({ role: "worker", repo: tmp.path }, adapters);
		if (result.code !== 0) throw Error("no guidance");
		expect(result.data.stage).toBe("no plan");
		expect(result.data.next_action?.station).toBe("plan-kickoff");
		expect(Object.keys(result.data).sort()).toEqual([...NEXT_DATA_SCHEMA.required].sort());
		expect(result.data.facts.changes?.status).toBe("KNOWN");
		expect(result.data.applicable_skills.filter(row => row.mandatory).map(row => row.skill)).toEqual([
			"regex-engineering", "agent-ergonomics-and-intuitiveness-maximization-for-cli-tools",
		]);
		expect(formatNext(result.data)).toContain("skill regex-engineering [Execute, mandatory]");
		expect(result.warnings.some(warning => warning.startsWith("UNKNOWN Execute/performance-work-order-active:"))).toBe(true);
		// A dirty tracked file (not yet staged) is included by diff HEAD as well.
		writeFileSync(join(tmp.path, "package.json"), '{"name":"test","bin":"other-cli.js"}\n');
		const dirty = await changeSetAdapter()({ repo: tmp.path, agent: null });
		expect(dirty.status).toBe("KNOWN");
		if (dirty.status === "KNOWN") expect(JSON.stringify(dirty.value)).toContain("other-cli.js");
	} finally { tmp.cleanup(); }
});

test("missing git baseline leaves skill applicability UNKNOWN, not healthy empty", async () => {
	const adapters = fixtures();
	adapters.changes = async () => ({ status: "UNKNOWN", value: null, source: "git diff", reason: "change set incomplete: missing origin/main" });
	const result = await next({ role: "worker" }, adapters);
	expect(result.data.applicable_skills).toEqual([]);
	expect(result.code === 0 && result.warnings).toContain("changes: change set incomplete: missing origin/main");
});
