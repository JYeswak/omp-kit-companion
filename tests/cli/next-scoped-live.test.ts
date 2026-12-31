// NEXTACTION1 (ompkit-b03it): real native-br fixture for the empty-scope
// fallback. Builds an isolated tracker on owned local-disk scratch (never
// the live tracker), then runs the real adapters through `next()`. The
// bounded producer query must return a claimable bead with a native
// claim witness, and out-of-scope rows must stay refused.
import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run, runSync } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { next, realNextAdapters } from "../../src/next.ts";

const ACC = "- [ ] [a] [build] control `bun test ./control.test.ts` -> rc 0";
const decoder = new TextDecoder();
const text = (v: unknown): string => v instanceof Uint8Array ? decoder.decode(v) : typeof v === "string" ? v : "";
const sh = (argv: string[], cwd: string) => {
	const r = runSync(argv, { cwd, deadline_s: fixtureDeadlineS(120), max_output_bytes: 8 * 1024 * 1024 });
	return { rc: r.rc, out: `${text(r.stdout)}${text(r.stderr)}` };
};
function shellWords(command: string): string[] {
	const words: string[] = [];
	let current = "", quoted = false;
	for (let i = 0; i < command.length; i++) {
		const ch = command[i]!;
		if (quoted) {
			if (ch === "'") quoted = false;
			else current += ch;
		} else if (ch === "'") quoted = true;
		else if (ch === "\\" && i + 1 < command.length) current += command[++i]!;
		else if (/\s/.test(ch)) {
			if (current) { words.push(current); current = ""; }
		} else current += ch;
	}
	if (quoted) throw Error("unterminated shell quote");
	if (current) words.push(current);
	return words;
}
const shCmd = (command: string, cwd: string) => sh(shellWords(command), cwd);

function makeFixture() {
	const tmp = ownedTmp("next-scoped-live");
	const dir = tmp.path;
	mkdirSync(join(dir, ".beads"), { recursive: true });
	mkdirSync(join(dir, "plan"), { recursive: true });
	mkdirSync(join(dir, ".omp"), { recursive: true });
	const db = join(dir, ".beads", "beads.db");
	const git = (args: string[]) => { const o = sh(["git", "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", ...args], dir); expect(o.rc, o.out).toBe(0); };
	git(["init", "-q", "-b", "main"]);
	writeFileSync(join(dir, "plan", "PLAN.md"), "# Work plan\n");
	git(["add", "."]); git(["commit", "-qm", "fixture [test]"]);
	git(["update-ref", "refs/remotes/origin/main", "HEAD"]);
	writeFileSync(join(dir, ".omp", "plan.toml"),
		'[plan]\nname = "demo"\npath = "plan/PLAN.md"\nreviews = "plan/reviews"\nmissions = ["demo"]\nscope_labels = []\n' +
		'[land]\nci_mode = "none"\nland_route = "exact-parent-no-ci"\ndecision_path = "plan/decision.md"\n');
	writeFileSync(join(dir, "plan", "decision.md"), "decision_id: J-2020-01-01-01\n");
	const mk = (title: string, extra: string[]): string => {
		const o = sh(["br", "--db", db, "create", title, "--json", ...extra], dir);
		expect(o.rc, o.out).toBe(0);
		return JSON.parse(o.out)["id"] as string;
	};
	// Scope "demo" matches zero beads: all rows carry mission:other.
	const good = mk("alpha good", ["--labels", "mission:other", "--priority", "0", "--acceptance", ACC]);
	const held = mk("epsilon owner held", ["--labels", "mission:other,owner-decision", "--priority", "0", "--acceptance", ACC]);
	const baseIds = [
		mk("beta assigned", ["--labels", "mission:other", "--priority", "1", "--assignee", "OtherSeat", "--acceptance", ACC]),
		mk("gamma rework", ["--labels", "mission:other,rework", "--priority", "1", "--acceptance", ACC]),
		mk("delta empty", ["--labels", "mission:other", "--priority", "2"]),
	];
	return { tmp, dir, db, good, held, mk, baseIds };
}

