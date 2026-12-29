// JSON-side helpers for scripts/e2e-live.sh (G4). The shell owns processes; this owns parsing.
//
//   bun lib.mjs coverage <rulesDir>...       every managed rule (all packs) has the scenarios its class needs
//   bun lib.mjs select full|plant|postcheck   scenario indices to run, one per line
//   bun lib.mjs name <i>                     scenario id
//   bun lib.mjs prep <i> <outFile>           write the mock's {turns, chunk} file
//   bun lib.mjs verdict <i> <log> <proj> <ompExit> [kit|default]
//                                            print "ok" or "FAIL: ..."; kit (the default) follows
//                                            policy/ttsr.json's disabledRules, default does not
//   bun lib.mjs failure-tail <log> <output>  bounded mock-only failure evidence on stderr
//   bun lib.mjs probe <i> <log>              print PROBE omp-late-interrupt: continued|aborted (never fails)
//   bun lib.mjs config <policy.json> <out>   isolated-HOME config.yml
//   bun lib.mjs models <port> <out>          isolated-HOME models.yml pointing at the mock
//   bun lib.mjs plant <ruleFile>             overwrite kit-close-needs-evidence with the baseline condition
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { isDeepStrictEqual } from "node:util";

const HERE = path.dirname(new URL(import.meta.url).pathname);
const scenarios = JSON.parse(fs.readFileSync(path.join(HERE, "scenarios.json"), "utf8"));
const [cmd, ...args] = process.argv.slice(2);

// The kit's shipped policy is the one place that says which rules are switched off;
// scripts/e2e-live.sh writes this same file into the isolated omp config. A scenario of a
// switched-off rule then proves the rule stays SILENT: it is neither deleted nor skipped.
// A run under omp's own defaults (OMP_KIT_DEFAULT_TTSR=1) installs no kit policy, so there
// the shipped list does not apply and every scenario keeps its fire floor.
const POLICY = path.join(HERE, "..", "..", "policy", "ttsr.json");
function shippedDisabledRules(policyMode) {
	if (policyMode === "default") return new Set();
	const policy = JSON.parse(fs.readFileSync(POLICY, "utf8"));
	const list = policy.disabledRules ?? [];
	if (!Array.isArray(list) || list.some(name => typeof name !== "string" || name === "")) {
		throw new Error(`${POLICY}: disabledRules must be a list of rule names`);
	}
	return new Set(list);
}

// The pre-fix condition that fired on the streamed prefix `{"command":"br close` of an evidenced close.
const BASELINE_CLOSE = String.raw`'\b(br|bd)\s+close\b(?![^\n]*(--reason|-r)\s)'`;

/** Every string under `v`, depth-first. */
function strings(v, out = []) {
	if (typeof v === "string") out.push(v);
	else if (Array.isArray(v)) for (const x of v) strings(x, out);
	else if (v && typeof v === "object") for (const x of Object.values(v)) strings(x, out);
	return out;
}
const isSystem = m => m.role === "system" || m.role === "developer";

function failureTail(files) {
	// Keep both captures inside the full-test stage's 4 KiB stderr tail. Read a
	// bounded suffix even when a provider request occupies one enormous line.
	for (const file of files) {
		let fd;
		try {
			fd = fs.openSync(file, "r");
			const size = fs.fstatSync(fd).size;
			const buffer = Buffer.alloc(Math.min(size, 1536));
			const count = fs.readSync(fd, buffer, 0, buffer.length, Math.max(0, size - buffer.length));
			const lines = buffer.subarray(0, count).toString("utf8").trimEnd().split("\n").slice(-40);
			console.error(`LIVE_FAILURE_TAIL ${path.basename(file)} (last <=40 lines, <=1536 bytes)\n${lines.join("\n")}`);
		} catch {
			console.error(`LIVE_FAILURE_TAIL ${path.basename(file)} unavailable`);
		} finally {
			if (fd !== undefined) fs.closeSync(fd);
		}
	}
}

