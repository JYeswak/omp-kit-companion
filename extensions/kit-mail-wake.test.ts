import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { FlywheelExecOptions, FlywheelExecResult } from "./kit-flywheel-guard";
import { createMailWake, messageIdOf } from "./kit-mail-wake";
import { ownedTmp } from "../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "../tests/cli/fixture-process.ts";

let freshSeq = 0;
/** A unique empty child dir under an owned parent; the parent's cleanup removes it. */
function freshDir(parent: string, prefix: string): string {
	const dir = join(parent, `${prefix}${process.pid}-${++freshSeq}`);
	mkdirSync(dir);
	return dir;
}

const base = ownedTmp("kit-mail-wake").path;
afterAll(() => rmSync(base, { recursive: true, force: true }));

const REPO = "/abs/fleet/omp-kit";
interface Call { command: string; args: string[]; options?: FlywheelExecOptions }

/** A fleet: omp-test tab with live blocks 5 (RusticPine, director) and 9 (JadeThrush); GreenRabbit is a background agent. */
function fleet(opts: { fastWaitMs?: number; blocks?: { id: number; cwd: string; live: boolean }[]; extraTabs?: { name: string; blocks: { id: number; cwd: string; live: boolean }[] }[]; panes?: { pane: number; omp_session_file: string }[]; ternText?: (text: string) => string; gate?: Promise<void>; refuseCode?: string } = {}) {
	const home = freshDir(base, "home-");
	const ident = join(home, ".config", "agent-mail", "identity", createHash("sha1").update(REPO).digest("hex").slice(0, 12));
	mkdirSync(ident, { recursive: true });
	writeFileSync(join(ident, "tern-5"), JSON.stringify({ name: "RusticPine" }));
	writeFileSync(join(ident, "tern-9"), JSON.stringify({ name: "JadeThrush" }));
	writeFileSync(join(ident, "tern-77"), JSON.stringify({ name: "DeadSeat" })); // block 77 is not live
	const rosterPath = join(home, "fleet-roster.json");
	writeFileSync(rosterPath, JSON.stringify({ chiefs: { lead: "PeachLeopard" }, sessions: { "omp-test": { director: "RusticPine", workers: ["JadeThrush", "DeadSeat"] } } }));
	const fleetWatchPath = join(home, "fleet-watch.json");
	writeFileSync(fleetWatchPath, JSON.stringify({ sessions: [{ session: "omp-test", repo: REPO }] }));
	const baseBlocks = opts.blocks ?? [{ id: 5, cwd: REPO, live: true }, { id: 9, cwd: REPO, live: true }];
	const extraBlocks = (opts.extraTabs ?? []).flatMap(tab => tab.blocks);
	const ternText = JSON.stringify({ sessions: [{ name: "Default", tabs: [{ name: "omp-test", blocks: baseBlocks }, ...(opts.extraTabs ?? [])] }], panes: opts.panes });
	const stdout = opts.ternText ? opts.ternText(ternText) : ternText;
	const stateDir = join(home, "state");
	const recordsDir = join(stateDir, "records");
	mkdirSync(recordsDir, { recursive: true });
	const recordPanes = new Map<string, string>();
	for (const block of [...baseBlocks, ...extraBlocks]) if (block.live) recordPanes.set(String(block.id), block.cwd);
	for (const match of stdout.matchAll(/"id":\s*(\d+)/g)) if (!recordPanes.has(match[1]!)) recordPanes.set(match[1]!, REPO);
	for (const [pane, cwd] of recordPanes) {
		const sessionFile = join(home, `session-${pane}.jsonl`);
		writeFileSync(sessionFile, JSON.stringify({ type: "session", id: `sess-${pane}` }) + "\n");
		writeFileSync(join(recordsDir, `pane-${pane}.json`), JSON.stringify({
			schema: 1, pane_id: pane, repo: cwd, session_id: `sess-${pane}`, session_file: sessionFile,
			pid: 4242, mode: "goal", tui: true, session_modes: null, goal: null, idle: true, has_pending_messages: false,
			editor_text: null, editor_sha256: null, async_jobs: null, updated_at: Date.now(),
		}));
	}
	const calls: Call[] = [];
	const exec = async (command: string, args: string[], options?: FlywheelExecOptions): Promise<FlywheelExecResult> => {
		const call = { command, args, options };
		calls.push(call);
		if (command === "tern") return { code: 0, stdout, stderr: "" };
		if (command === "am") return { code: 0, stdout: JSON.stringify([{ name: "GreenRabbit", task_description: "MAILPROTO1 bead ompkit-fp72.134 (roster BuildMailProto)" }, { name: "StormyCove", task_description: "rhy9.16 cutover under CopperTrout" }]) };
		return { code: 127, stdout: "", stderr: "unexpected" };
	};
	const autoDeliver = () => {
		const requestsRoot = join(stateDir, "requests");
		if (!existsSync(requestsRoot)) return;
		for (const pane of readdirSync(requestsRoot)) {
			const dir = join(requestsRoot, pane);
			for (const name of readdirSync(dir)) {
				if (name.endsWith(".receipt.json") || !name.endsWith(".json")) continue;
				const rawPath = join(dir, name);
				const raw = readFileSync(rawPath, "utf8");
				const req = JSON.parse(raw) as { request_id: string; nonce: string; repo: string; session_id: string; session_file: string; pane_id: string };
				const receiptPath = join(dir, `${req.request_id}.receipt.json`);
				if (existsSync(receiptPath)) continue;
				const refused = opts.refuseCode !== undefined;
				writeFileSync(receiptPath, JSON.stringify({
					schema: 1, request_id: req.request_id, payload_sha256: createHash("sha256").update(raw).digest("hex"),
					repo: req.repo, session_id: req.session_id, session_file: req.session_file, pane_id: req.pane_id, nonce: req.nonce,
					status: refused ? "refused" : "delivered", ok: !refused, code: refused ? opts.refuseCode : "OK",
					state: null, written_at: Date.now(), ...(refused ? {} : { observed: "turn_start" }),
				}));
			}
		}
	};
	const wait = async (_ms: number) => { if (opts.gate) await opts.gate; autoDeliver(); };
	const ledgerPath = join(home, "mail-wake.jsonl");
	const wake = createMailWake({ exec, home, env: { KIT_SEAT_STATE_DIR: stateDir }, rosterPath, fleetWatchPath, ledgerPath, fastWaitMs: opts.fastWaitMs ?? 200, untilDeliveredS: 600, wait, pollMs: 1, now: () => Date.now() });
	const ledger = () => existsSync(ledgerPath) ? readFileSync(ledgerPath, "utf8").trim().split("\n").map(line => JSON.parse(line)) : [];
	const requests = (): Array<{ pane_id: string; payload: { content: string; deliverAs?: string; triggerTurn?: boolean } }> => {
		const root = join(stateDir, "requests");
		if (!existsSync(root)) return [];
		return readdirSync(root).flatMap(pane => readdirSync(join(root, pane))
			.filter(name => name.endsWith(".json") && !name.endsWith(".receipt.json"))
			.map(name => JSON.parse(readFileSync(join(root, pane, name), "utf8")) as Record<string, unknown>));
	};
	return { wake, calls, ledger, requests, home, fleetWatchPath, stateDir };
}

