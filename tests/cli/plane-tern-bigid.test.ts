import { afterAll, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { discoverTernSeatFromInspection, identifyTernSeat, parseTernInspection, parseTernProcess,
	resolveTernWindow } from "../../src/plane-tern.ts";
import type { TernObserverIo } from "../../src/plane-tern.ts";
import { deliverToTernSeat } from "../../src/tern-native.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";

const first = "9297212626436099";
const second = "9297212626436100"; // Number(first) === Number(second): a lossy parser merges these seats.
const tmp = ownedTmp("plane-tern-bigid");
afterAll(() => tmp.cleanup());
const repo = join(tmp.path, "repo");
mkdirSync(repo);
const files = [join(tmp.path, "first.jsonl"), join(tmp.path, "second.jsonl")];
const seat = (id: string) => ({ session: "Default", pane: `tern:${id}`, windowKey: "", cwd: repo, identityProject: repo });

// Keep the wire tokens literal: constructing these ids as JS numbers would corrupt the fixture itself.
function inspection(): string {
	return `{"sessions":[{"id":7,"name":"Default","tabs":[
		{"id":8,"name":"first","blocks":[{"id":${first}}]},
		{"id":9,"name":"second","blocks":[{"id":${second}}]}]}],"panes":[
		{"pane":${first},"cwd":${JSON.stringify(repo)},"working":false,"exited":null,"omp_session_file":${JSON.stringify(files[0])}},
		{"pane":${second},"cwd":${JSON.stringify(repo)},"working":false,"exited":null,"omp_session_file":${JSON.stringify(files[1])}}]}`;
}

function processJson(id: string): string {
	return `{"pane":${id},"foreground":{"pid":1234,"name":"omp","argv":["omp"],"cwd":${JSON.stringify(repo)}}}`;
}

function resetJournals(): void {
	for (const [index, file] of files.entries()) writeFileSync(file, [
		JSON.stringify({ type: "session", version: 3, id: `session-${index}`, cwd: repo }),
		JSON.stringify({ type: "message", id: "m1", parentId: null, message: { role: "user", content: "prior" } }),
		JSON.stringify({ type: "message", id: "m2", parentId: "m1", message: { role: "assistant", content: "done", stopReason: "stop" } }),
		"",
	].join("\n"));
}

function fixtureIo(id: string): { io: TernObserverIo; sent: string[][]; readSelectors: (string | undefined)[] } {
	const sent: string[][] = [];
	const readSelectors: (string | undefined)[] = [];
	const file = files[id === first ? 0 : 1]!;
	return { sent, readSelectors, io: {
		run(argv, env) {
			if (argv[1] === "inspect" || argv[1] === "process") {
				readSelectors.push(env?.TERN_PANE);
				if (env?.TERN_PANE === id || (argv[2] === "--window" && argv[3] === "2"))
					return { code: 0, out: argv[1] === "inspect" ? inspection() : processJson(argv[2] === "--window" ? argv[4]! : argv[2]!) };
				if (argv[1] === "inspect" && argv[2] === "--json")
					return { code: 0, out: '{"sessions":[],"panes":[],"clients":[{"kind":"window","window":"2","identity":{"hops":[{"method":"local"}]}}]}' };
				return { code: 2, out: "" };
			}
			if (argv[0] === "/bin/ps") return { code: 0, out: "Fri Nov 6 10:00:00 2026 omp AGENT_NAME=BigIdSeat" };
			if (argv[0] === "am") return { code: 0, out: JSON.stringify({ agent_name: "BigIdSeat", pane_id: argv[argv.indexOf("--pane") + 1],
				project_key: repo, binding: "verified-live" }) };
			if (argv[1] === "ctl" && env?.TERN_WINDOW_KEY !== "2") return { code: 1, out: "incorrect control window" };
			if (argv.includes("send")) {
				// RIPSEND1: the retired lua/carly submit is the native turn: `tern send <block> paste` + `keys Enter`.
				const verb = argv[argv.indexOf("send") + 2];
				const target = argv[argv.indexOf("send") + 1];
				const payload = argv[argv.indexOf("send") + 3];
				if (target !== id) return { code: 1, out: "wrong block" };
				if (verb === "paste") {
					sent.push([target!, verb!]);
					appendFileSync(file,
						JSON.stringify({ type: "message", id: "m3", parentId: "m2", message: { role: "user", content: payload } }) + "\n");
					return { code: 0, out: "" };
				}
				if (verb === "keys" && payload === "Enter") { sent.push([target!, verb!]); return { code: 0, out: "" }; }
				return { code: 1, out: "unexpected send" };
			}
			return { code: 1, out: "unexpected command" };
		},
		readSessionFile: path => readFileSync(path, "utf8"),
		readSeatRecord: () => JSON.stringify({ schema: 1, pane_id: id, repo, session_id: `session-${id === first ? 0 : 1}`,
			session_file: file, pid: 1234, mode: "tui", tui: true, session_modes: null, goal: null,
			idle: true, has_pending_messages: false, editor_text: null, editor_sha256: null, async_jobs: null,
			updated_at: Date.now() }),
		wait: async () => {},
	} };
}

test("TERNBIGID1: the odd 64-bit pane resolves its exact block and session file", () => {
	expect(parseTernInspection(inspection(), seat(first))).toMatchObject({ status: "FOUND", paneId: first, sessionFile: files[0] });
	expect(discoverTernSeatFromInspection(inspection(), `tern:${first}`)).toMatchObject({ status: "FOUND", seat: { pane: `tern:${first}`, session: "Default", cwd: repo } });
});

test("TERNBIGID1 planted negative: neighbouring ids beyond 2**53 never alias", () => {
	for (const [index, id] of [first, second].entries()) {
		expect(parseTernInspection(inspection(), { ...seat(id), session: index === 0 ? "first" : "second" }))
			.toMatchObject({ status: "FOUND", paneId: id, sessionFile: files[index] });
		expect(parseTernProcess(processJson(id === first ? second : first), repo, id))
			.toEqual({ status: "UNKNOWN", reason: "PROCESS_PANE_MISMATCH" });
	}
});

test("TERNBIGID1: command decoding and runtime identity retain exact pane strings", async () => {
	resetJournals();
	for (const id of [first, second]) {
		const { io, readSelectors } = fixtureIo(id);
		const env = { TERN_PANE: id };
		expect(resolveTernWindow(seat(id), io, env)).toMatchObject({ ok: true, kind: "default" });
		expect(await identifyTernSeat(seat(id), io, { env })).toMatchObject({ status: "IDENTIFIED", agent: "BigIdSeat", runtimeBinding: { paneId: id } });
		expect(new Set(readSelectors)).toEqual(new Set([id]));
	}
});

test("TERNBIGID1: send routes and submits to each exact pane, proving only its own journal entry", async () => {
	for (const [index, id] of [first, second].entries()) {
		resetJournals();
		const { io, sent } = fixtureIo(id);
		const result = await deliverToTernSeat({ seat: seat(id), text: "big-id regression", dropDir: join(tmp.path, `drop-${index}`), io,
			env: {}, wait: async () => {}, pollMs: 1, deadlineMs: 50 });
		expect(result).toMatchObject({ status: "OK", code: "PROVEN", sessionFile: files[index], sends: 1 });
		expect(sent).toEqual([[id, "paste"], [id, "keys"]]);
		expect(readFileSync(files[1 - index]!, "utf8")).not.toContain("big-id regression");
	}
});

test("TERNBIGID1: ids inside quoted titles are inert; invalid numeric tokens stay invalid", async () => {
	const title = 'contains "id":9297212626436099 and \\"pane\\":9297212626436100';
	const raw = inspection().replace('"name":"Default"', `"name":${JSON.stringify(title)}`);
	expect(parseTernInspection(raw, { ...seat(first), session: title })).toMatchObject({ status: "FOUND", sessionName: title });
	for (const token of ["9297212626436099.5", "9297212626436099e1", "-9297212626436099", "01"]) {
		expect(parseTernInspection(inspection().replace(`"id":${first}`, `"id":${token}`), seat(first)).status).not.toBe("FOUND");
	}
	for (const id of ["0", "01", "+1", "1e3", "1.5", "1\n"]) {
		const { io, sent } = fixtureIo(first);
		const result = await deliverToTernSeat({ seat: { ...seat(first), pane: `tern:${id}` }, text: "big-id regression",
			dropDir: join(tmp.path, "drop-refused"), io, env: {}, wait: async () => {}, pollMs: 1, deadlineMs: 50 });
		expect(result).toMatchObject({ status: "REFUSED", code: "PLANE_SEAT_UNBOUND", sends: 0 });
		expect(sent).toEqual([]);
	}
});
