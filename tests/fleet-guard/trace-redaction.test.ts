import { expect, test } from "bun:test";
import { redactBashTraceResult } from "../../src/fleet-guard/trace-redaction.ts";

const fake = "zz-fake-1234567890";
const marker = "[redacted len=18]";
const name = "ZZFAKE_TOKEN";
const archive = Buffer.from(`opaque\0${fake}\0payload`).toString("base64");
const quietArchive = Buffer.from("opaque\0quiet\0payload").toString("base64");

test("redacts every known native projection without mutating input, names, or unrelated fields", () => {
	const untouched = { kind: "CmdEnd", status: 0, seq: 20 };
	const dispatch = [{ name: "test", count: 1 }];
	const content = [{ type: "text", text: `model content containing ${fake}` }];
	const argv = ["test", "-n", `--flag=${fake}`, "ordinary-file.txt"];
	const redirs = [{ target: fake, fd: 1, op: ">" }];
	const pair = [name, fake];
	const node = { env: [pair, ["MODE", "dev"]], argv, redirs, lo: 4, hi: 5 };
	const unit = { source: `prefix ${fake} end`, syntax: archive, nodes: [node], at: 3 };
	const quietUnit = { source: "untouched script", syntax: quietArchive, nodes: [] };
	const trace = {
		history: [
			{ kind: "Assign", name, value: fake, scope: "subshell", full_len: 128 },
			{ kind: "CmdExpanded", argv, assigns: [pair], redirs, resolved: "intrinsic" },
			{ kind: "FuncEnter", argv: [fake], name: "func" },
			{ kind: "Spawn", argv: [fake], pid: 3 },
			{ kind: "IterStart", value: fake, name: "i", iteration: 1 },
			{ kind: "Output", text: `prefix ${fake}\n`, contributors: [{ t_ns: 3, bytes: [...Buffer.from(fake)] }], fd: 1 },
			{ kind: "Diag", text: `diagnostic: ${fake}` },
			untouched,
		],
		units: [unit, quietUnit], script: `set ${fake}`, diags: [{ code: "X", message: fake }], status: 0,
	};
	const details = { trace, dispatch };
	const event = { toolName: "bash", details, content, isError: true };
	const snapshot = structuredClone(event);
	const override = redactBashTraceResult(event);
	const mask = "*".repeat(18);
	const maskedArgv = ["test", "-n", `--flag=${mask}`, "ordinary-file.txt"];
	const maskedRedirs = [{ target: marker, fd: 1, op: ">" }];
	const maskedPair = [name, marker];
	expect(event).toEqual(snapshot);
	expect(override).toEqual({ details: { dispatch, trace: {
		history: [
			{ kind: "Assign", name, value: "[redacted len=128]", scope: "subshell", full_len: 128 },
			{ kind: "CmdExpanded", argv: maskedArgv, assigns: [maskedPair], redirs: maskedRedirs, resolved: "intrinsic" },
			{ kind: "FuncEnter", argv: [mask], name: "func" },
			{ kind: "Spawn", argv: [mask], pid: 3 },
			{ kind: "IterStart", value: marker, name: "i", iteration: 1 },
			{ kind: "Output", text: `prefix ${marker}\n`, contributors: [{ t_ns: 3, bytes: [...Buffer.from(mask)] }], fd: 1 },
			{ kind: "Diag", text: `diagnostic: ${marker}` },
			untouched,
		],
		units: [{ source: `prefix ${mask} end`, nodes: [{ ...node, env: [maskedPair, ["MODE", "[redacted len=3]"]], argv: maskedArgv, redirs: maskedRedirs }], at: 3 }, quietUnit],
		script: `set ${mask}`, diags: [{ code: "X", message: marker }], status: 0,
	} } });
	expect(override?.details.dispatch).toBe(dispatch);
	expect(JSON.stringify(override)).not.toContain(fake);
});

