import { afterAll, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createFlywheelHost, toolCall } from "../tests/fleet-guard/kit-flywheel-host";
import type { Responder } from "../tests/fleet-guard/kit-flywheel-host";
import { ownedTmp } from "../src/kitlib/tmp.ts";

const base = ownedTmp("deploy-guard").path;

afterAll(() => {
	rmSync(base, { recursive: true, force: true });
});

let sequence = 0;

function project(foundations: boolean): string {
	const dir = join(base, `project-${process.pid}-${++sequence}`);
	mkdirSync(dir);
	if (foundations) writeFileSync(join(dir, "frontend.foundations.json"), "{}");
	return dir;
}

function beadRecord(comments: { author: string; text: string }[]): string {
	return JSON.stringify([{ id: "ompkit-deploy", title: "t", status: "in_progress", assignee: "DeploySeat", comments }]);
}

function trackerResponder(text: string): Responder {
	return (call) => call.command === "br"
		? { code: 0, stdout: text, stderr: "" }
		: { code: 127, stdout: "", stderr: "not stubbed" };
}

test("DEPLOYGUARD1 control: a project without frontend.foundations.json and non-deploy wrangler commands pass", async () => {
	const host = await createFlywheelHost(base, { env: {} });
	const bare = project(false);
	expect(await toolCall(host, bare, "wrangler pages deploy dist --project-name site")).toBeUndefined();
	const gated = project(true);
	for (const command of [
		"wrangler pages dev dist",
		"wrangler dev",
		"wrangler pages project list",
		"wrangler pages deployment list",
		"wrangler --version",
		"wrangler deploy --dry-run",
		"npx wrangler login",
		"omp-kit site publish dist --project site",
	]) {
		const result = await toolCall(host, gated, command);
		expect(result?.block).not.toBe(true);
	}
});

test("DEPLOYGUARD1 refuses: a raw wrangler pages deploy in a project with frontend.foundations.json names omp-kit site publish", async () => {
	const host = await createFlywheelHost(base, { env: {} });
	const gated = project(true);
	for (const command of [
		"wrangler pages deploy dist --project-name site",
		"wrangler deploy",
		"npx wrangler pages deploy dist --project-name site",
		"sh -c 'wrangler pages deploy dist'",
	]) {
		const result = await toolCall(host, gated, command);
		expect(result?.block).toBe(true);
		expect(String(result?.reason)).toContain("omp-kit site publish");
		expect(String(result?.reason)).toContain("frontend.foundations.json");
	}
});

test("DEPLOYGUARD1 break-glass: a Joshua decision on the owned bead admits the deploy, and its absence refuses it", async () => {
	const gated = project(true);
	const granted = await createFlywheelHost(base, {
		env: { AGENT_NAME: "DeploySeat" },
		respond: trackerResponder(beadRecord([{ author: "Joshua", text: "Frontend-Gate-Break-Glass: J-2026-12-18-36" }])),
	});
	expect((await toolCall(granted, gated, "wrangler pages deploy dist --project-name site"))?.block).not.toBe(true);
	const withheld = await createFlywheelHost(base, {
		env: { AGENT_NAME: "DeploySeat" },
		respond: trackerResponder(beadRecord([])),
	});
	expect((await toolCall(withheld, gated, "wrangler pages deploy dist --project-name site"))?.block).toBe(true);
});
