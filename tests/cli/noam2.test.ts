// NOAM2 (ompkit-tnqyr.6): no executable Agent Mail call may remain in shipped source, and README
// must not ask an operator to set AGENT_MAIL_STORAGE_ROOT. Agent Mail's server is retired
// (J-2026-11-24-09); the Board is the only mail and reservation backend. Comments and inert string
// names of a retired tool are allowed; a real invocation is not. Mirrors the NOAMRESTART1 tree walk.
// AFFECTED-SCAN: src/**/*.ts src/**/*.sh src/**/*.py src/**/*.mjs src/**/*.js extensions/**/*.ts extensions/**/*.sh extensions/**/*.py extensions/**/*.mjs extensions/**/*.js scripts/**/*.ts scripts/**/*.sh scripts/**/*.py scripts/**/*.mjs scripts/**/*.js
import { expect, test } from "bun:test";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../..");
const SOURCE_ROOTS = ["src", "scripts", "extensions"] as const;

/** A lexed view of a source file with comments blanked; strings are kept, so a call in a string is
 *  judged like any other token (agent bash commands carry real invocations inside string literals).
 *  Template literals are tracked with their `${…}` expressions as one code position, so a `/*` in a
 *  template's text (a glob suffix such as `${rel}/*`) never opens a phantom block comment. */