const sent = (id: number) => [{ type: "text", text: JSON.stringify({ deliveries: [{ project: REPO, payload: { id, subject: "s" } }], count: 1 }) }];
const ask = (to: string) => ({ project_key: REPO, sender_name: "PeachLeopard", to: [to], subject: "QUESTION ompkit-uk9wn: who owns sitrep?", body_md: "b", ack_required: true });

// J-2026-11-09-02 (mail wake is on for every agent): MAILSTOP1 stored 192 mails to the lead unwoken behind a paused
// worker session row. A stopped project, a paused recipient goal, unreadable fleet state and a missing fleet file
// each still deliver the wake.
test.each(["project-stopped", "goal-paused", "fleet-unreadable", "no-fleet-file"] as const)("planted: a %s recipient is still woken", async kind => {
	const sessionFile = join(base, `recipient-${kind}-${process.pid}.jsonl`);
	writeFileSync(sessionFile, JSON.stringify({ type: "mode_change", mode: kind === "goal-paused" ? "goal_paused" : "goal" }) + "\n");
	const f = fleet({ panes: [{ pane: 9, omp_session_file: sessionFile }] });
	expect(await f.wake.beforeSend(kind, "send_message", ask("JadeThrush"), REPO)).toBeUndefined();
	if (kind === "project-stopped") writeFileSync(f.fleetWatchPath, JSON.stringify({ sessions: [{ session: "omp-test", repo: REPO, pullEnabled: false }] }));
	if (kind === "fleet-unreadable") writeFileSync(f.fleetWatchPath, "{");
	if (kind === "no-fleet-file") rmSync(f.fleetWatchPath);
		const patch = await f.wake.afterSend({ toolCallId: kind, content: sent(78388), isError: false });
		expect(f.requests()).toHaveLength(1);
	expect(JSON.stringify(patch)).toContain("WAKE_DELIVERED: mail 78388 -> JadeThrush");
	expect(f.ledger()).toMatchObject([{ message_id: 78388, status: "WAKE_DELIVERED", recipient: "JadeThrush" }]);
}, fixtureDeadlineS() * 1000);