test("uses trace order for Output and finds inherited env values in argv", () => {
	const history = [
		{ kind: "Output", text: fake },
		{ kind: "Assign", name: "MODE", value: "release" },
		{ kind: "Assign", name, value: fake },
		{ kind: "Output", text: `${fake} release` },
		{ kind: "CmdExpanded", argv: ["echo", "inherited-value", "unrelated"] },
	];
	const override = redactBashTraceResult({ toolName: "bash", details: { trace: {
		history, units: [{ nodes: [{ env: [["INHERITED", "inherited-value"]] }] }],
	} } });
	expect(override).toHaveProperty("details.trace.history", [
		history[0],
		{ ...history[1], value: "[redacted len=7]" },
		{ ...history[2], value: marker },
		{ ...history[3], text: `${marker} release` },
		{ ...history[4], argv: ["echo", "*".repeat(15), "unrelated"] },
	]);
});

test("masks long high-entropy tokens and leaves normal and repetitive arguments intact", () => {
	const token = ["q7zT2vN9", "Kb3pR1mX", "8W4uHc6f", "S0gLy5Ad"].join("");
	const quiet = "ordinary-".repeat(5);
	const override = redactBashTraceResult({ toolName: "bash", details: { trace: { history: [
		{ kind: "CmdExpanded", argv: ["printf", `token=${token}`, quiet, "readme.md"] },
		{ kind: "Output", text: `ok: ${token}\n` },
	] } } });
	expect(override).toHaveProperty("details.trace.history", [
		{ kind: "CmdExpanded", argv: ["printf", `token=${"*".repeat(32)}`, quiet, "readme.md"] },
		{ kind: "Output", text: "ok: [redacted len=32]\n" },
	]);
});

test("preserves UTF-8 source offsets and handles native byte arrays and overlapping values", () => {
	const trace = {
		script: "α prefix 密碼 tail",
		history: [
			{ kind: "Assign", name, value: "密碼", full_len: 6 },
			{ kind: "Assign", name, value: [255, 42], full_len: 5 },
			{ kind: "Assign", name, value: "abcd" },
			{ kind: "Assign", name, value: "bcdef" },
			{ kind: "CmdExpanded", argv: [[0, 255, 42], "?abcdef?"] },
		],
	};
	const override = redactBashTraceResult({ toolName: "bash", details: { trace } });
	expect(override).toHaveProperty("details.trace.script", "α prefix ****** tail");
	expect(override).toHaveProperty("details.trace.history.1.value", "[redacted len=5]");
	expect(override).toHaveProperty("details.trace.history.4.argv", [[0, 42, 42], "?******?"]);
});

test("does not override other tools, missing trace data, or an unchanged bash trace", () => {
	const details = { trace: { history: [{ kind: "Assign", name, value: fake }] } };
	expect(redactBashTraceResult({ toolName: "eval", details })).toBeUndefined();
	expect(redactBashTraceResult({ toolName: "bash", details: null })).toBeUndefined();
	expect(redactBashTraceResult({ toolName: "bash", details: { trace: { history: [{ kind: "CmdExpanded", argv: ["echo", "hello"] }] } } })).toBeUndefined();
});

test("matches an OMP-inherited secret absent from captured assignment and env rows", () => {
	const key = "ZZREVIEW_INHERITED_TOKEN";
	const token = "zz-fake-inherit-i2q";
	const old = process.env[key];
	process.env[key] = token;
	try {
		const argv = ["/usr/bin/true", `prefix:${token}`, "ordinary-argv-review"];
		const trace = {
			history: [{ kind: "CmdExpanded", argv }, { kind: "Spawn", argv }],
			units: [{ nodes: [{ argv }] }],
		};
		const result = redactBashTraceResult({ toolName: "bash", details: { trace } });
		const clean = ["/usr/bin/true", `prefix:${"*".repeat(19)}`, "ordinary-argv-review"];
		expect(result).toHaveProperty("details.trace.history.0.argv", clean);
		expect(result).toHaveProperty("details.trace.history.1.argv", clean);
		expect(result).toHaveProperty("details.trace.units.0.nodes.0.argv", clean);
	} finally {
		if (old === undefined) delete process.env[key];
		else process.env[key] = old;
	}
});

