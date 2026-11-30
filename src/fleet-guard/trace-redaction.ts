// OMP 19.4.0 serializes both the event journal and the replay projection of
// the same native shell trace. Keep the fields in sync with crates/shell/src/bash/trace{,/history}.rs.
const PROJECTIONS = [
	["history.:Assign.value", "assignment"],
	["history.:CmdExpanded.assigns.*.1", "assignment"],
	["history.:CmdExpanded.argv.*", "argv"],
	["history.:CmdExpanded.redirs.*.target", "text"],
	["history.:FuncEnter.argv.*", "argv"],
	["history.:Spawn.argv.*", "argv"],
	["history.:IterStart.value", "text"],
	["history.:Output.text", "output"],
	["history.:Output.contributors.*.bytes", "output-bytes"],
	["history.:Diag.text", "text"],
	["diags.*.message", "text"],
	["units.*.nodes.*.env.*.1", "assignment"],
	["units.*.nodes.*.argv.*", "argv"],
	["units.*.nodes.*.redirs.*.target", "text"],
	["script", "source"],
	["units.*.source", "source"],
	["units.*.syntax", "archive"],
] as const;
type Mode = (typeof PROJECTIONS)[number][1];
const secretName = /(?:^|_)(?:SECRET|TOKEN|PASSW(?:OR)?D|CREDENTIALS?|BEARER|PAT|DSN|API_?KEY|ACCESS_?KEY|PRIVATE_?KEY|DATABASE_?URL)(?:_|$)/i;
const candidate = /[A-Za-z0-9_+/\-]{16,}={0,2}/g;
const identifier = /^(?:[0-9a-f]{7,64}|[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/i;
const quotedRedirect = />{1,2}[ \t]*(['"])([^'"\s]+)\1/g;
const plainHistory = { RunStart: true, RunEnd: true, CmdStart: true, CmdEnd: true, Pipeline: true, Branch: true,
	LoopEnd: true, Background: true, FuncExit: true, Exit: true, ErrExit: true };
const REDACTED = "[redacted]";
const nonAscii = /[^\x00-\x7f]/;

function record(value: unknown): Record<string, unknown> | undefined {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

// The native serializer emits invalid UTF-8 as JSON byte arrays. Match in
// byte coordinates so the same literals also match inside syntax archives.
function bytes(value: unknown): string | undefined {
	if (typeof value === "string") return nonAscii.test(value) ? Buffer.from(value).toString("latin1") : value;
	if (Array.isArray(value) && value.every(n => Number.isInteger(n) && n >= 0 && n <= 255)) return Buffer.from(value).toString("latin1");
	return undefined;
}

interface Field { value: unknown; owner: unknown; historyIndex: number }
type Visitor = (field: Field, mode: Mode) => unknown;
interface RuleNode { children: Map<string, RuleNode>; mode?: Mode }
const ruleNode = (): RuleNode => ({ children: new Map() });
const projectionTree = ruleNode();
for (const [path, mode] of PROJECTIONS) {
	let node = projectionTree;
	for (const key of path.split(".")) {
		let child = node.children.get(key);
		if (!child) { child = ruleNode(); node.children.set(key, child); }
		node = child;
	}
	node.mode = mode;
}

// Copy only changed containers; neither the event nor other handlers' view
// of its original details is mutated. :Kind selects a history event by tag.
function project(value: unknown, visit: Visitor, node = projectionTree, owner?: unknown, historyIndex = -1): unknown {
	if (node.mode) return visit({ value, owner, historyIndex }, node.mode);
	const items = node.children.get("*");
	const tupleValue = node.children.get("1");
	// Assign is the first tagged projection and denotes the history list.
	const tagged = node.children.has(":Assign");
	if (items || tagged || tupleValue) {
		if (!Array.isArray(value)) throw new TypeError("Invalid shell trace list");
		if (tupleValue) {
			if (value.length !== 2) throw new TypeError("Invalid shell trace assignment pair");
			const next = project(value[1], visit, tupleValue, value, historyIndex);
			return next === value[1] ? value : [value[0], next];
		}
		let copy: unknown[] | undefined;
		for (let i = 0; i < value.length; i++) {
			const item: unknown = value[i];
			let child = items;
			if (tagged) {
				const kind = record(item)?.kind;
				if (typeof kind !== "string") throw new TypeError("Invalid shell trace event tag");
				child = node.children.get(`:${kind}`);
				if (!child && !Object.hasOwn(plainHistory, kind)) throw new TypeError("Unknown shell trace event tag");
			}
			if (!child) continue;
			const next = project(item, visit, child, value, tagged ? i : historyIndex);
			if (next !== item) (copy ??= value.slice())[i] = next;
		}
		return copy ?? value;
	}
	const obj = record(value);
	if (!obj) throw new TypeError("Invalid shell trace object");
	let copy: Record<string, unknown> | undefined;
	for (const [key, child] of node.children) {
		if (!Object.hasOwn(obj, key)) continue;
		const next = project(obj[key], visit, child, obj, historyIndex);
		if (next === obj[key]) continue;
		copy ??= { ...obj };
		if (next === undefined) delete copy[key];
		else copy[key] = next;
	}
	return copy ?? value;
}

type Span = [start: number, end: number];
type FindKnown = (input: string, before?: number, stopAfterFirst?: boolean) => Span[];
interface MatchNode {
	edges: Map<string, MatchNode>;
	length: number;
	firstSecretAssignment: number;
	fallback?: MatchNode;
	suffix?: MatchNode;
}
const matchNode = (): MatchNode => ({ edges: new Map(), length: 0, firstSecretAssignment: Infinity });

/** Literal multi-pattern matching without scanning a large output once per assignment. */
function matcher(values: ReadonlyMap<string, number>): FindKnown {
	const root = matchNode();
	for (const [value, firstSecretAssignment] of values) {
		let node = root;
		for (const char of value) {
			let edge = node.edges.get(char);
			if (!edge) { edge = matchNode(); node.edges.set(char, edge); }
			node = edge;
		}
		node.length = value.length;
		node.firstSecretAssignment = firstSecretAssignment;
	}
	const queue = [...root.edges.values()];
	for (const node of queue) {
		node.fallback ??= root;
		for (const [char, edge] of node.edges) {
			let fallback = node.fallback;
			while (fallback !== root && !fallback.edges.has(char)) fallback = fallback.fallback ?? root;
			edge.fallback = fallback.edges.get(char) ?? root;
			edge.suffix = edge.fallback.length ? edge.fallback : edge.fallback.suffix;
			queue.push(edge);
		}
	}
	return (input: string, before?: number, stopAfterFirst = false): Span[] => {
		const spans: Span[] = [];
		if (root.edges.size === 0) return spans;
		let node = root;
		for (let i = 0; i < input.length; i++) {
			const char = input[i]!;
			while (node !== root && !node.edges.has(char)) node = node.fallback ?? root;
			node = node.edges.get(char) ?? root;
			let match = node.length ? node : node.suffix;
			while (match && before !== undefined && match.firstSecretAssignment >= before) match = match.suffix;
			if (match) {
				let start = i + 1 - match.length;
				while (spans.length && start <= spans[spans.length - 1]![1]) start = Math.min(start, spans.pop()![0]);
				spans.push([start, i + 1]);
				if (stopAfterFirst) break;
			}
		}
		return spans;
	};
}

function entropy(token: string): number {
	const counts = new Map<string, number>();
	for (const char of token) counts.set(char, (counts.get(char) ?? 0) + 1);
	let entropy = 0;
	for (const count of counts.values()) {
		const p = count / token.length;
		entropy -= p * Math.log2(p);
	}
	return entropy;
}

function highEntropy(token: string): boolean {
	// Base64 padding is part of the redacted span, not an entropy signal.
	const core = token.replace(/={1,2}$/, "");
	if (identifier.test(core)) return false;
	if (core.length >= 32) return entropy(core) >= 4;
	// Shorter credentials need extra shape evidence. A path or ordinary
	// hyphenated word is not a secret merely because its characters vary.
	return !core.includes("/") && /[A-Za-z]/.test(core) && /\d/.test(core) && /[-_]/.test(core) && entropy(core) >= 3.5;
}

function collectRedirectTargets(raw: string, known: Map<string, number>): void {
	// A quoted output target is stronger evidence than a bare path. Inspect
	// an extensionless literal basename only, never an ordinary file suffix.
	for (const match of raw.matchAll(quotedRedirect)) {
		const target = match[2]!;
		const base = target.slice(target.lastIndexOf("/") + 1);
		if (base.length >= 20 && !base.includes(".") && base.indexOf("-") !== base.lastIndexOf("-") && entropy(base) >= 3.45 && !identifier.test(base)) {
			if (!known.has(base)) known.set(base, Infinity);
		}
	}
}

function marked(value: string, spans: Span[], fixedWidth: boolean): string {
	spans.sort(([a], [b]) => a - b);
	let result = "";
	let previousEnd = 0;
	for (let i = 0; i < spans.length; i++) {
		const [start, firstEnd] = spans[i]!;
		let end = firstEnd;
		while (spans[i + 1] && spans[i + 1]![0] <= end) end = Math.max(end, spans[++i]![1]);
		result += value.slice(previousEnd, start) + (fixedWidth ? "*".repeat(end - start) : `[redacted len=${end - start}]`);
		previousEnd = end;
	}
	return result + value.slice(previousEnd);
}

function redactTrace(trace: Record<string, unknown>): unknown {
	const known = new Map<string, number>();
	// An inherited shell value need not appear in either assignment projection.
	// Keep only secret-named process values, private to this call, for matching.
	for (const name of Object.keys(process.env)) {
		if (!secretName.test(name)) continue;
		const raw = bytes(process.env[name]);
		if (raw) known.set(raw, -1);
	}
	const inferred = new Set<string>();
	project(trace, (field, mode) => {
		if (mode === "assignment") {
			const raw = bytes(field.value);
			const name = bytes(Array.isArray(field.owner) ? field.owner[0] : record(field.owner)?.name);
			if (name === undefined) throw new TypeError("Invalid shell trace assignment name");
			const named = secretName.test(name);
			// Redact every assignment itself, but never spread a short generic
			// value such as COUNT=1 into other fields through literal matching.
			if (raw && (named || raw.length >= 12)) {
				const first = field.historyIndex >= 0 && named ? field.historyIndex : Infinity;
				known.set(raw, Math.min(first, known.get(raw) ?? Infinity));
			}
		} else if (mode !== "archive") {
			const raw = bytes(field.value);
			if (raw === undefined) throw new TypeError("Invalid shell trace text");
			if (mode === "source") collectRedirectTargets(raw, known);
			const output = mode === "output" || mode === "output-bytes";
			for (const match of raw.matchAll(candidate)) {
				const token = match[0];
				if ((!output || token.length >= 32) && !inferred.has(token) && highEntropy(token)) inferred.add(token);
			}
		}
		return field.value;
	});
	const findKnown = matcher(known);
	// An archive is not an independent source of heuristic candidates. Drop
	// it only for a literal match against values selected for masking above.
	const archiveLiterals = new Map<string, number>();
	for (const token of inferred) archiveLiterals.set(token.replace(/={1,2}$/, ""), Infinity);
	const findInferred = matcher(archiveLiterals);
	return project(trace, ({ value, owner, historyIndex }, mode) => {
		if (mode === "archive") {
			// Do not rewrite opaque native bytes or discard unaffected archives.
			if (typeof value !== "string") throw new TypeError("Invalid shell trace syntax archive");
			const decoded = Buffer.from(value, "base64").toString("latin1");
			return findKnown(decoded, undefined, true).length || findInferred(decoded, undefined, true).length ? undefined : value;
		}
		const raw = bytes(value);
		if (mode === "assignment") {
			if (raw === undefined) return REDACTED;
			const len = record(owner)?.full_len;
			return `[redacted len=${typeof len === "number" && Number.isSafeInteger(len) && len >= raw.length ? len : raw.length}]`;
		}
		if (raw === undefined) throw new TypeError("Invalid shell trace text");
		const spans = findKnown(raw, mode === "output" || mode === "output-bytes" ? historyIndex : undefined);
		for (const match of raw.matchAll(candidate)) {
			if ((mode === "output" || mode === "output-bytes") && match[0].length < 32) continue;
			if (inferred.has(match[0])) spans.push([match.index, match.index + match[0].length]);
		}
		if (spans.length === 0) return value;
		// A binary assignment can match just the continuation bytes of a UTF-8
		// character in a textual field. Mask the entire character in that case.
		if (typeof value === "string" && nonAscii.test(value)) {
			for (const span of spans) {
				while (span[0] > 0 && (raw.charCodeAt(span[0]) & 0xc0) === 0x80) span[0]--;
				while (span[1] < raw.length && (raw.charCodeAt(span[1]) & 0xc0) === 0x80) span[1]++;
			}
		}
		const masked = marked(raw, spans, mode === "output-bytes" || mode === "source" || mode === "argv");
		if (typeof value === "string" && !nonAscii.test(masked)) return masked;
		const buffer = Buffer.from(masked, "latin1");
		return typeof value === "string" ? buffer.toString("utf8") : [...buffer];
	});
}

export function redactBashTraceResult(event: { toolName: string; details: unknown }): { details: Record<string, unknown> } | undefined {
	let details: Record<string, unknown> | undefined;
	try {
		if (event.toolName !== "bash") return;
		details = record(event.details);
		if (!details || !Object.hasOwn(details, "trace")) return;
		const trace = record(details.trace);
		if (!trace) throw new TypeError("Invalid shell trace");
		const redacted = redactTrace(trace);
		if (redacted !== trace) return { details: { ...details, trace: redacted } };
	} catch {
		// OMP otherwise catches the handler error and persists the original
		// details. Remove just the trace and don't touch content or error status.
		try {
			const fields = Object.getOwnPropertyDescriptors(details ?? {});
			delete fields.trace;
			return { details: Object.defineProperties({}, fields) };
		} catch {
			// An extension supplied unreadable details (e.g. a Proxy), not JSON.
			return { details: {} };
		}
	}
}
