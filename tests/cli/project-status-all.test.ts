// STATUSREAD1: real status/CLI consumers over isolated native-command and journal inputs.
import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { incarnationSync } from "../../src/kitlib/proc.ts";
import { projectStatus, type ProjectStatusResult } from "../../src/project-add.ts";
import { seatRecordPath, seatStateDir } from "../../extensions/kit-seat.ts";
import { cleanupAllOwnedTmp } from "../../src/kitlib/tmp.ts";
import { cli, fixture, type Fixture } from "./project-add.helpers.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

afterAll(cleanupAllOwnedTmp);

type Managed = { session: string; pane: string | null; workers?: string[]; numeric?: boolean };
type StatusRow = { session: string; ok: boolean; status?: ProjectStatusResult };

function statusInputs(f: Fixture, managed: Managed[], native: Managed[], nativeExit = 0, paneMetadata = true, journals: Record<string, string> = {}): string {
	const log = join(f.dir, "status-native-argv.jsonl");
	f.env.TERN_PANE = f.directorBlock;
	const sessions = managed.map(row => `{"session":${JSON.stringify(row.session)},"repo":${JSON.stringify(f.repo)},` +
		`"coordinatorSession":${JSON.stringify(row.session)},"coordinatorPane":${row.numeric && row.pane ? row.pane : JSON.stringify(row.pane ?? "")},` +
		`"workerPanes":[${(row.workers ?? []).map(id => row.numeric ? id : JSON.stringify(`tern:${id}`)).join(",")}]}`);
	writeFileSync(f.fleetWatchPath, `{"enabled":true,"intervalSeconds":120,"sessions":[${sessions.join(",")}]}\n`);
	const ids = [...new Set(native.flatMap(row => [row.pane, ...(row.workers ?? [])]).filter((id): id is string => id !== null))];
	const journal = (id: string) => journals[id] ?? f.sessionFile(id);
	for (const id of ids) {
		mkdirSync(dirname(journal(id)), { recursive: true });
		writeFileSync(journal(id), JSON.stringify({ type: "session", version: 3, id: `owned-${id}`, cwd: f.repo }) + "\n" +
			JSON.stringify({ type: "mode_change", id: "paused", parentId: null, mode: "goal_paused", timestamp: "2026-01-01T00:00:00Z" }) + "\n");
	}
	const tabs = native.map(row => `{"name":${JSON.stringify(row.session)},"blocks":[${[row.pane, ...(row.workers ?? [])]
		.filter((id): id is string => id !== null).map(id => `{"id":${id}}`).join(",")}]}`);
	const panes = ids.map(id => `{"pane":${id},"cwd":${JSON.stringify(f.repo)}${paneMetadata ? `,"exited":null,"omp_session_file":${JSON.stringify(journal(id))}` : ""}}`);
	const inspect = `{"sessions":[{"name":"owned-native-host","tabs":[${tabs.join(",")}]}],"panes":[${panes.join(",")}]}`;
	writeFileSync(join(f.bin, "tern"), `#!/usr/bin/env bun
import { appendFileSync } from "node:fs";
const argv=process.argv.slice(2);
appendFileSync(${JSON.stringify(log)},JSON.stringify({argv,exit:${nativeExit}})+"\\n");
if(argv.join("|")!=="inspect|--json")process.exit(91);
console.log(${JSON.stringify(inspect)});
process.exit(${nativeExit});
`);
	f.env.AM_BIN = join(f.bin, "am");
	writeFileSync(f.env.AM_BIN, `#!/usr/bin/env bun
const argv=process.argv.slice(2),id=String(argv[argv.indexOf("--pane")+1]??"").replace("tern:","");
if(!${JSON.stringify(ids)}.includes(id))process.exit(3);
console.log(JSON.stringify({agent_name:"OwnedSeat-"+id}));
`);
	return log;
}

function dispose(f: Fixture): void {
	f.killDecoys();
	f.mail.server.stop(true);
}

