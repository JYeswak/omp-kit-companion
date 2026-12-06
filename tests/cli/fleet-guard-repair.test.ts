// FLEETREPAIR1 (ompkit-26xhq.1): an invalid .omp/fleet.json must allow its own valid repair and nothing else.
// Under `unavailable` the policy marker may be replaced only with exactly {"enabled": true|false}
// (the schema fleetPolicyState accepts); any other payload is refused by write-own and no bytes land,
// while reads and the other unrelated requests keep their FLEETAPPLIC1 verdicts.
import { afterAll, afterEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type guardModuleDefault from "../../extensions/fleet-guard.ts";
import { fleetPolicyState } from "../../extensions/fleet-policy.ts";
import type { FleetGuardEvent } from "../../src/fleet-guard/scratch.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

// plant-parent.sh points FLEETGUARD_MODULE at the parent's copy of the extension, so the specifier is runtime-selected.
const fleetGuard = (await import(process.env.FLEETGUARD_MODULE ?? "../../extensions/fleet-guard.ts")).default as typeof guardModuleDefault;

mkdirSync(join(import.meta.dir, "../../var/agent-tmp"), { recursive: true });
const owned = ownedTmp("fleet-guard-repair", { root: join(import.meta.dir, "../../var/agent-tmp") });
const base = realpathSync(owned.path);
afterAll(() => owned.cleanup());

const roots: string[] = [];
afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
const savedCeiling = process.env.GIT_CEILING_DIRECTORIES;
afterEach(() => {
	if (savedCeiling === undefined) delete process.env.GIT_CEILING_DIRECTORIES;
	else process.env.GIT_CEILING_DIRECTORIES = savedCeiling;
});

const BROKEN = '{"enabled": true, "value": {}}\n';
let freshSeq = 0;
// A fixture repo with its own git init; the ceiling keeps git from discovering the parent checkout.
function fixture(): { cwd: string; marker: string; note: string } {
	const cwd = join(base, `fleetrepair-${process.pid}-${++freshSeq}`);
	mkdirSync(join(cwd, ".omp"), { recursive: true });
	roots.push(cwd);
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (value !== undefined && !key.startsWith("GIT_")) env[key] = value;
	}
	env.GIT_CONFIG_NOSYSTEM = "1";
	env.GIT_CONFIG_GLOBAL = "/dev/null";
	env.GIT_CEILING_DIRECTORIES = base;
	const inited = runFixture(["git", "init", "-q", "-b", "main"], { cwd, env, floor_s: fixtureDeadlineS() });
	if (inited.rc !== 0) throw new Error(`git init failed: ${new TextDecoder().decode(inited.stderr)}`);
	const marker = join(cwd, ".omp", "fleet.json");
	const note = join(cwd, "note.txt");
	writeFileSync(marker, BROKEN);
	writeFileSync(note, "fixture notes\n");
	return { cwd, marker, note };
}

type Verdict = { block?: boolean; reason?: string } | undefined;
type Handler = (event: FleetGuardEvent, context?: unknown) => Promise<Verdict>;

async function seated(cwd: string): Promise<(event: FleetGuardEvent) => Promise<Verdict>> {
	process.env.GIT_CEILING_DIRECTORIES = base;
	const handlers: Handler[] = [];
	await fleetGuard({
		setLabel(): void {},
		on(event: string, handler: unknown): void {
			if (event === "tool_call") handlers.push(handler as Handler);
		},
	} as unknown as Parameters<typeof fleetGuard>[0], { cwd, pid: process.pid, env: {} });
	const handler = handlers[0]!;
	const context = { cwd, sessionManager: { getSessionId: () => "01a15012-af9e-7628-bee6-496084668412" }, ui: { notify: () => {} } };
	return (event) => handler(event, context);
}

// The host tool writes only what the guard admitted; these stand in for the write and edit tools.
function landWrite(verdict: Verdict, marker: string, content: string): void {
	if (verdict === undefined) writeFileSync(marker, content);
}
function putBody(body: string): string {
	return body.split("\n").map((row) => `+${row}`).join("\n");
}
function editInput(marker: string, ops: string): FleetGuardEvent {
	return { toolName: "edit", input: { input: `[${marker}#1A2B]\n${ops}\n` } };
}
function landEdit(verdict: Verdict, marker: string, body: string): void {
	if (verdict === undefined) writeFileSync(marker, `${body}\n`);
}

const UNAVAILABLE = "WRITE_OWN_POLICY_UNAVAILABLE";

