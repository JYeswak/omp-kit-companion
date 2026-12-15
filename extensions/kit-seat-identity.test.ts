import { afterEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../src/kitlib/tmp.ts";
import kitSeatIdentity, { paneSeatName } from "./kit-seat-identity";

const dirs: Array<{ path: string; cleanup(): void }> = [];
afterEach(() => { for (const d of dirs.splice(0)) d.cleanup(); });

/** A home whose identity tree holds `files` ({"<project hash>/tern-<pane>": body}). */
function home(files: Record<string, string>): string {
	const dir = ownedTmp("seat-identity-test");
	dirs.push(dir);
	for (const [rel, body] of Object.entries(files)) {
		const path = join(dir.path, ".config", "agent-mail", "identity", rel);
		mkdirSync(join(path, ".."), { recursive: true });
		writeFileSync(path, body);
	}
	return dir.path;
}

async function load(env: Record<string, string | undefined>, h: string): Promise<Record<string, string | undefined>> {
	await kitSeatIdentity({}, { env, home: h });
	return env;
}

test("SEATNAME1: a restored seat without AGENT_NAME takes the one name its own pane's identity files give", async () => {
	const h = home({ "aaa/tern-929": '{"name":"OrangeRiver"}', "bbb/tern-929": '{"name":"orangeriver"}', "ccc/tern-930": '{"name":"Other"}' });
	expect((await load({ TERN_PANE: "929" }, h)).AGENT_NAME).toBe("OrangeRiver");
	// Swap the aliases without replacing the directories or changing the pane.
	const identity = join(h, ".config", "agent-mail", "identity");
	writeFileSync(join(identity, "aaa/tern-929"), '{"name":"orangeriver"}');
	writeFileSync(join(identity, "bbb/tern-929"), '{"name":"OrangeRiver"}');
	const restored = await load({ TERN_PANE: "929" }, h);
	expect([restored.AGENT_NAME, restored.BD_ACTOR, restored.BEADS_ACTOR]).toEqual(["OrangeRiver", "OrangeRiver", "OrangeRiver"]);
	// legacy bare-name body
	expect((await load({ TERN_PANE: "7" }, home({ "aaa/tern-7": "JadeDuck\n" }))).AGENT_NAME).toBe("JadeDuck");
});

test("SEATNAME1 planted: an existing AGENT_NAME is never replaced", async () => {
	const h = home({ "aaa/tern-929": '{"name":"OrangeRiver"}' });
	expect((await load({ TERN_PANE: "929", AGENT_NAME: "PeachLeopard" }, h)).AGENT_NAME).toBe("PeachLeopard");
	expect(paneSeatName({ TERN_PANE: "929", AGENT_NAME: "PeachLeopard" }, h)).toEqual({ kind: "kept", name: "PeachLeopard" });
});

test("SEATNAME1 planted: ambiguity, malformed names, a missing or foreign pane leave AGENT_NAME unset", async () => {
	const cases: Array<[Record<string, string | undefined>, Record<string, string>, string]> = [
		[{ TERN_PANE: "929" }, { "aaa/tern-929": '{"name":"OrangeRiver"}', "bbb/tern-929": '{"name":"JadeHorizon"}' }, "bound to"],
		[{ TERN_PANE: "929" }, { "aaa/tern-929": '{"name":"../evil"}' }, "malformed"],
		[{ TERN_PANE: "929" }, { "aaa/tern-929": '{"name":"Orange River"}' }, "malformed"],
		// ompkit-txdu8: a separator may sit BETWEEN letters, never at either edge, and `/` never at all.
		[{ TERN_PANE: "929" }, { "aaa/tern-929": '{"name":"-RoseSquirrel"}' }, "malformed"],
		[{ TERN_PANE: "929" }, { "aaa/tern-929": '{"name":"RoseSquirrel-"}' }, "malformed"],
		[{ TERN_PANE: "929" }, { "aaa/tern-929": '{"name":"a/b"}' }, "malformed"],
		[{ TERN_PANE: "929" }, { "aaa/tern-930": '{"name":"Other"}' }, "no identity file"],
		[{ TERN_PANE: "../929" }, { "aaa/tern-929": '{"name":"OrangeRiver"}' }, "no Tern pane"],
		[{}, { "aaa/tern-929": '{"name":"OrangeRiver"}' }, "no Tern pane"],
	];
	for (const [env, files, why] of cases) {
		const h = home(files);
		const seat = paneSeatName(env, h);
		expect(seat.kind, JSON.stringify(files)).toBe("none");
		expect(seat.kind === "none" ? seat.why : "", JSON.stringify(files)).toContain(why);
		expect((await load({ ...env }, h)).AGENT_NAME, JSON.stringify(files)).toBeUndefined();
	}
	expect(paneSeatName({ TERN_PANE: "929" }, join(home({}), "missing")).kind).toBe("none");
});

// ompkit-txdu8: every registered pod worker is named with a `-wN` suffix, and the letters-and-digits-only rule refused
// that name at the push gate before it read the commit. A hyphen-free name still works, so this widens and does not replace.
test("ompkit-txdu8: a registered pod worker name with an interior hyphen is a valid seat name", async () => {
	const h = home({ "aaa/tern-929": '{"name":"RoseSquirrel-w1"}' });
	const recovered = await load({ TERN_PANE: "929" }, h);
	expect([recovered.AGENT_NAME, recovered.BD_ACTOR, recovered.BEADS_ACTOR]).toEqual(["RoseSquirrel-w1", "RoseSquirrel-w1", "RoseSquirrel-w1"]);
	expect((await load({ TERN_PANE: "929", AGENT_NAME: "JadeHorizon-w1" }, h)).AGENT_NAME).toBe("JadeHorizon-w1");
	expect(paneSeatName({ TERN_PANE: "929", AGENT_NAME: "RoseSquirrel-w1" }, h)).toEqual({ kind: "kept", name: "RoseSquirrel-w1" });
	expect((await load({ TERN_PANE: "929" }, home({ "aaa/tern-929": '{"name":"turquoise_puma-w1"}' }))).AGENT_NAME).toBe("turquoise_puma-w1");
});
// BRAUTHOR1 (ompkit-poiha): br names the author of a comment from --author, --actor, BD_ACTOR, BEADS_ACTOR and then the OS user, and
// never from AGENT_NAME, so a seat's unflagged `br comments add` read as the OS user. The seat names itself for br at plugin load.
test("BRAUTHOR1: a seat with a name exports it as BD_ACTOR and BEADS_ACTOR, whether AGENT_NAME was set or recovered from its pane", async () => {
	const h = home({ "aaa/tern-929": '{"name":"OrangeRiver"}' });
	const kept = await load({ AGENT_NAME: "FuchsiaGoose" }, h);
	expect([kept.BD_ACTOR, kept.BEADS_ACTOR]).toEqual(["FuchsiaGoose", "FuchsiaGoose"]);
	const recovered = await load({ TERN_PANE: "929" }, h);
	expect([recovered.AGENT_NAME, recovered.BD_ACTOR, recovered.BEADS_ACTOR]).toEqual(["OrangeRiver", "OrangeRiver", "OrangeRiver"]);
});

test("BRAUTHOR1 planted: a BD_ACTOR or BEADS_ACTOR the seat set is kept, a blank one is replaced, and no valid name sets nothing", async () => {
	const h = home({});
	const set = await load({ AGENT_NAME: "FuchsiaGoose", BD_ACTOR: "SomeoneElse", BEADS_ACTOR: "   " }, h);
	expect([set.BD_ACTOR, set.BEADS_ACTOR]).toEqual(["SomeoneElse", "FuchsiaGoose"]);
	for (const env of [{}, { AGENT_NAME: "" }, { AGENT_NAME: "Orange River" }, { AGENT_NAME: "../evil" }] as Array<Record<string, string | undefined>>) {
		const loaded = await load({ ...env }, h);
		expect([loaded.BD_ACTOR, loaded.BEADS_ACTOR], JSON.stringify(env)).toEqual([undefined, undefined]);
	}
	const human: Record<string, string | undefined> = { BD_ACTOR: "josh" };
	await kitSeatIdentity({}, { env: human, home: h });
	expect(human.BD_ACTOR).toBe("josh");
});