test("STATUSREAD1 exact numeric identities survive the actual status read", async () => {
	const f = await fixture();
	try {
		const row = { session: "numeric", pane: "9501489860968451", workers: ["9501489860968453"], numeric: true };
		statusInputs(f, [row], [row]);
		const result = await cli(f, ["project", "status", row.session, "--json"]);
		expect(result.code, result.err + result.out).toBe(0);
		const payload = JSON.parse(result.out);
		expect(payload.data.seats.map((seat: { pane: string }) => seat.pane)).toEqual([
			"tern:9501489860968451", "tern:9501489860968453",
		]);
		expect(payload.data.seats.every((seat: { goalPaused: boolean | null }) => seat.goalPaused === true)).toBe(true);
		expect(payload.data.coverage.state).toBe("OBSERVED");
	} finally { dispose(f); }
}, fixtureDeadlineS(90) * 1000);

test("STATUSREAD1 pane-less and missing caller metadata remain explicit, never empty healthy success", async () => {
	const f = await fixture();
	try {
		statusInputs(f, [{ session: "quiet", pane: null }], []);
		const result = await projectStatus({ session: "quiet", env: f.env });
		if (!result.ok) throw new Error(`${result.code}: ${result.detail}`);
		expect(result.status.session).toBe("quiet");
		expect(result.status.seats).toEqual([]);
		expect(result.status.panesRecorded).toBe(false);
		expect(result.status.coverage.state).toBe("UNKNOWN");
		const read = await cli(f, ["project", "status", "quiet", "--json"]);
		expect(read.code).not.toBe(0);
		expect(JSON.parse(read.out).data.coverage.state).toBe("UNKNOWN");
	} finally { dispose(f); }
}, fixtureDeadlineS(90) * 1000);

test("STATUSREAD1 incomplete native pane metadata is unknown, not a live unpaused seat", async () => {
	const f = await fixture();
	try {
		const row = { session: "CFS", pane: f.directorBlock };
		statusInputs(f, [row], [row], 0, false);
		const read = await cli(f, ["project", "status", row.session, "--json"]);
		const payload = JSON.parse(read.out);
		expect(read.code).not.toBe(0);
		expect(payload.data.seats[0].alive).toBeNull();
		expect(payload.data.seats[0].goalPaused).toBeNull();
		expect(payload.data.coverage.state).toBe("UNKNOWN");
	} finally { dispose(f); }
}, fixtureDeadlineS(90) * 1000);

test("AUDITCFS1 complete native coverage is readable without making a fleet-health claim", async () => {
	const f = await fixture();
	try {
		const expected = [{ session: "CFS", pane: f.directorBlock }, { session: "cfs", pane: f.workerBlock }];
		statusInputs(f, expected, expected);
		const read = await cli(f, ["project", "status", "--all", "--json"]);
		const payload = JSON.parse(read.out);
		expect(read.code, read.err + read.out).toBe(0);
		expect(payload.data.expected).toEqual(["CFS", "cfs"]);
		expect(payload.data.observed).toEqual(["CFS", "cfs"]);
		expect(payload.data.sessions.every((row: StatusRow) => row.status?.coverage.state === "OBSERVED")).toBe(true);
		expect(payload.data.observation_only).toBe(true);
	} finally { dispose(f); }
}, fixtureDeadlineS(120) * 1000);