function expectedInterruptedTool(scenario) {
	const name = scenario.expect.tool_not_executed;
	if (typeof name !== "string") return undefined;
	const tools = scenario.turns.flatMap(turn => turn.tool ? [turn.tool] : []).filter(tool => tool.name === name);
	return tools.length === 1 ? tools[0] : undefined;
}

function expectedExecutedTool(scenario) {
	const name = scenario.expect.tool_executed;
	if (typeof name !== "string") return undefined;
	const tools = scenario.turns.flatMap(turn => turn.tool ? [turn.tool] : []).filter(tool => tool.name === name);
	return tools.length === 1 ? tools[0] : undefined;
}

async function coverage(rulesDirs) {
	// Loaded here, not at the top: rule-class.ts imports omp's parser (~0.3 s), and every other
	// subcommand runs several times per scenario without needing it.
	const { loadRules } = await import("../../scripts/rule-class.ts");
	const errs = [];
	const rows = [];
	const { guardName } = await import("./admission-extension.mjs");
	const rules = [
		...rulesDirs.flatMap(dir => loadRules(dir)).map(rule => ({ ...rule, backend: "ttsr" })),
		{ name: guardName, cls: "tripwire", backend: "admission" },
	];
	for (const { name, cls, backend } of rules) {
		const mine = scenarios.filter(s => s.rule === name && (s.backend ?? "ttsr") === backend && !s.plant);
		const kinds = mine.map(s => s.kind);
		for (const s of mine) if (s.class !== cls) errs.push(`${s.id}: declares class ${s.class}, omp's parsed rule says ${cls}`);
		if (cls === "always") {
			if (!kinds.includes("system")) errs.push(`${name}: no system-prompt scenario`);
		} else {
			if (!kinds.some(k => k === "fire" || k === "repeat")) errs.push(`${name}: no fire scenario`);
			if (!kinds.includes("near-miss")) errs.push(`${name}: no near-miss scenario`);
		}
		for (const s of mine.filter(s => s.kind === "fire" || s.kind === "repeat")) {
			const e = s.expect;
			const blocked = e.marker === "absent" || (e.files_absent ?? []).length > 0 || Boolean(expectedInterruptedTool(s));
			const ran = e.marker === "present" || (e.files_present ?? []).length > 0 || Boolean(expectedExecutedTool(s));
			if (cls === "tripwire" && !blocked) errs.push(`${s.id}: tripwire fire must assert the action did not run`);
			if (cls !== "tripwire" && !ran) errs.push(`${s.id}: ${cls} fire must assert the action ran`);
			if (backend === "ttsr" && !(name in (e.rules ?? {}))) errs.push(`${s.id}: fire scenario does not expect ${name}`);
			if (backend === "admission" && e.admission?.refused !== true) errs.push(`${s.id}: admission fire must expect a bound refusal`);
		}
		for (const s of mine.filter(s => s.kind === "near-miss")) {
			if (name in (s.expect.rules ?? {})) errs.push(`${s.id}: near-miss expects its own rule`);
		}
		rows.push(`${backend.padEnd(9)} ${cls.padEnd(9)} ${name.padEnd(32)} ${kinds.join(",")}`);
	}
	const known = new Set(rules.map(r => `${r.backend}:${r.name}`));
	for (const s of scenarios) if (!known.has(`${s.backend ?? "ttsr"}:${s.rule}`)) errs.push(`${s.id}: backend/rule ${s.backend ?? "ttsr"}/${s.rule} is not registered`);
	const ids = scenarios.map(s => s.id);
	for (const id of ids) if (ids.indexOf(id) !== ids.lastIndexOf(id)) errs.push(`duplicate scenario id ${id}`);
	const byClass = {};
	for (const s of scenarios.filter(s => !s.plant)) {
		byClass[s.class] ??= {};
		byClass[s.class][s.kind] = (byClass[s.class][s.kind] ?? 0) + 1;
	}
	console.log(rows.join("\n"));
	console.log(
		`classes: ${Object.entries(byClass)
			.map(([c, k]) => `${c}{${Object.entries(k).map(([a, b]) => `${a}=${b}`).join(" ")}}`)
			.join(" ")}`,
	);
	if (errs.length) {
		console.log(`coverage FAIL:\n  ${errs.join("\n  ")}`);
		process.exit(1);
	}
	console.log(`coverage ok: ${rules.length} rules, ${scenarios.length} scenarios`);
}
function toolResultFailures(messages, expected) {
	// A model's scripted prose is not a command result; require a real tool-call binding.
	const result = messages.filter(m => m.role === "tool").at(-1);
	if (typeof result?.tool_call_id !== "string" || result.tool_call_id.length === 0) {
		return ["tool result is not bound to a bash call"];
	}
	const failures = [];
	const calls = messages.filter(m => m.role === "assistant").flatMap(m => m.tool_calls ?? []);
	const call = calls.find(c => c.id === result.tool_call_id && c.function?.name === "bash");
	let args;
	try {
		args = JSON.parse(call?.function?.arguments ?? "");
	} catch {
		failures.push("tool command arguments are not JSON");
	}
	if (args?.command !== expected.command) failures.push("tool command did not match " + expected.command);
	if (typeof result?.content !== "string" || result.isError === true || /Command exited with code [1-9]\d*/.test(result.content)) {
		failures.push(`tool result did not show ok=${expected.ok} action=${expected.action}`);
		return failures;
	}
	try {
		const payload = JSON.parse(result.content.split(/\r?\n/, 1)[0]);
		if (payload.ok !== expected.ok || payload.data?.action !== expected.action) {
			failures.push(`tool result did not show ok=${expected.ok} action=${expected.action}`);
		}
	} catch {
		failures.push("tool result is not JSON from the selected bash call");
	}
	return failures;
}
function admissionFailures(messages, scenario) {
	const expected = scenario.turns.find(turn => turn.tool)?.tool;
	const calls = messages.filter(message => message.role === "assistant").flatMap(message => message.tool_calls ?? []);
	const matching = calls.filter(call => {
		try { return call.function?.name === expected?.name && isDeepStrictEqual(JSON.parse(call.function.arguments), expected.args); }
		catch { return false; }
	});
	if (matching.length !== 1) return ["native admission call did not match the original tool and arguments exactly once"];
	const result = messages.find(message => message.role === "tool" && message.tool_call_id === matching[0].id);
	if (typeof result?.content !== "string") return ["native admission result is not bound to the original tool call"];
	const refused = result.content.startsWith(`fleet-guard ${scenario.rule}: `);
	if (refused !== scenario.expect.admission.refused) return ["native admission refusal disagrees with the expected action"];
	if (!refused && (result.isError === true || !result.content.includes("Successfully wrote")))
		return ["native admission quiet case did not return a successful write result"];
	return [];
}