const CHIEF_CWD = "/abs/fleet";
function chiefFleet(chief: Record<string, unknown> = {}, identity = "PeachLeopard", sessionFile?: string) {
	const f = fleet({
		blocks: [{ id: 44, cwd: CHIEF_CWD, live: true }],
		panes: sessionFile ? [{ pane: 44, omp_session_file: sessionFile }] : [],
	});
	const ident = join(f.home, ".config", "agent-mail", "identity", createHash("sha1").update(REPO).digest("hex").slice(0, 12));
	if (identity) writeFileSync(join(ident, "tern-44"), JSON.stringify({ name: identity }));
	writeFileSync(f.fleetWatchPath, JSON.stringify({
		chief: { agent: "PeachLeopard", session: "omp-test", pane: "tern:44", repo: REPO, cwd: CHIEF_CWD, ...chief },
	}));
	return f;
}

test("a configured chief uses canonical-project identity without changing its actual wake cwd", async () => {
	const f = chiefFleet();
	expect(await f.wake.beforeSend("chief", "send_message", { ...ask("PeachLeopard"), sender_name: "RusticPine" }, REPO)).toBeUndefined();
	const patch = await f.wake.afterSend({ toolCallId: "chief", content: sent(66107), isError: false });
	expect(JSON.stringify(patch)).toContain("WAKE_DELIVERED: mail 66107 -> PeachLeopard");
	expect(f.ledger()).toMatchObject([{ status: "WAKE_DELIVERED", recipient: "PeachLeopard", repo: CHIEF_CWD }]);
});

test.each([
	["different block", { pane: "tern:45" }],
	["different tab", { session: "another-tab" }],
	["different launch cwd", { cwd: "/abs/elsewhere" }],
	["different canonical project", { repo: "/abs/another-project" }],
	["different configured agent", { agent: "OtherAgent" }],
] as const)("canonical-project identity does not authorize a chief with %s", async (_label, chief) => {
	const f = chiefFleet(chief);
	expect((await f.wake.beforeSend("wrong-chief", "send_message", { ...ask("PeachLeopard"), sender_name: "RusticPine" }, REPO))?.reason).toStartWith("NO_WAKE_PATH");
	expect(await f.wake.afterSend({ toolCallId: "wrong-chief", content: sent(66108), isError: false })).toBeUndefined();
	expect(f.requests()).toHaveLength(0);
});

test("configured chief metadata cannot override a different identity-file name", async () => {
	const f = chiefFleet({}, "OtherAgent");
	expect((await f.wake.beforeSend("wrong-name", "send_message", { ...ask("PeachLeopard"), sender_name: "RusticPine" }, REPO))?.reason).toStartWith("NO_WAKE_PATH");
	expect(f.requests()).toHaveLength(0);
});