test("AUDITCFS1 native CFS/cfs/unknown-tab coverage retains the independently declared expected set", async () => {
	const f = await fixture();
	try {
		const expected = [
			{ session: "CFS", pane: f.directorBlock },
			{ session: "cfs", pane: f.workerBlock },
			{ session: "unknown-tab", pane: "9501489860968453" },
		];
		const log = statusInputs(f, expected, expected.slice(0, 2));
		const read = await cli(f, ["project", "status", "--all", "--json"]);
		const payload = JSON.parse(read.out);
		expect(read.code, read.err + read.out).not.toBe(0);
		expect(payload.data.expected).toEqual(expected.map(row => row.session));
		expect(payload.data.observed).toEqual(["CFS", "cfs"]);
		expect(payload.data.sessions.map((row: StatusRow) => row.session)).toEqual(expected.map(row => row.session));
		expect(payload.data.sessions.find((row: StatusRow) => row.session === "unknown-tab").status.coverage.state).toBe("UNKNOWN");
		expect(payload.data.sessions.find((row: StatusRow) => row.session === "CFS").status.seats[0].pane).toBe(`tern:${f.directorBlock}`);
		expect(payload.data.sessions.find((row: StatusRow) => row.session === "cfs").status.seats[0].pane).toBe(`tern:${f.workerBlock}`);
		expect(payload.data.sources.every((source: { revision: string | null; observedAt: string; freshnessMs: number; cursor: { bytes: number } | null }) =>
			source.revision !== null && Number.isFinite(Date.parse(source.observedAt)) && source.freshnessMs > 0 && source.cursor !== null && source.cursor.bytes > 0)).toBe(true);
		const issued = readFileSync(log, "utf8").trim().split("\n").map(line => JSON.parse(line));
		expect(issued).toEqual([{ argv: ["inspect", "--json"], exit: 0 }]);
		console.info("AUDITCFS1 native consumer", JSON.stringify({ argv: ["project", "status", "--all", "--json"], exit: read.code,
			expected: payload.data.expected, observed: payload.data.observed, sources: payload.data.sources }));
	} finally { dispose(f); }
}, fixtureDeadlineS(120) * 1000);

test("AUDITCFS1 failed native read and absent caller identity cannot become a zero denominator or empty OK", async () => {
	const f = await fixture();
	try {
		const expected = [{ session: "CFS", pane: f.directorBlock }, { session: "cfs", pane: f.workerBlock }];
		statusInputs(f, expected, [], 23);
		delete f.env.AGENT_NAME;
		delete f.env.TERN_PANE;
		writeFileSync(join(f.bin, "br"), "#!/usr/bin/env bun\nconsole.error('BR_SHIM_IDENTITY_REQUIRED: owned fixture caller');process.exit(5);\n");
		const read = await cli(f, ["project", "status", "--all", "--json"]);
		const payload = JSON.parse(read.out);
		expect(read.code).not.toBe(0);
		expect(payload.data.expected).toEqual(["CFS", "cfs"]);
		expect(payload.data.observed).toEqual([]);
		for (const row of payload.data.sessions) {
			expect(row.status.coverage.state).toBe("UNKNOWN");
			expect(row.status.beads.ready).toBeNull();
			expect(row.status.beads.inProgress).toBeNull();
			expect(row.status.beads.error).toContain("BR_SHIM_IDENTITY_REQUIRED");
			expect(row.status.seats[0].alive).toBeNull();
			expect(row.status.seats[0].goalPaused).toBeNull();
		}
		expect(payload.data.sources.find((source: { kind: string }) => source.kind === "tern").reason).toContain("23");
	} finally { dispose(f); }
}, fixtureDeadlineS(120) * 1000);

test("AUDITCFS1 an incomplete tracker envelope is unknown, not a measured empty count", async () => {
	const f = await fixture();
	try {
		const row = { session: "CFS", pane: f.directorBlock };
		statusInputs(f, [row], [row]);
		writeFileSync(join(f.bin, "br"), "#!/usr/bin/env bun\nconsole.log(JSON.stringify({issues:[],total:null,has_more:true}));\n");
		const read = await cli(f, ["project", "status", row.session, "--json"]);
		const payload = JSON.parse(read.out);
		expect(read.code).not.toBe(0);
		expect(payload.data.beads.ready).toBeNull();
		expect(payload.data.beads.inProgress).toBeNull();
		expect(payload.data.coverage.state).toBe("UNKNOWN");
	} finally { dispose(f); }
}, fixtureDeadlineS(90) * 1000);