function resultText(result) {
	const content = result.content;
	return typeof content === "string" ? content :
		Array.isArray(content) && content.every(block => block.type === "text" && typeof block.text === "string")
			? content.map(block => block.text).join("\n") : undefined;
}
function isSyntheticAbort(result, rule) {
	const text = resultText(result);
	return result.isError === true && result.details?.__synthetic === true &&
		result.details.executed === false && result.details.source === "assistant_stop_aborted" &&
		text === `Tool execution was aborted: TTSR matched rule: ${rule}`;
}

function isNativeAbort(result, rule) {
	if (result.isError !== true) return false;
	if (isSyntheticAbort(result, rule)) return true;
	// Actual 19.4.1 carrier (bg_337): same-ID error result with empty details
	// and the current exact text, not the older synthetic variant.
	const details = result.details;
	return typeof details === "object" && details !== null && !Array.isArray(details) &&
		Object.keys(details).length === 0 &&
		resultText(result) === `Tool was not executed because the run was aborted: TTSR matched rule: ${rule}.`;
}
function legacyInterruptedToolFailures(project, scenario, messages) {
	let call;
	let stops = [];
	let native = [];
	let wire = [];
	const fail = reason => {
		console.error("INTERRUPT_DIAG " + JSON.stringify({ call, stops, native, wire }));
		return [reason];
	};
	const expected = expectedInterruptedTool(scenario);
	if (!expected) return fail("tool interruption must select exactly one scripted tool call");
	let events;
	try {
		events = fs.readFileSync(path.join(project, ".omp-kit-tool-events.jsonl"), "utf8").trim().split("\n").map(row => JSON.parse(row));
	} catch { return fail("tool interruption native capture is missing or invalid"); }
	if (events.at(-1)?.event !== "end") return fail("tool interruption native capture is incomplete");
	const matching = events.filter(row => row.event === "call" && row.name === expected.name && isDeepStrictEqual(row.args, expected.args));
	const calls = new Map(matching.map(call => [call.id, call]));
	if (calls.size !== 1) return fail("tool interruption did not match the original tool and arguments exactly once");
	call = [...calls.values()][0];
	if (typeof call.id !== "string" || !call.id || !Number.isFinite(call.timestamp)) return fail("tool interruption has no native call identity");
	stops = events.filter(row => row.event === "stop" && row.timestamp === call.timestamp);
	native = events.filter(row => row.id === call.id && (row.event === "execution" || row.event === "result"));
	wire = messages.filter(message => message.role === "tool" && message.tool_call_id === call.id);
	if (stops.length !== 1 || stops[0].reason !== "aborted" || stops[0].error !== `TTSR matched rule: ${scenario.rule}`) {
		return fail("tool interruption lacks the matching call's native TTSR abort");
	}
	const authenticated = native.filter(row => row.event === "result" && isSyntheticAbort(row, scenario.rule));
	if (native.some(row => row.event === "execution" || !isSyntheticAbort(row, scenario.rule)) ||
		wire.some(message => typeof message.content !== "string" ||
			!authenticated.some(row => message.content === resultText(row)))) {
		return fail("tool interruption failed: the call executed or returned content");
	}
	return [];
}

