import { afterAll, expect, test } from "bun:test";
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { deliverFirstSeats, type FirstSeatDelivery, type PartialReceipt } from "../../src/project-add-liveness.ts";
import type { TernObserverIo } from "../../src/plane-tern.ts";
import * as projectAdd from "../../src/project-add.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";
import { ROOT, assistantEntry, decoder, fixture } from "./project-add.helpers.ts";

afterAll(cleanupAllOwnedTmp);

const GOAL = "/goal set Grow the skill library";
const ORIENTATION = "Take goals from the director\n[kit-send-deadbeefcafe]";

/** A session journal the kit's parser accepts; `text` is the seat's own USER entry, if any. */
function journal(cwd: string, text: string | null, role: "user" | "assistant" = "user"): string {
	const header = JSON.stringify({ type: "session", version: 3, id: "s1", cwd }) + "\n";
	// The entry hangs off the assistant leaf so it is on the active path.
	const user = text === null ? "" : JSON.stringify({
		type: "message", id: "u1", parentId: "m1",
		message: { role, content: [{ type: "text", text }] },
	}) + "\n";
	return header + assistantEntry("m1", null).trimEnd() + "\n" + user;
}

interface Harness {
	io: TernObserverIo;
	writes: string[];
	/** Write the director's journal after its native ctl turn (the app recording its own prompt). */
	set onSubmit(fn: (block: string, payload: string) => void);
}

function harness(legacyTransport = false): Harness {
	const writes: string[] = [];
	let staged: { block: string; payload: string } | undefined;
	let onSubmit: (block: string, payload: string) => void = () => {};
	const io: TernObserverIo = {
		run(argv) {
			// The original parent predates the native ctl turn. Record its actual
			// paste + Enter delivery rather than causing an artificial send failure.
			if (legacyTransport && argv[1] === "send" && argv.length === 5) {
				const block = argv[2]!;
				if (argv[3] === "paste") {
					staged = { block, payload: argv[4]! };
					return { code: 0, out: "" };
				}
				if (argv[3] === "keys" && argv[4] === "Enter" && staged?.block === block) {
					writes.push(staged.payload);
					onSubmit(block, staged.payload);
					staged = undefined;
					return { code: 0, out: "" };
				}
			}
			// NATIVESEND1a: a virgin seat's first goal goes through tern ctl carly lua;
			// the lua carries block and payload as string.char chunks.
			if (argv[1] === "ctl" && argv[2] === "carly") {
				if (argv[3] === "ok") return { code: 0, out: '{"ok":true}' };
				if (argv[3] !== "lua" || argv[4] === undefined) throw new Error(`unexpected terminal command ${argv.join(" ")}`);
				const parts = argv[4].split("string.char(");
				if (parts.length < 3) throw new Error(`unexpected lua turn ${argv[4]}`);
				const chars = (part: string): Buffer => {
					const list = part.slice(0, part.indexOf(")"));
					return Buffer.from(list.split(",").map((value) => Number(value.trim())));
				};
				const block = chars(parts[1]!).toString("utf8");
				const payload = Buffer.concat(parts.slice(2).map(chars)).toString("utf8");
				writes.push(payload);
				onSubmit(block, payload);
				return { code: 0, out: "" };
			}
			throw new Error(`unexpected terminal command ${argv.join(" ")}`);
		},
		readSessionFile(path) { return existsSync(path) ? readFileSync(path, "utf8") : null; },
		async wait() {},
	};
	return {
		io, writes,
		set onSubmit(fn: (block: string, payload: string) => void) { onSubmit = fn; },
	};
}

/** Observe: a pre-existing file if set, else the journal path once the seat has been sent to. */
function observeWith(files: Record<string, string>, preexisting: string | null) {
	return async (seat: { pane: string }) => {
		const file = files[seat.pane] ?? null;
		if (file === null) return { sessionFile: preexisting };
		return { sessionFile: existsSync(file) ? file : null };
	};
}