test.each(["chief", "chiefs"] as const)("CHIEFXPROJ1 %s resolves the chief's canonical seat for another mail project, paused journal or not", async field => {
	const sessionFile = join(freshDir(base, "chief-session-"), "seat.jsonl");
	writeFileSync(sessionFile, '{"type":"mode_change","mode":"goal"}\n');
	const f = chiefFleet({}, "PeachLeopard", sessionFile);
	if (field === "chiefs") {
		const { chief } = JSON.parse(readFileSync(f.fleetWatchPath, "utf8"));
		writeFileSync(f.fleetWatchPath, JSON.stringify({ chiefs: [chief] }));
	}
	expect(await f.wake.resolve("PeachLeopard", CFS)).toEqual({
		kind: "seat", seat: { name: "PeachLeopard", session: "omp-test", block: "44", repo: CHIEF_CWD, project: REPO, sessionFile },
	});
	expect(await f.wake.caller(sessionFile, CFS)).toEqual({
		session: "omp-test", block: "44", repo: CHIEF_CWD, name: "PeachLeopard", projectName: null,
	});
	const args = { ...ask("PeachLeopard"), sender_name: "CrimsonHorizon", project_key: CFS };
	expect(await f.wake.beforeSend("cross-chief", "send_message", args, CFS)).toBeUndefined();
	const patch = await f.wake.afterSend({ toolCallId: "cross-chief", content: sent(78982), isError: false });
	expect(JSON.stringify(patch)).toContain("WAKE_DELIVERED: mail 78982 -> PeachLeopard at tern:44 (omp-test, /abs/fleet)");
	expect(f.ledger()).toMatchObject([{ status: "WAKE_DELIVERED", project_key: CFS, recipient: "PeachLeopard" }]);
	// J-2026-11-09-02: a paused goal in the chief's journal does not silence its mail.
	writeFileSync(sessionFile, '{"type":"mode_change","mode":"goal_paused"}\n');
	expect(await f.wake.beforeSend("cross-chief-paused", "send_message", args, CFS)).toBeUndefined();
	await f.wake.afterSend({ toolCallId: "cross-chief-paused", content: sent(78983), isError: false });
	expect(f.requests()).toHaveLength(2);
	expect(f.ledger()[1]).toMatchObject({ status: "WAKE_DELIVERED", recipient: "PeachLeopard" });
});

test.each([
	["non-chief", {}, "PeachLeopard", "GreenRabbit"],
	["wrong identity name", {}, "OtherAgent", "PeachLeopard"],
	["missing identity", {}, "", "PeachLeopard"],
	["wrong block", { pane: "tern:45" }, "PeachLeopard", "PeachLeopard"],
	["wrong session", { session: "another-tab" }, "PeachLeopard", "PeachLeopard"],
	["wrong cwd", { cwd: "/abs/elsewhere" }, "PeachLeopard", "PeachLeopard"],
	["wrong canonical repo", { repo: "/abs/elsewhere" }, "PeachLeopard", "PeachLeopard"],
	["wrong configured agent", { agent: "OtherAgent" }, "PeachLeopard", "PeachLeopard"],
] as const)("CHIEFXPROJ1 planted %s remains NO_WAKE_PATH under another project", async (_label, chief, identity, recipient) => {
	const f = chiefFleet(chief, identity);
	const args = { ...ask(recipient), sender_name: "CrimsonHorizon", project_key: CFS };
	expect(await f.wake.resolve(recipient, CFS)).toMatchObject({ kind: "none" });
	expect((await f.wake.beforeSend("cross-chief-refused", "send_message", args, CFS))?.reason).toStartWith("NO_WAKE_PATH");
	expect(await f.wake.afterSend({ toolCallId: "cross-chief-refused", content: sent(78984), isError: false })).toBeUndefined();
	expect(f.requests()).toHaveLength(0);
	expect(f.ledger()).toMatchObject([{ status: "NO_WAKE_PATH", refused: true, recipient, project_key: CFS }]);
});