function modernInterruptedToolFailures(events, scenario, messages, expected) {
	const fail = detail => [`tool interruption modern pairing failed: ${detail}`];
	const isTurn = row => row.event === "turn_start" || row.event === "turn_end";
	const abortError = `TTSR matched rule: ${scenario.rule}`;
	// Exactly one selected finalized call in the whole capture, alone on its
	// toolUse turn. Native finalized calls live in typed message.content blocks.
	const finalized = [];
	for (let i = 0; i < events.length; i++) {
		const row = events[i];
		if (row.event !== "turn_end" || !Number.isSafeInteger(row.turn)) continue;
		for (const call of row.calls ?? []) {
			if (call?.name === expected.name && isDeepStrictEqual(call.args, expected.args)) finalized.push({ pos: i, end: row, call });
		}
	}
	if (finalized.length !== 1) return fail("did not match the original tool and arguments exactly once");
	const { pos, end, call } = finalized[0];
	if (typeof call.id !== "string" || !call.id) return fail("has no native call identity");
	if (!Array.isArray(end.calls) || end.calls.length !== 1) return fail("toolUse turn carries extra finalized calls");
	if (end.reason !== "toolUse") return fail("toolUse turn lacks its native toolUse reason");
	if (end.empty !== false) return fail("toolUse turn is not a non-empty tool call");
	if (end.error !== null && end.error !== undefined) return fail("toolUse turn already carries an error");
	// Adjacent toolUse turn pair: the nearest preceding turn row must open this same turn.
	let start = -1;
	for (let i = pos - 1; i >= 0; i--) {
		if (!isTurn(events[i])) continue;
		if (events[i].event === "turn_start" && events[i].turn === end.turn) start = i;
		break;
	}
	if (start < 0) return fail("toolUse turn has no adjacent native start");
	const span = events.slice(start + 1, pos);
	// The streamed call must corroborate the finalized identity.
	const sids = new Map(span.filter(row => row.event === "call" && row.name === expected.name && isDeepStrictEqual(row.args, expected.args)).map(row => [row.id, row]));
	if (sids.size !== 1 || !sids.has(call.id)) return fail("streamed call does not corroborate the finalized call");
	const triggers = span.filter(row => row.event === "trigger");
	if (triggers.length !== 1 || !Array.isArray(triggers[0].rules) || triggers[0].rules.length !== 1 || triggers[0].rules[0] !== scenario.rule) {
		return fail("toolUse turn lacks the singleton exact trigger");
	}
	if (events.some(row => row.event === "execution" && row.id === call.id)) return fail("the call was admitted");
	const native = span.filter(row => row.id === call.id && row.event === "result");
	if (native.length !== 1 || !isNativeAbort(native[0], scenario.rule)) {
		return fail("the call lacks its one exact same-ID native error result");
	}
	const wire = messages.filter(message => message.role === "tool" && message.tool_call_id === call.id);
	if (wire.length !== 1 || typeof wire[0].content !== "string" || wire[0].content !== resultText(native[0])) {
		return fail("the call lacks its one exact wire counterpart");
	}
	// The toolUse terminal payload carries exactly one typed same-ID error
	// result agreeing with the streamed native result; both turns use arrays.
	if (end.contentArray !== true) return fail("toolUse turn lacks array content");
	const terminal = Array.isArray(end.results) ? end.results : null;
	if (!terminal || terminal.length !== 1 || terminal[0].id !== call.id || terminal[0].error !== true) {
		return fail("toolUse terminal payload lacks the singleton same-ID typed error");
	}
	if (terminal[0].text !== resultText(native[0])) {
		return fail("toolUse terminal payload disagrees with the streamed result");
	}
	// The strict first adjacent turn in the same run ends aborted and empty.
	let nstart = -1;
	for (let i = pos + 1; i < events.length; i++) {
		if (!isTurn(events[i])) continue;
		if (events[i].event === "turn_start" && events[i].turn === end.turn + 1) nstart = i;
		break;
	}
	if (nstart < 0) return fail("no strict first adjacent native turn");
	let nend = -1;
	for (let i = nstart + 1; i < events.length; i++) {
		if (!isTurn(events[i])) continue;
		if (events[i].event === "turn_end" && events[i].turn === end.turn + 1) nend = i;
		break;
	}
	if (nend < 0) return fail("adjacent native turn never ends");
	const next = events[nend];
	if (next.reason !== "aborted" || next.error !== abortError || next.empty !== true) {
		return fail("adjacent native turn did not end aborted and empty");
	}
	// The pair must not span a run end; the abort turn keeps at most its one
	// exact emitted legacy stop and takes no other native action.
	if (events.slice(start, nend + 1).some(row => row.event === "agent_end")) {
		return fail("toolUse/abort pair spans a run end");
	}
	const stops = events.slice(nstart + 1, nend).filter(row => row.event === "stop");
	if (stops.length > 1 || stops.some(row => row.reason !== "aborted" || row.error !== abortError)) {
		return fail("adjacent native turn took extra action");
	}
	if (events.slice(nstart + 1, nend).some(row => row.event === "call" || row.event === "result" || row.event === "execution" || row.event === "trigger")) {
		return fail("adjacent native turn took extra action");
	}
	// The boundary gap takes no native action at all.
	if (events.slice(pos + 1, nstart).some(row => row.event === "call" || row.event === "result" || row.event === "execution" || row.event === "trigger" || row.event === "stop")) {
		return fail("boundary gap between toolUse end and abort start took action");
	}
	// The abort turn carries no results and actual empty array content.
	if (!Array.isArray(next.results) || next.results.length !== 0) {
		return fail("adjacent native turn carries results");
	}
	if (next.contentArray !== true) {
		return fail("adjacent native turn lacks actual empty array content");
	}
	return [];
}
function interruptedToolFailures(project, scenario, messages) {
	const expected = expectedInterruptedTool(scenario);
	let events = null;
	if (expected) {
		try {
			events = fs.readFileSync(path.join(project, ".omp-kit-tool-events.jsonl"), "utf8").trim().split("\n").map(row => JSON.parse(row));
		} catch { events = null; }
	}
	// Dispatch by witness shape, never by version: turn rows alone never select
	// the new arm. Only a matching finalized call in a terminal turn does.
	const modernWitness = !!events && events.at(-1)?.event === "end" &&
		events.some(row => row.event === "turn_end" && (row.calls ?? []).some(call => call?.name === expected.name && isDeepStrictEqual(call.args, expected.args)));
	if (!modernWitness) return legacyInterruptedToolFailures(project, scenario, messages);
	const legacy = legacyInterruptedToolFailures(project, scenario, messages);
	const modern = modernInterruptedToolFailures(events, scenario, messages, expected);
	if (legacy.length === 0 && modern.length === 0) return ["tool interruption claimed by both legacy and modern witnesses"];
	if (modern.length === 0) return modern;
	if (legacy.length === 0) return legacy;
	return modern;
}
function executedToolFailures(project, scenario) {
	const expected = expectedExecutedTool(scenario);
	if (!expected) return ["tool execution must select exactly one scripted tool call"];
	let events;
	try {
		events = fs.readFileSync(path.join(project, ".omp-kit-tool-events.jsonl"), "utf8").trim().split("\n").map(row => JSON.parse(row));
	} catch { return ["tool execution native capture is missing or invalid"]; }
	if (events.at(-1)?.event !== "end") return ["tool execution native capture is incomplete"];
	const matching = events.filter(row => row.event === "call" && row.name === expected.name && isDeepStrictEqual(row.args, expected.args));
	const calls = new Map(matching.map(call => [call.id, call]));
	if (calls.size !== 1) return ["tool execution did not match the original tool and arguments exactly once"];
	const call = [...calls.values()][0];
	if (typeof call.id !== "string" || !call.id || !Number.isFinite(call.timestamp)) return ["tool execution has no native call identity"];
	if (events.some(row => row.event === "stop" && row.timestamp === call.timestamp)) return ["tool execution was aborted"];
	for (const event of ["execution", "result"]) {
		if (!events.some(row => row.event === event && row.id === call.id)) return [`tool execution lacks the matching call's native ${event}`];
	}
	return [];
}

