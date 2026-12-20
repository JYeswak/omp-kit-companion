import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import composer, { composerRecordPath, type ComposerStateContext } from "../../extensions/kit-composer-state.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { runFixture } from "./fixture-process.ts";

async function withSeat({ mode = "tui", hasUI = true, registered = true, setting }: {
	mode?: string; hasUI?: boolean; registered?: boolean; setting?: string;
}, check: (seat: {
	fire: (event: string) => Promise<void>; path: string; sessionFile: string; draft: (text: string) => void;
}) => Promise<void>) {
	const scratch = ownedTmp("composer-state-nonrepo");
	try {
		const home = realpathSync(scratch.path);
		const cwd = join(home, "unregistered");
		mkdirSync(cwd);
		// Fence off any fleet opt-in in the export's parent repo.
		const git = runFixture(["git", "init", "--quiet"], { cwd, env: { ...process.env, GIT_CEILING_DIRECTORIES: home } });
		if (git.rc !== 0) throw new Error(new TextDecoder().decode(git.stderr));
		const sessionFile = join(home, "session.jsonl");
		writeFileSync(sessionFile, "");
		let text = "";
		let at = 1_000;
		const handlers = new Map<string, (event: never, ctx: ComposerStateContext) => unknown>();
		const ctx = { cwd, mode, hasUI, ui: { getEditorText: () => text }, sessionManager: { getSessionFile: () => sessionFile } };
		if (registered) {
			const registry = join(home, ".local", "state", "omp-kit", "cc");
			mkdirSync(registry, { recursive: true });
			writeFileSync(join(registry, "seats.v1.json"), JSON.stringify({ schema_version: "omp-kit.cc.seats.v1", sessions: [] }));
		}
		const deps = { home, now: () => at, env: { OMP_KIT_COMPOSER_STATE: setting } };
		await composer({ on: (event, handler) => void handlers.set(event, handler) }, deps);
		await check({
			fire: async event => { await handlers.get(event)?.(undefined as never, ctx); },
			path: composerRecordPath(home, sessionFile),
			sessionFile,
			draft: value => { text = value; at++; },
		});
	} finally {
		scratch.cleanup();
	}
}

test("an interactive seat outside a fleet repo publishes its empty and draft composer state", async () => {
	await withSeat({}, async ({ fire, path, sessionFile, draft }) => {
		const read = () => existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null;
		await fire("session_start");
		const common = { schema: 1, session_file: sessionFile, pid: process.pid, idle: null };
		expect(read()).toEqual({ ...common, at: 1_000, empty: true, sha256: createHash("sha256").update("").digest("hex"), chars: 0 });
		const unsent = "unsent 🦊";
		draft(unsent);
		await fire("agent_end");
		expect(read()).toEqual({ ...common, at: 1_001, empty: false, sha256: createHash("sha256").update(unsent).digest("hex"), chars: 8 });
	});
});

test.each([{ mode: "rpc", hasUI: true }, { mode: "print", hasUI: true }, { mode: "tui", hasUI: false }])(
	"a seat without an interactive composer (%j) writes no record",
	async (modeAndUI) => {
		await withSeat(modeAndUI, async ({ fire, path }) => {
			await fire("session_start");
			expect(existsSync(path)).toBe(false);
			await fire("agent_end");
			expect(existsSync(path)).toBe(false);
		});
	},
);

test.each([{ registered: false }, { registered: true, setting: "off" }])(
	"composer stays off without registration or when explicitly disabled (%j)",
	async (options) => {
		await withSeat(options, async ({ fire, path, draft }) => {
			await fire("session_start");
			expect(existsSync(path)).toBe(false);
			draft("untouched draft");
			await fire("agent_end");
			expect(existsSync(path)).toBe(false);
		});
	},
);

test("an explicit on enables composer state without fleet registration", async () => {
	await withSeat({ registered: false, setting: "on" }, async ({ fire, path }) => {
		await fire("session_start");
		expect(JSON.parse(readFileSync(path, "utf8")).empty).toBe(true);
	});
});