test("masks the credential span in a function argument across all argv mirrors", () => {
	const token = "zz-fake-function-f4s";
	const argv = ["/usr/bin/true", token, "ordinary-argv-review"];
	const trace = {
		history: [{ kind: "FuncEnter", name: "zzreview_func", argv: [token] }, { kind: "CmdExpanded", argv }, { kind: "Spawn", argv }],
		units: [{ nodes: [{ argv }] }],
	};
	const result = redactBashTraceResult({ toolName: "bash", details: { trace } });
	const mask = "*".repeat(token.length);
	const clean = ["/usr/bin/true", mask, "ordinary-argv-review"];
	expect(result).toHaveProperty("details.trace.history.0", { kind: "FuncEnter", name: "zzreview_func", argv: [mask] });
	expect(result).toHaveProperty("details.trace.history.1.argv", clean);
	expect(result).toHaveProperty("details.trace.history.2.argv", clean);
	expect(result).toHaveProperty("details.trace.units.0.nodes.0.argv", clean);
});

test("masks a sourced heredoc canary but keeps ordinary source and unaffected syntax", () => {
	const ordinary = "/usr/bin/true ./room-101.txt short words";
	const heredoc = "/bin/cat >/dev/null <<'EOF_REVIEW'\nzz-fake-heredoc-h6u\nEOF_REVIEW\n";
	const units = [
		{ source: heredoc, syntax: quietArchive, nodes: [{ argv: ["/bin/cat"] }] },
		{ source: ordinary, syntax: quietArchive, nodes: [] },
	];
	const result = redactBashTraceResult({ toolName: "bash", details: { trace: { script: ordinary, units, history: [] } } });
	expect(result).toHaveProperty("details.trace.script", ordinary);
	expect(result).toHaveProperty("details.trace.units", [
		{ ...units[0], source: "/bin/cat >/dev/null <<'EOF_REVIEW'\n*******************\nEOF_REVIEW\n" },
		units[1],
	]);
});

test("drops malformed trace data rather than throwing or changing tool content", () => {
	const content = [{ type: "text", text: "tool still works" }];
	const kind = { toString: null, valueOf: null };
	const dispatch = { status: 0 };
	const event = { toolName: "bash", content, details: { dispatch, trace: { history: [{ kind, value: fake }] } } };
	expect(redactBashTraceResult(event)).toEqual({ details: { dispatch } });
	expect(event.content).toBe(content);
	expect(event.details.trace.history[0]?.kind).toBe(kind);
	for (const trace of [{ history: {} }, { history: [{ kind: "CmdExpanded", argv: [{}] }] }, { history: [{ kind: "Unexpected" }] }]) {
		expect(redactBashTraceResult({ toolName: "bash", details: { trace, dispatch } })).toEqual({ details: { dispatch } });
	}
	const malformedValue = { payload: fake };
	expect(redactBashTraceResult({ toolName: "bash", details: { trace: { history: [
		{ kind: "Assign", name, value: malformedValue, full_len: 18 },
	] } } })).toHaveProperty("details.trace.history.0", { kind: "Assign", name, value: "[redacted]", full_len: 18 });
});

test("redacts the COUNT assignment itself without corrupting ordinary argv, output or source", () => {
	const script = "COUNT=1; /usr/bin/true room-101.txt";
	const argv = ["/usr/bin/true", "room-101.txt", "1"];
	const trace = { script, history: [
		{ kind: "Assign", name: "COUNT", value: "1", full_len: 1 },
		{ kind: "CmdExpanded", argv, assigns: [["COUNT", "1"]] },
		{ kind: "Output", text: "room-101.txt\n" },
	] };
	expect(redactBashTraceResult({ toolName: "bash", details: { trace } })).toEqual({ details: { trace: { script, history: [
		{ kind: "Assign", name: "COUNT", value: "[redacted len=1]", full_len: 1 },
		{ kind: "CmdExpanded", argv, assigns: [["COUNT", "[redacted len=1]"]] },
		{ kind: "Output", text: "room-101.txt\n" },
	] } } });
});

test("masks a literal redirect basename and drops only its affected native syntax", () => {
	const token = "zz-fake-redirect-static";
	const source = `/usr/bin/true > './${token}'`;
	const ordinary = "/usr/bin/true > './monthly-project-backup.txt'";
	const units = [{ source, syntax: Buffer.from(`\0${token}`).toString("base64"), nodes: [] }, { source: ordinary, syntax: quietArchive, nodes: [] }];
	expect(redactBashTraceResult({ toolName: "bash", details: { trace: { script: ordinary, units, history: [] } } }))
		.toHaveProperty("details.trace.units", [{ source: `/usr/bin/true > './${"*".repeat(token.length)}'`, nodes: [] }, units[1]]);
});