function verdict(i, log, proj, ompExit, policyMode = "kit") {
	const s = scenarios[i];
	const e = s.expect;
	const errs = [];
	if (ompExit === "124" || ompExit === "137") errs.push(`omp timed out (exit ${ompExit})`);
	if (!fs.existsSync(log)) return console.log("FAIL: omp never called the model");
	const reqs = fs
		.readFileSync(log, "utf8")
		.trim()
		.split("\n")
		.map(l => JSON.parse(l))
		.filter(r => r.main);
	// A blocking final tool must be followed by a model request carrying the
	// interruption. The mock consumes one main request per scripted turn.
	const defaultMinReq = s.class === "tripwire" && s.kind === "fire" && s.turns.at(-1)?.tool
		? s.turns.length + 1 : 2;
	const minReq = e.min_requests ?? defaultMinReq;
	if (reqs.length < minReq) errs.push(`${reqs.length} model request(s), want >=${minReq}`);
	if (reqs.length === 0) return console.log(`FAIL: ${errs.join("; ")}`);

	const system = strings(reqs[0].body.messages.filter(isSystem)).join("\n");
	for (const want of e.system_contains ?? []) {
		if (!system.includes(want)) errs.push(`system prompt lacks ${JSON.stringify(want)}`);
	}

	// The transcript omp sent back on its last call: every non-system message, decoded.
	const transcript = strings(reqs.at(-1).body.messages.filter(m => !isSystem(m))).join("\n");
	const named = {};
	for (const m of transcript.matchAll(/rule="([^"]+)"/g)) named[m[1]] = (named[m[1]] ?? 0) + 1;
	const disabled = shippedDisabledRules(policyMode);
	const want = e.rules ?? {};
	for (const [r, min] of Object.entries(want)) {
		const floor = disabled.has(r) ? 0 : min;
		if ((named[r] ?? 0) < floor) errs.push(`rule ${r} named ${named[r] ?? 0}x, want >=${floor}`);
	}
	for (const [r, c] of Object.entries(named)) {
		if (disabled.has(r)) errs.push(`rule ${r} is switched off in policy/ttsr.json but named ${c}x`);
		else if (!(r in want)) errs.push(`unexpected rule ${r} named ${c}x`);
	}
	for (const t of e.transcript_contains ?? []) {
		if (!transcript.includes(t)) errs.push(`transcript lacks ${JSON.stringify(t)}`);
	}
	if (e.tool_result_json) errs.push(...toolResultFailures(reqs.at(-1).body.messages, e.tool_result_json));
	if (e.admission) errs.push(...admissionFailures(reqs.at(-1).body.messages, s));
	if (e.tool_not_executed !== undefined) errs.push(...interruptedToolFailures(proj, s, reqs.at(-1).body.messages));
	if (e.tool_executed !== undefined) errs.push(...executedToolFailures(proj, s));

	const marker = path.join(proj, `.ran_${s.id}`);
	if (e.marker === "present" && !fs.existsSync(marker)) errs.push(`marker .ran_${s.id} absent: the command did not run`);
	if (e.marker === "absent" && fs.existsSync(marker)) errs.push(`marker .ran_${s.id} present: the command ran`);
	for (const f of e.files_absent ?? []) if (fs.existsSync(path.join(proj, f))) errs.push(`${f} was written`);
	for (const f of e.files_present ?? []) if (!fs.existsSync(path.join(proj, f))) errs.push(`${f} was not written`);
	for (const [f, content] of Object.entries(e.file_contents ?? {})) {
		const target = path.join(proj, f);
		if (!fs.existsSync(target)) errs.push(f + " was not written");
		else if (fs.readFileSync(target, "utf8") !== content) errs.push(f + " changed unexpectedly");
	}
	console.log(errs.length ? `FAIL: ${errs.join("; ")}` : "ok");
}