test("STATUSGOAL1 reads active, paused and absent goal records per seat and session, naming the record file", async () => {
	const f = await fixture();
	try {
		const rows = [
			{ session: "goal-active", pane: f.directorBlock },
			{ session: "goal-paused", pane: f.workerBlock },
			{ session: "goal-absent", pane: "9501489860968453" },
		];
		statusInputs(f, rows, rows);
		const stateDir = seatStateDir(f.home, f.env);
		const plant = (pane: string, active: boolean, updated_at: number) => {
			const status = active ? "active" : "paused";
			const goal = { id: `goal-${pane}`, objective: `objective ${pane}`, status };
			const path = seatRecordPath(stateDir, realpathSync(f.sessionFile(pane)), pane);
			mkdirSync(dirname(path), { recursive: true });
			writeFileSync(path, JSON.stringify({
				schema: 1, pane_id: pane, session_file: f.sessionFile(pane), session_id: `owned-${pane}`, repo: f.repo,
				mode: "tui", tui: true, idle: true, has_pending_messages: false, updated_at,
				goal: { goal, state: { enabled: active, mode: status, goal } },
				session_modes: { goal: { status, objective: goal.objective } },
			}));
			return path;
		};
		const activePath = plant(f.directorBlock, true, 111);
		const pausedPath = plant(f.workerBlock, false, 222);

		const read = await cli(f, ["project", "status", "--all", "--json"]);
		expect(read.code, read.err + read.out).toBe(0);
		const payload = JSON.parse(read.out);
		const expected = [
			{ status: "active", updated_at: 111, path: activePath },
			{ status: "paused", updated_at: 222, path: pausedPath },
			{ status: "none", updated_at: null, path: seatRecordPath(stateDir, realpathSync(f.sessionFile("9501489860968453")), "9501489860968453") },
		];
		for (const [index, row] of rows.entries()) {
			const found = payload.data.sessions.find((entry: StatusRow) => entry.session === row.session);
			expect(found.status.seats[0].goal).toEqual(expected[index]);
			expect(found.status.goal).toMatchObject(expected[index]);
		}
		expect(payload.data.goal).toEqual({ active: 1, paused: 1, none: 1, total: 3, everySeatActive: false });

		for (const row of rows) plant(row.pane, true, 333);
		const control = JSON.parse((await cli(f, ["project", "status", "--all", "--json"])).out);
		const controls = control.data.sessions.flatMap((entry: StatusRow) => entry.status.seats.map((seat: { goal: { status: string } }) => seat.goal.status));
		expect(controls).toEqual(["active", "active", "active"]);
		expect(controls.filter((status: string) => status === "none")).toEqual([]);
		expect(control.data.goal.everySeatActive).toBe(true);
	} finally { dispose(f); }
}, fixtureDeadlineS(120) * 1000);

// UPDATECLOSE1 (ompkit-2pkp1): a seat row reads its profile's plugin link, the release its own process proved it
// loaded, and the release the stable kit binary activates. Absent, superseded or prior-incarnation proof is never
// CURRENT, and a STALE seat names the owned restart path instead of implying a raw kill.
const KIT_ENTRY = "extensions/kit-upgrade-notice.ts";
const KIT_ENTRY_BYTES = "export default function fixture() {}\n";
const KIT_ENTRY_SHA256 = createHash("sha256").update(KIT_ENTRY_BYTES).digest("hex");
const KIT_ACTIVATED_AT = "2026-12-19T00:00:00Z";
const KIT_OLD_PANE = "9374092541034503";

/** An install-shaped, verified release: the manifest digest and the per-version proof readKitLoad re-reads. */
function kitRelease(home: string, version: string): void {
	const release = join(home, ".local", "opt", "omp-kit", "releases", version);
	mkdirSync(join(release, "extensions"), { recursive: true });
	mkdirSync(join(release, "bin"), { recursive: true });
	writeFileSync(join(release, KIT_ENTRY), KIT_ENTRY_BYTES);
	const manifest = JSON.stringify({ schema_version: 1, version, source_tag: `v${version}`,
		files: [{ path: "bin/omp-kit", sha256: "a".repeat(64) }, { path: KIT_ENTRY, sha256: KIT_ENTRY_SHA256 }] });
	writeFileSync(join(release, "release-manifest.json"), manifest);
	const proof = join(home, ".local", "opt", "omp-kit", "verified-releases");
	mkdirSync(proof, { recursive: true, mode: 0o700 });
	writeFileSync(join(proof, `${version}.json`), JSON.stringify({ schema_version: 1, version,
		archive_sha256: "a".repeat(64), manifest_sha256: createHash("sha256").update(manifest).digest("hex") }), { mode: 0o600 });
}

