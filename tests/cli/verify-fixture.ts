/** Shared code-repository, fake-tracker and native-tracker helpers for verifier suites. */
import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join } from "node:path";
import { run } from "../../src/kitlib/run.ts";
import { ownedTmp, type OwnedTmp } from "../../src/kitlib/tmp.ts";
import { resolveRealBr } from "../../src/kitlib/readonly-br.ts";
import { changeIdentity, writeApproval } from "../../src/approval-binding.ts";
import { acceptanceDigest } from "../../src/self-replay-receipt.ts";
import { parseBoxes, verifyBead } from "../../src/verify.ts";
import type { VerifyInput, VerifyResult } from "../../src/verify.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

/**
 * AUTHORVERIFY1 (ompkit-az30ri): a close now rests on the reviewer's recorded approval, so a verifier fixture that
 * expects CLOSED records one for the bead's acceptance and the export's change identity. The record lands in the
 * fixture-owned state dir installFixtureIdentity bound (XDG_STATE_HOME), never the caller's.
 */
export function approveFixture(bead: string, acceptance: string, repoDir: string, sha: string, reviewer = "Reviewer"): void {
	const env = process.env as Record<string, string>;
	const identity = changeIdentity(repoDir, sha, env);
	if (identity === null) throw new Error(`approveFixture: cannot read ${sha} in ${repoDir}`);
	const written = writeApproval(env, {
		schema: 1, bead, export: identity.commit, tree: identity.tree, patch_sha256: identity.patch_sha256,
		acceptance_sha256: acceptanceDigest(parseBoxes(acceptance)), approved_classes: [...identity.classes],
		reviewer, time: new Date().toISOString(),
	});
	if (written === null) throw new Error("approveFixture: the fixture state dir is unusable");
}

let wrapperState: string | undefined;

/**
 * AUTHORVERIFY1: `verifyBead` for a fixture that expects a close. Reads the bead's acceptance from the fake tracker the
 * test bound, records the reviewer's approval for this export in a fixture state dir, then runs the real verify — the
 * fixture models the review that happened before the close instead of a production seam.
 */
export async function verifyFixture(input: VerifyInput): Promise<VerifyResult> {
	const env: Record<string, string> = { ...(input.env ?? {}) };
	// A dry run and a self-replay never close, so they write no approval (and read no change identity: a diff read on a
	// blobless partial-clone fixture lazily fetches the very blob the export refusal tests need missing).
	if (input.dryRun === true || input.selfReplay === true) return verifyBead({ ...input, env });
	// Prefer the suite's own state root so the attempt ledger and the approval record the verify call wrote are the
	// ones the test reads back through process.env; a suite with no fixture identity gets one owned directory.
	if (env.XDG_STATE_HOME === undefined || env.XDG_STATE_HOME === "") env.XDG_STATE_HOME = process.env.XDG_STATE_HOME && process.env.XDG_STATE_HOME !== "" ? process.env.XDG_STATE_HOME : (wrapperState ??= ownedTmp("verify-fixture-state").path);
	const bin = env.BR_REAL ?? "br";
	const shown = await run([bin, "show", input.bead, "--json"], { cwd: input.trackerRepo ?? input.repo, deadline_s: fixtureDeadlineS(30), env: { ...process.env, ...env } as Record<string, string> });
	if (shown.rc === 0) {
		try {
			const doc: unknown = JSON.parse(new TextDecoder().decode(shown.stdout));
			const row = (Array.isArray(doc) ? doc[0] : doc) as Record<string, unknown> | null;
			const acceptance = row !== null && typeof row === "object" && typeof row.acceptance_criteria === "string" ? row.acceptance_criteria : "";
			if (acceptance !== "") {
				const identity = changeIdentity(input.repo, input.exportSha, { ...process.env, ...env } as Record<string, string>);
				if (identity !== null) writeApproval({ ...process.env, ...env } as Record<string, string>, {
					schema: 1, bead: input.bead, export: identity.commit, tree: identity.tree, patch_sha256: identity.patch_sha256,
					acceptance_sha256: acceptanceDigest(parseBoxes(acceptance)), approved_classes: [...identity.classes],
					reviewer: "Reviewer", time: new Date().toISOString(),
				});
			}
		} catch { /* an unreadable fixture row leaves the close to refuse */ }
	}
	return verifyBead({ ...input, env });
}