test("live native fixture: empty scope yields worker_action_valid claim with witness", async () => {
	const { tmp, dir, db, good, held } = makeFixture();
	try {
		const result = await next({ role: "worker", repo: dir, agent: "DemoSeat", kitVersion: "fixture" },
			realNextAdapters(), { run: (argv, opts) => run(argv, { ...opts, cwd: dir }), now: () => 1_000_000, scratchRoot: join(tmp.path, "scratch") });
		expect(result.code).toBe(0);
		if (result.code !== 0) throw Error("fixture next failed");
		expect(result.data.worker_action_valid).toBe(true);
		expect(result.data.next_action?.bead).toBe(good);
		expect(result.data.next_action?.station).toBe("claim");
		expect(result.data.next_action?.commands[0]).toContain(`'update' '${good}'`);
		expect(result.data.next_action?.commands[0]).toContain("'--claim'");
		expect(result.data.next_action?.commands[0]).toContain("'--actor' 'DemoSeat'");
		expect(result.data.next_action?.commands[0]).toContain("'--if-unchanged'");
		expect(result.warnings).toContain("mission scope 'demo' matches 0 beads; showing all ready work");
		expect(result.warnings.join("\n")).toMatch(/skip .*: label owner-decision needs an owner\/human decision/);
		// Execute the exact emitted witness: the native claim must land and read back.
		const witness = result.data.next_action?.commands[0];
		expect(witness).toBeString();
		const claim = shCmd(witness!, dir);
		expect(claim.rc, claim.out).toBe(0);
		const shown = sh(["br", "--db", db, "show", good, "--json"], dir);
		const row = JSON.parse(shown.out)[0];
		expect(row.status).toBe("in_progress");
		expect(row.assignee).toBe("DemoSeat");
		// The SG owner hold is preserved, not claimed by the worker witness.
		const heldShown = sh(["br", "--db", db, "show", held, "--json"], dir);
		const heldRow = JSON.parse(heldShown.out)[0];
		expect(heldRow.status).toBe("open");
		expect(heldRow.assignee ?? null).toBeNull();
		expect(result.data.next_action?.commands[0]).not.toContain(held);
	} finally { tmp.cleanup(); }
}, fixtureDeadlineS() * 1000);

// Planted ordering fixture: 50 high-priority assigned rows precede one
// eligible 51st bead in an unfiltered ready list. A producer query
// without --unassigned (or any client-side filter applied after
// --limit 50) would hide the eligible bead behind the distractors; the
// producer filters unassigned server-side, so the 51st must surface —
// or the inventory must be explicitly named incomplete, never silently
// reported as "no eligible work".
test("live native fixture: eligible 51st surfaces past 50 assigned distractors", async () => {
	const { tmp, dir, db, mk, good } = makeFixture();
	try {
		// Bulk create + one multi-update: 50 assigned P0 distractors, then
		// one eligible P4 bead that a single --limit 50 page hides.
		writeFileSync(join(dir, "bulk.md"),
			Array.from({ length: 50 }, (_, i) => `## assigned distractor ${i}\n\nBody ${i}.`).join("\n\n") + "\n");
		const bulk = sh(["br", "--db", db, "create", "--file", join(dir, "bulk.md"),
			"--labels", "mission:other", "--priority", "0", "--acceptance", ACC, "--json"], dir);
		expect(bulk.rc, bulk.out).toBe(0);
		const ids = JSON.parse(bulk.out).map((r: { id: string }) => r.id);
		expect(ids).toHaveLength(50);
		const assigned = sh(["br", "--db", db, "update", ...ids, "--assignee", "OtherSeat", "--json"], dir);
		expect(assigned.rc, assigned.out).toBe(0);
		// Claim the base fixture's `good` bead so it stops being offered;
		// only `late` stays unassigned and eligible.
		const claimed = sh(["br", "--db", db, "update", good, "--claim", "--actor", "DemoSeat", "--json"], dir);
		expect(claimed.rc, claimed.out).toBe(0);
		const late = mk("late eligible", ["--labels", "mission:other", "--priority", "4", "--acceptance", ACC]);
		const result = await next({ role: "worker", repo: dir, agent: "DemoSeat", kitVersion: "fixture" },
			realNextAdapters(), { run: (argv, opts) => run(argv, { ...opts, cwd: dir }), now: () => 1_000_000, scratchRoot: join(tmp.path, "scratch") });
		expect(result.code).toBe(0);
		if (result.code !== 0) throw Error("fixture next failed");
		const offered = result.data.next_action?.bead;
		const incomplete = result.warnings.some(w => w.includes("inventory incomplete"));
		expect(offered === late || incomplete).toBe(true);
		if (offered === late) {
			expect(result.data.worker_action_valid).toBe(true);
			expect(result.data.next_action?.commands[0]).toContain(`'update' '${late}'`);
		}
	} finally { tmp.cleanup(); }
}, fixtureDeadlineS() * 1000);