test("FLEETREPAIR1 valid repair: the exact policy reads, a write repair lands its exact bytes and the policy governs the next call", async () => {
	const { cwd, marker } = fixture();
	process.env.GIT_CEILING_DIRECTORIES = base;
	expect((await fleetPolicyState(cwd)).kind).toBe("unavailable");
	const guard = await seated(cwd);
	expect(await guard({ toolName: "read", input: { path: marker } })).toBeUndefined();
	expect(readFileSync(marker, "utf8")).toBe(BROKEN);
	// A replacement the policy schema rejects is refused first, so the valid repair below is the only way out.
	const wrong = await guard({ toolName: "write", input: { path: marker, content: '{"enabled": "yes"}\n' } });
	expect(wrong?.block).toBe(true);
	expect(wrong?.reason).toContain(UNAVAILABLE);
	landWrite(wrong, marker, '{"enabled": "yes"}\n');
	expect(readFileSync(marker, "utf8")).toBe(BROKEN);
	// Before the repair the raw push is refused as a hazard; the policy is not yet in force.
	const replacement = '{"enabled": true}\n';
	const verdict = await guard({ toolName: "write", input: { path: marker, content: replacement } });
	expect(verdict).toBeUndefined();
	landWrite(verdict, marker, replacement);
	expect(readFileSync(marker, "utf8")).toBe(replacement);
	expect((await fleetPolicyState(cwd)).kind).toBe("on");
	const push = await guard({ toolName: "bash", input: { command: "git push origin main" } });
	expect(push?.block).toBe(true);
	expect(push?.reason).toContain("raw `git push` is refused");
});

test("FLEETREPAIR1 valid repair: an edit repair to enabled false lands exact bytes and ordinary writes are then admitted", async () => {
	const { cwd, marker, note } = fixture();
	process.env.GIT_CEILING_DIRECTORIES = base;
	const guard = await seated(cwd);
	const refused = await guard({ toolName: "write", input: { path: note, content: "y\n" } });
	expect(refused?.block).toBe(true);
	expect(refused?.reason).toContain(UNAVAILABLE);
	const body = '{"enabled": false}';
	const wrongBody = '{"enabled": false, "extra": 1}';
	const wrong = await guard(editInput(marker, `PUT 1.=1:\n${putBody(wrongBody)}`));
	expect(wrong?.block).toBe(true);
	landEdit(wrong, marker, wrongBody);
	expect(readFileSync(marker, "utf8")).toBe(BROKEN);
	const verdict = await guard(editInput(marker, `PUT 1.=1:\n${putBody(body)}`));
	expect(verdict).toBeUndefined();
	landEdit(verdict, marker, body);
	expect(readFileSync(marker, "utf8")).toBe(`${body}\n`);
	expect((await fleetPolicyState(cwd)).kind).toBe("off");
	// Policy off: the write that unavailable refused is no longer governed by write-own.
	expect(await guard({ toolName: "write", input: { path: note, content: "y\n" } })).toBeUndefined();
});

test("FLEETREPAIR1 valid repair: a multi-row pretty-printed policy body is admitted", async () => {
	const { cwd, marker } = fixture();
	const guard = await seated(cwd);
	const body = '{\n  "enabled": true\n}';
	const wrongBody = '{\n  "enabled": "true"\n}';
	const wrong = await guard(editInput(marker, `PUT 1.=1:\n${putBody(wrongBody)}`));
	expect(wrong?.block).toBe(true);
	const verdict = await guard(editInput(marker, `PUT 1.=1:\n${putBody(body)}`));
	expect(verdict).toBeUndefined();
	landEdit(verdict, marker, body);
	expect((await fleetPolicyState(cwd)).kind).toBe("on");
});

const INVALID_PAYLOADS: Array<[string, string]> = [
	["malformed json", '{"enabled": tru'],
	["wrong boolean type string", '{"enabled": "true"}'],
	["wrong boolean type number", '{"enabled": 1}'],
	["extra field", '{"enabled": true, "value": {}}'],
	["missing field", "{}"],
	["array", "[true]"],
	["scalar", "true"],
	["null", "null"],
	["empty", ""],
];

