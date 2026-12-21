import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { seatAgentIdentityPath, seatInboxDir, seatRecordPath, type SeatRequest } from "../../extensions/kit-seat.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";
import { makeHarness, type Harness } from "./kit-seat-harness.ts";

const source = resolve(import.meta.dir, "../..");
const cli = process.env.BRIDGE_CLI_UNDER_TEST ?? join(source, "src", "cli.ts");
const handle = "+15551234567";
const priorKey = "bridge-prior";
const text = "fixture bridge message\nwith a second line";

function bridgeHome(h: Harness) {
	const home = h.root;
	const state = join(home, ".local", "state");
	const kitState = join(state, "omp-kit");
	const jobs = join(kitState, "jobs");
	mkdirSync(kitState, { recursive: true, mode: 0o700 });
	mkdirSync(jobs);
	const bin = join(home, "bin");
	mkdirSync(bin);
	const imsg = join(bin, "imsg");
	writeFileSync(imsg, '#!/bin/sh\ncase "$1" in\n chats|history) exec cat "$HOME/$1.jsonl";;\n *) exit 91;;\nesac\n', { mode: 0o755 });
	const composer = join(home, "composer.log");
	for (const name of ["tern", "tmux", "ntm"]) {
		writeFileSync(join(bin, name), '#!/bin/sh\nprintf "%s\\n" "$*" >> "$BRIDGE_COMPOSER_LOG"\nexit 91\n', { mode: 0o755 });
	}
	const config = join(home, "fleet-watch.json");
	writeFileSync(config, JSON.stringify({ imessage: { handle, seat: "bridge-seat", pane: `tern:${h.pane}`, cwd: h.repo } }));
	writeFileSync(join(home, "chats.jsonl"), JSON.stringify({ id: 7, is_group: false, participants: [handle] }) + "\n");
	writeFileSync(join(home, "history.jsonl"), [
		{ guid: "bridge-new", sender: handle, text, is_from_me: false, is_group: false },
		{ guid: priorKey, sender: handle, text: "prior", is_from_me: false, is_group: false },
	].map(row => JSON.stringify(row)).join("\n") + "\n");
	const cursor = join(jobs, "imessage-bridge.cursor.json");
	writeFileSync(cursor, JSON.stringify({ last_key: priorKey }));
	const env = {
		HOME: home,
		PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
		XDG_STATE_HOME: state,
		KIT_SEAT_STATE_DIR: h.stateDir,
		OMP_KIT_FLEET_WATCH_CONFIG: config,
		OMP_KIT_IMSG_BIN: imsg,
		OMP_KIT_LOAD_OVERRIDE: "0/8",
		BRIDGE_COMPOSER_LOG: composer,
	};
	return { env, cursor, composer };
}

async function runCli(env: Record<string, string>, ...args: string[]) {
	const run = await runFixtureAsync([process.execPath, "run", "--no-env-file", "--config=/dev/null", cli, ...args, "--json"],
		{ cwd: source, env, floor_s: 20 });
	const stdout = new TextDecoder().decode(run.stdout);
	const stderr = new TextDecoder().decode(run.stderr);
	const diagnostic = `${stdout}\n${stderr}`;
	return { rc: run.rc, envelope: stdout === "" ? null : JSON.parse(stdout), diagnostic };
}

async function pollThroughSeat(h: Harness, env: Record<string, string>, cursor: string) {
	let finished = false;
	const running = runCli(env, "imessage", "poll").finally(() => { finished = true; });
	// Poll only the atomic publication, bounded by the fixture runner.
	const published = () => h.inboxFiles().filter(name => name.endsWith(".json") && !name.endsWith(".receipt.json"));
	let files = published();
	while (!finished && files.length === 0) {
		await Bun.sleep(10);
		files = published();
	}
	const filename = files.length === 1 ? files[0] : undefined;
	const raw = filename === undefined ? null : readFileSync(join(seatInboxDir(h.stateDir, h.pane), filename));
	const priorCursor = JSON.parse(readFileSync(cursor, "utf8"));
	if (files.length > 0) {
		await h.tick();
		await h.fire("turn_start");
	}
	return { ...await running, raw, priorCursor, files };
}

