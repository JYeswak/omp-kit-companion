import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { incarnationSync } from "../src/kitlib/proc.ts";
import { ownedTmp } from "../src/kitlib/tmp.ts";
import kitAgentAddress, { rewriteAgentAddressResult, type AgentAddressEvent } from "./kit-agent-address";

function writeEvent(path: string, text: string, isError = true): AgentAddressEvent {
	return { toolName: "write", input: { path, content: "hello" }, content: [{ type: "text", text }], isError };
}

const liveDeps = { resolveLiveSeat: (_pid: number) => ({ pid: 32305, name: "PeachLeopard" }) };
const noLiveDeps = { resolveLiveSeat: () => null };
const scratch = ownedTmp("agent-address", { bead: "ompkit-rhy9.46" });
afterAll(() => scratch.cleanup());

describe("kit-agent-address", () => {
	test("live address unchanged", () => {
		let lookups = 0;
		const out = rewriteAgentAddressResult(
			writeEvent("agent://32305", "delivered", false),
			{ resolveLiveSeat: () => { lookups++; return { pid: 32305 }; } },
		);
		expect(out).toBeUndefined();
		expect(lookups).toBe(0);
	});

	test("dead pid names current address", () => {
		const out = rewriteAgentAddressResult(writeEvent("agent://7583", "7583 is not running"), liveDeps);
		expect(out?.isError).toBe(true);
		expect(out?.content[0]?.text).toContain("agent://32305");
		expect(out?.content[0]?.text).toContain("PeachLeopard");
		expect(out?.content[0]?.text.toLowerCase()).toContain("resend there");
	});

	test("timed out delivery is not called undelivered", () => {
		const out = rewriteAgentAddressResult(writeEvent("agent://32305", "Delivery unconfirmed (timed out)"));
		expect(out?.isError).toBe(true);
		expect(out?.content[0]?.text).toContain("delivery not confirmed: it may have arrived");
		expect(out?.content[0]?.text).toContain("history://32305");
		expect(out?.content[0]?.text).not.toContain("undelivered");
	});

	test("dead process wins over the timeout sentence", () => {
		const raw = "Failed: 91261 is not running. Delivery unconfirmed (timed out).";
		const out = rewriteAgentAddressResult(writeEvent("agent://91261", raw), liveDeps);
		expect(out?.content[0]?.text).toContain("agent://32305");
		expect(out?.content[0]?.text).toContain("PeachLeopard");
		expect(out?.content[0]?.text).not.toContain("delivery not confirmed");
	});

	test("dead pid without live session", () => {
		const out = rewriteAgentAddressResult(writeEvent("agent://7583", "7583 is not running"), noLiveDeps);
		expect(out?.isError).toBe(true);
		expect(out?.content[0]?.text).toContain("No live seat shares this session");
		expect(out?.content[0]?.text).not.toContain("agent://32305");
	});

	test("live session is not no-seat", () => {
		const out = rewriteAgentAddressResult(writeEvent("agent://7583", "No live omp instance with pid 7583"), liveDeps);
		expect(out?.content[0]?.text).toContain("agent://32305");
		expect(out?.content[0]?.text).not.toContain("No live seat shares this session");
	});

	test("default resolver requires a live processStart and picks only the live seat", () => {
		const home = scratch.path;
		const composer = join(home, ".local/state/omp-kit/composer");
		mkdirSync(composer, { recursive: true });
		const session = join(home, "session.jsonl");
		writeFileSync(session, "");
		const livePid = process.pid;
		const liveStart = incarnationSync(livePid)?.start;
		expect(typeof liveStart).toBe("string");
		const receipt = (pid: number, processStart?: string) => writeFileSync(
			join(composer, `kit-load.${pid}.json`),
			JSON.stringify({ pid, sessionFile: session, ...(processStart === undefined ? {} : { processStart }) }),
		);
		receipt(999999, "dead-start");
		receipt(process.ppid, "wrong-start");
		receipt(1);
		receipt(livePid, liveStart);
		const out = rewriteAgentAddressResult(writeEvent("agent://999999", "999999 is not running"), { home });
		expect(out?.content[0]?.text).toContain(`agent://${livePid}`);
		expect(out?.content[0]?.text).not.toContain("agent://1 ");
		expect(out?.content[0]?.text).not.toContain(`agent://${process.ppid}`);
		rmSync(join(composer, `kit-load.${livePid}.json`));
		const noLive = rewriteAgentAddressResult(writeEvent("agent://999999", "999999 is not running"), { home });
		expect(noLive?.content[0]?.text).toContain("No live seat shares this session");
	});
});
