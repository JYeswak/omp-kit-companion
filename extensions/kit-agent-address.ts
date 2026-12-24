/**
 * kit-agent-address (bead ompkit-rhy9.46 AGENTADDRESS1): rewrites failed
 * `write` results for dead `agent://<pid>` addresses. When the same
 * sessionFile is live under a different pid, the failure names the current
 * live address (and agent name when available) and says "resend there".
 * Timed-out / unconfirmed deliveries are labelled
 * "undelivered, seat frozen or restarting". Never retries, never claims
 * delivery, keeps isError: true.
 */
import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { incarnationSync } from "../src/kitlib/proc.ts";
import { runSync } from "../src/kitlib/run.ts";

export interface AgentAddressDeps {
	home?: string;
	readReceipt?: (pid: number) => KitLoadReceipt | null;
	resolveLiveSeat?: (deadPid: number) => { pid: number; name?: string } | null;
	lookupAgentName?: (pid: number) => string | undefined;
}

export interface KitLoadReceipt {
	pid: number;
	processStart?: string;
	sessionFile?: string;
}

export interface AgentAddressEvent {
	toolName: string;
	input?: { path?: unknown; content?: unknown };
	content?: Array<{ type: string; text?: string }>;
	isError?: boolean;
}

const AGENT_PATH_RE = /^agent:\/\/(\d+)(?:\/|$)/;
const DEAD_PID_RES = [/No live omp instance with pid (\d+)/i, /(\d+) is not running/i];
const TIMEOUT_RES = [/Delivery unconfirmed \(timed out\)/i, /No answer/i, /timed out/i];

function defaultReadReceipt(home: string, pid: number): KitLoadReceipt | null {
	try {
		const raw = readFileSync(join(home, ".local/state/omp-kit/composer", `kit-load.${pid}.json`), "utf8");
		const parsed = JSON.parse(raw) as Partial<KitLoadReceipt>;
		if (typeof parsed.pid !== "number" || typeof parsed.sessionFile !== "string") return null;
		return { pid: parsed.pid, processStart: parsed.processStart, sessionFile: parsed.sessionFile };
	} catch { return null; }
}

function defaultLookupAgentName(pid: number): string | undefined {
	try {
		const res = runSync(["ps", "-p", String(pid), "-wwE"], { deadline_s: 2 });
		if (res.rc !== 0) return undefined;
		const m = / AGENT_NAME=([^\s]+)/.exec(new TextDecoder().decode(res.stdout));
		return m?.[1];
	} catch { return undefined; }
}

function defaultResolveLiveSeat(home: string, deadPid: number): { pid: number; name?: string } | null {
	const dead = defaultReadReceipt(home, deadPid);
	if (!dead?.sessionFile) return null;
	let entries: string[];
	try { entries = readdirSync(join(home, ".local/state/omp-kit/composer")); } catch { return null; }
	for (const entry of entries) {
		const m = /^kit-load\.(\d+)\.json$/.exec(entry);
		if (!m) continue;
		const pid = Number(m[1]);
		if (pid === deadPid) continue;
		const receipt = defaultReadReceipt(home, pid);
		if (!receipt || receipt.sessionFile !== dead.sessionFile) continue;
		if (typeof receipt.processStart !== "string") continue;
		const inc = incarnationSync(pid);
		if (!inc || inc.start !== receipt.processStart) continue;
		const name = defaultLookupAgentName(pid);
		return name ? { pid, name } : { pid };
	}
	return null;
}

function textOf(event: AgentAddressEvent): string {
	return (event.content ?? []).filter(c => c.type === "text" && typeof c.text === "string").map(c => c.text as string).join("\n");
}

export function rewriteAgentAddressResult(event: AgentAddressEvent, deps: AgentAddressDeps = {}): { isError: true; content: Array<{ type: "text"; text: string }> } | undefined {
	if (event.toolName !== "write") return undefined;
	const path = typeof event.input?.path === "string" ? event.input.path : "";
	const match = AGENT_PATH_RE.exec(path);
	if (!match) return undefined;
	const text = textOf(event);
	if (text.includes("resend there") || text.includes("delivery not confirmed:")) return undefined;

	if (!event.isError) return undefined;

	const deadFromContent = DEAD_PID_RES.flatMap(re => { const m = re.exec(text); return m ? [Number(m[1])] : []; })[0];
	const hasDeadSignal = deadFromContent !== undefined || DEAD_PID_RES.some(re => re.test(text));
	const deadPid = deadFromContent ?? Number(match[1]);
	if (hasDeadSignal) {
		const home = deps.home ?? homedir();
		const live = deps.resolveLiveSeat
			? deps.resolveLiveSeat(deadPid)
			: defaultResolveLiveSeat(home, deadPid);
		if (!live) {
			return { isError: true, content: [{ type: "text", text: `${text}\nNo live seat shares this session; no address inferred.` }] };
		}
		const name = live.name ?? deps.lookupAgentName?.(live.pid);
		const named = name ? ` (${name})` : "";
		return {
			isError: true,
			content: [{ type: "text", text: `Failed: ${deadPid} is not running. The same session is live at agent://${live.pid}${named}. Resend there; the original message was not delivered.` }],
		};
	}

	// Timed-out / unconfirmed delivery: label it, never retry.
	if (TIMEOUT_RES.some(re => re.test(text))) {
		const seen = `history://${match[1]}`;
		return { isError: true, content: [{ type: "text", text: `${text}\ndelivery not confirmed: it may have arrived. Check ${seen} before you send again (seat busy, frozen or restarting)` }] };
	}
	return undefined;
}

export default async function kitAgentAddress(pi: { on: (hook: string, handler: (event: AgentAddressEvent) => unknown) => void }, deps: AgentAddressDeps = {}): Promise<void> {
	pi.on("tool_result", async (event: AgentAddressEvent) => rewriteAgentAddressResult(event, deps));
}
