import type { Command, DataSchema } from "./commands.ts";

const goalSwapData: DataSchema = { type: "object", required: ["overall", "session", "pane", "goal_id", "objective"], properties: {
	overall: { enum: ["OK", "REFUSED", "UNAVAILABLE", "UNVERIFIED"] },
	session: { type: "string" }, pane: { type: "string" },
	goal_id: { type: ["string", "null"] }, objective: { type: ["string", "null"] },
	previous_goal_id: { type: ["string", "null"] }, session_file: { type: ["string", "null"] },
	code: { type: "string" }, detail: { type: "string" },
} };

export const GOAL_SWAP_COMMAND: Command = { name: "goal-swap", description: "Swap a Tern seat's goal: drop the current goal, answer the drop confirmation in the bound pane, type /goal set, and return the fresh goal id and exact objective proven from the pane's journal (ompkit-u9dmoa)", usage: "goal-swap SESSION PANE OBJECTIVE [--cwd PATH] [--tern-session NAME] [--window-key EP]", flags: [
	{ name: "--cwd", value: "PATH", description: "Absolute repository cwd the tern:<id> seat is bound to (default: the session's cwd or repo in fleet-watch.json)" },
	{ name: "--tern-session", value: "NAME", description: "Tern session name or id holding the tern:<id> block (default: the session's ternSession in fleet-watch.json)" },
	{ name: "--window-key", value: "EP", description: "Control endpoint of the Tern window holding the block, as opened with `tern --control EP` (default: the session's windowKey in fleet-watch.json; none is TERN_WINDOW_UNBOUND)" },
], example: "omp-kit goal-swap omp-test tern:4117 'Own skillgrowth: land the queue' --json", runnable: false, mutation: true, dataSchema: goalSwapData };