// Bun can reuse this module after another test file cleans its owned directories.
// Cached repo and tracker paths are valid only for the suite that created them.
let suite: { scratch: OwnedTmp; caller: Map<string, string | undefined> } | undefined;

function fixtureBase(): string {
	if (!suite) throw new Error("verifier fixture used outside its suite");
	return suite.scratch.path;
}

/** VERIFYTESTENV1 (ompkit-fp72.120.16.277): the fixtures own their identity instead of inheriting the caller's.
 * A seat's PATH carries the pane br shim, which judges every real-br fixture write against the caller's
 * AGENT_NAME (BR_SHIM_ACTOR_MISMATCH / _IDENTITY_REQUIRED) and its Agent Mail reservations
 * (BR_SHIM_RESERVATION_UNKNOWN). Like mine.test.ts, drop every PATH entry whose br is a policy script, put a
 * fixture bin whose br is the official native br first, and bind AGENT_NAME to a fixture identity; each case
 * still names its own --actor. The caller's tracker selectors are dropped too: `omp-kit verify` replays with
 * BEADS_DIR bound to the caller's tracker, and native br then resolves every fixture `br init` to it
 * ("Already initialized at <caller>/.beads/beads.db"). Verification history is fixture-owned too:
 * tests must neither depend on nor append to the caller's attempt ledger. Restored after the file
 * so a shared-process suite sees the caller's env. */
const FIXTURE_AGENT = "VerifyFixture";
/** Tracker selectors and identity aliases read by native br (BEADS_*, BD_*, BR_AGENT_NAME, BR_OUTPUT_FORMAT),
 * scripts/br-shim.sh (BR_REAL) and src/ (BR_ACTOR, BR_BIN); each case passes its own explicitly. */
const INHERITED_SELECTORS = ["BEADS_DIR", "BEADS_DB", "BEADS_JSONL", "BEADS_CACHE_DIR", "BD_DB", "BD_DATABASE", "BR_REAL", "BR_BIN", "BR_ACTOR", "BR_AGENT_NAME", "BR_OUTPUT_FORMAT"] as const;
export function installFixtureIdentity(): void {
	if (suite) throw new Error("verifier fixture already active");
	const callerPath = process.env.PATH ?? "";
	const real = resolveRealBr(callerPath);
	if (!real.ok) throw new Error(real.reason);
	const scratch = ownedTmp("verify-lessons-test", { root: process.env.GRADE_WAVE_SCRATCH || undefined });
	const bin = join(scratch.path, "fixture-identity-bin");
	try {
		mkdirSync(bin);
		symlinkSync(real.path, join(bin, "br"));
	} catch (error) {
		scratch.cleanup();
		throw error;
	}
	const caller = new Map([...INHERITED_SELECTORS, "PATH", "AGENT_NAME", "XDG_STATE_HOME"].map(key => [key, process.env[key]] as const));
	suite = { scratch, caller };
	const shimDirs = new Set(real.skipped.map(p => dirname(p)));
	for (const key of INHERITED_SELECTORS) delete process.env[key];
	process.env.PATH = [bin, ...callerPath.split(delimiter).filter(dir => dir && !shimDirs.has(dir))].join(delimiter);
	process.env.AGENT_NAME = FIXTURE_AGENT;
	process.env.XDG_STATE_HOME = join(scratch.path, "state");
}
export function restoreFixtureIdentity(): void {
	if (!suite) return;
	const { scratch, caller } = suite;
	suite = undefined;
	sharedRepos.clear();
	sharedTrackers.clear();
	fakeBrCount = 0;
	for (const [key, value] of caller) {
		if (value === undefined) delete process.env[key]; else process.env[key] = value;
	}
	scratch.cleanup();
}