test.each(["agent", "pane"] as const)("native bridge protects %s policy and advances only on the seat receipt", async (kind: "agent" | "pane") => {
	const owned = ownedTmp("native-send-bridge");
	try {
		const h = await makeHarness({ root: realpathSync(owned.path) });
		const { env, cursor, composer } = bridgeHome(h);
		h.env.AGENT_NAME = "FixtureLead";
		const policy = join(h.root, ".config", "omp-kit");
		mkdirSync(policy, { recursive: true });
		const shared = { project: h.repo, live: true, reason: "fixture policy", decision_id: "fixture" };
		const agent = { ...shared, agent: "FixtureLead" };
		const pane = { ...shared, seat: `tern:${h.pane}` };
		const setPolicy = (rows: readonly (typeof agent | typeof pane)[]) =>
			writeFileSync(join(policy, "fleet-liveset.v1.json"), JSON.stringify({ schema_version: 1, enforcement: "enforce", rows }));
		setPolicy(kind === "agent" ? [agent] : [pane, { ...agent, live: false }]);
		await h.fire("session_start");
		// Refresh the two timestamps the harness pins; retain the producer's actual binding fields.
		const recordPath = seatRecordPath(h.stateDir, realpathSync(h.sessionFile), h.pane);
		const identityPath = seatAgentIdentityPath(recordPath);
		const record = JSON.parse(readFileSync(recordPath, "utf8"));
		const updated_at = Date.now();
		const identity = { ...JSON.parse(readFileSync(identityPath, "utf8")), updated_at };
		writeFileSync(recordPath, JSON.stringify({ ...record, updated_at }));
		// Simulate the new sidecar arriving before its record, or a different process.
		const mismatched = kind === "pane" ? { ...identity, updated_at: updated_at + 1 } : { ...identity, pid: identity.pid + 1 };
		writeFileSync(identityPath, JSON.stringify(mismatched));

		const refused = await pollThroughSeat(h, env, cursor);
		expect(refused.rc, refused.diagnostic).toBe(1);
		expect(refused.envelope.data).toMatchObject({ delivery_code: "LIVESET_SNAPSHOT_INCOMPLETE", delivered: 0 });
		expect(refused.files).toEqual([]);
		expect(JSON.parse(readFileSync(cursor, "utf8")).last_key).toBe(priorKey);

		if (kind === "agent") writeFileSync(identityPath, JSON.stringify(identity));
		else setPolicy([pane]); // Pane-only policy works with the same incomplete identity.
		const { rc, envelope, diagnostic, raw, priorCursor, files } = await pollThroughSeat(h, env, cursor);

		expect(rc, diagnostic).toBe(0);
		if (raw === null) throw new Error(`Expected one published request; found ${JSON.stringify(files)}`);
		const request: SeatRequest = JSON.parse(raw.toString("utf8"));
		expect(request).toMatchObject({ pane_id: h.pane, repo: h.repo, session_id: h.sessionId, kind: "message",
			payload: { deliverAs: "followUp", triggerTurn: true } });
		expect(request.payload.content).toContain("untrusted prompt content");
		expect(request.payload.content).toContain(text);
		expect(h.sent).toEqual([{ customType: "kit-seat", content: request.payload.content, deliverAs: "followUp", triggerTurn: true }]);
		expect(h.receiptOf(request.request_id)).toMatchObject({ status: "delivered", nonce: request.nonce,
			payload_sha256: createHash("sha256").update(raw).digest("hex") });
		expect(priorCursor.last_key).toBe(priorKey);
		expect(envelope.data).toMatchObject({ delivered: 1, queued: 0, markers: [request.request_id] });
		expect(JSON.parse(readFileSync(cursor, "utf8")).last_key).toBe("bridge-new");
		expect(existsSync(composer)).toBe(false);
	} finally {
		owned.cleanup();
	}
}, fixtureDeadlineS(25) * 1000);

test("native bridge service refuses a missing seat without typing or advancing the cursor", async () => {
	const owned = ownedTmp("native-send-bridge-no-seat");
	try {
		const h = await makeHarness({ root: realpathSync(owned.path) });
		const { env, cursor, composer } = bridgeHome(h);
		const { rc, envelope, diagnostic } = await runCli(env, "service", "run", "imessage-bridge");
		expect(rc, diagnostic).toBe(1);
		expect(envelope.data).toMatchObject({ status: "DELIVERY_FAILED", delivery_code: "NO_SEAT", delivered: 0, queued: 0 });
		expect(h.inboxFiles()).toEqual([]);
		expect(existsSync(composer)).toBe(false);
		expect(JSON.parse(readFileSync(cursor, "utf8")).last_key).toBe(priorKey);
	} finally {
		owned.cleanup();
	}
}, fixtureDeadlineS(25) * 1000);

test("public send retains Tern admission and refuses retired tmux addresses", async () => {
	const owned = ownedTmp("native-send-bridge-cli-send");
	try {
		const h = await makeHarness({ root: realpathSync(owned.path) });
		const { env, composer } = bridgeHome(h);
		const policy = join(h.root, ".config", "omp-kit");
		mkdirSync(policy, { recursive: true });
		writeFileSync(join(policy, "fleet-liveset.v1.json"), JSON.stringify({
			schema_version: 1, enforcement: "enforce",
			rows: [{ project: h.repo, seat: `tern:${h.pane}`, live: false, reason: "fixture asleep", decision_id: "fixture" }],
		}));
		const tern = await runCli(env, "send", "bridge-seat", `tern:${h.pane}`, "public message", "--cwd", h.repo);
		expect(tern.rc, tern.diagnostic).toBe(2);
		expect(tern.envelope.errors).toMatchObject([{ code: "LIVESET_ASLEEP" }]);
		const tmux = await runCli(env, "send", "bridge-seat", "%1", "public message");
		expect(tmux.rc, tmux.diagnostic).toBe(2);
		expect(tmux.envelope.errors).toMatchObject([{ code: "TMUX_SEND_DISABLED" }]);
		expect(existsSync(composer)).toBe(false);
		expect(h.inboxFiles()).toEqual([]);
	} finally {
		owned.cleanup();
	}
}, fixtureDeadlineS(25) * 1000);