test("live native fixture: bounded scoped inventory includes non-ready scope rows", async () => {
	const { tmp, dir } = makeFixture();
	try {
		const result = await next({ role: "worker", repo: dir, agent: "DemoSeat", kitVersion: "fixture" },
			realNextAdapters(), { run: (argv, opts) => run(argv, { ...opts, cwd: dir }), now: () => 1_000_000, scratchRoot: join(tmp.path, "scratch") });
		expect(result.code).toBe(0);
		if (result.code !== 0) throw Error("fixture next failed");
		const issues = result.data.facts.issues;
		expect(issues?.status).toBe("KNOWN");
		// Scoped label filter: mission:other rows are in the inventory even
		// though the plan scope (mission:demo) matched none of them, and
		// the source names the bounded label-filtered query, not --limit 0.
		expect(issues?.source).toContain("--label-any");
		expect(issues?.source).not.toContain('"--limit", "0"');
		expect(result.data.mission_scope?.ids).toEqual([]);
	} finally { tmp.cleanup(); }
}, fixtureDeadlineS() * 1000);

test("live native fixture: atomic claim witness refuses after a peer claims the winner", async () => {
	const { tmp, dir, db, good } = makeFixture();
	try {
		const result = await next({ role: "worker", repo: dir, agent: "DemoSeat", kitVersion: "fixture" },
			realNextAdapters(), { run: (argv, opts) => run(argv, { ...opts, cwd: dir }), now: () => 1_000_000, scratchRoot: join(tmp.path, "scratch") });
		expect(result.code).toBe(0);
		if (result.code !== 0) throw Error("fixture next failed");
		expect(result.data.next_action?.bead).toBe(good);
		const witness = result.data.next_action?.commands[0];
		expect(witness).toBeString();
		expect(witness).toContain("'--claim'");
		expect(witness).toContain("'--if-unchanged'");
		const peer = sh(["br", "--db", db, "update", good, "--claim", "--actor", "PeerSeat", "--json"], dir);
		expect(peer.rc, peer.out).toBe(0);
		const peerShown = sh(["br", "--db", db, "show", good, "--json"], dir);
		const peerRow = JSON.parse(peerShown.out)[0];
		expect(peerRow.status).toBe("in_progress");
		expect(peerRow.assignee).toBe("PeerSeat");
		const refused = shCmd(witness!, dir);
		expect(refused.rc).not.toBe(0);
		const afterShown = sh(["br", "--db", db, "show", good, "--json"], dir);
		expect(JSON.parse(afterShown.out)[0]).toEqual(peerRow);
	} finally { tmp.cleanup(); }
}, fixtureDeadlineS() * 1000);

