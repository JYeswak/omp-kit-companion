import { afterAll, beforeAll, expect, jest, test } from "bun:test";

import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import type * as VerifyModule from "../../src/verify.ts";
// The module path is runtime-selected so an F04 acceptance box can point this file at the PARENT's
// verify.ts through scripts/plant-parent.sh and show the strict-judge cases fail without the change:
// without that, a green `bun test tests/cli/verify.test.ts` proves nothing about this bead; LIVEREADBACKNOTRUN1 uses LIVEREADBACK_VERIFY_MODULE.
const { expectedOf, judge, judgeReplay, LIVE_READBACK_LABEL, liveReadback, liveReadbackAll, parseBoxes, verifyBead } =
	(await import(process.env.LIVEREADBACK_VERIFY_MODULE ?? process.env.VERIFY_MODULE ?? "../../src/verify.ts")) as typeof VerifyModule; const { preflightBead } = await import(process.env.PREFLIGHT_MODULE ?? "../../src/preflight.ts");
import { run } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { resolveRealBr } from "../../src/kitlib/readonly-br.ts";
import { inspectVerifyLedger, resolveVerifyStateRoot } from "../../src/verify-ledger.ts";
import { createParentTracker, runUnpinnedInitControl } from "./tracker-init-parent.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { approveFixture, verifyFixture, brun, createBead, row, sharedTracker, stateHash, tracker, trackerEnv } from "./verify-fixture.ts"; import "./livereadback-notrun-part.ts";
// This bounds fixture Git initialization/publication and verification subprocesses, not a product
// latency contract. The floor is 30 s: measured 2026-12-10, a 15 s floor with the factor at 1 (the
// 1-minute load average was still cold when this file registered) let REPLAYBR1 AC1 fail at
// 15008.37 ms and refuse an unrelated land, while the same test passes on a quiet host.
jest.setTimeout(fixtureDeadlineS(30) * 1_000);

/** Test bases live where the ambient br authority permits writes: a grading
 * harness designates GRADE_WAVE_SCRATCH, otherwise the default TMPDIR root. */
function testBase(label: string): string {
	const g = process.env.GRADE_WAVE_SCRATCH || undefined;
	return ownedTmp(label, g === undefined ? {} : { root: g }).path;
}

const base = testBase("verify-test");
const cliPath = join(import.meta.dir, "..", "..", "src", "cli.ts");

/** VERIFYTESTENV1 (ompkit-fp72.120.16.277): the fixtures own their identity instead of inheriting the caller's.
 * A seat's PATH carries the pane br shim, which judges every real-br fixture write against the caller's
 * AGENT_NAME (BR_SHIM_ACTOR_MISMATCH / _IDENTITY_REQUIRED) and its Agent Mail reservations
 * (BR_SHIM_RESERVATION_UNKNOWN). Like mine.test.ts, drop every PATH entry whose br is a policy script, put a
 * fixture bin whose br is the official native br first, and bind AGENT_NAME to a fixture identity; each case
 * still names its own --actor. The caller's tracker selectors are dropped too: `omp-kit verify` replays with
 * BEADS_DIR bound to the caller's tracker, and native br then resolves every fixture `br init` to it
 * ("Already initialized at <caller>/.beads/beads.db"). Restored after the file so a shared-process suite
 * sees the caller's env. */
const FIXTURE_AGENT = "VerifyFixture";
/** Tracker selectors and identity aliases read by native br (BEADS_*, BD_*, BR_AGENT_NAME, BR_OUTPUT_FORMAT),
 * scripts/br-shim.sh (BR_REAL) and src/ (BR_ACTOR, BR_BIN); each case passes its own explicitly. */
const INHERITED_SELECTORS = ["BEADS_DIR", "BEADS_DB", "BEADS_JSONL", "BEADS_CACHE_DIR", "BD_DB", "BD_DATABASE", "BR_REAL", "BR_BIN", "BR_ACTOR", "BR_AGENT_NAME", "BR_OUTPUT_FORMAT"] as const;
const callerPath = process.env.PATH ?? "";
const callerAgent = process.env.AGENT_NAME;
const callerSelectors = new Map(INHERITED_SELECTORS.map(key => [key, process.env[key]]));
const callerXdgStateHome = process.env.XDG_STATE_HOME;
const shimDirs = new Set(resolveRealBr(callerPath).skipped.map(p => dirname(p)));
const shimFreePath = callerPath.split(delimiter).filter(dir => dir !== "" && !shimDirs.has(dir)).join(delimiter);
function fixtureIdentityEnv(): { PATH: string; AGENT_NAME: string } {
	const real = resolveRealBr(callerPath);
	if (!real.ok) throw new Error(real.reason);
	const bin = join(base, "fixture-identity-bin");
	mkdirSync(bin, { recursive: true });
	if (!existsSync(join(bin, "br"))) symlinkSync(real.path, join(bin, "br"));
	return { PATH: `${bin}${delimiter}${shimFreePath}`, AGENT_NAME: FIXTURE_AGENT };
}
beforeAll(() => {
	for (const key of INHERITED_SELECTORS) delete process.env[key];
	Object.assign(process.env, fixtureIdentityEnv());
	process.env.XDG_STATE_HOME = join(base, "state");
});
afterAll(() => {
	process.env.PATH = callerPath;
	if (callerAgent === undefined) delete process.env.AGENT_NAME; else process.env.AGENT_NAME = callerAgent;
	for (const [key, value] of callerSelectors) if (value === undefined) delete process.env[key]; else process.env[key] = value;
	if (callerXdgStateHome === undefined) delete process.env.XDG_STATE_HOME; else process.env.XDG_STATE_HOME = callerXdgStateHome;
});

test("VERIFYTESTENV1 mutant: a fixture that inherits the caller's identity through the pane shim reproduces BR_SHIM_ACTOR_MISMATCH; the owned identity does not", async () => {
	const shim = join(import.meta.dir, "..", "..", "scripts", "br-shim.sh");
	const dir = join(base, "identity-mutant");
	mkdirSync(dir, { recursive: true });
	// Mutant: the caller's planted seat identity reaches the shim while the case acts as Peer.
	const inherited = await run(["sh", shim, "list", "--actor", "Peer", "--json"], { cwd: dir, deadline_s: fixtureDeadlineS(30), env: { ...process.env, AGENT_NAME: "PeachLeopard" } as Record<string, string> });
	expect(new TextDecoder().decode(inherited.stderr)).toContain("BR_SHIM_ACTOR_MISMATCH refusing --actor Peer for pane identity PeachLeopard");
	expect(inherited.rc).not.toBe(0);
	// Owned: the fixture br resolved for this file is the native binary, never a policy script.
	expect(resolveRealBr(process.env.PATH).skipped).toEqual([]);
	expect(process.env.AGENT_NAME).toBe(FIXTURE_AGENT);
	for (const key of INHERITED_SELECTORS) expect(process.env[key]).toBeUndefined();
});

test("VERIFYTESTENV1 mutant: a fixture that inherits the caller's BEADS_DIR has its tracker init resolved to the caller's tracker; the owned env inits its own", async () => {
	// A stand-in caller tracker in scratch, never a real one.
	const caller = join(base, "beads-dir-caller");
	mkdirSync(caller, { recursive: true });
	await sh(["br", "init", "--db", join(caller, ".beads", "beads.db")], caller);
	const fixture = join(base, "beads-dir-fixture");
	mkdirSync(fixture, { recursive: true });
	const init = (env: Record<string, string>) => run(["br", "init", "--db", join(fixture, ".beads", "beads.db")], { cwd: fixture, deadline_s: fixtureDeadlineS(60), env });
	// Mutant: the caller's BEADS_DIR reaches the fixture's br init.
	const inherited = await init({ ...process.env, BEADS_DIR: join(caller, ".beads") } as Record<string, string>);
	// macOS may print the TMPDIR path through /private, so match the caller-owned suffix.
	expect(new TextDecoder().decode(inherited.stdout) + new TextDecoder().decode(inherited.stderr)).toMatch(/Already initialized at '[^']*\/beads-dir-caller\/\.beads\/beads\.db'/);
	expect(inherited.rc).not.toBe(0);
	expect(existsSync(join(fixture, ".beads", "beads.db"))).toBe(false);
	// Owned: with the selectors dropped the same init creates the fixture's own tracker.
	const owned = await init({ ...process.env } as Record<string, string>);
	expect(new TextDecoder().decode(owned.stderr)).not.toContain("Already initialized");
	expect(owned.rc).toBe(0);
	expect(existsSync(join(fixture, ".beads", "beads.db"))).toBe(true);
});

async function sh(cmd: string[], cwd: string, env?: Record<string, string>): Promise<string> {
	// Always the live process.env: a spawn without env keeps selectors the file dropped in beforeAll.
	const r = await run(cmd, { cwd, deadline_s: fixtureDeadlineS(60), env: { ...process.env, ...(env ?? {}) } as Record<string, string> });
	if (r.rc !== 0) throw new Error(`${cmd.join(" ")} -> ${r.rc}: ${new TextDecoder().decode(r.stderr)}`);
	return new TextDecoder().decode(r.stdout);
}

/** A repo whose HEAD carries scripts/t.sh (prints `16 pass 0 fail`, exit 0) and scripts/bad.sh (exit 1).
 * verify only reads a code repo (fetch, archive, replay of read-only scripts), so one published repo per
 * script set is shared; `own` gives a caller that writes into the repo (a tracker inside it) its own. */
const sharedRepos = new Map<string, Promise<{ dir: string; sha: string }>>();
function repo(name: string, extraScripts: Record<string, string> = {}, own = false): Promise<{ dir: string; sha: string }> {
	if (own) return createRepo(name, extraScripts);
	const key = JSON.stringify(Object.entries(extraScripts).sort());
	let created = sharedRepos.get(key);
	if (created === undefined) {
		created = createRepo(`shared-${sharedRepos.size}`, extraScripts);
		sharedRepos.set(key, created);
	}
	return created;
}
async function createRepo(name: string, extraScripts: Record<string, string>): Promise<{ dir: string; sha: string }> {
	const dir = join(base, name);
	mkdirSync(join(dir, "scripts"), { recursive: true });
	writeFileSync(join(dir, "scripts", "t.sh"), "#!/bin/sh\necho ' 16 pass'\necho ' 0 fail'\n");
	writeFileSync(join(dir, "scripts", "bad.sh"), "#!/bin/sh\necho 'selftest: FAIL'\nexit 1\n");
	writeFileSync(join(dir, "scripts", "probe.sh"), "#!/bin/sh\ns=0\ni=1\nwhile [ $i -le 100 ]; do s=$((s + i)); i=$((i + 1)); done\nif [ $s -ne 5050 ]; then echo 'probe WRONG'; exit 1; fi\necho 'probe 5050 ok'\necho ' 0 fail'\n");
	for (const [file, contents] of Object.entries(extraScripts)) writeFileSync(join(dir, "scripts", file), contents);
	await sh(["git", "init", "-q"], dir);
	await sh(["git", "-c", "user.name=t", "-c", "user.email=t@x", "add", "-A"], dir);
	await sh(["git", "-c", "user.name=t", "-c", "user.email=t@x", "commit", "-q", "-m", "fixture [test]"], dir);
	await publishHead(dir, name);
	return { dir, sha: (await sh(["git", "rev-parse", "HEAD"], dir)).trim() };
}
async function publishHead(dir: string, name: string): Promise<void> {
	const origin = join(base, `${name}.origin.git`);
	await sh(["git", "init", "--bare", "-q", origin], base);
	await sh(["git", "remote", "add", "origin", origin], dir);
	await sh(["git", "push", "-q", "origin", "HEAD:main"], dir);
}