// The live failure (2026-11-04..09): the omp-kit worker session omp-test was paused, and every mail to the lead
// PeachLeopard read STOPPED_NOT_WOKEN behind that row. Planted: the chief is woken anyway.
test("planted: a chief whose project's worker session is paused is still woken", async () => {
	const f = chiefFleet();
	const { chief } = JSON.parse(readFileSync(f.fleetWatchPath, "utf8"));
	writeFileSync(f.fleetWatchPath, JSON.stringify({ chief, sessions: [{ session: "omp-test", repo: REPO, pullEnabled: false }] }));
	const args = { ...ask("PeachLeopard"), sender_name: "CrimsonHorizon", project_key: CFS };
	expect(await f.wake.beforeSend("cross-chief-stopped", "send_message", args, CFS)).toBeUndefined();
	await f.wake.afterSend({ toolCallId: "cross-chief-stopped", content: sent(78985), isError: false });
	expect(f.requests()).toHaveLength(1);
	expect(f.ledger()).toMatchObject([{ status: "WAKE_DELIVERED", recipient: "PeachLeopard", project_key: CFS }]);
});

// MAILWAKECWD1 (ompkit-774u.38): the three omp-chief blocks share cwd ~/Developer; each configured `chiefs[]` row
// resolves under its canonical repo hash. The fourth live OMP block is unconfigured; an earlier shell decoy must not steal its path.
test("every configured chief block resolves its canonical-project identity; planted: an unconfigured OMP block under the same cwd does not", async () => {
	const f = fleet({
		blocks: [{ id: 44, cwd: CHIEF_CWD, live: true }, { id: 45, cwd: CHIEF_CWD, live: true }, { id: 46, cwd: CHIEF_CWD, live: true }, { id: 48, cwd: CHIEF_CWD, live: true }, { id: 47, cwd: CHIEF_CWD, live: true }],
		panes: [44, 45, 46, 47].map(id => ({ pane: id, omp_session_file: `/sessions/chief-${id}.jsonl` })),
	});
	const ident = join(f.home, ".config", "agent-mail", "identity", createHash("sha1").update(REPO).digest("hex").slice(0, 12));
	for (const [block, name] of [["44", "PeachLeopard"], ["45", "QuietBadger"], ["46", "ScarletPrairie"]]) writeFileSync(join(ident, `tern-${block}`), JSON.stringify({ name }));
	const row = (agent: string, pane: string) => ({ agent, session: "omp-test", pane, repo: REPO, cwd: CHIEF_CWD });
	writeFileSync(f.fleetWatchPath, JSON.stringify({ chief: row("PeachLeopard", "tern:44"), chiefs: [row("QuietBadger", "tern:45"), row("ScarletPrairie", "tern:46")] }));
	for (const [i, name] of [["a", "PeachLeopard"], ["b", "QuietBadger"], ["c", "ScarletPrairie"]]) {
		expect(await f.wake.beforeSend(i, "send_message", { ...ask(name), sender_name: "RusticPine" }, REPO)).toBeUndefined();
		const patch = await f.wake.afterSend({ toolCallId: i, content: sent(66200 + i.charCodeAt(0)), isError: false });
		expect(JSON.stringify(patch)).toContain(`WAKE_DELIVERED: mail ${66200 + i.charCodeAt(0)} -> ${name}`);
	}
	expect(f.ledger().map(r => [r.status, r.recipient])).toEqual([["WAKE_DELIVERED", "PeachLeopard"], ["WAKE_DELIVERED", "QuietBadger"], ["WAKE_DELIVERED", "ScarletPrairie"]]);
	// planted: block 48 is an earlier shell; block 47 is live under the same cwd with no chiefs row.
	const missingIdentityPath = join(ident, "tern-47");
	const ghostRefusal = (await f.wake.beforeSend("d", "send_message", { ...ask("GhostChief"), sender_name: "RusticPine" }, REPO))?.reason ?? "";
	expect(ghostRefusal).toStartWith("NO_WAKE_PATH");
	expect(ghostRefusal).toContain(missingIdentityPath);
	// planted: a chiefs row whose pane names a block another chief owns never borrows that identity
	writeFileSync(f.fleetWatchPath, JSON.stringify({ chief: row("PeachLeopard", "tern:44"), chiefs: [row("QuietBadger", "tern:46")] }));
	expect((await f.wake.beforeSend("e", "send_message", { ...ask("QuietBadger"), sender_name: "RusticPine" }, REPO))?.reason).toStartWith("NO_WAKE_PATH");
});