for (const [label, payload] of INVALID_PAYLOADS) {
	test(`FLEETREPAIR1 invalid replacement: write of ${label} is refused and no bytes land`, async () => {
		const { cwd, marker } = fixture();
		process.env.GIT_CEILING_DIRECTORIES = base;
		const guard = await seated(cwd);
		const verdict = await guard({ toolName: "write", input: { path: marker, content: `${payload}\n` } });
		expect(verdict?.block).toBe(true);
		expect(verdict?.reason).toContain(UNAVAILABLE);
		landWrite(verdict, marker, `${payload}\n`);
		expect(readFileSync(marker, "utf8")).toBe(BROKEN);
		expect((await fleetPolicyState(cwd)).kind).toBe("unavailable");
	});
	if (payload === "") continue; // an edit body needs at least one `+` row
	test(`FLEETREPAIR1 invalid replacement: edit of ${label} is refused and no bytes land`, async () => {
		const { cwd, marker } = fixture();
		process.env.GIT_CEILING_DIRECTORIES = base;
		const guard = await seated(cwd);
		const verdict = await guard(editInput(marker, `PUT 1.=1:\n${putBody(payload)}`));
		expect(verdict?.block).toBe(true);
		expect(verdict?.reason).toContain(UNAVAILABLE);
		landEdit(verdict, marker, payload);
		expect(readFileSync(marker, "utf8")).toBe(BROKEN);
		expect((await fleetPolicyState(cwd)).kind).toBe("unavailable");
	});
}

test("FLEETREPAIR1 invalid replacement: a write without content is refused", async () => {
	const { cwd, marker } = fixture();
	const guard = await seated(cwd);
	const verdict = await guard({ toolName: "write", input: { path: marker } });
	expect(verdict?.block).toBe(true);
	expect(verdict?.reason).toContain(UNAVAILABLE);
});

const good = putBody('{"enabled": true}');
const NOT_ONE_PUT: Array<[string, string]> = [
	["a bare CUT", "CUT 1.=1"],
	["a PUT followed by a CUT", `PUT 1.=1:\n${good}\nCUT 2.=2`],
	["two PUT blocks", `PUT 1.=1:\n${good}\nPUT >$:\n${good}`],
	["a bodyless register paste", "PUT 1.=1 @policy"],
	["a stray line after the body", `PUT 1.=1:\n${good}\nstray line`],
];
for (const [label, ops] of NOT_ONE_PUT) {
	test(`FLEETREPAIR1 invalid replacement: an edit with ${label} is refused`, async () => {
		const { cwd, marker } = fixture();
		const guard = await seated(cwd);
		const verdict = await guard(editInput(marker, ops));
		expect(verdict?.block).toBe(true);
		expect(verdict?.reason).toMatch(/WRITE_OWN_(POLICY_UNAVAILABLE|UNRESOLVED)/);
		expect(readFileSync(marker, "utf8")).toBe(BROKEN);
	});
}

test("FLEETREPAIR1 invalid replacement: a second section naming another file never rides on the marker repair", async () => {
	const { cwd, marker, note } = fixture();
	const guard = await seated(cwd);
	const verdict = await guard({ toolName: "edit", input: { input: `[${marker}#1A2B]\nPUT 1.=1:\n${good}\n[${note}#1A2B]\nPUT 1.=1:\n+x\n` } });
	expect(verdict?.block).toBe(true);
	expect(readFileSync(marker, "utf8")).toBe(BROKEN);
});

test("FLEETREPAIR1 invalid replacement: unrelated requests keep their FLEETAPPLIC1 verdicts after a refused repair", async () => {
	const { cwd, marker, note } = fixture();
	process.env.GIT_CEILING_DIRECTORIES = base;
	const guard = await seated(cwd);
	const refusedRepair = await guard({ toolName: "write", input: { path: marker, content: '{"enabled": "yes"}\n' } });
	expect(refusedRepair?.block).toBe(true);
	expect(await guard({ toolName: "read", input: { path: note } })).toBeUndefined();
	expect(await guard({ toolName: "glob", input: { path: cwd, pattern: "*" } })).toBeUndefined();
	expect(await guard({ toolName: "wait", input: {} })).toBeUndefined();
	expect(await guard({ toolName: "eval", input: { language: "py", code: "print(1)" } })).toBeUndefined();
	expect(await guard({ toolName: "bash", input: { command: "ls" } })).toBeUndefined();
	const push = await guard({ toolName: "bash", input: { command: "git push origin main" } });
	expect(push?.block).toBe(true);
	expect(push?.reason).toContain("raw `git push` is refused");
	const write = await guard({ toolName: "write", input: { path: note, content: "changed\n" } });
	expect(write?.block).toBe(true);
	expect(write?.reason).toContain(UNAVAILABLE);
	expect(readFileSync(note, "utf8")).toBe("fixture notes\n");
	expect(readFileSync(marker, "utf8")).toBe(BROKEN);
});