function withoutComments(source: string, extension: string): string {
	const hasSlash = [".ts", ".mjs", ".js", ".tsx", ".cjs"].includes(extension);
	const hasHash = extension === ".sh" || extension === ".py";
	if (!hasSlash && !hasHash) throw new Error(`unsupported source extension: ${extension}`);
	let out = "";
	let index = 0;
	let copied = 0;
	const blank = (from: number, to: number): void => {
		out += source.slice(copied, from) + source.slice(from, to).replace(/[^\r\n]/g, " ");
		copied = to;
	};
	/** Template state: `text` inside the literal, `expr` inside one `${…}` with its brace depth. */
	const stack: Array<{ kind: "text" } | { kind: "expr"; depth: number }> = [];
	const skipString = (start: number): number => {
		const quote = extension === ".py" && source.startsWith(source[start]!.repeat(3), start) ? source[start]!.repeat(3) : source[start]!;
		const escapeWorks = extension !== ".sh" || quote !== "'" || source[start - 1] === "$";
		let cursor = start + quote.length;
		while (cursor < source.length) {
			if (escapeWorks && source[cursor] === "\\") { cursor += 2; continue; }
			if (source.startsWith(quote, cursor)) return cursor + quote.length;
			cursor++;
		}
		return source.length;
	};
	while (index < source.length) {
		const ch = source[index]!;
		const top = stack[stack.length - 1];
		if (top?.kind === "text") {
			if (ch === "\\") { index += 2; continue; }
			if (ch === "`") { stack.pop(); index++; continue; }
			if (ch === "$" && source[index + 1] === "{") { stack.push({ kind: "expr", depth: 1 }); index += 2; continue; }
			index++;
			continue;
		}
		if (top?.kind === "expr") {
			if (ch === "{") { top.depth++; index++; continue; }
			if (ch === "}") { top.depth--; if (top.depth === 0) stack.pop(); index++; continue; }
		}
		if (hasSlash && ch === "/" && source[index + 1] === "/" && source[index - 1] !== "\\") {
			let end = source.indexOf("\n", index + 2); if (end < 0) end = source.length;
			blank(index, end); index = end; continue;
		}
		if (hasSlash && ch === "/" && source[index + 1] === "*") {
			let end = source.indexOf("*/", index + 2); end = end < 0 ? source.length : end + 2;
			blank(index, end); index = end; continue;
		}
		if (ch === "`") {
			stack.push({ kind: "text" }); index++; continue;
		}
		if (ch === "'" || ch === '"') {
			index = skipString(index);
			continue;
		}
		// A regex literal (`/`…`/` in expression position) may hold a backtick or a quote (e.g. `/`([^`]+)`/`).
		// After a value (identifier, number, `)`, `]`, quote) a `/` divides, so only the token before it selects.
		if (hasSlash && ch === "/" && source[index + 1] !== "/" && source[index + 1] !== "*"
			&& /(?:^|[=(:,!&|?{};+\-*%<>~^]|=>|\breturn|\bcase|\btypeof|\bvoid|\bin|\bof|\bdelete|\bnew|\bthrow|\belse|\bdo)\s*$/
				.test(out + source.slice(copied, index))) {
			let cursor = index + 1;
			let inClass = false;
			let closed = false;
			while (cursor < source.length) {
				const c = source[cursor]!;
				if (c === "\n") break;
				if (c === "\\") { cursor += 2; continue; }
				if (c === "[") inClass = true;
				else if (c === "]") inClass = false;
				else if (c === "/" && !inClass) { closed = true; cursor++; break; }
				cursor++;
			}
			if (closed) {
				while (cursor < source.length && /[a-z]/.test(source[cursor]!)) cursor++;
				index = cursor;
				continue;
			}
		}
		if (ch === "#" && ((index === 0 && source.startsWith("#!")) ||
			(hasHash && /^[\t \r]*$/.test(source.slice(source.lastIndexOf("\n", index - 1) + 1, index))))) {
			let end = source.indexOf("\n", index + 1); if (end < 0) end = source.length;
			blank(index, end); index = end; continue;
		}
		index++;
	}
	return out + source.slice(copied);
}

/** Executable Agent Mail forms in one source text. Comments are blanked first, so a commented call
 *  or a retired-tool name inside a comment never fires; a call inside a string still does. */
export function executableAgentMailCalls(source: string, extension = ".ts"): string[] {
	const code = withoutComments(source, extension);
	const calls: string[] = [];
	if (/\bcallAgentMail\s*\(/.test(code)) calls.push("callAgentMail()");
	if (/\bfindOnPath\s*\(\s*["']am["']/.test(code)) calls.push("findOnPath(am)");
	if (/\[\s*["'`]am["'`]\s*,/.test(code)) calls.push("am argv");
	// NOAM2 review follow-up: an argv array whose "am" sits mid-array before an Agent Mail
	// subcommand (scripts/agent-spawn-env.sh wrote `…, "am", "agents", "resolve-pane"`).
	if (/["'`]am["'`]\s*,\s*["'`](?:agents|mail|file_reservations|inbox-events|robot|acks)\b/.test(code)) calls.push("am argv");
	if (/\b(?:paneArgs|command)\s*\(\s*["']am["']\s*,/.test(code)) calls.push("am adapter");
	// NOAM2 review follow-up: a command substitution `$(am …)` or a backtick substitution is an
	// invocation too (scripts/br-shim.sh wrote `conflict_out=$(am file_reservations conflicts …)`).
	if (/(?:^|[\n;|&(`]|\$\()\s*(?:exec\s+)?am\s+(?:agents|mail|file_reservations|inbox-events|robot|acks)\b/m.test(code)) {
		calls.push("am shell invocation");
	}
	if (/\bam_run\s*\(|["']--am-bin["']/.test(code)) calls.push("Agent Mail executable adapter");
	if (/["']mcp-agent-mail["']\s*:|mcp__mcp_agent_mail__?health_check/i.test(code)) calls.push("Agent Mail MCP adapter");
	if (/8765\b/.test(code) && /AGENTMAIL|AGENT_MAIL|agent.?mail/i.test(code)) calls.push("Agent Mail loopback endpoint");
	return calls;
}

function sourceFiles(dir: string, files: string[] = []): string[] {
	for (const entry of readdirSync(dir, { withFileTypes: true })) {
		const path = join(dir, entry.name);
		if (entry.isDirectory()) { if (entry.name !== "node_modules" && entry.name !== ".git") sourceFiles(path, files); continue; }
		if (/\.(ts|tsx|js|mjs|cjs|sh|py)$/.test(entry.name) && !/\.test\.[^.]+$/.test(entry.name)) files.push(path);
	}
	return files;
}

function sourceFindings(): string[] {
	const findings: string[] = [];
	for (const root of SOURCE_ROOTS) {
		for (const path of sourceFiles(join(ROOT, root))) {
			const calls = executableAgentMailCalls(readFileSync(path, "utf8"), path.slice(path.lastIndexOf(".")));
			if (calls.length) findings.push(`${path.slice(ROOT.length + 1)}: ${calls.join(", ")}`);
		}
	}
	return findings.sort();
}

// Planted negative the acceptance names: an active callAgentMail(...) is rejected.
test("NOAM2 rejects an active callAgentMail call", () => {
	expect(executableAgentMailCalls('async function send() { await callAgentMail("send", {}); }')).toContain("callAgentMail()");
});

// Planted negatives across the executable shapes that carried Agent Mail into the kit.
test("NOAM2 rejects am argv, adapters, shell invocations, replay and the MCP health judge", () => {
	expect(executableAgentMailCalls('const command = ["am", "mail", "send"];')).toContain("am argv");
	expect(executableAgentMailCalls('const argv = paneArgs("am", ["agents", "resolve-pane"]);')).toContain("am adapter");
	expect(executableAgentMailCalls('const argv = command("am", x => ["acks", "pending", x.repo]);')).toContain("am adapter");
	expect(executableAgentMailCalls("am file_reservations conflicts /repo .beads/issues.jsonl\n", ".sh")).toContain("am shell invocation");
	expect(executableAgentMailCalls('parser.add_argument("--am-bin", default="am"); am_run(["mail"]);', ".py")).toContain("Agent Mail executable adapter");
	expect(executableAgentMailCalls('const tool = "mcp__mcp_agent_mail__health_check";')).toContain("Agent Mail MCP adapter");
	expect(executableAgentMailCalls('const url = process.env.AGENTMAIL_HTTP_URL ?? "http://127.0.0.1:8765/api";')).toContain("Agent Mail loopback endpoint");
	// Review follow-up plants: the two shapes the first probe missed.
	expect(executableAgentMailCalls('conflict_out=$(am file_reservations conflicts "$tracker_project" .beads/issues.jsonl 2>&1)\n', ".sh")).toContain("am shell invocation");
	expect(executableAgentMailCalls('rows=$(am file_reservations list "$tracker_project")\n', ".sh")).toContain("am shell invocation");
	// NOAM2 review follow-up: a template literal holding `/*` (a glob suffix such as `${rel}/*`)
	// must not blind the lexer; the old scanner saw a comment opener there and blanked the file tail.
	expect(executableAgentMailCalls('const glob = `${entry.rel}/*`;\nconst argv = ["am", "mail", "send"];\n')).toContain("am argv");
	const spawnProof = 'proof = json.loads(native(["/usr/bin/sandbox-exec", "-p", policy, "am", "agents", "resolve-pane", "--project", str(project), "--json"]))';
	expect(executableAgentMailCalls(spawnProof, ".py")).toContain("am argv");
});

// Inert tool-name lists are not invocations: a fixture naming the retired binary beside other tools is allowed.
test("NOAM2 allows an inert tool-name list", () => {
	expect(executableAgentMailCalls('for (const name of ["br", "am", "ntm", "tmux"]) {}')).toEqual([]);
});

// Comments-only history is allowed: a commented call or a retired name in a comment never fires.
test("NOAM2 allows comments-only history", () => {
	const ts = '// callAgentMail("send", {});\n/* const command = ["am", "mail", "send"]; */\nconst note = "retired: Agent Mail";';
	expect(executableAgentMailCalls(ts)).toEqual([]);
	const sh = '# am file_reservations conflicts /repo\ncommand("bm", ["inbox"]);\n';
	expect(executableAgentMailCalls(sh, ".sh")).toEqual([]);
});

// README must not instruct an operator to set the retired storage root.
test("NOAM2 README does not ask for AGENT_MAIL_STORAGE_ROOT", () => {
	const readme = readFileSync(join(ROOT, "README.md"), "utf8");
	const planted = "Export AGENT_MAIL_STORAGE_ROOT=/path/to/store";
	expect(/\bAGENT_MAIL_STORAGE_ROOT\b/.test(planted)).toBe(true);
	expect(/\bAGENT_MAIL_STORAGE_ROOT\b/.test(readme)).toBe(false);
});

// The probe walks every shipped source file, so its budget is the walk, not one assertion:
// measured p50 ~0.6 s, p99 4.0 s under fleet load on this tree; 30 s keeps 7x headroom.
test("NOAM2 no executable Agent Mail call remains in src, scripts or extensions", () => {
	expect(sourceFindings()).toEqual([]);
}, 30_000); // product-deadline: whole-tree source scan, p99 measured 4.0 s under fleet load; 30 s is 7x headroom