test("planted (a): an ack_required ask to a background agent is refused NO_WAKE_PATH naming its parent, and nothing is sent", async () => {
	const f = fleet();
	const verdict = await f.wake.beforeSend("c1", "send_message", ask("GreenRabbit"), REPO);
	expect(verdict?.block).toBe(true);
	expect(verdict?.reason).toStartWith("NO_WAKE_PATH");
	expect(verdict?.reason).toContain("GreenRabbit is registered in Agent Mail");
	expect(verdict?.reason).toContain("re-address the ask to RusticPine (director of omp-test, the fleet session for /abs/fleet/omp-kit)");
	expect(verdict?.reason).toContain("Nothing was sent");
	expect(f.requests()).toHaveLength(0);
	expect(f.ledger()).toMatchObject([{ status: "NO_WAKE_PATH", recipient: "GreenRabbit", refused: true }]);
	// The refusal leaves no plan: a stray result for the same call wakes nobody.
	expect(await f.wake.afterSend({ toolCallId: "c1", content: sent(1), isError: false })).toBeUndefined();
});

test("planted (a) control: the same ask to its parent seat queues exactly one wake", async () => {
	const f = fleet();
	expect(await f.wake.beforeSend("c2", "send_message", ask("RusticPine"), REPO)).toBeUndefined();
	const patch = await f.wake.afterSend({ toolCallId: "c2", content: sent(66101), isError: false });
	expect(f.requests()).toHaveLength(1);
	expect(f.requests()[0]).toMatchObject({ pane_id: "5", payload: { content: "MAIL 66101 from PeachLeopard: QUESTION ompkit-uk9wn: who owns sitrep?", deliverAs: "followUp", triggerTurn: true } });
	expect(JSON.stringify(patch)).toContain("WAKE_DELIVERED: mail 66101 -> RusticPine at tern:5");
	expect(f.ledger()).toMatchObject([{ status: "WAKE_DELIVERED", message_id: 66101, recipient: "RusticPine", seat: "tern:5" }]);
});

test("parent from the task description, roster worker, and a dead seat", async () => {
	const f = fleet();
	expect((await f.wake.beforeSend("c3", "send_message", ask("StormyCove"), REPO))?.reason).toContain("re-address the ask to CopperTrout (named in its Agent Mail task_description)");
	expect((await f.wake.beforeSend("c4", "send_message", ask("DeadSeat"), REPO))?.reason).toContain("re-address the ask to RusticPine (director of omp-test (fleet-roster.json))");
	expect(f.requests()).toHaveLength(0);
});

test("planted (b): a live seat whose waker fails tells the sender UNSIGNALED in the same tool result", async () => {
	const f = fleet({ refuseCode: "SEAT_SEND_FAILED" });
	expect(await f.wake.beforeSend("c5", "send_message", ask("JadeThrush"), REPO)).toBeUndefined();
	const patch = await f.wake.afterSend({ toolCallId: "c5", content: sent(66102), isError: false });
	const text = JSON.stringify(patch);
	expect(text).toContain("UNSIGNALED: mail 66102 to JadeThrush is persisted but the wake to tern:9");
	expect(text).toContain("SEAT_SEND_FAILED");
	expect(f.ledger()).toMatchObject([{ status: "WAKE_FAILED", message_id: 66102, recipient: "JadeThrush" }]);
});

