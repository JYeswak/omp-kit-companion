import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import pkg from "../../package.json";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";

const script = process.env.CHECKOUT_DEPS_SCRIPT ?? join(import.meta.dir, "../../scripts/checkout-deps.sh");
const decoder = new TextDecoder();

function manifest(name: string): string {
	return `${JSON.stringify({ name, private: true })}\n`;
}

async function fixture(run: (paths: { project: string; bin: string; log: string; root: string }) => Promise<void>): Promise<void> {
	const tmp = ownedTmp("checkout-deps");
	try {
		const root = realpathSync(tmp.path);
		const project = join(root, "checkout");
		const bin = join(root, "bin");
		const log = join(root, "bun.log");
		mkdirSync(project);
		mkdirSync(bin);
		writeFileSync(join(project, "package.json"), manifest(pkg.name));
		writeFileSync(join(project, "bun.lock"), "{}\n");
		const fakeBun = join(bin, "bun");
		writeFileSync(fakeBun, '#!/bin/sh\nprintf \'%s|%s\\n\' "$PWD" "$*" >"$FAKE_BUN_LOG"\nmkdir -p node_modules\n');
		chmodSync(fakeBun, 0o755);
		await run({ project, bin, log, root });
	} finally {
		tmp.cleanup();
	}
}

test("OVNFSDEPS1 installs frozen dependencies in an isolated project checkout", async () => {
	await fixture(async ({ project, bin, log }) => {
		const result = await runFixtureAsync(["sh", script, project], {
			cwd: project,
			env: { PATH: `${bin}:${process.env.PATH ?? ""}`, FAKE_BUN_LOG: log },
			floor_s: 30,
			label: "checkout-deps",
		});
		expect(result.rc, decoder.decode(result.stderr)).toBe(0);
		expect(decoder.decode(result.stdout).trim()).toBe(`checkout-deps: installed frozen dependencies in ${project}`);
		expect(readFileSync(log, "utf8").trim()).toBe(`${project}|install --frozen-lockfile --ignore-scripts`);
	});
}, fixtureDeadlineS(30) * 1_000);

test("OVNFSDEPS1 refuses a directory that is not this project's checkout in one line", async () => {
	await fixture(async ({ root, bin }) => {
		const foreign = join(root, "foreign");
		mkdirSync(foreign);
		writeFileSync(join(foreign, "package.json"), manifest("some-other-project"));
		writeFileSync(join(foreign, "bun.lock"), "{}\n");
		const result = await runFixtureAsync(["sh", script, foreign], {
			cwd: foreign,
			env: { PATH: `${bin}:${process.env.PATH ?? ""}` },
			floor_s: 30,
			label: "checkout-deps-refusal",
		});
		const lines = decoder.decode(result.stderr).trim().split("\n");
		expect(result.rc).toBe(2);
		expect(decoder.decode(result.stdout)).toBe("");
		expect(lines).toHaveLength(1);
		expect(lines[0]).toContain("checkout-deps: ");
		expect(lines[0]).toContain("not an omp-kit-companion checkout");
	});
}, fixtureDeadlineS(30) * 1_000);

test("control: the install guard still refuses bun install outside an owned project", async () => {
	const tmp = ownedTmp("checkout-deps-guard");
	try {
		const workspace = realpathSync(tmp.path);
		const child = join(workspace, "child");
		mkdirSync(child);
		writeFileSync(join(workspace, "package.json"), manifest("guard-fixture"));
		const extension = await import(join(import.meta.dir, "../../extensions/install-ancestor-prefix.ts"));
		const handlers: Array<(event: unknown, context: unknown) => Promise<{ block: true; reason: string } | undefined>> = [];
		await extension.default({ setLabel() {}, on(_event: string, handler: typeof handlers[number]) { handlers.push(handler); } });
		const block = await handlers[0]!({ toolName: "bash", input: { command: "bun install --frozen-lockfile", cwd: child } }, { cwd: child, sessionManager: { getSessionId: () => "checkout-deps-guard" } });
		expect(block).toMatchObject({ block: true });
		expect(block?.reason).toContain("install-ancestor-prefix");
	} finally {
		tmp.cleanup();
	}
}, fixtureDeadlineS(30) * 1_000);