type FixtureComment = { id: number; author: string; text: string; created_at: string };

/** A stateful toy tracker in its own directory; close-policy assertions use the real guard below. */
let fakeBrCount = 0;
function fakeBr(bead: Record<string, unknown>, opts?: { failOn?: string | string[]; failMessage?: string; commitBeforeRefusal?: boolean; refusalAcceptance?: string; childEditAfterCreate?: string; comments?: FixtureComment[]; extraBeads?: Record<string, unknown>[]; gateList?: unknown }): { env: Record<string, string>; acts: () => string[]; state: (id?: string) => Record<string, unknown> } {
	const home = join(base, `fake-br-${++fakeBrCount}`);
	const bin = join(home, "bin");
	mkdirSync(bin, { recursive: true });
	// The fake br is a shell wrapper, so verify probes Agent Mail. This tracker has
	// no mail project; own that outcome instead of consulting the caller's am.
	writeFileSync(join(bin, "am"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
	const log = join(home, "br-acts.log");
	const statePath = join(home, "tracker.json");
	const views = join(home, "views");
	mkdirSync(views);
	const comments = opts?.comments ?? [{ id: 1, author: String(bead.assignee ?? "Author"), text: "Lesson: fixture review", created_at: "2026-01-01T00:00:00Z" }];
	const initial = { beads: Object.fromEntries([bead, ...(opts?.extraBeads ?? [])].map(row => [String(row.id), row])), comments };
	writeFileSync(statePath, JSON.stringify(initial));
	// Reads (show, comments list) are most of verify's br calls: a sh fast path serves them from
	// views the writer refreshes on every save, byte-identical to the writer's own read output.
	for (const [id, row] of Object.entries(initial.beads)) writeFileSync(join(views, `show-${id}.json`), JSON.stringify([row]));
	writeFileSync(join(views, "comments.json"), JSON.stringify(comments));
	// VERIFYGATE1: the gate-list read is a tracker read like show, served unlogged from views. The default
	// fixture workflow requires min_reviewers on both closing edges, so the gate-report act stays; a test
	// with a gateless workflow passes gateList with no gated transitions instead.
	const gateList = opts?.gateList ?? { issue_id: String(bead.id), current_status: "in_review", history: [], legacy_results: [], gated_transitions: [{ from: "in_review", to: "closed", gates: [{ gate: "min_reviewers", satisfied: false }], satisfied: false }, { from: "open", to: "closed", gates: [{ gate: "min_reviewers", satisfied: false }], satisfied: false }] };
	writeFileSync(join(views, "gate-list.json"), JSON.stringify(gateList));
	const writer = join(home, "br.js");
	const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
	writeFileSync(join(bin, "br"), [
		"#!/bin/sh",
		"case \"$1 $2\" in",
		"\"show \"*/*|\"show \") ;;",
		`"show "*) f=${quote(views)}/show-"$2".json; [ -f "$f" ] || exit 3; exec cat "$f" ;;`,
		`"comments list") exec cat ${quote(join(views, "comments.json"))} ;;`,
		`"gate list"*) f=${quote(join(views, "gate-list.json"))}; [ -f "$f" ] || exit 3; exec cat "$f" ;;`,
		"esac",
		`exec bun ${quote(writer)} "$@"`,
		"",
	].join("\n"));
	writeFileSync(writer, String.raw`import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
const file = ${JSON.stringify(statePath)};
const views = ${JSON.stringify(views)};
const log = ${JSON.stringify(log)};
const failOn = ${JSON.stringify(opts?.failOn === undefined ? [] : typeof opts.failOn === "string" ? [opts.failOn] : opts.failOn)};
const failMessage = ${JSON.stringify(opts?.failMessage ?? "fixture act refused")};
const refusalAcceptance = ${JSON.stringify(opts?.refusalAcceptance ?? null)};
const commitBeforeRefusal = ${JSON.stringify(opts?.commitBeforeRefusal ?? false)};
const childEditAfterCreate = ${JSON.stringify(opts?.childEditAfterCreate ?? null)};
const a = process.argv.slice(2);
const store = JSON.parse(readFileSync(file, "utf8"));
const save = () => {
	writeFileSync(file, JSON.stringify(store));
	for (const [id, bead] of Object.entries(store.beads)) writeFileSync(views + "/show-" + id + ".json", JSON.stringify([bead]));
	writeFileSync(views + "/comments.json", JSON.stringify(store.comments));
};
const row = store.beads[a[1]];
let createdResponse = null;
const value = flag => { const i = a.indexOf(flag); return i < 0 ? undefined : a[i + 1]; };
if (a[0] === "show") {
	if (!row) process.exit(3);
	process.stdout.write(JSON.stringify([row]));
	process.exit(0);
}
if (a[0] === "comments" && a[1] === "list") {
	process.stdout.write(JSON.stringify(store.comments));
	process.exit(0);
}
if (a[0] === "list") {
	const issues = Object.values(store.beads).filter(row =>
		(value("--status") === undefined || value("--status") === "all" || row.status === value("--status")) &&
		(value("--label") === undefined || row.labels?.includes(value("--label"))));
	process.stdout.write(JSON.stringify({ issues }));
	process.exit(0);
}
const refused = failOn.some(pattern => (" " + a.join(" ") + " ").includes(" " + pattern + " "));
if (refused && !commitBeforeRefusal) {
	if (a[0] === "close" && row && refusalAcceptance !== null) {
		row.acceptance_criteria = refusalAcceptance;
		row.updated_at = "peer-edit";
		save();
	}
	process.stderr.write(failMessage + "\n");
	process.exit(4);
}
appendFileSync(log, a.join(" ") + "\x1e");
if (a[0] === "update" && row) {
	if (value("--if-unchanged") !== undefined && value("--if-unchanged") !== row.updated_at) process.exit(6);
	for (const [flag, field] of [["--status", "status"], ["--description", "description"], ["--acceptance-criteria", "acceptance_criteria"], ["--acceptance", "acceptance_criteria"]])
		if (value(flag) !== undefined) row[field] = value(flag);
	for (const [flag, checked] of [["--check-acceptance", true], ["--uncheck-acceptance", false]]) {
		if (value(flag) === undefined) continue;
		const selected = new Set(value(flag).split(",").map(Number));
		let item = 0;
		row.acceptance_criteria = row.acceptance_criteria.split("\n").map(line => {
			if (!line.startsWith("- [ ] ") && !line.startsWith("- [x] ") && !line.startsWith("- [X] ")) return line;
			if (!selected.has(++item)) return line;
			return line.slice(0, 3) + (checked ? "x" : " ") + line.slice(4);
		}).join("\n");
	}
	row.updated_at = String(Number(row.revision ?? 0) + 1);
	row.revision = Number(row.revision ?? 0) + 1;
}
if (a[0] === "close" && row) {
	row.status = "closed";
	row.closed_transition = value("--transition-comment");
}
if (a[0] === "reopen" && row) row.status = "open";
if (a[0] === "create") {
	const seq = Number(store.childSeq ?? 0) + 1;
	store.childSeq = seq;
	const newId = "kit-1." + seq;
	const dependency = value("--deps")?.split(":");
	store.beads[newId] = {
		id: newId, title: a[1], status: "open", assignee: null, updated_at: "2026-10-26T00:00:00Z",
		created_by: value("--actor"), parent: value("--parent"),
		acceptance_criteria: value("--acceptance-criteria"), description: value("--description"),
		labels: value("-l") === undefined ? [] : [value("-l")],
		dependencies: dependency ? [{ dependency_type: dependency[0], id: dependency[1] }] : [],
	};
	createdResponse = { ...store.beads[newId] };
	if (childEditAfterCreate !== null) {
		store.beads[newId].notes = childEditAfterCreate;
		store.beads[newId].updated_at = "peer-after-create";
	}
}
if (a[0] === "comments" && a[1] === "add" && store.beads[a[2]]) {
	store.comments.push({ id: store.comments.length + 1, author: value("--actor") ?? "unknown", text: value("-m") ?? "", created_at: "2026-10-26T00:00:01Z" });
}
save();
if (refused) {
	process.stderr.write(failMessage + "\n");
	process.exit(4);
}
if (a[0] === "create") process.stdout.write(JSON.stringify(createdResponse));
if (a[0] === "update" && a.includes("--json") && row) process.stdout.write(JSON.stringify([row]));
`);
	chmodSync(join(bin, "br"), 0o755);
	return {
		env: { PATH: `${bin}:${process.env.PATH ?? ""}` },
		acts: () => { try { return readFileSync(log, "utf8").split("\x1e").filter(Boolean); } catch { return []; } },
		state: (id = String(bead.id)) => {
			const value: unknown = JSON.parse(readFileSync(statePath, "utf8"));
			if (value === null || typeof value !== "object" || !("beads" in value) || value.beads === null || typeof value.beads !== "object" || !(id in value.beads)) throw new Error("fixture bead missing");
			const row: unknown = value.beads[id as keyof typeof value.beads];
			if (row === null || typeof row !== "object" || Array.isArray(row)) throw new Error("fixture bead malformed");
			return row as Record<string, unknown>;
		},
	};
}

const inReview = (ac: string) => ({ id: "kit-1", status: "in_review", assignee: "Author", updated_at: "2026-10-26T00:00:00Z", labels: [], acceptance_criteria: ac });
const fixtureEpic = { id: "kit-epic", status: "open", assignee: null, labels: [], acceptance_criteria: "" };

test("withdraw: unproven parent restoration leaves its live child active and preserves peer acceptance", async () => {
	const { dir, sha } = await repo("withdraw-unproven-parent");
	const acceptance = "- [ ] [a] [build] `sh scripts/t.sh` -> 0 fail\n- [ ] [c] [live] `sh scripts/t.sh` -> 0 fail";
	const peerAcceptance = "- [ ] [c] [build] peer's revised obligation `sh scripts/t.sh` -> 0 fail";
	const br = fakeBr(inReview(acceptance), {
		extraBeads: [{ ...fixtureEpic, id: "ompkit-kup44" }], failOn: "close kit-1", refusalAcceptance: peerAcceptance,
	});
	const result = await verifyFixture({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: br.env });
	expect(result.code).toBe("ACT_FAILED");
	expect(result.rollback?.status).toBe("STATE_UNPROVEN");
	expect(br.state().acceptance_criteria).toBe(peerAcceptance);
	expect(br.state(result.child).status).toBe("open");
});

test("withdraw: the atomic creation receipt cannot adopt a later peer change as its baseline", async () => {
	const { dir, sha } = await repo("withdraw-creation-race");
	const acceptance = "- [ ] [a] [build] `sh scripts/t.sh` -> 0 fail\n- [ ] [c] [live] `sh scripts/t.sh` -> 0 fail";
	const br = fakeBr(inReview(acceptance), {
		extraBeads: [{ ...fixtureEpic, id: "ompkit-kup44" }], failOn: "close kit-1", childEditAfterCreate: "peer adopted the child immediately",
	});
	const result = await verifyFixture({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: br.env });
	expect(result.code).toBe("ACT_FAILED");
	expect(result.rollback?.status).toBe("STATE_UNPROVEN");
	expect(br.state(result.child).status).toBe("open");
	expect(br.state(result.child).notes).toBe("peer adopted the child immediately");
	expect(br.state().acceptance_criteria).toBe(acceptance);
});

test("verify closes a bead whose boxes name commands with expected outcomes: replays on the export, ticks, gate, close with the command log; family disclosed", async () => {
	const { dir, sha } = await repo("good");
	const br = fakeBr(inReview("- [ ] [a] [landed] `sh scripts/t.sh` -> 16 pass 0 fail\n- [ ] [b] [landed] `sh scripts/t.sh` expect: prints 0 fail\n- [ ] [v] [live] Verification: a non-author replays."), { extraBeads: [{ ...fixtureEpic, id: "ompkit-kup44" }] });
	const res = await verifyFixture({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: br.env, family: "same (claude)" });
	expect(res.code).toBe("CLOSED");
	expect(res.replays.map(r => [r.letter, r.pass])).toEqual([["a", true], ["b", true]]);
	const outputSha256 = createHash("sha256").update(" 16 pass\n 0 fail\n").digest("hex");
	expect(res.replays.map(r => [r.rc, r.outputSha256])).toEqual([[0, outputSha256], [0, outputSha256]]);
	expect(res.log).toContain(`rc 0; output_sha256 ${outputSha256}`);
	expect(res.verificationEvidence?.status).toBe("FINALIZED");
	const attempt = inspectVerifyLedger(resolveVerifyStateRoot(process.env)).attempts.find(a => a.id === res.verificationEvidence?.attemptId);
	expect(attempt?.boxes?.map(b => [b.rc, b.output_sha256, b.pass])).toEqual([[0, outputSha256, true], [0, outputSha256, true]]);
	const acts = br.acts();
	// CLOSEPASS1: the unticked [v] box moves into a LIVEREADBACK child so br's close policy admits the close.
	expect(acts[0]).toStartWith("create LIVEREADBACK: ");
	expect(acts[0]).toContain("--parent ompkit-kup44 --deps related:kit-1 --external-ref urn:omp-kit:live-readback:sha256:");
	expect(acts[0]).toContain("--acceptance-criteria - [ ] [v] [live] Verification: a non-author replays. --json --actor Peer");
	expect(acts[1]).toStartWith("update kit-1 --description \n\n## Original acceptance (before omp-kit verify moved [v] to kit-1.1)");
	expect(acts[1]).toEndWith("--acceptance-criteria - [ ] [a] [landed] `sh scripts/t.sh` -> 16 pass 0 fail\n- [ ] [b] [landed] `sh scripts/t.sh` expect: prints 0 fail --actor Peer");
	expect(acts[2]).toBe("update kit-1 --check-acceptance 1,2 --actor Peer");
	expect(acts[3]).toBe("gate report kit-1 --gate min_reviewers --provider reviewer:Peer --status pass --to closed --actor Peer");
	expect(acts[4]).toStartWith("close kit-1 --reason verified by Peer (family: same (claude)) on export " + sha);
	expect(acts[4]).toContain("--actor Peer");
	expect(acts[4]).toContain("[a] sh scripts/t.sh -> summary 16 pass 0 fail: found");
	expect(acts[4]).toContain("deferred [v] to kit-1.1 (LIVEREADBACK, child of lane parent ompkit-kup44, because kit-1 has no active parent, related to kit-1)");
	expect(acts[4]).toContain("Lesson: fixture review");
	expect(acts).toHaveLength(5);
	expect(res.child).toBe("kit-1.1");
});

test("F04: implicit positives require successful completion; explicit negative contracts keep both predicates", () => {
	for (const expected of ["prints PASS", "contains PASS", "PASS", "12 pass", "prints a count"]) {
		const output = expected === "12 pass" ? "12 pass\n7 fail\n" : expected === "prints a count" ? "12\n" : "PASS\n";
		for (const rc of [1, 7, null, -9]) expect(judge(expected, rc, output).pass).toBe(false);
	}
	expect(judge("rc 7", 7, "PASS\n").pass).toBe(true);
	expect(judge("exit 7: expected refusal", 7, "PASS\n").pass).toBe(true);
	expect(judge("12 pass", 0, "12 pass\n0 fail\n").pass).toBe(true);
	expect(judge("12 pass 7 fail", 1, "12 pass\n7 fail\n").pass).toBe(true);
	expect(judge("12 pass 7 fail", 0, "12 pass\n7 fail\n").pass).toBe(false);
	expect(judge("rc 7 and prints PASS", 7, "PASS\n").pass).toBe(true);
	expect(judge("rc 7 and contains PASS", 7, "PASS\n").pass).toBe(true);
	expect(judge("rc 7 and prints PASS", 1, "PASS\n").pass).toBe(false);
	expect(judge("rc 7 and prints PASS", 7, "ERROR\n").pass).toBe(false);
});

test("F04: status-only prefixes cannot hide assertion-looking output suffixes", async () => {
	const { dir, sha } = await repo("status-suffix", { "json.sh": "#!/bin/sh\nprintf '{}\\n'\n" });
	for (const suffix of ["JSON output must match", "config_valid=true"]) {
		const br = fakeBr(inReview(`- [ ] [a] [build] \`sh scripts/json.sh\` -> exit 0; ${suffix}`));
		const result = await verifyFixture({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: br.env });
		expect(result.code, suffix).toBe("ACCEPTANCE_NOT_REPLAYABLE");
		expect(result.replays, suffix).toEqual([]);
		expect(result.log, suffix).toContain("not followed by");
		expect(result.acts, suffix).toEqual([["br", "update", "kit-1", "--status", "rework", "--transition-comment", "verify: acceptance not replayable; returning to intake", "--actor", "Peer"], ["br", "update", "kit-1", "--status", "open", "--add-label", "needs-intake", "--actor", "Peer"]]);
	}
	expect(expectedOf("`sh scripts/json.sh` -> exit 0; planted: JSON evidence lives elsewhere")).toBe("exit 0");
	expect(expectedOf("`sh scripts/json.sh` -> exit 0; then the status is described")).toBe("exit 0");
	expect(expectedOf("`sh scripts/json.sh` expect: prints ok; then open -> closed")).toBe("prints ok");
	expect(judge("exit 0", 0, "{}").pass).toBe(true);
});

test.each(["status: NOT PUBLISHED", "state: waiting for review", "Bindings: rc=0", "status=PUBLISHED", '{"ok":true}', "[true]"])(
	"#57551 verify refuses a second assertion after rc 0: %s", async suffix => {
		const { dir, sha } = await repo("strict-second-assertion");
		const body = `\`sh scripts/t.sh\` -> rc 0; ${suffix}`;
		expect(judge("rc 0", 0, "").pass).toBe(true);
		expect(expectedOf(body)).toBeNull();
		const br = fakeBr(inReview(`- [ ] [a] [build] ${body}`));
		const result = await verifyFixture({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: br.env });
		expect(result.code).toBe("ACCEPTANCE_NOT_REPLAYABLE");
		expect(result.replays).toEqual([]);
		expect(result.acts).toEqual([["br", "update", "kit-1", "--status", "rework", "--transition-comment", "verify: acceptance not replayable; returning to intake", "--actor", "Peer"], ["br", "update", "kit-1", "--status", "open", "--add-label", "needs-intake", "--actor", "Peer"]]);
	},
);

test("#57472 neutral Note prose is not a second assertion", () => {
	expect(expectedOf("`true` -> rc 0; Note this status is recorded elsewhere")).toBe("rc 0");
	expect(expectedOf('`true` -> rc 0; "quoted explanation"')).toBe("rc 0");
});

test("F04 WITNESS pass-only on failed exit", () => {
	expect(judge("12 pass", 1, "12 pass\n").pass).toBe(false);
	expect(judge("12 pass", 0, "12 pass\n").pass).toBe(true);
});

test("F04: real shell grep absence is an explicit status-and-output contract", async () => {
	const { dir, sha } = await repo("grep-absence", { "absence.txt": "present\n" });
	const br = fakeBr(inReview("- [ ] [a] [build] `grep -c missing scripts/absence.txt` -> rc 1 and prints 0"));
	const result = await verifyFixture({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: br.env });
	expect(result.code).toBe("CLOSED");
	expect(result.replays[0]?.rc).toBe(1);
	expect(result.replays[0]?.pass).toBe(true);
	expect(result.log).toContain("rc 1; output_sha256");
});

test("F04: replay completion guards apply to explicit and implicit contracts", () => {
	const complete = { rc: 0, timed_out: false, killed: false, truncated: false, total_truncated: false };
	expect(judgeReplay("prints PASS", complete, "PASS").pass).toBe(true);
	for (const flag of ["timed_out", "killed", "truncated", "total_truncated"] as const) {
		expect(judgeReplay("prints PASS", { ...complete, [flag]: true }, "PASS").pass).toBe(false);
		expect(judgeReplay("rc 7", { ...complete, rc: 7, [flag]: true }, "PASS").pass).toBe(false);
	}
});
test("VERIFYDEDUP1: runs each distinct replay command once and judges every box with visible progress", async () => {
	const sharedCount = join(base, "shared-runs");
	const distinctCount = join(base, "distinct-runs");
	const release = join(base, "release");
	const { dir, sha } = await repo("dedup", {
		"shared.sh": "#!/bin/sh\nwhile [ ! -e \"$VERIFY_RELEASE\" ]; do :; done\nprintf x >> \"$VERIFY_SHARED_COUNT\"\nprintf 'alpha beta gamma\\n'\n",
		"distinct.sh": "#!/bin/sh\nprintf x >> \"$VERIFY_DISTINCT_COUNT\"\nprintf 'delta\\n'\n",
	});
	const acceptance = [
		"- [ ] [a] [landed] `sh scripts/shared.sh` -> alpha",
		"- [ ] [b] [landed] `sh scripts/shared.sh` -> not present",
		"- [ ] [c] [landed] `sh scripts/shared.sh` -> gamma",
		"- [ ] [d] [landed] `sh scripts/distinct.sh` -> delta",
	].join("\n");
	const br = fakeBr(inReview(acceptance));
	let released = false;
	let seenProgress = "";
	const r = await run(["bun", "run", "--silent", cliPath, "verify", "kit-1", "--export", sha, "--project", dir, "--actor", "Peer", "--dry-run", "--json"], {
		cwd: base,
		deadline_s: fixtureDeadlineS(10),
		env: { ...process.env, ...br.env, VERIFY_SHARED_COUNT: sharedCount, VERIFY_DISTINCT_COUNT: distinctCount, VERIFY_RELEASE: release },
		on_output: (stream, chunk) => {
			if (stream !== "stderr" || released) return;
			seenProgress += new TextDecoder().decode(chunk);
			if (seenProgress.includes("verify progress [a]")) {
				released = true;
				writeFileSync(release, "continue");
			}
		},
	});
	expect(released, JSON.stringify({ rc: r.rc, timedOut: r.timed_out, stdout: new TextDecoder().decode(r.stdout), stderr: new TextDecoder().decode(r.stderr) })).toBe(true);
	expect(r.rc).toBe(0);
	expect(readFileSync(sharedCount, "utf8")).toBe("x");
	expect(readFileSync(distinctCount, "utf8")).toBe("x");
	const output = JSON.parse(new TextDecoder().decode(r.stdout)) as { data: { replays: { letter: string; expected: string; pass: boolean }[] } };
	expect(output.data.replays.map(({ letter, expected, pass }) => [letter, expected, pass])).toEqual([
		["a", "alpha", true], ["b", "not present", false], ["c", "gamma", true], ["d", "delta", true],
	]);
	expect(new TextDecoder().decode(r.stdout)).not.toContain("verify progress");
	const progress = new TextDecoder().decode(r.stderr).trim().split("\n");
	expect(progress).toHaveLength(4);
	for (const [index, letter] of ["a", "b", "c", "d"].entries()) {
		expect(progress[index]).toContain(`[${letter}]`);
		expect(progress[index]).toContain("elapsed=");
		expect(progress[index]).toContain("verdict=");
	}
	expect(progress[0]).toContain("final_verdict=PASS");
	expect(progress[1]).toContain("verdict=FAIL");
	expect(progress[2]).toContain("verdict=PASS");
	expect(progress[3]).toContain("final_verdict=PASS");
});

test("planted: a dotted bead id proceeds past scratch allocation with the exact bead identity preserved (constant label, unchanged metadata)", async () => {
	const { dir, sha } = await repo("dotted");
	const br = fakeBr({ ...inReview("- [ ] [a] [landed] `sh scripts/t.sh` -> 16 pass 0 fail"), id: "kit-1.2" });
	const res = await verifyFixture({ bead: "kit-1.2", exportSha: sha, repo: dir, actor: "Peer", env: br.env, dryRun: true });
	expect(res.code).toBe("DRY_RUN");
	expect(res.replays.map(r => [r.letter, r.pass])).toEqual([["a", true]]);
	expect(res.log).toContain("exported " + sha);
});

test("planted: an unresolvable bead names the unmet tracker prerequisite and writes nothing", async () => {
	const { dir, sha } = await repo("missing");
	const bin = join(base, "bin-noshow");
	mkdirSync(bin, { recursive: true });
	writeFileSync(join(bin, "br"), "#!/bin/sh\nprintf 'ISSUE_NOT_FOUND' >&2\nexit 3\n");
	chmodSync(join(bin, "br"), 0o755);
	const res = await verifyFixture({ bead: "kit-9.9", exportSha: sha, repo: dir, actor: "Peer", env: { PATH: `${bin}:${process.env.PATH ?? ""}` } });
	expect(res.code).toBe("NOT_IN_REVIEW");
	expect(res.replays).toEqual([]);
	expect(res.acts).toEqual([]);
	expect(res.log).toContain("kit-9.9");
	expect(res.log).toContain("unmet prerequisite");
});

test("planted: the author's close without a recorded approval is refused APPROVAL_MISSING and nothing is written", async () => {
	const { dir, sha } = await repo("self");
	const br = fakeBr(inReview("- [ ] [a] [landed] `sh scripts/t.sh` -> 16 pass 0 fail"));
	const res = await verifyBead({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Author", env: { ...br.env, XDG_STATE_HOME: join(dir, "state") } });
	expect(res.code).toBe("APPROVAL_MISSING"); expect(br.acts()).toEqual([]); expect(br.state("kit-1").status).toBe("in_review");
	const approved = await verifyFixture({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Author", env: br.env });
	expect(approved.code).toBe("CLOSED");
});

test("planted: a box naming no command is ACCEPTANCE_NOT_REPLAYABLE and the bead is sent back to intake, not closed", async () => {
	const { dir, sha } = await repo("noreplay");
	const br = fakeBr(inReview("- [ ] [a] [landed] the feature works and the UI looks right\n- [ ] [b] [landed] `sh scripts/t.sh` -> 16 pass 0 fail"));
	const res = await verifyFixture({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: br.env });
	expect(res.code).toBe("ACCEPTANCE_NOT_REPLAYABLE");
	expect(res.log).toContain("[a] names no command");
	expect(res.acts).toEqual([["br", "update", "kit-1", "--status", "rework", "--transition-comment", "verify: acceptance not replayable; returning to intake", "--actor", "Peer"], ["br", "update", "kit-1", "--status", "open", "--add-label", "needs-intake", "--actor", "Peer"]]);
	expect(br.state().status).toBe("open");
});

test("planted: a box whose command fails sets REWORK naming the box; exit 0 with the wrong output also fails (named outcome beats exit code)", async () => {
	const { dir, sha } = await repo("rework");
	const br = fakeBr(inReview("- [ ] [a] [landed] `sh scripts/t.sh` -> 16 pass 0 fail\n- [ ] [b] [landed] `sh scripts/bad.sh` -> prints PASS\n- [ ] [c] [landed] `sh scripts/t.sh` -> 99 pass"));
	const res = await verifyFixture({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: br.env });
	expect(res.code).toBe("REWORK");
	expect(res.replays.map(r => [r.letter, r.pass])).toEqual([["a", true], ["b", false], ["c", false]]);
	const acts = br.acts();
	expect(acts).toHaveLength(1);
});

test("planted: a box whose first backticked span is not followed by -> or expect: is ACCEPTANCE_NOT_REPLAYABLE and never runs (quoted obligation text)", async () => {
	const { dir, sha } = await repo("exitonly");
	const br = fakeBr(inReview("- [ ] [a] [landed] the seat runs `br update <id> --status in_review` after `sh scripts/t.sh` -> 16 pass 0 fail"));
	const res = await verifyFixture({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: br.env, dryRun: true });
	expect(res.code).toBe("ACCEPTANCE_NOT_REPLAYABLE");
	expect(res.replays).toEqual([]);
	expect(res.log).toContain("[a] first backticked span \"br update <id> --status in_review\" is not followed by -> <expected> or expect: <expected>");
	expect(br.acts()).toEqual([]);
});

test("planted: a box with -> in its obligation text before the command is ACCEPTANCE_NOT_REPLAYABLE and never runs (arrow-before-command)", async () => {
	const { dir, sha } = await repo("arrowfirst");
	const br = fakeBr(inReview("- [ ] [a] [landed] status open -> in_review is recorded `sh scripts/t.sh` -> 16 pass 0 fail"));
	const res = await verifyFixture({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: br.env, dryRun: true });
	expect(res.code).toBe("ACCEPTANCE_NOT_REPLAYABLE");
	expect(res.replays).toEqual([]);
	expect(res.log).toContain("[a] has -> before its first backticked span \"sh scripts/t.sh\"");
	expect(br.acts()).toEqual([]);
});

test("VERIFYTMP1 a git-reading box gets the same verdict whatever repository encloses the caller's TMPDIR; it sees the project's tags, never the enclosing repo's", async () => {
	const { dir, sha } = await repo("verifytmp", {}, true);
	await sh(["git", "-c", "user.name=t", "-c", "user.email=t@x", "tag", "-a", "-m", "project", "v9.9.9"], dir);
	const other = join(base, "verifytmp-unrelated");
	mkdirSync(other, { recursive: true });
	writeFileSync(join(other, "f"), "x\n");
	await sh(["git", "init", "-q"], other);
	await sh(["git", "-c", "user.name=t", "-c", "user.email=t@x", "add", "-A"], other);
	await sh(["git", "-c", "user.name=t", "-c", "user.email=t@x", "commit", "-q", "-m", "unrelated [test]"], other);
	await sh(["git", "-c", "user.name=t", "-c", "user.email=t@x", "tag", "-a", "-m", "other", "v0.0.1-unrelated"], other);
	const saved = { tmp: process.env.TMPDIR, grade: process.env.GRADE_WAVE_SCRATCH };
	const verdict = async (tmp: string) => {
		const br = fakeBr(inReview("- [ ] [a] [landed] `git describe --tags --abbrev=0` -> prints v9.9.9"));
		process.env.TMPDIR = tmp;
		delete process.env.GRADE_WAVE_SCRATCH;
		try {
			const res = await verifyFixture({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: br.env, dryRun: true });
			return { pass: res.replays.map(r => r.pass), log: res.log };
		} finally {
			if (saved.tmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = saved.tmp;
			if (saved.grade === undefined) delete process.env.GRADE_WAVE_SCRATCH; else process.env.GRADE_WAVE_SCRATCH = saved.grade;
		}
	};
	const inside = await verdict(dir);
	const unrelated = await verdict(other);
	expect(inside.pass, inside.log).toEqual([true]);
	expect(unrelated.pass, unrelated.log).toEqual([true]);
	expect(unrelated.log).not.toContain("v0.0.1-unrelated");
}, fixtureDeadlineS(120) * 1_000);

test("expectedOf reads only the outcome right after the first backticked span, never an earlier or later arrow", () => {
	expect(expectedOf("status open -> in_review `sh scripts/t.sh` -> 16 pass 0 fail")).toBe("16 pass 0 fail");
	expect(expectedOf("Replay `sh scripts/t.sh` expect: prints ok; then open -> closed")).toBe("prints ok");
	expect(expectedOf("`sh scripts/t.sh` runs; open -> closed")).toBeNull();
	expect(expectedOf("`sh scripts/t.sh` ->; planted")).toBeNull();
	expect(expectedOf("open -> closed, no command")).toBeNull();
});

test("the verify handler is registered at module load (planted: a registration left inside another function is HANDLER_UNAVAILABLE)", async () => {
	const r = await run(["bun", "run", "--silent", cliPath, "verify", "kit-1", "--json"], { cwd: base, deadline_s: fixtureDeadlineS(120) });
	const text = new TextDecoder().decode(r.stdout) + new TextDecoder().decode(r.stderr);
	expect(text).not.toContain("HANDLER_UNAVAILABLE");
	expect(text).toContain("--export");
});

test("phase-only GATESET1 boxes parse with retained order, checked state and build phase", () => {
	const boxes = parseBoxes("- [x] [build] Planted: a prompt whose lint run exits non-zero yields a FAIL receipt naming 'lint did not run: <err>' and exit 1, never a traceback (test in prompt_gate.py --selftest).\n- [x] [build] Every gate's detail is JSON-serializable: the selftest dumps every receipt it builds with json.dumps.");
	expect(boxes.map(b => [b.index, b.letter, b.checked, b.phase])).toEqual([[1, null, true, "build"], [2, null, true, "build"]]);
});

test("planted: a mandatory-letter-only parser finds no phase-only boxes (would drop them)", () => {
	const text = "- [x] [build] Planted: a prompt whose lint run exits non-zero yields a FAIL receipt naming 'lint did not run: <err>' and exit 1, never a traceback (test in prompt_gate.py --selftest).\n- [x] [build] Every gate's detail is JSON-serializable: the selftest dumps every receipt it builds with json.dumps.";
	expect(text.split("\n").filter(l => /^- \[[ xX]\] \[[a-z]\]/.test(l.trim()))).toEqual([]);
	expect(parseBoxes(text).map(b => [b.index, b.phase])).toEqual([[1, "build"], [2, "build"]]);
});

test("legacy lettered boxes keep their meaning and untagged prose stays out", () => {
	const boxes = parseBoxes("- [ ] [a] [landed] `sh scripts/t.sh` -> 16 pass 0 fail\n- [ ] prose without tags is not a box\n- [x] [b] body without phase");
	expect(boxes.map(b => [b.index, b.letter, b.phase])).toEqual([[1, "a", "landed"], [2, "b", null]]);
});

test("planted: an unsupported tag is named and fails closed, never silently dropped", async () => {
	const { dir, sha } = await repo("badphase");
	const br = fakeBr(inReview("- [ ] [zzz] `sh scripts/t.sh` -> 16 pass 0 fail\n- [ ] [build] [a] `sh scripts/t.sh` -> 16 pass 0 fail"));
	const res = await verifyFixture({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: br.env });
	expect(res.code).toBe("ACCEPTANCE_NOT_REPLAYABLE");
	expect(res.log).toContain("[1] unsupported phase [zzz]");
	expect(res.log).toContain("[2] unsupported phase [build a]");
	expect(res.acts).toEqual([["br", "update", "kit-1", "--status", "rework", "--transition-comment", "verify: acceptance not replayable; returning to intake", "--actor", "Peer"], ["br", "update", "kit-1", "--status", "open", "--add-label", "needs-intake", "--actor", "Peer"]]);
	expect(br.acts()).toEqual(["update kit-1 --status rework --transition-comment verify: acceptance not replayable; returning to intake --actor Peer", "update kit-1 --status open --add-label needs-intake --actor Peer"]);
});

test("planted: a commandless phase-only box is named and fails closed", async () => {
	const { dir, sha } = await repo("nocommand");
	const br = fakeBr(inReview("- [ ] [build] prose names no command"));
	const res = await verifyFixture({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: br.env });
	expect(res.code).toBe("ACCEPTANCE_NOT_REPLAYABLE");
	expect(res.log).toContain("[1] names no command");
});

test("planted: a refusal names the indexed box and leaves the tracker's bead and acceptance text untouched", async () => {
	const ac = "- [ ] [build] prose names no command";
	const bead = inReview(ac);
	const { dir, sha } = await repo("untouched");
	const br = fakeBr(bead);
	const res = await verifyFixture({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: br.env });
	expect(res.code).toBe("ACCEPTANCE_NOT_REPLAYABLE");
	expect(res.log).toContain("[1] names no command");
	expect(res.acts).toEqual([["br", "update", "kit-1", "--status", "rework", "--transition-comment", "verify: acceptance not replayable; returning to intake", "--actor", "Peer"], ["br", "update", "kit-1", "--status", "open", "--add-label", "needs-intake", "--actor", "Peer"]]);
	expect(br.state().acceptance_criteria).toBe(ac);
	expect(bead.acceptance_criteria).toBe(ac);
});

test("phase-only boxes replay their literal command and are judged by the named outcome", async () => {
	const { dir, sha } = await repo("phaseonly");
	const br = fakeBr(inReview("- [ ] [build] `sh scripts/t.sh` -> 16 pass 0 fail\n- [x] [build] `sh scripts/t.sh` expect: prints 0 fail"));
	const res = await verifyFixture({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: br.env });
	expect(res.code).toBe("CLOSED");
	expect(res.replays.map(r => [r.index, r.letter, r.pass])).toEqual([[1, null, true], [2, null, true]]);
	const acts = br.acts();
	expect(acts[0]).toBe("update kit-1 --check-acceptance 1,2 --actor Peer");
	expect(br.state().status).toBe("closed");
	expect(br.state().acceptance_criteria).toBe("- [x] [build] `sh scripts/t.sh` -> 16 pass 0 fail\n- [x] [build] `sh scripts/t.sh` expect: prints 0 fail");
});

test("live and after items are not executed and never passed; with an executed box passing they defer to the LIVEREADBACK child (CLOSEPASS1)", async () => {
	const { dir, sha } = await repo("pending");
	const br = fakeBr({ ...inReview("- [ ] [build] `sh scripts/t.sh` -> 16 pass 0 fail\n- [ ] [a] [live] `sh scripts/t.sh` -> 16 pass 0 fail\n- [ ] [after] `sh scripts/t.sh` -> 16 pass 0 fail"), parent: fixtureEpic.id }, { extraBeads: [fixtureEpic] });
	const res = await verifyFixture({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: br.env });
	expect(res.code).toBe("CLOSED");
	expect(res.replays.map(r => [r.index, r.letter, r.pass])).toEqual([[1, null, true], [2, "a", null], [3, null, null]]);
	expect(res.log).toContain("[a] PENDING live phase prerequisite unmet; not executed");
	expect(res.log).toContain("[3] PENDING after phase prerequisite unmet; not executed");
	expect(br.acts()[0]).toContain("--acceptance-criteria - [ ] [a] [live] `sh scripts/t.sh` -> 16 pass 0 fail\n- [ ] [after] `sh scripts/t.sh` -> 16 pass 0 fail --json");
	expect(br.acts()[2]).toBe("update kit-1 --check-acceptance 1 --actor Peer");
	expect(br.state().status).toBe("closed");
	expect(br.state(res.child)).toMatchObject({ status: "open", parent: fixtureEpic.id, acceptance_criteria: "- [ ] [a] [live] `sh scripts/t.sh` -> 16 pass 0 fail\n- [ ] [after] `sh scripts/t.sh` -> 16 pass 0 fail" });
});

test("a failed phase-only expectation stays REWORK even when the command exits 0", async () => {
	const { dir, sha } = await repo("phaseonlyrework");
	const br = fakeBr(inReview("- [ ] [build] `sh scripts/t.sh` -> 99 pass"));
	const res = await verifyFixture({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: br.env });
	expect(res.code).toBe("REWORK");
	expect(res.replays.map(r => [r.index, r.pass])).toEqual([[1, false]]);
});

test("[v] verification notes stay skipped even when they carry a phase", async () => {
	const { dir, sha } = await repo("vskip");
	const br = fakeBr({ ...inReview("- [ ] [a] [landed] `sh scripts/t.sh` -> 16 pass 0 fail\n- [ ] [v] [live] Verification: a non-author replays the original command."), parent: fixtureEpic.id }, { extraBeads: [fixtureEpic] });
	const res = await verifyFixture({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: br.env });
	expect(res.code).toBe("CLOSED");
	expect(res.replays.map(r => [r.index, r.letter, r.pass])).toEqual([[1, "a", true]]);
});

test("planted: an unknown export sha fails closed as UNKNOWN with no replays and no acts", async () => {
	const { dir } = await repo("badexport");
	const br = fakeBr(inReview("- [ ] [a] [landed] `sh scripts/t.sh` -> 16 pass 0 fail"));
	const res = await verifyFixture({ bead: "kit-1", exportSha: "deadbeef".repeat(5).slice(0, 40), repo: dir, actor: "Peer", env: br.env });
	expect(res.code).toBe("UNKNOWN");
	expect(res.replays).toEqual([]);
	expect(res.acts).toEqual([]);
	expect(br.acts()).toEqual([]);
});

/* REPLAYBR1 (ompkit-t7cn7.21): real-tracker fixtures for the per-run read-only
   replay barrier. These use the production br binary and real trackers in
   owned scratch, never the fake br above and never the shared K tracker. */

/** A second tracker bound inside the code repo itself (the same-repo control). */
async function trackerInRepo(cdir: string): Promise<{ dir: string; db: string }> {
	const env = { ...process.env } as Record<string, string>;
	delete env.BEADS_DB;
	const r = await brun(["init", "--db", join(cdir, ".beads", "beads.db")], cdir, env);
	if (r.rc !== 0) throw new Error(`in-repo init -> ${r.rc}: ${r.out}`);
	return { dir: cdir, db: join(cdir, ".beads", "beads.db") };
}

test("BRINITPIN1 verify tracker init leaves ancestor tracker unchanged; unpinned native control changes it", async () => {
	const parent = await createParentTracker(base, "br-init-parent");
	const before = parent.snapshot();
	await tracker(base, join("br-init-parent", "nested", "child"));
	expect(parent.snapshot()).toEqual(before);
	const negative = await runUnpinnedInitControl(base, "verify-negative");
	expect(negative.rc).toBe(0);
	expect(negative.parentChanged).toBe(true);
	expect(negative.newLocks.length).toBeGreaterThan(0);
});

const REPLAY_DESC = "WHAT: owned replay-barrier fixture.\n\nWHY: proves the per-run read-only dispatch admits intended reads and refuses production writes.\n\n## Pitfalls\n- a production tracker write must stay refused";

/** Description, acceptance, label, per-box ticks and the in_review transition. */
async function shapeBead(t: { dir: string; db: string }, id: string, ac: string): Promise<void> {
	const shaped = await brun(["update", id, "--description", REPLAY_DESC, "--acceptance", ac, "--add-label", "kind:fix"], t.dir, trackerEnv(t));
	if (shaped.rc !== 0) throw new Error(`shape -> ${shaped.rc}: ${shaped.out}`);
	await readyBead(t, id, ac);
}

/** shapeBead for acceptance that does not name its own bead: the fields go in the create act. */
async function shapedBead(t: { dir: string; db: string }, title: string, ac: string): Promise<string> {
	const id = await createBead(t, title, ["--description", REPLAY_DESC, "--acceptance-criteria", ac, "--labels", "kind:fix"]);
	await readyBead(t, id, ac);
	return id;
}

async function readyBead(t: { dir: string; db: string }, id: string, ac: string): Promise<void> {
	const env = trackerEnv(t);
	const n = ac.split("\n").filter(l => l.trim().startsWith("- [")).length;
	// One tick act for every box: the same end state as per-box ticks, one br write instead of n.
	const ticked = await brun(["update", id, "--check-acceptance", Array.from({ length: n }, (_, i) => i + 1).join(",")], t.dir, env);
	if (ticked.rc !== 0) throw new Error(`tick 1-${n} -> ${ticked.rc}: ${ticked.out}`);
	const ready = await brun(["update", id, "--status", "in_review", "--transition-comment", "fixture ready", "--actor", "tester"], t.dir, env);
	if (ready.rc !== 0) throw new Error(`in_review -> ${ready.rc}: ${ready.out}`);
}

function snap(t: { dir: string }): string {
	return readFileSync(join(t.dir, ".beads", "issues.jsonl"), "utf8");
}

test("REPLAYBR1 AC1: intended tracker reads admitted while exact code export replays its probe; explicitly bound and same-repo reads admitted", async () => {
	const { dir: cdir, sha } = await repo("barrier-pos", {}, true);
	const t = await sharedTracker(base, "replay-t");
	const envT = trackerEnv(t);
	const id = await createBead(t, "barrier positive probe");
	const tin = await trackerInRepo(cdir);
	const idin = await createBead(tin, "same-repo probe");
	const ac = `- [ ] [a] [build] computed behavior probe: \`sh scripts/probe.sh\` -> probe 5050 ok\n- [ ] [b] [build] admitted explicit read: \`br --db "${t.db}" show ${id} --json\` -> ${id}\n- [ ] [c] [build] admitted explicitly bound read: \`BEADS_DB="${t.db}" br show ${id} --json\` -> ${id}\n- [ ] [d] [build] admitted same-repo read: \`br --db "${tin.db}" show ${idin} --json\` -> ${idin}`;
	await shapeBead(t, id, ac);
	const before = snap(t);
	const beforeHash = stateHash(t);
	const res = await verifyFixture({ bead: id, exportSha: sha, repo: cdir, actor: "Peer", env: envT, dryRun: true, family: "same (bun)", lesson: "replay-barrier fixture" });
	expect(res.code).toBe("DRY_RUN");
	expect(res.replays.map(r => [r.letter, r.pass])).toEqual([["a", true], ["b", true], ["c", true], ["d", true]]);
	expect(res.log).toContain("exported " + sha);
	expect(snap(t)).toBe(before);
	expect(stateHash(t)).toBe(beforeHash);
});

test("REPLAYBR1 AC2: ordinary, env-stripped and inherited writes refused with the marker; T unchanged; owned write admitted; neutralization makes it fail", async () => {
	const { dir: cdir, sha } = await repo("barrier-neg");
	const t = await sharedTracker(base, "replay-t");
	const envT = trackerEnv(t);
	const id = await createBead(t, "barrier negative probe");
	const ac = `- [ ] [a] [build] ordinary explicit write refused: \`br --db "${t.db}" update ${id} --add-label probe-label\` -> rc 77 and prints READONLY_TRACKER\n- [ ] [b] [build] env-stripped write refused: \`env -u BEADS_DB br update ${id} --add-label probe-label\` -> rc 77 and prints READONLY_TRACKER\n- [ ] [c] [build] implicit inherited write refused: \`br update ${id} --add-label probe-label\` -> rc 77 and prints READONLY_TRACKER\n- [ ] [d] [build] admitted owned write: \`br --db "$OWNED_TRACKER_DB" create "owned probe"\` -> Created\n- [ ] [e] [build] owned readback: \`br --db "$OWNED_TRACKER_DB" list --json\` -> owned probe\n- [ ] [f] [build] export executes the computed behavior probe: \`sh scripts/probe.sh\` -> probe 5050 ok`;
	await shapeBead(t, id, ac);
	const before = snap(t);
	const beforeHash = stateHash(t);
	const beforeShow = (await brun(["show", id, "--json"], t.dir, envT)).out;
	const res = await verifyFixture({ bead: id, exportSha: sha, repo: cdir, actor: "Peer", env: envT, dryRun: true, family: "same (bun)", lesson: "replay-barrier fixture" });
	expect(res.code).toBe("DRY_RUN");
	expect(res.replays.map(r => [r.letter, r.pass])).toEqual([["a", true], ["b", true], ["c", true], ["d", true], ["e", true], ["f", true]]);
	expect(res.log).toContain("READONLY_TRACKER");
	expect(snap(t)).toBe(before);
	expect(stateHash(t)).toBe(beforeHash);
	expect((await brun(["show", id, "--json"], t.dir, envT)).out).toBe(beforeShow);
	const causalEnv = { ...process.env, BEADS_DB: t.db } as Record<string, string>;
	const causal = await brun(["update", id, "--add-label", "causal-proof"], t.dir, causalEnv);
	expect(causal.rc).toBe(0);
	expect(causal.out).toContain("Updated");
	expect((await brun(["show", id, "--json"], t.dir, causalEnv)).out).toContain("causal-proof");
});

test("REPLAYBR1 owned tracker init leaves its nearest ancestor tracker unchanged", async () => {
	const { dir: cdir, sha } = await repo("owned-init-project");
	const t = await sharedTracker(base, "replay-t");
	const ac = `- [ ] [a] [build] admitted owned write: \`br --db "$OWNED_TRACKER_DB" create "owned probe"\` -> Created`;
	const id = await shapedBead(t, "owned replay init", ac);
	const parent = await createParentTracker(base, "owned-init-parent");
	const before = parent.snapshot();
	const previous = process.env.GRADE_WAVE_SCRATCH;
	process.env.GRADE_WAVE_SCRATCH = parent.dir;
	try {
		const res = await verifyFixture({ bead: id, exportSha: sha, repo: cdir, actor: "Peer", env: trackerEnv(t), dryRun: true, family: "same (bun)", lesson: "owned-init fixture" });
		expect(res.code).toBe("DRY_RUN");
		expect(res.replays.map(replay => [replay.letter, replay.pass])).toEqual([["a", true]]);
		expect(parent.snapshot()).toEqual(before);
	} finally {
		if (previous === undefined) delete process.env.GRADE_WAVE_SCRATCH;
		else process.env.GRADE_WAVE_SCRATCH = previous;
	}
});

test("VERIFYENV1: missing linked OMP identity preserves review state and acceptance; an assertion failure still becomes REWORK", async () => {
	const { dir: cdir, sha } = await repo("verifyenv-runtime");
	const runtimeTest = join(import.meta.dir, "kit-flywheel-guard-runtime.test.ts").replaceAll("'", "'\\''");
	const t = await sharedTracker(base, "replay-t");
	const ac = "- [ ] [a] [build] `bun test '" + runtimeTest + "' -t 'linked OMP plugin'` -> 1 pass 0 fail";
	const id = await shapedBead(t, "linked runtime environment", ac);
	const before = await row(t, id);
	const res = await verifyFixture({
		bead: id, exportSha: sha, repo: cdir, actor: "Peer", lesson: "environment classification fixture",
		env: { ...trackerEnv(t), OMP_BIN: join(base, "missing-omp-launcher") },
	});
	expect(res.code).toBe("ENVIRONMENT");
	expect(res.ok).toBe(false);
	expect(res.log).toContain("OMP_BIN launcher cannot be resolved");
	const after = await row(t, id);
	expect(after.status).toBe(before.status);
	expect(after.acceptance_criteria).toBe(before.acceptance_criteria);
	expect(after.labels).toEqual(before.labels);
	expect(res.acts).toEqual([]);
	// A broken ambient override alone cannot turn an unrelated product failure into an environment refusal.
	const broken = await shapedBead(t, "actual assertion failure", "- [ ] [a] [build] `bun -e 'import { strict as assert } from \"node:assert\"; assert.equal(2 + 2, 5)'` -> prints PASS");
	const failed = await verifyFixture({
		bead: broken, exportSha: sha, repo: cdir, actor: "Peer", lesson: "assertion classification fixture",
		env: { ...trackerEnv(t), OMP_BIN: join(base, "missing-omp-launcher") },
	});
	expect(failed.code).toBe("REWORK");
	expect((await row(t, broken)).status).toBe("rework");
	expect(failed.log).toContain("AssertionError");
	// A command can report both a missing environment prerequisite and a real assertion defect.
	const mixed = await shapedBead(t, "environment and assertion failure", "- [ ] [a] [build] `bun test '" + runtimeTest + "' -t 'linked OMP plugin'; bun -e 'import { strict as assert } from \"node:assert\"; assert.equal(2 + 2, 5)'` -> prints PASS");
	const mixedFailure = await verifyFixture({
		bead: mixed, exportSha: sha, repo: cdir, actor: "Peer", lesson: "mixed failure fixture",
		env: { ...trackerEnv(t), OMP_BIN: join(base, "missing-omp-launcher") },
	});
	expect(mixedFailure.code).toBe("REWORK");
	expect((await row(t, mixed)).status).toBe("rework");
	expect(mixedFailure.log).toContain("AssertionError");
}, fixtureDeadlineS(120) * 1_000);

test("VERIFYSCRATCH1: a replay's fixture tracker under $GRADE_WAVE_SCRATCH is admitted by the read-only br; outside the verify root it is still refused; planted: without the variable the same fixture is refused", async () => {
	const outside = testBase("verifyscratch-outside");
	const cdir = join(base, "verifyscratch");
	mkdirSync(join(cdir, "scripts"), { recursive: true });
	// grade_wave.py --selftest's shape: fixtures under GRADE_WAVE_SCRATCH when set, else a sibling dir of its own.
	writeFileSync(join(cdir, "scripts", "fx.sh"), [
		"#!/bin/sh",
		"set -eu",
		"root=\"${GRADE_WAVE_SCRATCH:-$1}\"",
		"d=\"$root/grade_wave_selftest.fx.$$\"",
		"mkdir -p \"$d\"",
		"cd \"$d\"",
		"br init",
		"created=$(br create \"verify scratch fixture\" --acceptance-criteria \"- [ ] fixture\" --silent --no-auto-import --no-auto-flush --actor selftest)",
		"listed=$(br show \"$created\" --json)",
		"case \"$listed\" in *\"verify scratch fixture\"*) ;; *) printf '%s\\n' \"$listed\"; exit 10;; esac",
		"printf '%s\\n' FIXTURE_OK",
	].join("\n") + "\n");
	await sh(["git", "init", "-q"], cdir);
	await sh(["git", "-c", "user.name=t", "-c", "user.email=t@x", "add", "-A"], cdir);
	await sh(["git", "-c", "user.name=t", "-c", "user.email=t@x", "commit", "-q", "-m", "fixture [test]"], cdir);
	await publishHead(cdir, "verify-scratch");
	const sha = (await sh(["git", "rev-parse", "HEAD"], cdir)).trim();
	const t = await sharedTracker(base, "replay-t");
	const ac = [
		`- [ ] [a] [build] selftest fixture under the verify scratch is admitted: \`sh scripts/fx.sh ${outside}\` -> prints FIXTURE_OK`,
		`- [ ] [b] [build] the same fixture outside the verify root is refused: \`mkdir -p ${outside}/direct && cd ${outside}/direct && br init --db ${outside}/direct/.beads/beads.db\` -> rc 77 and prints READONLY_TRACKER`,
		`- [ ] [c] [build] planted: with GRADE_WAVE_SCRATCH removed the first fixture is refused: \`env -u GRADE_WAVE_SCRATCH sh scripts/fx.sh ${outside}\` -> rc 77 and prints READONLY_TRACKER`,
	].join("\n");
	const id = await shapedBead(t, "verify scratch probe", ac);
	const beforeHash = stateHash(t);
	const res = await verifyFixture({ bead: id, exportSha: sha, repo: cdir, actor: "Peer", env: trackerEnv(t), dryRun: true, family: "same (bun)", lesson: "scratch boundary fixture" });
	expect(res.code).toBe("DRY_RUN");
	expect(res.replays.map(r => [r.letter, r.pass, r.detail.split(";")[0]])).toEqual([
		["a", true, "output contains \"FIXTURE_OK\""],
		["b", true, "rc 77"],
		["c", true, "rc 77"],
	]);
	expect(res.replays.slice(1).map(r => [r.rc, r.detail])).toEqual([
		[77, 'rc 77; output contains "READONLY_TRACKER"'],
		[77, 'rc 77; output contains "READONLY_TRACKER"'],
	]);
	expect(existsSync(join(outside, "direct", ".beads", "beads.db"))).toBe(false);
	expect(stateHash(t)).toBe(beforeHash);
}, fixtureDeadlineS(30) * 1_000);

/** br's own close policy, as the omp-kit tracker runs it: a close needs every acceptance box ticked and one reviewer. */
const CLOSE_POLICY = [
	"workflow:", "  strict: true", "  statuses: [open, in_progress, in_review, rework, blocked, deferred, closed]", "  transitions:",
	"    initial: [open]", "    open: [in_progress, blocked, deferred, closed]", "    in_progress: [in_review, open, blocked, deferred]",
	"    in_review: [closed, rework]", "    rework: [in_progress, in_review, open]", "    blocked: [open, in_progress]", "    deferred: [open]", "    closed: [open]",
	"  required_fields:", "    \"open -> in_progress\": [acceptance_criteria_present]", "    in_review: [acceptance_criteria_present, transition_comment]",
	"    closed: [acceptance_criteria, transition_comment]", "  gates:", "    \"in_review -> closed\":", "      require_all:", "        - min_reviewers: 1",
	"    \"open -> closed\":", "      require_all:", "        - min_reviewers: 1", "",
].join("\n");

async function policyTracker(name: string): Promise<{ dir: string; db: string }> {
	const t = await tracker(base, name);
	writeFileSync(join(t.dir, ".beads", "policy.yaml"), CLOSE_POLICY);
	return t;
}

/** A bead Author built and moved to in_review under the policy, its boxes unticked, optionally under `parent`. */
async function reviewBead(t: { dir: string; db: string }, title: string, ac: string, parent?: string): Promise<string> {
	const env = trackerEnv(t);
	const id = await createBead(t, title, ["--description", "WHAT: closepass fixture.\n\nWHY: proves verify closes done work under the real close policy.", "--acceptance-criteria", ac, "--assignee", "Author", ...(parent ? ["--parent", parent] : [])]);
	for (const args of [
		["update", id, "--status", "in_progress", "--actor", "Author"],
		["update", id, "--status", "in_review", "--transition-comment", "fixture ready", "--actor", "Author"],
	]) {
		const r = await brun(args, t.dir, env);
		if (r.rc !== 0) throw new Error(`${args.slice(0, 3).join(" ")} -> ${r.rc}: ${r.out}`);
	}
	return id;
}

const BUILD_BOXES = "- [ ] [a] [build] `sh scripts/t.sh` -> 16 pass 0 fail\n- [ ] [b] [build] `sh scripts/t.sh` -> prints 0 fail";

test("CLOSEPASS1: two passing [build] boxes and an unticked [live] box close under br's real policy with no --force; box 3 moves word for word into one open live-readback child of the bead's active parent, related to it and named in the close reason; an all-[live] bead is refused ACCEPTANCE_NOT_REPLAYABLE into needs-intake", async () => {
	const code = await repo("closepass");
	const t = await policyTracker("closepass-t");
	const env = trackerEnv(t);
	const live = "- [ ] [c] [live] on the installed kit `sh scripts/t.sh` -> 16 pass";
	const ac = `${BUILD_BOXES}\n${live}`;
	// Planted negative: closing the old way (tick the run boxes, leave box 3 in the parent) is refused by br itself.
	const planted = await reviewBead(t, "closepass planted", ac);
	expect((await brun(["update", planted, "--check-acceptance", "1,2", "--actor", "Peer"], t.dir, env)).rc).toBe(0);
	expect((await brun(["gate", "report", planted, "--gate", "min_reviewers", "--provider", "reviewer:Peer", "--status", "pass", "--to", "closed", "--actor", "Peer"], t.dir, env)).rc).toBe(0);
	const refused = await brun(["close", planted, "--reason", "r", "--transition-comment", "c", "--actor", "Peer"], t.dir, env);
	expect(refused.rc).toBe(4);
	expect(refused.out).toContain("unchecked item(s) remain");
	const epic = await createBead(t, "closepass epic");
	const id = await reviewBead(t, "closepass parent", ac, epic);
	const res = await verifyFixture({ bead: id, exportSha: code.sha, repo: code.dir, actor: "Peer", env, family: "same (bun)", lesson: "close-policy fixture" });
	expect(res.code).toBe("CLOSED");
	expect(res.acts.flat()).not.toContain("--force");
	const parent = await row(t, id);
	const child = await row(t, res.child!);
	expect(parent.status).toBe("closed");
	expect(parent.acceptance_criteria).toBe(BUILD_BOXES.replaceAll("- [ ]", "- [x]"));
	expect(parent.description).toContain(`## Original acceptance (before omp-kit verify moved [c] to ${res.child})\n${ac}`);
	expect(JSON.stringify(parent)).toContain(`deferred [c] to ${res.child} (LIVEREADBACK, child of ${epic}, related to ${id})`);
	expect(child).toMatchObject({ status: "open", acceptance_criteria: live, parent: epic, labels: [LIVE_READBACK_LABEL] });
	expect(child.description).toContain("Verified title: closepass parent");
	expect(child.dependencies).toContainEqual(expect.objectContaining({ id, dependency_type: "related" }));
	expect((await row(t, epic)).status).toBe("open");
	const allLive = await reviewBead(t, "closepass all live", live);
	const pending = await verifyFixture({ bead: allLive, exportSha: code.sha, repo: code.dir, actor: "Peer", env, family: "same (bun)", lesson: "needs-spec fixture" });
	expect(pending.code).toBe("ACCEPTANCE_NOT_REPLAYABLE");
	expect(pending.child).toBeUndefined();
	expect(pending.acts).toEqual([["br", "update", allLive, "--add-label", "needs-intake", "--actor", "Peer"]]);
	expect(await row(t, allLive), pending.log).toMatchObject({ status: "in_review", labels: ["needs-intake"] });
	const children = JSON.parse((await brun(["list", "--status", "all", "--label", LIVE_READBACK_LABEL, "--limit", "0", "--json"], t.dir, env)).out) as { issues?: unknown[] } | unknown[];
	expect((Array.isArray(children) ? children : children.issues ?? []).length).toBe(1);
}, fixtureDeadlineS(120) * 1_000);
test("READBACKREUSE1: a retry reuses the open LIVEREADBACK child an earlier failed attempt left, never a second child", async () => {
	const code = await repo("readback-reuse");
	const t = await policyTracker("readback-reuse-t");
	const env = trackerEnv(t);
	const live = "- [ ] [c] [live] on the installed kit `sh scripts/t.sh` -> 16 pass";
	const epic = await createBead(t, "reuse epic");
	const id = await reviewBead(t, "reuse parent", `${BUILD_BOXES}\n${live}`, epic);
	// The child a verify created before a later act failed (2026-11-10: ompkit-1ra0d.68 -> .91).
	const left = await createBead(t, "LIVEREADBACK: reuse parent", [
		"-t", "task", "-l", LIVE_READBACK_LABEL, "--parent", epic, "--deps", `related:${id}`, "--acceptance-criteria", live,
		"--description", `WHAT: read back the boxes omp-kit verify deferred when it closed ${id} on export ${code.sha}: live proof.`,
	]);
	const res = await verifyFixture({ bead: id, exportSha: code.sha, repo: code.dir, actor: "Peer", env, family: "same (bun)", lesson: "reuse fixture" });
	expect(res.code, res.log).toBe("CLOSED");
	expect(res.child).toBe(left);
	expect(JSON.stringify(await row(t, id))).toContain(`deferred [c] to ${left} (LIVEREADBACK`);
	const children = JSON.parse((await brun(["list", "--status", "all", "--label", LIVE_READBACK_LABEL, "--limit", "0", "--json"], t.dir, env)).out) as { issues?: unknown[] } | unknown[];
	expect((Array.isArray(children) ? children : children.issues ?? []).length).toBe(1);
	expect(await row(t, left)).toMatchObject({ status: "open", acceptance_criteria: live });
}, fixtureDeadlineS(120) * 1_000);
test("VERIFYSCRATCH1.exportroot: the export carries var/agent-tmp (gitignored, so absent from git archive) and KITLIB_TMP_ROOT names it; planted: without the dir kitlib scratch under the repo root fails NotADirectoryError", async () => {
	const dir = join(base, "exportroot");
	mkdirSync(join(dir, "scripts"), { recursive: true });
	writeFileSync(join(dir, "scripts", "kitlib_tmp.py"), readFileSync(join(import.meta.dir, "..", "..", "scripts", "kitlib_tmp.py")));
	writeFileSync(join(dir, ".gitignore"), "var/\n");
	await sh(["git", "init", "-q"], dir);
	await sh(["git", "-c", "user.name=t", "-c", "user.email=t@x", "add", "-A"], dir);
	await sh(["git", "-c", "user.name=t", "-c", "user.email=t@x", "commit", "-q", "-m", "fixture [test]"], dir);
	await publishHead(dir, "exportroot");
	const sha = (await sh(["git", "rev-parse", "HEAD"], dir)).trim();
	const scratch = "python3 -c 'import sys; sys.path.insert(0, \"scripts\"); import kitlib_tmp; print(\"scratch\", kitlib_tmp.owned_tmp(\"replay\", root=\"var/agent-tmp\").path)'";
	const br = fakeBr(inReview([
		`- [ ] [a] [build] kitlib scratch under the export root: \`${scratch}\` -> prints var/agent-tmp/replay`,
		"- [ ] [b] [build] KITLIB_TMP_ROOT names that dir: `python3 -c 'import os; print(os.path.isdir(os.environ[\"KITLIB_TMP_ROOT\"]), os.environ[\"KITLIB_TMP_ROOT\"].endswith(\"/export/var/agent-tmp\"))'` -> prints True True",
		`- [ ] [c] [build] planted: without the dir the same call fails: \`rmdir var/agent-tmp && ${scratch}\` -> rc 1 and prints NotADirectoryError`,
	].join("\n")));
	const res = await verifyFixture({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: br.env, dryRun: true });
	expect(res.code).toBe("DRY_RUN");
	expect(res.replays.map(r => [r.letter, r.pass])).toEqual([["a", true], ["b", true], ["c", true]]);
	expect(br.acts()).toEqual([]);
});

test("VERIFYHANDOFFSTATE1: active work on an unpublished export is refused before replay; publication and the author handoff enable the same export", async () => {
	const marker = join(base, "handoff-state-replay");
	// Its own repo: the active-work refusal needs an export that is not on origin/main (VERIFYBLOCKED1 closes a landed one), and the test publishes it later.
	const code = await repo("handoff-state", {
		"entered.sh": "#!/bin/sh\nprintf entered > \"$VERIFYHANDOFFSTATE1_MARKER\"\nprintf '16 pass\\n0 fail\\n'\n",
	}, true);
	writeFileSync(join(code.dir, "unpublished.txt"), "unpublished work [test]\n"); await sh(["git", "-c", "user.name=t", "-c", "user.email=t@x", "add", "unpublished.txt"], code.dir); await sh(["git", "-c", "user.name=t", "-c", "user.email=t@x", "commit", "-q", "-m", "unpublished [test]"], code.dir); // non-empty so hashPatch (cd272a28) has a patch-id to bind; root file matches no change class
	const unpublished = (await sh(["git", "rev-parse", "HEAD"], code.dir)).trim();
	expect(unpublished).not.toBe(code.sha);
	const t = await policyTracker("handoff-state-t");
	const env = { ...trackerEnv(t), VERIFYHANDOFFSTATE1_MARKER: marker };
	const acceptance = "- [ ] [a] [build] `sh scripts/entered.sh` -> 16 pass 0 fail";
	const id = await createBead(t, "handoff state", [
		"--description", "WHAT: verify handoff state fixture.\n\nWHY: active work must hand off before a non-author closes it.",
		"--acceptance-criteria", acceptance, "--assignee", "Author",
	]);
	const start = await brun(["update", id, "--status", "in_progress", "--actor", "Author"], t.dir, env);
	expect(start.rc, start.out).toBe(0);
	const before = await row(t, id);
	const invoke = () => run([
		"bun", "run", "--silent", cliPath, "verify", id, "--export", unpublished,
		"--project", code.dir, "--actor", "Peer", "--lesson", "handoff state fixture", "--lesson-class", "UNPROVEN_GUARD", "--lesson-target", "NONE: fixture lesson records no code target", "--json",
	], { cwd: code.dir, deadline_s: fixtureDeadlineS(30), env });
	const refused = await invoke();
	const refusal = JSON.parse(new TextDecoder().decode(refused.stdout));
	expect(refused.rc).toBe(2);
	expect(refusal.data.overall).toBe("NOT_IN_REVIEW");
	expect(refusal.data.log).toContain("in_review handoff");
	expect(refusal.data.replays).toEqual([]);
	expect(refusal.data.acts).toEqual([]);
	expect(existsSync(marker)).toBe(false);
	expect(await row(t, id)).toEqual(before);

	await sh(["git", "push", "-q", "origin", "HEAD:main"], code.dir);

	const handoff = await brun([
		"update", id, "--status", "in_review", "--transition-comment", "fixture author handoff", "--actor", "Author",
	], t.dir, env);
	expect(handoff.rc, handoff.out).toBe(0); approveFixture(id, acceptance, code.dir, unpublished);
	const passed = await invoke();
	const result = JSON.parse(new TextDecoder().decode(passed.stdout));
	expect(passed.rc, new TextDecoder().decode(passed.stderr)).toBe(0);
	expect(result.data.overall).toBe("CLOSED");
	expect(result.data.replays).toHaveLength(1);
	expect(result.data.replays[0].pass).toBe(true);
	expect(readFileSync(marker, "utf8")).toBe("entered");
	const after = await row(t, id);
	expect(after.status).toBe("closed");
	expect(after.acceptance_criteria).toBe(acceptance.replace("- [ ]", "- [x]"));
}, fixtureDeadlineS(90) * 1_000);

for (const ambient of ["", "WrongVerifier"]) {
	test(`VERIFYDEPS1 explicit live actor reaches the nested native self-close guard with ambient ${JSON.stringify(ambient)}`, async () => {
		const { dir, sha } = await repo(`live-actor-${ambient || "unset"}`);
		const t = await sharedTracker(base, "replay-t");
		const nested = await shapedBead(t, "nested author-owned bead", "- [ ] [a] [build] `sh scripts/t.sh` -> 0 fail");
		const assigned = await brun(["update", nested, "--assignee", "Peer", "--actor", FIXTURE_AGENT], t.dir, trackerEnv(t));
		expect(assigned.rc, assigned.out).toBe(0);
		const probe = join(dir, "scripts", "actor-probe.ts");
		writeFileSync(probe, `
import { strict as assert } from "node:assert";
import { run } from ${JSON.stringify(join(import.meta.dir, "..", "..", "src", "kitlib", "run.ts"))};
const result = await run(${JSON.stringify(["bun", cliPath, "verify", nested, "--export", sha, "--project", dir, "--dry-run", "--json"])}, {
	cwd: ${JSON.stringify(dir)}, env: process.env as Record<string, string>, deadline_s: 30,
});
const body = JSON.parse(new TextDecoder().decode(result.stdout));
assert.equal(body.data.overall, "DRY_RUN", JSON.stringify(body));
`);
		const live = await shapedBead(t, "live nested verifier", "- [ ] [a] [live] `bun scripts/actor-probe.ts` -> rc 0");
		const opened = await brun(["update", live, "--uncheck-acceptance", "1", "--assignee", "Author", "--actor", FIXTURE_AGENT], t.dir, trackerEnv(t));
		expect(opened.rc, opened.out).toBe(0);
		const before = await row(t, live);
		const nestedBefore = await row(t, nested);
		const result = await liveReadback({
			bead: live, repo: dir, trackerRepo: t.dir, actor: "Peer", lesson: "bind the explicit actor only to its read-only replay",
			env: { ...trackerEnv(t), AGENT_NAME: ambient }, dryRun: true,
		});
		expect(result.ok, result.log).toBe(true);
		expect(result.replays.map(replay => [replay.pass, replay.rc])).toEqual([[true, 0]]);
		expect(await row(t, live)).toEqual(before);
		expect(await row(t, nested)).toEqual(nestedBefore);
	}, fixtureDeadlineS(90) * 1000);
}
test("CLOSEAUTHOR1: preflight close and verify refuse a verifier, parent seat, session or closer matching the writers of bead-trailer commits; another seat passes", async () => {
	const repoDir = join(base, "closeauthor1"); mkdirSync(repoDir, { recursive: true }); await sh(["git", "init", "-q"], repoDir);
	await sh(["git", "-c", "user.name=t", "-c", "user.email=t@x", "commit", "-q", "--allow-empty", "-m", "fixture [test]", "-m", "Bead: kit-1", "-m", "Agent: AuthorSeat", "-m", "Builder-Session: sess-1"], repoDir);
	const sha = (await sh(["git", "rev-parse", "HEAD"], repoDir)).trim(); const bead = { id: "kit-1", status: "in_review", assignee: "Assignee", created_by: "Creator", updated_at: "2026-12-30T00:00:00Z", labels: [], acceptance_criteria: "- [x] [a] [build] `true` -> rc 0" };
	const codes = async (actor: string, verifier?: { label: string; parent: string; session?: string }) => (await preflightBead("close", repoDir, "kit-1", { actor, env: {}, verifier, read: async (args: string[]) => args[0] === "show" ? [bead] : args[0] === "gate" ? { issue_id: "kit-1", current_status: "in_review", gated_transitions: [] } : [] })).findings.filter((f: { blocking: boolean }) => f.blocking).map((f: { code: string }) => f.code);
	expect(await codes("Recorder", { label: "Bg", parent: "AuthorSeat", session: "sess-other" })).toContain("PARENT_IS_AUTHOR"); expect(await codes("Recorder", { label: "AuthorSeat", parent: "Other", session: "sess-other" })).toContain("LABEL_IS_AUTHOR");
	expect(await codes("Recorder", { label: "Bg", parent: "Other", session: "sess-1" })).toContain("SESSION_IS_AUTHOR"); expect(await codes("AuthorSeat")).toContain("ACTOR_IS_AUTHOR");
	expect(await codes("Recorder", { label: "Bg", parent: "Other", session: "sess-other" })).toEqual([]);
	const br = fakeBr({ ...bead, acceptance_criteria: "- [ ] [a] [build] `sh scripts/t.sh` -> 16 pass 0 fail" });
	const res = await verifyBead({ bead: "kit-1", exportSha: sha, repo: repoDir, actor: "Recorder", env: br.env, verifier: { label: "Bg", parent: "AuthorSeat", session: "sess-other" } }); expect(res.code).toBe("PARENT_IS_AUTHOR"); expect(res.acts).toEqual([]); expect(res.replays).toEqual([]);
});

// LIVEREADBACKBIND1 (ompkit-livereadbackbind1-brp0u): the canonical checkout links its .beads at the tracker it
// uses, and the bind refused every link, so no live readback could run from the repository everyone works in.
test("LIVEREADBACKBIND1 a .beads link to this checkout's own physical tracker binds and replays; a link to a directory that is not that tracker stays refused", async () => {
	const t = await sharedTracker(base, "bind-phys");
	const linked = join(base, "bind-linked");
	mkdirSync(linked, { recursive: true });
	symlinkSync(join(t.dir, ".beads"), join(linked, ".beads"));
	const { dir } = await repo("bind-code");
	const child = await shapedBead(t, "live readback through a linked tracker", "- [ ] [a] [live] `sh scripts/t.sh` -> 0 fail");
	const opened = await brun(["update", child, "--uncheck-acceptance", "1", "--assignee", "Author", "--actor", FIXTURE_AGENT], t.dir, trackerEnv(t));
	expect(opened.rc, opened.out).toBe(0);
	const before = await row(t, child);
	const bound = await liveReadback({ bead: child, repo: dir, trackerRepo: linked, actor: "Peer", dryRun: true, env: { ...trackerEnv(t) } });
	expect(bound.code, bound.log).not.toBe("TRACKER_UNBOUND");
	expect(bound.replays.map(replay => [replay.pass, replay.rc])).toEqual([[true, 0]]);
	expect(await row(t, child)).toEqual(before);
	// A link whose target holds no readable tracker is still refused before any act.
	const unrelated = join(base, "bind-unrelated");
	mkdirSync(join(unrelated, "not-a-tracker"), { recursive: true });
	symlinkSync(join(unrelated, "not-a-tracker"), join(unrelated, ".beads"));
	const refused = await liveReadback({ bead: child, repo: dir, trackerRepo: unrelated, actor: "Peer", dryRun: true, env: { ...trackerEnv(t) } });
	expect(refused.code).toBe("TRACKER_UNBOUND");
	expect(refused.replays).toEqual([]);
	expect(await row(t, child)).toEqual(before);
	// br's other redirect spelling, `_beads`, is refused rather than guessed: every act would otherwise depend on
	// a path rebuilt from the tracker root instead of the `.beads` the checkout selected.
	const alt = await tracker(base, "bind-alt");
	renameSync(join(alt.dir, ".beads"), join(alt.dir, "_beads"));
	const altLinked = join(base, "bind-alt-linked");
	mkdirSync(altLinked, { recursive: true });
	symlinkSync(join(alt.dir, "_beads"), join(altLinked, ".beads"));
	const altRefused = await liveReadbackAll({ repo: dir, trackerRepo: altLinked, actor: "Peer", dryRun: true });
	expect(altRefused.log).toContain("TRACKER_UNBOUND");
	expect(altRefused.visited).toEqual([]);
	// A tracker whose metadata names another database is refused: the pinned acts would tick a file the
	// checkout's own br does not use.
	const skewed = await tracker(base, "bind-meta");
	writeFileSync(join(skewed.dir, ".beads", "metadata.json"), JSON.stringify({ database: "other.db" }));
	const skewedLinked = join(base, "bind-meta-linked");
	mkdirSync(skewedLinked, { recursive: true });
	symlinkSync(join(skewed.dir, ".beads"), join(skewedLinked, ".beads"));
	const metaRefused = await liveReadback({ bead: child, repo: dir, trackerRepo: skewedLinked, actor: "Peer", dryRun: true, env: { ...trackerEnv(skewed) } });
	expect(metaRefused.code).toBe("TRACKER_UNBOUND");
	expect(metaRefused.log).toContain("metadata names a database other than beads.db");
}, fixtureDeadlineS(90) * 1000);