test("LIVEREADBACK planted: the driver names forced mismatches without a live success", async () => {
	const result = await runFixtureAsync(["bash", "tests/cli/project-add-workforce-live.test.sh"], {
		cwd: ROOT, env: { ...process.env, PYTHON: undefined, PYTHONDONTWRITEBYTECODE: "1", OMP_KIT_WORKFORCE_FIXTURE: "planted-mismatch" },
	});
	const output = decoder.decode(result.stdout) + decoder.decode(result.stderr);
	expect(result.rc, output).toBe(1);
	expect(output).toContain("REFUSED PLAN_STARTUP_MISMATCH: director TurquoisePuma pane tern:11 model expected ");
	expect(output).toContain("REFUSED planted-mismatch:");
	expect(output).not.toContain("LIVEREADBACK PASS");
}, fixtureDeadlineS(10) * 1000);

/** The landed proof predates a Tern module move. Load the historical source and
 * its own imports, not a historical entry point with current sibling modules. */
async function loadProjectAdd(): Promise<typeof projectAdd> {
	const planted = process.env.LIVEREADBACK_PROJECT_ADD;
	if (!planted) return projectAdd;
	const prior = process.env.PLANT_PARENT;
	if (!prior) throw new Error("LIVEREADBACK parent requires the original landing's first parent");
	const snapshot = ownedTmp("livereadback-parent");
	const archive = join(snapshot.path, "parent.tar");
	try {
		for (const argv of [
			["git", "archive", "--format=tar", `--output=${archive}`, prior, "--", "src", "extensions"],
			["tar", "-xf", archive, "-C", snapshot.path],
		]) {
			const result = await runFixtureAsync(argv, { cwd: ROOT });
			if (result.rc !== 0) throw new Error(`LIVEREADBACK parent export: ${decoder.decode(result.stderr)}`);
		}
		const entry = join(snapshot.path, "src", "project-add.ts");
		if (!readFileSync(entry).equals(readFileSync(planted))) throw new Error("LIVEREADBACK export is not the module selected by plant-parent");
		// applyProjectAdd (and its runtime imports) stay in this source tree until test teardown.
		const loaded: typeof projectAdd = await import(entry);
		return loaded;
	} catch (error) {
		snapshot.cleanup();
		throw error;
	}
}

test("LIVEREADBACK planted: an observed partial start reaches the named late-model mismatch", async () => {
	const { applyProjectAdd } = await loadProjectAdd();
	const f = await fixture();
	const h = harness(Boolean(process.env.LIVEREADBACK_PROJECT_ADD));
	const objective = GOAL.slice("/goal set ".length);
	const director = f.sessionFile(f.directorBlock);
	const pane = `tern:${f.directorBlock}`;
	h.onSubmit = (block, payload) => {
		if (block === f.directorBlock) writeFileSync(director, journal(f.repo, payload));
	};
	const helper = (args: string[]) => runFixtureAsync(["python3", "-B", "tests/cli/project-add-workforce-live.helper.py", ...args], { cwd: ROOT });
	try {
		const added = await applyProjectAdd({
			repo: f.repo, session: "skillgrowth", workers: 1, profile: "codex",
			goal: objective, env: f.env, deadlineMs: 1, pollMs: 1,
			deps: {
				exec: { async run(argv, options) {
					const result = await runFixtureAsync(argv, { cwd: options?.cwd ?? f.repo, env: f.env });
					return { code: result.rc ?? 1, out: decoder.decode(result.stdout), err: decoder.decode(result.stderr) };
				} },
				io: h.io, observe: observeWith({ [pane]: director }, null), async wait() {},
			},
		});
		expect(h.writes).toEqual([GOAL]);
		const expectedModel = "cheaper-inference/gpt-6-luna";
		const wrongModel = "cheaper-inference/deepseek-v4.1-flash";
		const mismatch = `REFUSED PLAN_STARTUP_MISMATCH: director TurquoisePuma pane ${pane} model expected ${expectedModel} observed ${wrongModel}`;
		let output: string;
		if (added.ok || !added.partial) {
			output = added.ok ? "project add claimed APPLIED before adoption" : `${added.code}: ${added.detail}`;
		} else {
			const receipt = JSON.parse(readFileSync(join(f.stateRoot, `project-add-${added.receiptId}.json`), "utf8"));
			expect(receipt).toMatchObject({ state: "PARTIAL", coordinatorPane: f.directorBlock, delivery: { confirmed: "goal", unproven: "goal" } });
			// The expected contract is the approved profile, not the model in the late row.
			appendFileSync(director, [
				{ type: "mode_change", mode: "goal", id: "g1", data: { goal: { id: "first-goal", status: "active", objective } } },
				{ type: "message", id: "m2", message: { role: "assistant", provider: "cheaper-inference", model: "deepseek-v4.1-flash" } },
			].map(row => JSON.stringify(row) + "\n").join(""));
			const next = await helper(["journal-next", director, "goal", objective]);
			expect(next.rc, decoder.decode(next.stderr)).toBe(0);
			const { combined, status } = JSON.parse(decoder.decode(next.stdout));
			expect(status).toBe("KNOWN");
			const seat = { role: "director", name: receipt.agents[0], pane, program: "omp", goal: objective };
			const expected = join(f.dir, "expected.json");
			const observed = join(f.dir, "observed.json");
			writeFileSync(expected, JSON.stringify({ seats: [{ ...seat, model: expectedModel }] }));
			writeFileSync(observed, JSON.stringify({ seats: [{ ...seat, model: combined }] }));
			const result = await helper(["validate", expected, observed]);
			output = decoder.decode(result.stdout) + decoder.decode(result.stderr);
			expect(result.rc, output).toBe(1);
		}
		expect(output).not.toContain("LIVEREADBACK PASS");
		expect(output.trim()).toBe(mismatch);
		console.log(output.trim());
	} finally {
		f.killDecoys();
		f.mail.server.stop(true);
	}
}, fixtureDeadlineS(20) * 1000);

