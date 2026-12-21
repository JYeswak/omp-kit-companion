import { readFileSync } from "node:fs";
import { join } from "node:path";
import { findSeatRecordForPane, NO_SEAT, seatChannelStateDir, sendSeatChannelMessage, type SeatChannelOutcome } from "../src/seat-channel.ts";

const CALLBACK_TIMEOUT_MS = 1_500;
const CALLBACK_RECEIPT_POLL_MS = 250;
const EXCERPT_LIMIT = 200;

interface AgentEndMessage {
	role?: unknown;
	content?: unknown;
}

export interface AgentEndEvent {
	messages: readonly AgentEndMessage[];
	willContinue?: boolean;
}

interface FleetSession {
	coordinatorPane?: unknown;
	workerPanes?: unknown;
}

interface FleetConfig {
	sessions?: unknown;
}

export interface CallbackDeps {
	home?: string;
	pane?: string;
	env?: Readonly<Record<string, string | undefined>>;
	readConfig?: (path: string) => unknown;
	now?: () => number;
	wait?: (ms: number) => Promise<void>;
}

const lastSent = new Map<string, string>();

function messageText(message: AgentEndMessage): string {
	if (typeof message.content === "string") return message.content;
	if (!Array.isArray(message.content)) return "";
	return message.content.filter((part): part is { type: "text"; text: string } => Boolean(part && typeof part === "object" && (part as Record<string, unknown>).type === "text" && typeof (part as Record<string, unknown>).text === "string")).map((part) => part.text).join("");
}

function callbackLine(text: string): string | null {
	for (const line of text.split("\n").reverse()) {
		const trimmed = line.trim();
		if (/^(?:DONE|BLOCKED)\b/.test(trimmed)) return trimmed;
	}
	return null;
}

function idleLine(pane: string, agent: string, text: string): string {
	const excerpt = text.replace(/\s+/g, " ").trim().slice(0, EXCERPT_LIMIT);
	return `IDLE ${pane} ${agent}: ${excerpt}`;
}

function configSessions(config: unknown): FleetSession[] {
	if (!config || typeof config !== "object") return [];
	const sessions = (config as FleetConfig).sessions;
	return Array.isArray(sessions) ? sessions.filter((session): session is FleetSession => Boolean(session && typeof session === "object")) : [];
}

function defaultConfigReader(path: string): unknown {
	try {
		return JSON.parse(readFileSync(path, "utf8"));
	} catch {
		return null;
	}
}

function paneId(pane: string): string {
	return pane.startsWith("tern:") ? pane.slice("tern:".length) : pane;
}

export function resetCallbackDedupe(): void {
	lastSent.clear();
}

export async function dispatchAgentCallback(event: AgentEndEvent, deps: CallbackDeps = {}): Promise<SeatChannelOutcome | false> {
	if (event.willContinue) return false;
	const env = deps.env ?? process.env;
	const home = deps.home ?? env.HOME;
	const pane = deps.pane ?? (env.TERN_PANE ? `tern:${env.TERN_PANE}` : env.TMUX_PANE);
	if (!home || !pane) return false;
	const worker = paneId(pane);
	const configPath = join(home, ".config", "omp-kit", "fleet-watch.json");
	const config = (deps.readConfig ?? defaultConfigReader)(configPath);
	const session = configSessions(config).find((candidate) => Array.isArray(candidate.workerPanes)
		&& candidate.workerPanes.some((member) => typeof member === "string" && paneId(member) === worker));
	const coordinator = session?.coordinatorPane;
	if (typeof coordinator !== "string" || !coordinator || paneId(coordinator) === worker) return false;

	const assistant = event.messages.findLast((message) => message.role === "assistant");
	const text = (assistant && callbackLine(messageText(assistant)))
		|| idleLine(pane, env.AGENT_NAME ?? env.OMP_AGENT_NAME ?? "unknown", messageText(event.messages.at(-1) ?? {}));
	const key = `${worker}->${paneId(coordinator)}`;
	if (lastSent.get(key) === text) return false;
	lastSent.set(key, text);

	const stateDir = seatChannelStateDir(env, home);
	const now = deps.now ?? Date.now;
	const seat = findSeatRecordForPane(stateDir, coordinator, { now });
	if (seat.status !== "FRESH") {
		return { status: "REFUSED", code: NO_SEAT, sends: 0, requestId: null, receiptPath: null, receipt: null,
			detail: `No fresh kit-seat record for coordinator ${coordinator} (${seat.reason}); no callback request was written` };
	}
	return sendSeatChannelMessage({
		stateDir, record: seat.record, content: text, now,
		pollMs: CALLBACK_RECEIPT_POLL_MS, deadlineMs: CALLBACK_TIMEOUT_MS,
		wait: deps.wait ?? ((ms) => Bun.sleep(ms)),
	});
}

interface ExtensionApi {
	on(event: "agent_end", handler: (event: AgentEndEvent, ctx?: { agent?: { kind?: string } }) => void): void;
	setLabel?(label: string): void;
}

export default function kitCallback(pi: ExtensionApi): void {
	try {
		pi.setLabel?.("kit-callback");
		pi.on("agent_end", (event, ctx) => {
			// A task can inherit the main seat's pane but is not that seat.
			if (ctx?.agent?.kind && ctx.agent.kind !== "main") return;
			void dispatchAgentCallback(event).then((outcome) => {
				if (outcome && outcome.status !== "DELIVERED") console.warn(`kit-callback: ${outcome.code}: ${outcome.detail}`);
			}).catch((error) => {
				console.warn("kit-callback: delivery could not be verified", error);
			});
		});
	} catch {
		// Callback reporting must never affect the agent session.
	}
}