const publicSha = "ad9be6f019b997c2d91ab416b05da45633b2befd";
const publicUuid = "f58c9a63-ea31-4d72-b550-087d6f42bc1e";
const base64Fixture = Buffer.from("The quick brown fox jumps over the lazy dog.").toString("base64");

test.each([["public git SHA", publicSha], ["public sha256 digest", `${publicSha}834bd5e1ad445e8c273fa7cb`], ["canonical UUID", publicUuid]])(
	"preserves a %s in replay source, argv and native syntax",
	(_label, token) => {
		const source = `{ : '${token}'; printf '%s\\n' trace-readability-control; }`;
		const argv = [":", token, "trace-readability-control"];
		const syntax = Buffer.from(`opaque\0${token}\0payload`).toString("base64");
		const trace = { script: source, units: [{ source, syntax, bytes: Buffer.byteLength(source), nodes: [{ argv }] }], history: [{ kind: "CmdExpanded", argv }] };
		expect(redactBashTraceResult({ toolName: "bash", details: { trace } })).toBeUndefined();
	},
);

test("masks only the base64 span and keeps byte coordinates and unaffected native syntax", () => {
	const source = `{ : '${base64Fixture}'; printf '%s\\n' é-control; }`;
	const argv = [":", `prefix:${base64Fixture}:suffix`, "é-control"];
	const affectedArchive = Buffer.from(`opaque\0${base64Fixture}\0payload`).toString("base64");
	const unrelatedArchive = Buffer.from("opaque\0QrAh5aBc9UEdgEKD9tzF6FpMGeN03Isq\0payload").toString("base64");
	const unit = { source, bytes: Buffer.byteLength(source), nodes: [{ lo: 4, hi: 67, argv }] };
	const trace = { script: source, units: [{ ...unit, syntax: affectedArchive }, { ...unit, syntax: unrelatedArchive }], history: [{ kind: "CmdExpanded", argv }] };
	const mask = "*".repeat(base64Fixture.length);
	const cleanSource = `{ : '${mask}'; printf '%s\\n' é-control; }`;
	const cleanArgv = [":", `prefix:${mask}:suffix`, "é-control"];
	const cleanUnit = { ...unit, source: cleanSource, nodes: [{ ...unit.nodes[0], argv: cleanArgv }] };
	expect(Buffer.byteLength(cleanSource)).toBe(unit.bytes);
	expect(redactBashTraceResult({ toolName: "bash", details: { trace } })).toEqual({ details: { trace: {
		script: cleanSource, units: [cleanUnit, { ...cleanUnit, syntax: unrelatedArchive }], history: [{ kind: "CmdExpanded", argv: cleanArgv }],
	} } });
});

test("a bound hex secret still masks its own span in source, argv and native syntax", () => {
	const hexSecret = "0fa8d7cc1b6063c384578ee65f091da87c3ca466";
	const mask = "*".repeat(hexSecret.length);
	const source = `ZZFAKE_TOKEN='${hexSecret}'; test -n "$ZZFAKE_TOKEN"`;
	const argv = ["test", "-n", `prefix:${hexSecret}:suffix`];
	const syntax = Buffer.from(`opaque\0${hexSecret}\0payload`).toString("base64");
	const trace = { script: source, units: [{ syntax, nodes: [{ argv }] }], history: [
		{ kind: "Assign", name, value: hexSecret }, { kind: "CmdExpanded", argv },
	] };
	const result = redactBashTraceResult({ toolName: "bash", details: { trace } });
	expect(result).toHaveProperty("details.trace.script", `ZZFAKE_TOKEN='${mask}'; test -n "$ZZFAKE_TOKEN"`);
	expect(result).toHaveProperty("details.trace.history.0", { kind: "Assign", name, value: `[redacted len=${hexSecret.length}]` });
	expect(result).toHaveProperty("details.trace.history.1.argv", ["test", "-n", `prefix:${mask}:suffix`]);
	expect(result).toHaveProperty("details.trace.units", [{ nodes: [{ argv: ["test", "-n", `prefix:${mask}:suffix`] }] }]);
	expect(JSON.stringify(result)).not.toContain(hexSecret);
});