const seats = (panes: string[]): FirstSeatDelivery[] => panes.map((pane, index) => ({
	label: index === 0 ? "goal" : `orientation ${String(index - 1)}`,
	code: index === 0 ? "PROJECT_GOAL_UNPROVEN" : "PROJECT_ORIENTATION_UNPROVEN",
	agent: index === 0 ? "Director" : "Worker",
	pane,
	text: index === 0 ? GOAL : ORIENTATION,
}));

test("PARTIAL only when the seat journals its own first prompt without adoption proof", async () => {
	const tmp = ownedTmp("project-add-liveness");
	const repo = tmp.path;
	const director = join(repo, "director.jsonl");
	const files: Record<string, string> = { "tern:11": director };
	const h = harness();
	h.onSubmit = (block) => {
		if (block === "11") writeFileSync(director, journal(repo, GOAL));
	};
	const receipt: PartialReceipt = {};
	const result = await deliverFirstSeats({
		seats: seats(["tern:11"]), session: "pslive-test", repo, io: h.io,
		observe: observeWith(files, null), pollMs: 1, deadlineMs: 1, wait: async () => {},
		gate: () => null, receipt, receiptPath: join(repo, "receipt.json"),
	});
	if (result.kind !== "partial") throw new Error(JSON.stringify(result));
	expect(result.kind).toBe("partial");
	expect(result.code).toBe("PROJECT_GOAL_UNPROVEN");
	expect(receipt.state).toBe("PARTIAL");
	expect(h.writes).toEqual([GOAL]);
});

test("a PARTIAL write refreshes receipt postimages so undo can match them", async () => {
	const tmp = ownedTmp("project-add-liveness-postimage");
	const repo = tmp.path;
	const director = join(repo, "director.jsonl");
	const store = join(repo, "store.json");
	writeFileSync(store, "patched after the first snapshot\n");
	const h = harness();
	h.onSubmit = (block) => {
		if (block === "11") writeFileSync(director, journal(repo, GOAL));
	};
	const receipt: PartialReceipt = { files: [{ path: store, before: null, after: Buffer.from("stale\n").toString("base64") }] };
	const result = await deliverFirstSeats({
		seats: seats(["tern:11"]), session: "pslive-test", repo, io: h.io,
		observe: observeWith({ "tern:11": director }, null), pollMs: 1, deadlineMs: 1, wait: async () => {},
		gate: () => null, receipt, receiptPath: join(repo, "receipt.json"),
	});
	expect(result.kind).toBe("partial");
	expect(receipt.files?.[0]?.after).toBe(Buffer.from("patched after the first snapshot\n").toString("base64"));
});