test("control: a send to a live seat queues exactly one wake keyed by the message id, reported queued while the seat is busy", async () => {
	const busy = Promise.withResolvers<void>();
	// fastWaitMs 1: the seat stays busy, so the result must report the wake queued, not wait for it.
	const f = fleet({ gate: busy.promise, fastWaitMs: 1 });
	const fyi = { project_key: REPO, sender_name: "PeachLeopard", to: ["JadeThrush"], subject: "FYI ompkit-uk9wn: landed", body_md: "b" };
	expect(await f.wake.beforeSend("c6", "send_message", fyi, REPO)).toBeUndefined();
	const patch = await f.wake.afterSend({ toolCallId: "c6", content: sent(66103), isError: false });
	expect(f.requests()).toHaveLength(1);
	expect(f.requests()[0]!.payload.content).toBe("MAIL 66103 from PeachLeopard: FYI ompkit-uk9wn: landed");
	expect(JSON.stringify(patch)).toContain("WAKE_QUEUED: mail 66103 -> JadeThrush at tern:9");
	expect(f.ledger()).toMatchObject([{ status: "WAKE_QUEUED", message_id: 66103 }]);
	busy.resolve();
	await f.wake.settled();
	expect(f.ledger().map(row => row.status)).toEqual(["WAKE_QUEUED", "WAKE_DELIVERED"]);
});

// TERNID1: Tern block ids exceed 2^53 (skillgrowth builder 9374096836001793, 2026-11-10); a bare JSON.parse of
// `tern inspect` rounded it onto 9374096836001792 and the wake targeted a pane that does not exist.
test("TERNID1 a block id above 2^53 is woken at its exact pane, never a rounded neighbour", async () => {
	const big = "9374096836001793";
	expect(String(Number(big))).not.toBe(big);
	const f = fleet({ fastWaitMs: 1000, blocks: [{ id: 5, cwd: REPO, live: true }, { id: 4242, cwd: REPO, live: true }],
		ternText: text => text.replace('"id":4242', `"id":${big}`) });
	const ident = join(f.home, ".config", "agent-mail", "identity", createHash("sha1").update(REPO).digest("hex").slice(0, 12));
	writeFileSync(join(ident, `tern-${big}`), JSON.stringify({ name: "FoggyValley" }));
	const fyi = { project_key: REPO, sender_name: "PeachLeopard", to: ["FoggyValley"], subject: "FYI ompkit-1ra0d.104: kickoff", body_md: "b" };
	expect(await f.wake.beforeSend("big", "send_message", fyi, REPO)).toBeUndefined();
	const patch = await f.wake.afterSend({ toolCallId: "big", content: sent(80600), isError: false });
	expect(f.requests()).toHaveLength(1);
	expect(f.requests()[0]!.pane_id).toBe(big);
	expect(JSON.stringify(patch)).toContain(`FoggyValley at tern:${big}`);
});

test("a reply without explicit recipients wakes the thread recipient named in the result", async () => {
	const f = fleet();
	expect(await f.wake.beforeSend("c9", "reply_message", { project_key: REPO, sender_name: "JadeThrush", message_id: 66100, body_md: "done" }, REPO)).toBeUndefined();
	const result = [{ type: "text", text: JSON.stringify({ deliveries: [{ payload: { id: 66106, subject: "Re: QUESTION x", to: ["RusticPine"] } }] }) }];
	expect(JSON.stringify(await f.wake.afterSend({ toolCallId: "c9", content: result, isError: false }))).toContain("WAKE_DELIVERED: mail 66106 -> RusticPine at tern:5");
	expect(f.requests().map(request => request.payload.content)).toEqual(["MAIL 66106 from JadeThrush: Re: QUESTION x"]);
});