test("live native fixture: nonempty scope ready adapter witnesses strict candidate past capped general page", async () => {
	const tmp = ownedTmp("next-scope-ready");
	const dir = tmp.path;
	try {
		mkdirSync(join(dir, ".beads"), { recursive: true });
		mkdirSync(join(dir, "plan"), { recursive: true });
		mkdirSync(join(dir, ".omp"), { recursive: true });
		const db = join(dir, ".beads", "beads.db");
		const git = (args: string[]) => { const o = sh(["git", "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", ...args], dir); expect(o.rc, o.out).toBe(0); };
		git(["init", "-q", "-b", "main"]);
		writeFileSync(join(dir, "plan", "PLAN.md"), "# Work plan\n");
		git(["add", "."]); git(["commit", "-qm", "fixture [test]"]);
		writeFileSync(join(dir, ".omp", "plan.toml"),
			'[plan]\nname = "demo"\npath = "plan/PLAN.md"\nreviews = "plan/reviews"\nmissions = ["demo"]\nscope_labels = []\n');
		const mk = (title: string, extra: string[]): string => {
			const o = sh(["br", "--db", db, "create", title, "--json", ...extra], dir);
			expect(o.rc, o.out).toBe(0);
			return JSON.parse(o.out)["id"] as string;
		};
		writeFileSync(join(dir, "bulk.md"),
			Array.from({ length: 50 }, (_, i) => `## outside-scope distractor ${i}\n\nBody ${i}.`).join("\n\n") + "\n");
		const bulk = sh(["br", "--db", db, "create", "--file", join(dir, "bulk.md"),
			"--labels", "mission:other", "--priority", "0", "--acceptance", ACC, "--json"], dir);
		expect(bulk.rc, bulk.out).toBe(0);
		const outside = JSON.parse(bulk.out).map((r: { id: string }) => r.id);
		const strict = mk("strict candidate", ["--labels", "mission:demo", "--priority", "4", "--acceptance", ACC]);
		// The capped general page is full of outside-scope rows and hides strict.
		const general = sh(["br", "--db", db, "ready", "--brief", "--limit", "50", "--json"], dir);
		expect(general.rc, general.out).toBe(0);
		const generalRows = JSON.parse(general.out) as { id: string }[];
		expect(generalRows).toHaveLength(50);
		expect(generalRows.some(row => row.id === strict)).toBe(false);
		// Scoped ready must preserve completeness via the plan's mission label,
		// witness the strict candidate, and never offer outside-scope work.
		const ready = await realNextAdapters().ready({ repo: dir, agent: "DemoSeat" });
		expect(ready.status).toBe("KNOWN");
		if (ready.status !== "KNOWN") throw Error(`scoped ready unavailable: ${ready.reason}`);
		const ids = (ready.value as { id: string }[]).map(row => row.id);
		expect(ids).toEqual([strict]);
		expect(ids.some(id => outside.includes(id))).toBe(false);
		expect(ready.source).toContain("--label-any");
		expect(ready.source).toContain("'mission:demo'");

		// With no plan labels the fallback is a legacy capped ready page;
		// a full capped page is continuation/UNKNOWN, never a KNOWN complete list.
		writeFileSync(join(dir, ".omp", "plan.toml"),
			'[plan]\nname = "demo"\npath = "plan/PLAN.md"\nreviews = "plan/reviews"\n');
		const fallback = await realNextAdapters().issues({ repo: dir, agent: "DemoSeat" });
		expect(fallback.status).toBe("UNKNOWN");
		if (fallback.status === "UNKNOWN") expect(fallback.reason).toMatch(/partial native ready response/);
		const stopped = await next({ role: "worker", repo: dir, agent: "DemoSeat", kitVersion: "fixture" },
			realNextAdapters(), { run: (argv, opts) => run(argv, { ...opts, cwd: dir }), now: () => 1_000_000, scratchRoot: join(tmp.path, "scratch") });
		expect(stopped.code).toBe(3);
		if (stopped.code !== 3) throw Error("no-plan 50-row fallback did not stop");
		expect(stopped.errors[0]?.code).toBe("UNKNOWN");
		expect(stopped.errors[0]?.message).toMatch(/partial native ready response/);
		expect("actions" in stopped.data).toBe(false);
		expect(stopped.commands).toEqual([]);
	} finally { tmp.cleanup(); }
}, fixtureDeadlineS() * 1000);