test("no PARTIAL when the journal does not hold the exact first prompt (planted control)", async () => {
	const tmp = ownedTmp("project-add-liveness-control");
	const repo = tmp.path;
	const director = join(repo, "director.jsonl");
	const files: Record<string, string> = { "tern:11": director };
	const h = harness();
	h.onSubmit = (block) => {
		if (block === "11") writeFileSync(director, journal(repo, "some other goal"));
	};
	const receipt: PartialReceipt = {};
	const result = await deliverFirstSeats({
		seats: seats(["tern:11"]), session: "pslive-test", repo, io: h.io,
		observe: observeWith(files, null), pollMs: 1, deadlineMs: 1, wait: async () => {},
		gate: () => null, receipt, receiptPath: join(repo, "receipt.json"),
	});
	expect(result.kind).toBe("unproven");
	expect(receipt.state).toBeUndefined();
});

test("a zero-send refusal is never a PARTIAL candidate and is never masked", async () => {
	const tmp = ownedTmp("project-add-liveness-refused");
	const repo = tmp.path;
	// The seat already has a readable session file: the first delivery refuses
	// with FIRST_SEAT_TAKEN before any paste, so nothing was delivered here.
	const settled = join(repo, "settled.jsonl");
	writeFileSync(settled, journal(repo, GOAL));
	const h = harness();
	const receipt: PartialReceipt = {};
	const result = await deliverFirstSeats({
		seats: seats(["tern:11"]), session: "pslive-test", repo, io: h.io,
		observe: observeWith({}, settled), pollMs: 1, deadlineMs: 1, wait: async () => {},
		gate: () => null, receipt, receiptPath: join(repo, "receipt.json"),
	});
	expect(result.kind).toBe("unproven");
	if (result.kind !== "unproven") throw new Error(result.kind);
	expect(result.code).toBe("PROJECT_GOAL_UNPROVEN");
	expect(h.writes).toEqual([]);
	expect(receipt.state).toBeUndefined();
});

test("an unproven director stops the run; no worker is delivered to", async () => {
	const tmp = ownedTmp("project-add-liveness-stop");
	const repo = tmp.path;
	const director = join(repo, "director.jsonl");
	const worker = join(repo, "worker.jsonl");
	const files: Record<string, string> = { "tern:11": director, "tern:12": worker };
	const h = harness();
	h.onSubmit = (block) => {
		if (block === "11") writeFileSync(director, journal(repo, null));
		if (block === "12") writeFileSync(worker, journal(repo, ORIENTATION));
	};
	const result = await deliverFirstSeats({
		seats: seats(["tern:11", "tern:12"]), session: "pslive-test", repo, io: h.io,
		observe: observeWith(files, null), pollMs: 1, deadlineMs: 1, wait: async () => {},
		gate: () => null, receipt: {}, receiptPath: join(repo, "receipt.json"),
	});
	expect(result.kind).toBe("unproven");
	expect(h.writes).toEqual([GOAL]);
});

test("an assistant echo of the prompt is not a USER entry and cannot prove liveness", async () => {
	const tmp = ownedTmp("project-add-liveness-echo");
	const repo = tmp.path;
	const director = join(repo, "director.jsonl");
	const files: Record<string, string> = { "tern:11": director };
	const h = harness();
	h.onSubmit = (block) => {
		if (block === "11") writeFileSync(director, journal(repo, GOAL, "assistant"));
	};
	const result = await deliverFirstSeats({
		seats: seats(["tern:11"]), session: "pslive-test", repo, io: h.io,
		observe: observeWith(files, null), pollMs: 1, deadlineMs: 1, wait: async () => {},
		gate: () => null, receipt: {}, receiptPath: join(repo, "receipt.json"),
	});
	expect(result.kind).toBe("unproven");
});

test("a USER prompt with quotes and newlines matches after JSON decoding", async () => {
	const tmp = ownedTmp("project-add-liveness-escaped");
	const repo = tmp.path;
	const director = join(repo, "director.jsonl");
	const files: Record<string, string> = { "tern:11": director };
	const text = 'Do "this" and\nthat';
	const h = harness();
	h.onSubmit = (block) => {
		if (block === "11") writeFileSync(director, journal(repo, text));
	};
	const customSeat: FirstSeatDelivery[] = [{
		label: "goal", code: "PROJECT_GOAL_UNPROVEN", agent: "Director", pane: "tern:11", text,
	}];
	const result = await deliverFirstSeats({
		seats: customSeat, session: "pslive-test", repo, io: h.io,
		observe: observeWith(files, null), pollMs: 1, deadlineMs: 1, wait: async () => {},
		gate: () => null, receipt: {}, receiptPath: join(repo, "receipt.json"),
	});
	expect(result.kind).toBe("partial");
});
