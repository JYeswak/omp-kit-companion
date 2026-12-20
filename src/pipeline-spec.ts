import { boxRole, commandOf, parseBoxes, replayExpectation } from "./verify.ts";

/** One command and its stated outcome in the verifier's acceptance grammar. */
export interface AcceptanceBox {
	label: string;
	cmd: string;
	expected: string;
	role?: "control" | "planted";
	/** The author's own words, for corrections in admission refusals. */
	body?: string;
}

/** The verifier's 1-based checklist index, including preceding untagged items. */
export interface LiveBox extends AcceptanceBox {
	item: number;
}

const phases = new WeakMap<AcceptanceBox, string | null>();

export const isBuildAcceptance = (box: AcceptanceBox): boolean => phases.get(box) === "build";

function whatScopes(what: string | undefined): Set<string> | undefined {
	if (!what) return undefined;
	const scopes = new Set<string>();
	// WHAT is the untruncated description section from the packet reader. Ignore code examples.
	for (const marker of what.matchAll(/`[^`]*`|(?:^|\s)(?:(WHY|FIX|SCOPE|SAFETY|NON-GOALS|PITFALLS):|\(([a-z])\)(?=\s|$))/gi)) {
		// Older descriptions sometimes put WHAT and WHY on the same line.
		if (marker[1] !== undefined) break;
		if (marker[2] !== undefined) scopes.add(marker[2].toLowerCase());
	}
	// Legacy unlettered WHAT descriptions do not declare a scope vocabulary.
	return scopes.size === 0 ? undefined : scopes;
}

/** Project both readers from the same parse; live boxes are replayed only after install. */
export function parseAcceptanceSpec(text: string, what?: string, view: "all" | "build" | "live" = "all") {
	const boxes: AcceptanceBox[] = [];
	const liveBoxes: LiveBox[] = [];
	const unreplayable: string[] = [];
	const liveUnrunnable: string[] = [];
	const scopes = whatScopes(what);
	let live = false;
	for (const box of parseBoxes(text)) {
		if (box.letter === "v") continue;
		const isLive = box.phase === "live";
		if (isLive) live = true;
		if (isLive ? view === "build" : view === "live") continue;
		const problems = isLive ? liveUnrunnable : unreplayable;
		const label = box.letter ?? `#${box.index}`;
		const { reason, expected } = replayExpectation(box);
		const invalidScope = scopes !== undefined && box.letter !== null && !scopes.has(box.letter);
		if (invalidScope) problems.push(`[${label}] undeclared WHAT scope`);
		if (reason !== null) {
			problems.push(`[${label}] ${reason}`);
			continue;
		}
		if (invalidScope) continue;
		const cmd = commandOf(box.body)!;
		if (isLive) {
			liveBoxes.push({ label, cmd, expected, item: box.item });
		} else {
			const parsed: AcceptanceBox = { label, cmd, expected, body: box.body };
			const role = boxRole(box.body);
			if (role !== "other") parsed.role = role === "witness" ? "planted" : role;
			phases.set(parsed, box.phase);
			boxes.push(parsed);
		}
	}
	return {
		build: { boxes, live, unreplayable },
		installed: { boxes: liveBoxes, unrunnable: liveUnrunnable },
	};
}
