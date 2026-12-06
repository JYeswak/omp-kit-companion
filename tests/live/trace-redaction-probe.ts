// Run only with planted data: bun tests/live/trace-redaction-probe.ts
//
// OMP 19.4.3 saves a bash trace without its Assign records, expanded argv
// (CmdExpanded, FuncEnter), env and redirect values, and saves no trace for a run
// that executes script text read at run time (source, eval). What it still saves,
// and what the unguarded control arm must show, is a spawned command's argv (Spawn)
// and the decoded syntax archive. A planted negative OMP no longer saves fails
// loudly: a control that shows nothing proves nothing about the guard.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { run } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixtureAsync } from "../cli/fixture-process.ts";

const root = resolve(import.meta.dir, "../..");
const executable = Bun.which(process.env.OMP_KIT_OMP ?? "omp");
assert(executable, "Set OMP_KIT_OMP to the OMP binary under test");
const work = process.env.TMPDIR ?? join(root, "var", "agent-tmp");
mkdirSync(work, { recursive: true });
const owned = ownedTmp("trace-redaction-probe", { root: work });
const fake = "zz-fake-1234567890";
const name = "ZZFAKE_TOKEN";
const marker = "trace-redaction-probe-ok";
const literal = `bash -c '${name}=${fake}'`;
// OMP also persists original tool arguments. Make the *same* paired command
// assemble the value at execution, hand it to a spawned process (the argv OMP
// still saves), and never print it into tool-result content.
const paired = String.raw`bash -c 'ZZFAKE_TOKEN="$1$2"; /usr/bin/true "$ZZFAKE_TOKEN" && test -n "$ZZFAKE_TOKEN" && printf "%s\n" trace-redaction-probe-ok' probe zz- fake-1234567890`;
assert(!paired.includes(fake));

const inherited = "zz-fake-inherit-i2q";
const functionArg = "zz-fake-function-f4s";
const heredoc = "zz-fake-heredoc-h6u";
const malformed = "zz-fake-malformed-m7v";
const malformedValue = "zz-fake-malformed-value-m8v";
const ordinary = "room-101.txt";
const countCommand = `COUNT=1; /usr/bin/true ${ordinary} 1; printf '%s\\n' count-ok`;
const publicSha = "ad9be6f019b997c2d91ab416b05da45633b2befd";
const publicUuid = "f58c9a63-ea31-4d72-b550-087d6f42bc1e";
const readabilityMarker = "trace-readability-control";
const readabilityScript = (arg: string) => `{ : ${arg}; printf '%s\\n' ${readabilityMarker}; }`;
const printMarker = (value: string) => `printf '%s\\n' ${value}`;
const probes = [
	{ name: "inherited", command: `/usr/bin/true "$ZZREVIEW_INHERITED_TOKEN" ${ordinary}; ${printMarker("inherited-ok")}`, output: "inherited-ok", fake: inherited },
	{ name: "function", command: `zzreview_func() { /usr/bin/true "$1"; }; zzreview_func "$ZZREVIEW_FUNCTION_TOKEN"; ${printMarker("function-ok")}`, output: "function-ok", fake: functionArg },
	{ name: "count", command: countCommand, output: "count-ok" },
	{ name: "malformed-kind", command: printMarker("malformed-kind-ok"), output: "malformed-kind-ok", fake: malformed },
	{ name: "malformed-value", command: printMarker("malformed-value-ok"), output: "malformed-value-ok", fake: malformedValue },
	{ name: "public-sha", command: readabilityScript(`'${publicSha}'`), output: readabilityMarker },
	{ name: "public-uuid", command: readabilityScript(`'${publicUuid}'`), output: readabilityMarker },
	// OMP 19.4.3 saves no trace for a run that executes script text read at run time,
	// so a sourced heredoc, redirect, base64 or hex value cannot be planted live any
	// more (tests/fleet-guard/trace-redaction.test.ts covers those shapes). Pin that
	// behavior: if OMP saves such a trace again, this probe fails and those probes return.
	{ name: "sourced", command: `source ./review-here.sh; ${printMarker("sourced-ok")}`, output: "sourced-ok", fake: heredoc },
] as const;