export async function sh(cmd: string[], cwd: string, env?: Record<string, string>): Promise<string> {
	// Always the live process.env: a spawn without env keeps selectors the file dropped in beforeAll.
	const r = await run(cmd, { cwd, deadline_s: fixtureDeadlineS(60), env: { ...process.env, ...(env ?? {}) } as Record<string, string> });
	if (r.rc !== 0) throw new Error(`${cmd.join(" ")} -> ${r.rc}: ${new TextDecoder().decode(r.stderr)}`);
	return new TextDecoder().decode(r.stdout);
}

/** A repo whose HEAD carries scripts/t.sh (prints `16 pass 0 fail`, exit 0) and scripts/bad.sh (exit 1).
 * verify only reads a code repo (fetch, archive, replay of read-only scripts), so one published repo per
 * script set is shared; `own` gives a caller that writes into the repo (a tracker inside it) its own. */
const sharedRepos = new Map<string, Promise<{ dir: string; sha: string }>>();
export function repo(name: string, extraScripts: Record<string, string> = {}, own = false): Promise<{ dir: string; sha: string }> {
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
	const dir = join(fixtureBase(), name);
	mkdirSync(join(dir, "scripts"), { recursive: true });
	writeFileSync(join(dir, "scripts", "t.sh"), "#!/bin/sh\necho ' 16 pass'\necho ' 0 fail'\n");
	writeFileSync(join(dir, "scripts", "bad.sh"), "#!/bin/sh\necho 'selftest: FAIL'\nexit 1\n");
	writeFileSync(join(dir, "scripts", "probe.sh"), "#!/bin/sh\ns=0\ni=1\nwhile [ $i -le 100 ]; do s=$((s + i)); i=$((i + 1)); done\nif [ $s -ne 5050 ]; then echo 'probe WRONG'; exit 1; fi\necho 'probe 5050 ok'\necho ' 0 fail'\n");
	for (const [file, contents] of Object.entries(extraScripts)) writeFileSync(join(dir, "scripts", file), contents);
	await sh(["git", "init", "-q", "-b", "main"], dir);
	await sh(["git", "-c", "user.name=t", "-c", "user.email=t@x", "add", "-A"], dir);
	await sh(["git", "-c", "user.name=t", "-c", "user.email=t@x", "commit", "-q", "-m", "fixture [test]"], dir);
	await publishHead(dir, name);
	return { dir, sha: (await sh(["git", "rev-parse", "HEAD"], dir)).trim() };
}
async function publishHead(dir: string, name: string): Promise<void> {
	const base = fixtureBase();
	const origin = join(base, `${name}.origin.git`);
	await sh(["git", "init", "--bare", "-q", "-b", "main", origin], base);
	await sh(["git", "remote", "add", "origin", origin], dir);
	await sh(["git", "push", "-q", "origin", "HEAD:main"], dir);
}

type FixtureComment = { id: number; author: string; text: string; created_at: string };