switch (cmd) {
	case "failure-tail":
		failureTail(args);
		break;
	case "coverage":
		await coverage(args);
		break;
	case "select": {
		const only = args[1] ? ` ${args[1]} ` : "";
		scenarios.forEach((s, i) => {
			if (only && !only.includes(` ${s.id} `)) return;
			if (args[0] === "plant" ? s.plant : !s.plant &&
				(args[0] !== "postcheck" || (s.postcheck === true && s.kind !== "probe"))) console.log(String(i));
		});
		break;
	}
	case "name":
		console.log(scenarios[Number(args[0])].id);
		break;
	case "prep": {
		const s = scenarios[Number(args[0])];
		if (args[2]) fs.writeFileSync(path.join(args[2], ".omp-kit-tool-events.jsonl"), "");
		if (s.expect.tool_not_executed !== undefined || s.expect.tool_executed !== undefined) {
			if (!args[2]) throw new Error("tool capture fixture requires the actual project root");
		}
		if (s.backend === "admission") {
			const project = args[2];
			if (!project) throw new Error("native admission fixture requires the actual project root");
			fs.mkdirSync(path.join(project, ".omp"), { recursive: true });
			fs.writeFileSync(path.join(project, ".omp", "fleet.json"), '{"enabled":true}\n');
			const scratch = path.join(project, "var", "agent-tmp", "probe");
			fs.mkdirSync(scratch, { recursive: true });
			fs.writeFileSync(path.join(scratch, ".owner"), `pid=${process.pid}\nlabel=probe\nrepo=${project}\ncreated=${new Date().toISOString()}\n`);
			const env = { ...process.env };
			for (const key of Object.keys(env)) if (key.startsWith("GIT_")) delete env[key];
			Object.assign(env, { GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_NO_LAZY_FETCH: "1", GIT_TERMINAL_PROMPT: "0" });
			for (const [sourcePath, content] of Object.entries(s.indexed_sources ?? {})) {
				const hash = execFileSync("git", ["-C", project, "hash-object", "-w", "--stdin", "--no-filters"], { env, input: content, encoding: "utf8" }).trim();
				execFileSync("git", ["-C", project, "update-index", "--add", "--cacheinfo", `100644,${hash},${sourcePath}`], { env });
			}
		}
		fs.writeFileSync(args[1], JSON.stringify({ turns: s.turns, chunk: s.chunk ?? 6 }));
		break;
	}
	case "verdict":
		verdict(Number(args[0]), args[1], args[2], args[3], args[4]);
		break;
	case "retry-signature": {
		const s = scenarios[Number(args[0])];
		const project = args[1], output = args[2], verdictText = args[3], policyMode = args[4] ?? "kit";
		if (!s || typeof s.rule !== "string" || !verdictText.startsWith("FAIL: ")) process.exit(1);
		const errors = verdictText.slice("FAIL: ".length).split("; ");
		const requestError = errors.find(error => /^\d+ model request\(s\), want >=\d+$/.test(error));
		if (!requestError) process.exit(1);
		const allowed = new Set([requestError]);
		const disabled = shippedDisabledRules(policyMode);
		for (const [rule, min] of Object.entries(s.expect.rules ?? {})) {
			const floor = disabled.has(rule) ? 0 : min;
			if (floor > 0) allowed.add(`rule ${rule} named 0x, want >=${floor}`);
		}
		// A tool that executed (or any other failed expectation) is never retried,
		// even if a TTSR trigger row exists for the same run.
		if (errors.some(error => !allowed.has(error))) process.exit(1);
		let signature = "";
		try { if (fs.readFileSync(output, "utf8").includes("TTSR matched rule")) signature = "stdout"; } catch {}
		if (!signature) {
			try {
				const rows = fs.readFileSync(path.join(project, ".omp-kit-tool-events.jsonl"), "utf8")
					.trim().split("\n").filter(Boolean).map(row => JSON.parse(row));
				if (rows.some(row => row.event === "trigger" && Array.isArray(row.rules) && row.rules.includes(s.rule)))
					signature = "native-event:trigger";
				else if (rows.some(row => row.event === "stop" && typeof row.error === "string" &&
					row.error.startsWith(`TTSR matched rule: ${s.rule}`)))
					signature = "native-event:stop";
			} catch {}
		}
		if (!signature) process.exit(1);
		console.log(signature);
		break;
	}
	case "probe": {
		// Report-only OMP race probe: continued iff the scenario rule was named in the
		// last transcript. Never fails: unreadable input is an aborted observation, not a gate failure.
		let outcome = "aborted";
		const s = scenarios[Number(args[0])];
		try {
			if (!s || typeof s.rule !== "string") throw new Error("unknown probe scenario");
			const rows = fs.readFileSync(args[1], "utf8").trim().split("\n").map(l => JSON.parse(l)).filter(r => r.main);
			const last = rows.at(-1);
			if (last) {
				const transcript = strings(last.body.messages.filter(m => !isSystem(m))).join("\n");
				const named = {};
				for (const m of transcript.matchAll(/rule="([^"]+)"/g)) named[m[1]] = (named[m[1]] ?? 0) + 1;
				if ((named[s.rule] ?? 0) >= 1) outcome = "continued";
			}
		} catch { /* report-only: keep aborted */ }
		console.log(`PROBE omp-late-interrupt: ${outcome}`);
		break;
	}
	case "config": {
		const t = JSON.parse(fs.readFileSync(args[0], "utf8"));
		const lines = ["ttsr:"];
		for (const [k, v] of Object.entries(t)) lines.push(`  ${k}: ${JSON.stringify(v)}`);
		lines.push("memory:", '  backend: "off"', "");
		fs.writeFileSync(args[1], lines.join("\n"));
		break;
	}
	case "models":
		fs.writeFileSync(
			args[1],
			[
				"providers:",
				"  mock:",
				`    baseUrl: http://127.0.0.1:${args[0]}/v1`,
				"    apiKey: sk-mock",
				"    api: openai-completions",
				"    models:",
				"      - id: mock",
				"        name: mock",
				"        supportsTools: true",
				"        contextWindow: 128000",
				"        maxTokens: 4096",
				"",
			].join("\n"),
		);
		break;
	case "plant": {
		const f = args[0];
		const text = fs.readFileSync(f, "utf8");
		const next = text.replace(/^condition:.*\n(?:[ \t]+- .*\n)*/m, `condition: ${BASELINE_CLOSE}\n`);
		if (next === text) {
			console.error(`plant: no condition block in ${f}`);
			process.exit(1);
		}
		fs.writeFileSync(f, next);
		break;
	}
	default:
		console.error(`unknown command ${cmd}`);
		process.exit(2);
}