test("FYI to a background agent is allowed with an UNSIGNALED notice; a failed send wakes nobody", async () => {
	const f = fleet();
	const fyi = { project_key: REPO, sender_name: "PeachLeopard", to: ["GreenRabbit"], subject: "FYI x", body_md: "b" };
	expect(await f.wake.beforeSend("c7", "send_message", fyi, REPO)).toBeUndefined();
	expect(JSON.stringify(await f.wake.afterSend({ toolCallId: "c7", content: sent(66104), isError: false }))).toContain("UNSIGNALED: mail 66104 to GreenRabbit is persisted but wakes nobody (NO_WAKE_PATH");
	expect(await f.wake.beforeSend("c8", "send_message", ask("RusticPine"), REPO)).toBeUndefined();
	expect(await f.wake.afterSend({ toolCallId: "c8", content: sent(66105), isError: true })).toBeUndefined();
	expect(f.requests()).toHaveLength(0);
});

test("message id parsing and the task-description parent pattern", () => {
	expect(messageIdOf({ deliveries: [{ payload: { id: 42 } }] })).toBe(42);
	expect(messageIdOf({ message_id: "7" })).toBe(7);
	expect(messageIdOf({ deliveries: [] })).toBeNull();
	const pattern = /\bunder ([A-Z][a-z]+[A-Z][a-z]+)\b/;
	expect("x under CopperTrout".match(pattern)?.[1]).toBe("CopperTrout");
	expect("x under coppertrout".match(pattern)).toBeNull();
	expect("thunder CopperTrout".match(pattern)).toBeNull();
	const near = `under ${"Ab".repeat(250)}`;
	const start = performance.now();
	expect(near.slice(0, 500).match(pattern)).toBeNull();
	expect(performance.now() - start).toBeLessThan(50);
});

// MAILSTOPXREPO1 (ompkit-fp72.120.16.234): a resolved seat is judged by its own repo and session, never the mail's key.
const CFS = "/abs/fleet/cfsios";
function crossRepoFleet(ompTestEnabled: boolean, cfsEnabled: boolean) {
	const f = fleet({ extraTabs: [{ name: "cfsios", blocks: [{ id: 12, cwd: CFS, live: true }] }] });
	const ident = join(f.home, ".config", "agent-mail", "identity", createHash("sha1").update(CFS).digest("hex").slice(0, 12));
	mkdirSync(ident, { recursive: true });
	writeFileSync(join(ident, "tern-12"), JSON.stringify({ name: "CrimsonHorizon" }));
	writeFileSync(f.fleetWatchPath, JSON.stringify({ sessions: [
		{ session: "omp-test", repo: REPO, pullEnabled: ompTestEnabled }, { session: "cfsios", repo: CFS, pullEnabled: cfsEnabled },
	] }));
	return f;
}

test("cross-repo: mail under a paused project's key to a seat in another repo wakes it", async () => {
	const f = crossRepoFleet(false, true);
	expect(await f.wake.beforeSend("xrepo", "send_message", ask("CrimsonHorizon"), REPO)).toBeUndefined();
	const patch = await f.wake.afterSend({ toolCallId: "xrepo", content: sent(78603), isError: false });
	expect(JSON.stringify(patch)).toContain("WAKE_DELIVERED: mail 78603 -> CrimsonHorizon at tern:12 (cfsios, /abs/fleet/cfsios)");
	expect(f.requests()).toHaveLength(1);
	expect(f.ledger()).toMatchObject([{ status: "WAKE_DELIVERED", recipient: "CrimsonHorizon", session: "cfsios", repo: CFS, project_key: REPO }]);
});

test("planted: mail to a seat in a paused session is woken (J-2026-11-09-02)", async () => {
	const f = crossRepoFleet(false, true);
	expect(await f.wake.beforeSend("xrepo-paused", "send_message", { ...ask("JadeThrush"), project_key: CFS }, CFS)).toBeUndefined();
	const patch = await f.wake.afterSend({ toolCallId: "xrepo-paused", content: sent(78612), isError: false });
	expect(JSON.stringify(patch)).toContain("WAKE_DELIVERED: mail 78612 -> JadeThrush");
	expect(f.requests()).toHaveLength(1);
	expect(f.ledger()).toMatchObject([{ status: "WAKE_DELIVERED", session: "omp-test", repo: REPO, project_key: CFS }]);
});