/** A profile's kit plugin link, at the path the upgrade notice and the doctor read. */
function kitLink(home: string, profile: string, version: string): void {
	const link = join(home, ...(profile === "default" ? [".omp"] : [".omp", "profiles", profile]), "plugins", "node_modules", "omp-kit-companion");
	mkdirSync(dirname(link), { recursive: true });
	rmSync(link, { force: true });
	symlinkSync(join(home, ".local", "opt", "omp-kit", "releases", version), link);
}

function kitReceiptPath(home: string, pid: number): string {
	return join(home, ".local", "state", "omp-kit", "composer", `kit-load.${pid}.json`);
}

function kitActivationLine(id: string): string {
	return JSON.stringify({ type: "custom", customType: "session_activation", id, timestamp: KIT_ACTIVATED_AT }) + "\n";
}

/** A load receipt in the shape the extension publishes; `processStart` plants a prior incarnation. */
function kitReceipt(home: string, row: { pid: number; journal: string; version: string; activation: string; processStart?: string }): void {
	const line = kitActivationLine(row.activation).trimEnd();
	const journal = realpathSync(row.journal);
	const bytes = readFileSync(journal);
	const offset = bytes.lastIndexOf(Buffer.from(line));
	const stat = statSync(journal, { bigint: true });
	const proof = JSON.parse(readFileSync(join(home, ".local", "opt", "omp-kit", "verified-releases", `${row.version}.json`), "utf8")) as { manifest_sha256: string };
	mkdirSync(dirname(kitReceiptPath(home, row.pid)), { recursive: true, mode: 0o700 });
	writeFileSync(kitReceiptPath(home, row.pid), JSON.stringify({
		schema: 2, pid: row.pid, processStart: row.processStart ?? incarnationSync(row.pid)?.start ?? "",
		sessionFile: journal, sessionDevice: String(stat.dev), sessionInode: String(stat.ino),
		activationId: row.activation, activatedAtMs: Date.parse(KIT_ACTIVATED_AT),
		version: row.version, bundleSha256: KIT_ENTRY_SHA256, manifestSha256: proof.manifest_sha256,
		journalOffset: offset, journalBytes: Buffer.byteLength(line), journalSha256: createHash("sha256").update(line).digest("hex"),
	}), { mode: 0o600 });
}

