import { afterAll, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { createFlywheelHost, toolCall } from "../fleet-guard/kit-flywheel-host";

const moduleUrl = process.env.FLYWHEEL_GUARD_MODULE ?? new URL("../../extensions/kit-flywheel-guard.ts", import.meta.url).href;
const guard = await import(moduleUrl) as typeof import("../../extensions/kit-flywheel-guard");

const base = ownedTmp("guard-in-review-budget").path;
afterAll(() => rmSync(base, { recursive: true, force: true }));

type ExecCall = { command: string; args: string[] };
type Exec = typeof guard extends { checkTrackerMutations: (...args: infer A) => unknown } ? A extends [unknown, { exec: infer E }, ...unknown[]] ? E : never : never;

const TIMEOUT = "TEST_TIMEOUT";
function never<T>(): Promise<T> { return new Promise<T>(() => {}); }

function bounded<T>(promise: Promise<T>, ms = 900): Promise<T | typeof TIMEOUT> {
	return new Promise(resolve => {
		let settled = false;
		const timer = setTimeout(() => { if (!settled) { settled = true; resolve(TIMEOUT); } }, ms);
		promise.then(value => { if (!settled) { settled = true; clearTimeout(timer); resolve(value); } },
			() => { if (!settled) { settled = true; clearTimeout(timer); resolve(TIMEOUT); } });
	});
}

function row(acceptance: string): string {
	return JSON.stringify([{
		id: "bead-1", title: "t", status: "in_progress", assignee: "Alice", created_by: "Alice",
		acceptance_criteria: acceptance, comments: [],
	}]);
}

function makeDir(name: string): string {
	const dir = join(base, name);
	mkdirSync(dir, { recursive: true });
	return dir;
}

function mutationCalls(calls: ExecCall[]): ExecCall[] {
	return calls.filter(call => call.command === "br" && call.args[0] !== "show" && call.args[0] !== "info");
}

const REVIEW = "br update bead-1 --status in_review --actor Alice";

test("control: admits in_review inside one shared budget when optional scratch census hangs", async () => {
	const dir = makeDir("admit-scratch");
	const calls: ExecCall[] = [];
	const exec: Exec = async (command, args) => {
		calls.push({ command, args: [...args] });
		if (command === "br" && args[0] === "show") return { code: 0, stdout: row(""), stderr: "" };
		if (command === "omp-kit") return never();
		return { code: 1, stdout: "", stderr: "unstubbed" };
	};
	const started = Date.now();
	const result = await bounded(guard.checkTrackerMutations({ toolName: "bash", input: { command: REVIEW } },
		{ exec, env: { HOME: dir }, home: dir, sessionCwd: dir, handoffBudgetMs: 180 }));
	const elapsed = Date.now() - started;
	expect(result).not.toBe(TIMEOUT);
	if (result === TIMEOUT) return;
	expect(result?.block).not.toBe(true);
	expect(result?.additionalContext ?? "").toContain("HANDOFF_DEFERRED");
	expect(result?.additionalContext ?? "").toContain("scratch-census");
	expect(elapsed).toBeLessThan(850); // wallclock: p99=0.19s headroom=4.4x (measured 0.18s budget return across 6 runs on this host)
	expect(mutationCalls(calls)).toEqual([]);
});

test("control: refuses a missing receipt within the shared budget and leaves the tracker unchanged", async () => {
	const dir = makeDir("refuse-receipt");
	const calls: ExecCall[] = [];
	const exec: Exec = async (command, args) => {
		calls.push({ command, args: [...args] });
		if (command === "br" && args[0] === "show") return { code: 0, stdout: row("- [ ] [a] [build] `true` -> rc 0"), stderr: "" };
		if (command === "omp-kit") return never();
		return { code: 1, stdout: "", stderr: "unstubbed" };
	};
	const started = Date.now();
	const result = await bounded(guard.checkTrackerMutations({ toolName: "bash", input: { command: REVIEW } },
		{ exec, env: { HOME: join(dir, "home") }, home: join(dir, "home"), sessionCwd: dir, handoffBudgetMs: 180 }));
	const elapsed = Date.now() - started;
	expect(result).not.toBe(TIMEOUT);
	if (result === TIMEOUT) return;
	expect(result?.block).toBe(true);
	expect(result?.reason ?? "").toContain("SELFREPLAYGATE1");
	expect(elapsed).toBeLessThan(850); // wallclock: p99=0.19s headroom=4.4x (measured 0.18s budget return across 6 runs on this host)
	expect(mutationCalls(calls)).toEqual([]);
});

test("planted: a hanging required-receipt phase returns a typed fail-closed refusal naming the phase", async () => {
	const dir = makeDir("hang-receipt");
	const calls: ExecCall[] = [];
	const exec: Exec = async (command, args) => {
		calls.push({ command, args: [...args] });
		if (command === "br" && args[0] === "show") return never();
		return { code: 1, stdout: "", stderr: "unstubbed" };
	};
	const result = await bounded(guard.checkTrackerMutations({ toolName: "bash", input: { command: REVIEW } },
		{ exec, env: { HOME: dir }, home: dir, sessionCwd: dir, handoffBudgetMs: 180 }));
	expect(result).not.toBe(TIMEOUT);
	if (result === TIMEOUT) return;
	expect(result?.block).toBe(true);
	expect(result?.reason ?? "").toContain("HANDOFF_PHASE_REFUSED");
	expect(result?.reason ?? "").toContain("'receipt'");
	expect(result?.reason ?? "").toContain("no status change was made");
	expect(mutationCalls(calls)).toEqual([]);
});

test("planted: slow optional bead lint defers with evidence instead of consuming the shared budget", async () => {
	const dir = makeDir("slow-lint");
	const scriptsDir = makeDir("slow-lint/scripts");
	writeFileSync(join(scriptsDir, "br-update-lint.py"), "# fixture\n");
	const calls: ExecCall[] = [];
	const exec: Exec = async (command, args) => {
		calls.push({ command, args: [...args] });
		if (command === "env") return never();
		return { code: 1, stdout: "", stderr: "unstubbed" };
	};
	if (typeof guard.createHandoffBudget !== "function") throw new Error("createHandoffBudget export missing");
	const started = Date.now();
	const result = await bounded(guard.checkBeadLint({ toolName: "bash", input: { command: REVIEW } },
		{ exec, home: dir, sessionCwd: dir, scriptsDir, budget: guard.createHandoffBudget(180) }));
	const elapsed = Date.now() - started;
	expect(result).not.toBe(TIMEOUT);
	if (result === TIMEOUT) return;
	expect(result?.block).not.toBe(true);
	expect(result?.additionalContext ?? "").toContain("HANDOFF_DEFERRED");
	expect(result?.additionalContext ?? "").toContain("bead-lint");
	expect(elapsed).toBeLessThan(850); // wallclock: p99=0.19s headroom=4.4x (measured 0.18s budget return across 6 runs on this host)
	expect(mutationCalls(calls)).toEqual([]);
});

test("control handler: required receipt refusal wins inside one budget despite slow optional scratch census and bead lint", async () => {
	const dir = makeDir("handler-refuse");
	writeFileSync(join(dir, "dummy"), "");
	const h = await createFlywheelHost(dir, {
		env: { HOME: dir, XDG_STATE_HOME: join(dir, "state"), PATH: process.env.PATH ?? "", OMP_KIT_HANDOFF_BUDGET_MS: "180" },
		home: dir,
		respond: call => {
			if (call.command === "br" && call.args[0] === "show") return { code: 0, stdout: row("- [ ] [a] [build] `true` -> rc 0"), stderr: "" };
			if (call.command === "omp-kit" || call.command === "env") return never() as never;
			return { code: 1, stdout: "", stderr: "unstubbed" };
		},
	});
	const started = Date.now();
	const result = await bounded(toolCall(h, dir, REVIEW));
	const elapsed = Date.now() - started;
	expect(result).not.toBe(TIMEOUT);
	if (result === TIMEOUT) return;
	expect(result?.block).toBe(true);
	expect(result?.reason ?? "").toContain("SELFREPLAYGATE1");
	expect(elapsed).toBeLessThan(850); // wallclock: p99=0.19s headroom=4.4x (measured 0.18s budget return across 6 runs on this host)
	expect(mutationCalls(h.execs)).toEqual([]);
});

test("control handler: admit with both slow optional phases deferred with evidence", async () => {
	const dir = makeDir("handler-admit");
	const h = await createFlywheelHost(dir, {
		env: { HOME: dir, XDG_STATE_HOME: join(dir, "state"), PATH: process.env.PATH ?? "", OMP_KIT_HANDOFF_BUDGET_MS: "180" },
		home: dir,
		respond: call => {
			if (call.command === "br" && call.args[0] === "show") return { code: 0, stdout: row(""), stderr: "" };
			if (call.command === "omp-kit" || call.command === "env") return never() as never;
			return { code: 1, stdout: "", stderr: "unstubbed" };
		},
	});
	const started = Date.now();
	const result = await bounded(toolCall(h, dir, REVIEW));
	const elapsed = Date.now() - started;
	expect(result).not.toBe(TIMEOUT);
	if (result === TIMEOUT) return;
	expect(result?.block).not.toBe(true);
	expect(result?.additionalContext ?? "").toContain("HANDOFF_DEFERRED");
	expect(result?.additionalContext ?? "").toContain("scratch-census");
	expect(result?.additionalContext ?? "").toContain("bead-lint");
	expect(elapsed).toBeLessThan(850); // wallclock: p99=0.19s headroom=4.4x (measured 0.18s budget return across 6 runs on this host)
	expect(mutationCalls(h.execs)).toEqual([]);
});