/** A stateful toy tracker in its own directory; close-policy assertions use the real guard below. */
let fakeBrCount = 0;
export function fakeBr(bead: Record<string, unknown>, opts?: { failOn?: string | string[]; failMessage?: string; commitBeforeRefusal?: boolean; refusalAcceptance?: string; comments?: FixtureComment[]; extraBeads?: Record<string, unknown>[]; gateList?: unknown; liveTracker?: boolean }): { env: Record<string, string>; trackerRepo: string; acts: () => string[]; state: (id?: string) => Record<string, unknown> } {
	const home = join(fixtureBase(), `fake-br-${++fakeBrCount}`);
	const bin = join(home, "bin");
	mkdirSync(bin, { recursive: true });
	const log = join(home, "br-acts.log");
	const statePath = join(home, "tracker.json");
	const views = join(home, "views");
	mkdirSync(views);
	const liveInfo = join(views, "live-info.json");
	const liveOrigin = opts?.liveTracker ? realpathSync(home) : null;
	if (liveOrigin !== null) {
		const beads = join(liveOrigin, ".beads");
		mkdirSync(beads);
		const db = join(beads, "beads.db");
		writeFileSync(db, "", { flag: "wx" });
		writeFileSync(liveInfo, JSON.stringify({ beads_dir: beads, database_path: db, jsonl_path: join(beads, "issues.jsonl") }));
	}
	const comments = opts?.comments ?? [{ id: 1, author: String(bead.assignee ?? "Author"), text: "Lesson: fixture review", created_at: "2026-01-01T00:00:00Z" }];
	const initial = { beads: Object.fromEntries([bead, ...(opts?.extraBeads ?? [])].map(row =>
		[String(row.id), liveOrigin === null ? row : { ...row, source_repo_path: liveOrigin }]
	)), comments };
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
		`"info "*) f=${quote(liveInfo)}; [ -f "$f" ] || exit 3; exec cat "$f" ;;`,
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
const a = process.argv.slice(2);
const store = JSON.parse(readFileSync(file, "utf8"));
const save = () => {
	writeFileSync(file, JSON.stringify(store));
	for (const [id, bead] of Object.entries(store.beads)) writeFileSync(views + "/show-" + id + ".json", JSON.stringify([bead]));
	writeFileSync(views + "/comments.json", JSON.stringify(store.comments));
};
const row = store.beads[a[1]];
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
	for (const [flag, field] of [["--status","status"],["--description","description"],["--acceptance-criteria","acceptance_criteria"],["--acceptance","acceptance_criteria"]])
		if (value(flag) !== undefined) row[field] = value(flag);
	const addedLabels = value("--add-label");
	if (addedLabels !== undefined) row.labels = [...new Set([...(Array.isArray(row.labels) ? row.labels : []), ...addedLabels.split(",").map(label => label.trim()).filter(label => label !== "")])];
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
	const dependency = value("--deps")?.split(":");
	store.beads["kit-1.1"] = {
		id: "kit-1.1", title: a[1], status: "open", assignee: null,
		created_by: value("--actor"), parent: value("--parent"),
		acceptance_criteria: value("--acceptance-criteria"), description: value("--description"),
		labels: value("-l") === undefined ? [] : [value("-l")],
		dependencies: dependency ? [{ dependency_type: dependency[0], id: dependency[1] }] : [],
	};
}
save();
if (refused) {
	process.stderr.write(failMessage + "\n");
	process.exit(4);
}
if (a[0] === "create") process.stdout.write('{"id":"kit-1.1"}');
`);
	chmodSync(join(bin, "br"), 0o755);
	return {
		env: { PATH: `${bin}:${process.env.PATH ?? ""}`, XDG_STATE_HOME: process.env.XDG_STATE_HOME ?? "" },
		trackerRepo: home,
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

export const inReview = (ac: string) => ({ id: "kit-1", status: "in_review", assignee: "Author", updated_at: "2026-10-26T00:00:00Z", labels: [], acceptance_criteria: ac });
export async function brun(args: string[], cwd: string, env?: Record<string, string>): Promise<{ rc: number | null; out: string }> {
	const merged = { ...process.env, ...(env ?? {}) } as Record<string, string>;
	const r = await run(["br", ...args], { cwd, deadline_s: fixtureDeadlineS(60), env: merged });
	return { rc: r.rc, out: new TextDecoder().decode(r.stdout) + new TextDecoder().decode(r.stderr) };
}

/** A real tracker in owned scratch, initialized with no inherited binding. */
export async function tracker(root: string, name: string): Promise<{ dir: string; db: string }> {
	const dir = join(root, name);
	mkdirSync(dir, { recursive: true });
	const env = { ...process.env } as Record<string, string>;
	delete env.BEADS_DB;
	const r = await run(["br", "init", "--db", join(dir, ".beads", "beads.db")], { cwd: dir, deadline_s: fixtureDeadlineS(60), env });
	if (r.rc !== 0) throw new Error(`br init -> ${r.rc}: ${new TextDecoder().decode(r.stderr)}`);
	return { dir, db: join(dir, ".beads", "beads.db") };
}

/** One tracker per named group of tests that each create their own beads and only compare state they
 * captured after their own setup; a test that counts or lists the whole tracker keeps its own. */
const sharedTrackers = new Map<string, Promise<{ dir: string; db: string }>>();
export function sharedTracker(root: string, name: string, setup?: (t: { dir: string; db: string }) => Promise<void>): Promise<{ dir: string; db: string }> {
	const key = join(root, name);
	let created = sharedTrackers.get(key);
	if (created === undefined) {
		created = tracker(root, name).then(async t => { await setup?.(t); return t; });
		sharedTrackers.set(key, created);
	}
	return created;
}

export function trackerEnv(t: { dir: string; db: string }): Record<string, string> {
	return { ...process.env, BEADS_DB: t.db } as Record<string, string>;
}

/** `fields` are br create flags (description, acceptance, assignee, parent) set in the create act itself. */
export async function createBead(t: { dir: string; db: string }, title: string, fields: string[] = []): Promise<string> {
	const env = { ...process.env, BEADS_DB: t.db } as Record<string, string>;
	const created = await brun(["create", title, ...fields, "--json"], t.dir, env);
	if (created.rc !== 0) throw new Error(`create -> ${created.rc}: ${created.out}`);
	const parsed: unknown = JSON.parse(created.out);
	const id = typeof parsed === "object" && parsed !== null && "id" in parsed && typeof parsed.id === "string" ? parsed.id : null;
	if (id === null) throw new Error(`create returned no id: ${created.out.slice(0, 200)}`);
	return id;
}
/** Read-only journal mode of a tracker db; a hot-journal recovery would itself be a mutation, so clean fixtures only. */
function journalMode(dbPath: string): string {
	const db = new Database(dbPath, { readonly: true });
	try {
		const row = db.query("PRAGMA journal_mode;").get() as Record<string, unknown> | null;
		const value = row === null ? null : Object.values(row)[0];
		if (typeof value !== "string" || value.length === 0) throw new Error(`no journal_mode for ${dbPath}`);
		return value;
	} finally {
		db.close();
	}
}

/** Whole-tracker state: journal plus the authoritative sqlite bytes plus live WAL content and journal mode, read synchronously. A mutation visible only in WAL is observed; br startup auto-import/recovery would show here too. SHM holds volatile lock state, so only its presence and size are witnessed, never its bytes. */
export function stateHash(t: { dir: string }): string {
	const beadsDir = join(t.dir, ".beads");
	const h = createHash("sha256");
	h.update(readFileSync(join(beadsDir, "issues.jsonl")));
	h.update(readFileSync(join(beadsDir, "beads.db")));
	const wal = join(beadsDir, "beads.db-wal");
	h.update(existsSync(wal) ? readFileSync(wal) : "ABSENT:beads.db-wal");
	const shm = join(beadsDir, "beads.db-shm");
	h.update(existsSync(shm) ? `PRESENT:${readFileSync(shm).length}` : "ABSENT:beads.db-shm");
	h.update(`journal_mode:${journalMode(join(beadsDir, "beads.db"))}`);
	return h.digest("hex");
}
export async function row(t: { dir: string; db: string }, id: string): Promise<Record<string, unknown>> {
	const shown = await brun(["show", id, "--json"], t.dir, trackerEnv(t));
	return (JSON.parse(shown.out) as Record<string, unknown>[])[0]!;
}