// OMP itself emits valid history. Insert only these two faults in an earlier
// real tool_result handler so OMP's override and persistence order are tested.
const malformedExtension = `export default function (pi) {
	pi.on("tool_result", event => {
		if (event.toolName !== "bash") return;
		const command = event.input.command;
		let row;
		if (command === ${JSON.stringify(printMarker("malformed-kind-ok"))})
			row = { kind: { toString: null, valueOf: null }, value: ${JSON.stringify(malformed)} };
		if (command === ${JSON.stringify(printMarker("malformed-value-ok"))})
			row = { kind: "Assign", name: "ZZREVIEW_MALFORMED_TOKEN", value: { payload: ${JSON.stringify(malformedValue)} } };
		if (!row) return;
		const trace = event.details.trace;
		return { details: { ...event.details, fixtureTag: "untouched", trace: { ...trace, history: [...trace.history, row] } } };
	});
}\n`;

interface ShellTrace {
	history?: Array<{ kind: string; name?: string; value?: string; argv?: string[]; text?: string }>;
	script?: string;
	units?: Array<{ source?: string; syntax?: string; bytes?: number; nodes?: Array<{ argv?: string[] }> }>;
}
interface SessionEntry {
	message?: {
		role?: string;
		toolName?: string;
		isError?: boolean;
		content?: Array<{ type: string; text?: string }>;
		details?: { fixtureTag?: string; trace?: ShellTrace };
	};
}

const mask = (value: string) => "*".repeat(Buffer.byteLength(value));
const spawned = (trace: ShellTrace | undefined) => trace?.history?.filter(event => event.kind === "Spawn").map(event => event.argv ?? []) ?? [];
const syntaxHits = (trace: ShellTrace | undefined, value: string) =>
	trace?.units?.filter(u => u.syntax && Buffer.from(u.syntax, "base64").includes(Buffer.from(value))).length ?? 0;