test("UPDATECLOSE1 two profile seats expose linked, loaded and active; a stale seat names the owned restart and an old incarnation never proves current", async () => {
	const f = await fixture();
	try {
		const claudeDir = join(f.home, ".omp", "profiles", "claude", "agent", "sessions", "kit");
		const codexDir = join(f.home, ".omp", "profiles", "codex", "agent", "sessions", "kit");
		const journals: Record<string, string> = {
			[f.directorBlock]: join(claudeDir, "director.jsonl"),
			[f.workerBlock]: join(codexDir, "worker.jsonl"),
			[KIT_OLD_PANE]: join(codexDir, "old.jsonl"),
		};
		const row = { session: "kit", pane: f.directorBlock, workers: [f.workerBlock, KIT_OLD_PANE] };
		statusInputs(f, [row], [row], 0, true, journals);
		kitRelease(f.home, "0.2.50");
		kitRelease(f.home, "0.2.51");
		mkdirSync(join(f.home, ".local", "opt", "omp-kit", "bin"), { recursive: true });
		mkdirSync(join(f.home, ".local", "opt", "omp-kit", "releases", "0.2.51", "bin"), { recursive: true });
		symlinkSync("../releases/0.2.51/bin/omp-kit", join(f.home, ".local", "opt", "omp-kit", "bin", "omp-kit"));
		kitLink(f.home, "claude", "0.2.51");
		kitLink(f.home, "codex", "0.2.51");
		appendFileSync(journals[f.directorBlock]!, kitActivationLine("claude-current"));
		appendFileSync(journals[f.workerBlock]!, kitActivationLine("codex-stale"));
		appendFileSync(journals[KIT_OLD_PANE]!, kitActivationLine("codex-old"));
		const decoys = [Number(f.env.FAKE_PID_5), Number(f.env.FAKE_PID_6)];
		kitReceipt(f.home, { pid: decoys[0]!, journal: journals[f.directorBlock]!, version: "0.2.51", activation: "claude-current" });
		kitReceipt(f.home, { pid: decoys[1]!, journal: journals[f.workerBlock]!, version: "0.2.50", activation: "codex-stale" });
		kitReceipt(f.home, { pid: process.ppid, journal: journals[KIT_OLD_PANE]!, version: "0.2.51", activation: "codex-old", processStart: "an earlier incarnation" });
		const read = await cli(f, ["project", "status", "kit", "--json"]);
		expect(read.code, read.err + read.out).toBe(0);
		const seats = JSON.parse(read.out).data.seats as { pane: string; kit: Record<string, unknown> }[];
		const kitOf = (pane: string) => seats.find(seat => seat.pane === `tern:${pane}`)!.kit;
		expect(kitOf(f.directorBlock)).toMatchObject({ profile: "claude", linked: "0.2.51", loaded: "0.2.51", active: "0.2.51",
			verdict: "CURRENT", reason: null, activationId: "claude-current", restart: null });
		const stale = kitOf(f.workerBlock);
		expect(stale).toMatchObject({ profile: "codex", linked: "0.2.51", loaded: "0.2.50", active: "0.2.51", verdict: "STALE" });
		expect(String(stale.reason)).toContain("loaded 0.2.50, active 0.2.51");
		expect(String(stale.restart)).toContain("respawn_seat --interrupt --reload --resume-goal");
		expect(String(stale.restart)).toContain("never a raw kill");
		// The plant is a plausible receipt for an earlier incarnation of a live pid, not a missing file.
		expect(existsSync(kitReceiptPath(f.home, process.ppid))).toBe(true);
		expect(kitOf(KIT_OLD_PANE)).toMatchObject({ profile: "codex", linked: "0.2.51", loaded: null, verdict: "UNKNOWN", restart: null });
		expect(String(kitOf(KIT_OLD_PANE).reason)).toContain("no current kit activation receipt");

		// The owned restart: the relaunched process (this test's own pid stands in for it) resumes the same journal
		// on the active release, and the stale row becomes CURRENT on that new activation.
		rmSync(kitReceiptPath(f.home, decoys[1]!), { force: true });
		appendFileSync(journals[f.workerBlock]!, kitActivationLine("codex-after-restart"));
		kitReceipt(f.home, { pid: process.pid, journal: journals[f.workerBlock]!, version: "0.2.51", activation: "codex-after-restart" });
		const restarted = JSON.parse((await cli(f, ["project", "status", "kit", "--json"])).out).data.seats as { pane: string; kit: Record<string, unknown> }[];
		expect(restarted.find(seat => seat.pane === `tern:${f.workerBlock}`)!.kit).toMatchObject({ verdict: "CURRENT", loaded: "0.2.51",
			activationId: "codex-after-restart", restart: null });

		// Restoring the pre-restart receipt cannot claim current: the journal's newer activation supersedes it.
		rmSync(kitReceiptPath(f.home, process.pid), { force: true });
		kitReceipt(f.home, { pid: decoys[1]!, journal: journals[f.workerBlock]!, version: "0.2.50", activation: "codex-stale" });
		const superseded = JSON.parse((await cli(f, ["project", "status", "kit", "--json"])).out).data.seats as { pane: string; kit: Record<string, unknown> }[];
		expect(superseded.find(seat => seat.pane === `tern:${f.workerBlock}`)!.kit).toMatchObject({ verdict: "UNKNOWN", loaded: null, restart: null });
	} finally { dispose(f); }
}, fixtureDeadlineS(120) * 1000);