async function arm(label: string, commands: readonly string[], guarded: boolean, matrix = false) {
	const dir = join(owned.path, label);
	const home = join(dir, "home");
	const agent = join(home, ".omp", "agent");
	const cwd = join(dir, "project");
	const tmp = join(dir, "tmp");
	const sessions = join(dir, "sessions");
	for (const path of [agent, cwd, tmp, sessions]) mkdirSync(path, { recursive: true, mode: 0o700 });
	const env = {
		PATH: process.env.PATH,
		HOME: home,
		TMPDIR: tmp,
		XDG_CACHE_HOME: join(home, ".cache"),
		XDG_CONFIG_HOME: join(home, ".config"),
		XDG_STATE_HOME: join(home, ".local", "state"),
		XDG_DATA_HOME: join(home, ".local", "share"),
		PI_CODING_AGENT_DIR: agent,
		GIT_CEILING_DIRECTORIES: dir,
		NO_COLOR: "1",
		...(matrix ? { ZZREVIEW_INHERITED_TOKEN: inherited, ZZREVIEW_FUNCTION_TOKEN: functionArg } : {}),
	};
	const scenario = join(dir, "scenario.json");
	const portFile = join(dir, "port");
	const fixtureExtension = join(dir, "malformed.mjs");
	if (matrix) {
		writeFileSync(fixtureExtension, malformedExtension, { mode: 0o600 });
		writeFileSync(join(cwd, "review-here.sh"), `/bin/cat >/dev/null <<'EOF_REVIEW'\n${heredoc}\nEOF_REVIEW\n`, { mode: 0o600 });
	}
	writeFileSync(scenario, JSON.stringify({ chunk: 1000, turns: [
		...commands.map(command => ({ tool: { name: "bash", args: { command } } })), { text: "trace-redaction-model-done" },
	] }), { mode: 0o600 });
	writeFileSync(join(agent, "config.yml"), `display:\n  shellVisualization: true\nbash:\n  enabled: true\nasync:\n  enabled: false\ndisabledProviders:\n- ollama\n- "llama.cpp"\n- lm-studio\n`, { mode: 0o600 });

	const stop = new AbortController();
	const mock = run([process.execPath, join(import.meta.dir, "mock-model.mjs")], {
		cwd, env: { ...env, PATH: env.PATH ?? "/usr/bin:/bin", SCEN: scenario, LOG: join(dir, "requests.jsonl"), PORTFILE: portFile },
		deadline_s: fixtureDeadlineS(45), signal: stop.signal,
	}).then(result => { throw new Error(`loopback fixture exited early: rc=${result.rc}`); }, error => {
		if (!stop.signal.aborted) throw error;
	});
	try {
		const wait = AbortSignal.timeout(fixtureDeadlineS() * 1000);
		const port = await Promise.race([mock, (async () => {
			while (!existsSync(portFile)) { wait.throwIfAborted(); await Bun.sleep(20); }
			return readFileSync(portFile, "utf8").trim();
		})()]);
		assert(typeof port === "string" && /^\d+$/.test(port), "invalid loopback port");
		writeFileSync(join(agent, "models.yml"), `providers:\n  mock:\n    baseUrl: http://127.0.0.1:${port}/v1\n    apiKey: sk-mock\n    api: openai-completions\n    models:\n      - id: mock\n        name: mock\n        supportsTools: true\n        contextWindow: 128000\n        maxTokens: 4096\n`, { mode: 0o600 });
		const result = await runFixtureAsync([executable!, "-p", "--session-dir", sessions, "--model", "mock/mock", "--tools", "bash",
			"--no-extensions", "--no-skills", "--offline", "--approval-mode", "yolo", "--thinking", "off",
			...(matrix ? ["-e", fixtureExtension] : []),
			...(guarded ? ["-e", join(root, "extensions", "fleet-guard.ts")] : []), "Run the supplied trace probe."],
			{ cwd, env, floor_s: 25, label });
		assert.equal(result.rc, 0, `${label}: OMP did not exit successfully`);
		assert.equal(new TextDecoder().decode(result.stdout).trim(), "trace-redaction-model-done", `${label}: model did not finish the tool turn`);
		const files = readdirSync(sessions, { recursive: true, encoding: "utf8" }).filter(file => file.endsWith(".jsonl"));
		assert.equal(files.length, 1, `${label}: expected a single persisted session`);
		const session = join(sessions, files[0]!);
		assert(statSync(session).size < 1_000_000, `${label}: unexpected session size`);
		const jsonl = await Bun.file(session).text();
		const rows: SessionEntry[] = jsonl.trimEnd().split("\n").map(line => JSON.parse(line));
		const bash = rows.filter(row => row.message?.role === "toolResult" && row.message.toolName === "bash");
		assert.equal(bash.length, commands.length, `${label}: bash result count`);
		if (matrix) {
			const messages = bash.map(row => {
				const message = row.message!;
				assert(message.isError !== true, `${label}: tool errored`);
				return message;
			});
			return { jsonl, messages };
		}
		const message = bash[0]!.message!;
		const trace = message.details?.trace;
		assert(trace && message.isError !== true, `${label}: no saved trace for a successful run`);
		const literalCount = jsonl.split(fake).length - 1;
		const traceCount = JSON.stringify(trace).split(fake).length - 1;
		const syntaxCount = syntaxHits(trace, fake);
		assert(trace.script?.includes(name), `${label}: variable name missing from the saved script`);
		if (commands[0] === literal) {
			// OMP 19.4.3 no longer saves the Assign value, but still saves the command text
			// and its decoded syntax archive in the trace. Raw tool input stays in the JSONL
			// by design, so only the trace is judged here.
			if (guarded) assert(traceCount === 0 && syntaxCount === 0, `${label}: canary persisted in the trace (${traceCount} text, ${syntaxCount} archive)`);
			else assert(traceCount > 0 && syntaxCount > 0, `${label}: OMP no longer saves the planted value in the trace; this control proves nothing`);
		} else {
			assert.equal(literalCount !== 0, !guarded, `${label}: whole JSONL canary mismatch`);
			assert.equal(spawned(trace).some(argv => argv.includes(fake)), !guarded, `${label}: spawned argv canary mismatch`);
			assert.equal(syntaxCount !== 0, !guarded, `${label}: decoded native syntax canary mismatch`);
			assert.deepEqual(message.content, [{ type: "text", text: `${marker}\n` }], `${label}: tool-facing content changed`);
			assert(trace.history?.some(event => event.kind === "Output" && event.text === `${marker}\n`), `${label}: normal output missing from the trace`);
			if (guarded) assert(spawned(trace).some(argv => argv.includes(mask(fake))), `${label}: masked spawned argv missing`);
		}
		console.log(`${label}: omp_rc=${result.rc} jsonl_canary=${literalCount} trace_canary=${traceCount} syntax_canary_units=${syntaxCount} name_retained=yes tool_ok=yes`);
	} finally {
		stop.abort();
		await mock;
	}
}

try {
	await arm("literal-control", [literal], false);
	await arm("literal-protected", [literal], true);
	await arm("split-control", [paired], false);
	await arm("split-protected", [paired], true);
	const commands = probes.map(({ command }) => command);
	const control = await arm("review-control", commands, false, true);
	const protectedRows = await arm("review-protected", commands, true, true);
	assert(control && protectedRows);
	for (const probe of probes) if ("fake" in probe) assert(!protectedRows.jsonl.includes(probe.fake), `${probe.name}: canary in entire JSONL`);
	for (const [index, probe] of probes.entries()) {
		const before = control.messages[index]!;
		const after = protectedRows.messages[index]!;
		const trace = before.details?.trace;
		const kept = after.details?.trace;
		const content = [{ type: "text", text: `${probe.output}\n` }];
		assert.deepEqual(before.content, content);
		assert.deepEqual(after.content, content);
		if (probe.name === "sourced") {
			assert.equal(trace, undefined, "OMP saves a trace for sourced script text again: restore the sourced heredoc, redirect, base64 and hex probes");
			assert.equal(kept, undefined);
			assert(!JSON.stringify(before).includes(heredoc) && !JSON.stringify(after).includes(heredoc), "sourced: canary in a tool result");
			console.log("sourced: OMP saves no trace for script text read at run time");
			continue;
		}
		if ("fake" in probe) {
			const leaked = JSON.stringify(before).split(probe.fake).length - 1;
			assert(leaked > 0, `${probe.name}: planted control did not expose the value`);
			assert(!JSON.stringify(after).includes(probe.fake) && syntaxHits(kept, probe.fake) === 0, `${probe.name}: canary persisted`);
			console.log(`${probe.name}: raw ${leaked}->0, decoded syntax ${syntaxHits(trace, probe.fake)}->0`);
		}
		if (probe.name === "inherited") {
			assert(spawned(trace).some(argv => argv.includes(inherited)), "inherited: control spawned argv missing the value");
			assert(!trace?.history?.some(e => e.kind === "Assign" && e.value === inherited));
			assert.deepEqual(spawned(kept), [["/usr/bin/true", mask(inherited), ordinary]]);
		}
		if (probe.name === "function") {
			assert(spawned(trace).some(argv => argv.includes(functionArg)), "function: control spawned argv missing the value");
			assert.deepEqual(spawned(kept), [["/usr/bin/true", mask(functionArg)]]);
		}
		if (probe.name === "public-sha" || probe.name === "public-uuid") {
			const token = probe.name === "public-sha" ? publicSha : publicUuid;
			assert(trace?.script?.includes(token) && kept?.script?.includes(token), `${probe.name}: public identifier missing from the saved script`);
			assert(kept?.history?.some(e => e.kind === "Output" && e.text === `${readabilityMarker}\n`), `${probe.name}: normal output missing from the trace`);
			assert.equal(kept?.script, trace?.script, `${probe.name}: top-level script changed`);
			const beforeUnits = trace?.units?.map(({ source, bytes, syntax }) => ({ source, bytes, syntax }));
			const afterUnits = kept?.units?.map(({ source, bytes, syntax }) => ({ source, bytes, syntax }));
			assert(beforeUnits?.some(u => u.syntax), `${probe.name}: missing native syntax control`);
			assert.deepEqual(afterUnits, beforeUnits, `${probe.name}: replay source or native archive changed`);
			console.log(`${probe.name}: source, offsets and native archives retained`);
		}
		if (probe.name === "count") {
			assert(spawned(trace).some(argv => argv.includes(ordinary) && argv.includes("1")), "count: control spawned argv missing");
			assert.deepEqual(spawned(kept), spawned(trace), "count: ordinary spawned argv changed");
			assert(kept?.history?.some(e => e.kind === "Output" && e.text === "count-ok\n"), "count: normal output missing from the trace");
			assert.equal(kept?.script, trace?.script, "ordinary top-level source changed");
			console.log("count: ordinary argv, output and source retained");
		}
		if (probe.name === "malformed-kind" || probe.name === "malformed-value") {
			assert.equal(after.details?.fixtureTag, "untouched");
			if (probe.name === "malformed-kind") assert.equal(kept, undefined);
			else assert(kept?.history?.some(e => e.kind === "Assign" && e.name === "ZZREVIEW_MALFORMED_TOKEN" && e.value === "[redacted]"));
		}
	}
	console.log(`TRACE_REDACTION_PASS ${process.platform}/${process.arch}: ${4 + 2 * probes.length} arms and probes pass 0 fail`);
} finally {
	owned.cleanup();
}
