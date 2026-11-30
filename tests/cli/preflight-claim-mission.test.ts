import { afterEach, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp, type OwnedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";
import { nativeBr } from "./lib/native-br.ts";

const cli = resolve(import.meta.dir, "../../src/cli.ts");
const shim = resolve(import.meta.dir, "../../scripts/br-shim.sh");
const actor = "ClaimMissionBuilder";
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const acceptance = "- [ ] [a] [build] fixture `true` -> rc 0";

const allocations: OwnedTmp[] = [];
afterEach(() => { for (const owned of allocations.splice(0)) owned.cleanup(); });

async function setup() {
	const owned = ownedTmp("claim-mission");
	allocations.push(owned);
	const root = owned.path;
	const repo = join(root, "repo"), bin = join(root, "bin");
	const db = join(repo, ".beads", "beads.db"), config = join(root, "fleet-watch.json");
	const br = nativeBr();
	mkdirSync(repo);
	mkdirSync(bin);
	// The real shim must reach claim admission, not take the unregistered-fixture exit.
	writeFileSync(join(bin, "am"), '#!/bin/sh\ncase "$1:$2" in agents:show) printf \'{"id":1,"name":"%s"}\\n\' "$AGENT_NAME" ;; file_reservations:conflicts) echo "No conflicts detected." ;; *) exit 99 ;; esac\n', { mode: 0o700 });
	writeFileSync(join(bin, "omp-kit"), `#!${process.execPath}\nimport { runCli } from ${JSON.stringify(cli)};\nprocess.exitCode = await runCli(process.argv.slice(2));\n`, { mode: 0o700 });
	const env = { ...process.env, HOME: root, XDG_STATE_HOME: join(root, "state"), XDG_CONFIG_HOME: join(root, "config"),
		OMP_KIT_FLEET_WATCH_CONFIG: config, AGENT_NAME: actor, BEADS_DB: db, BEADS_DIR: undefined, BR_REAL: br,
		GIT_DIR: undefined, GIT_WORK_TREE: undefined, GIT_INDEX_FILE: undefined,
		GIT_CEILING_DIRECTORIES: root, PATH: `${bin}:${join(br, "..")}:${process.env.PATH ?? ""}` };
	const exec = (argv: string[]) => runFixtureAsync(argv, { cwd: repo, env });
	const initialized = await exec(["git", "init", "-q"]);
	expect(initialized.rc, decode(initialized.stderr)).toBe(0);
	const native = async (...args: string[]) => {
		const r = await exec([br, "--db", db, ...args]);
		expect(r.rc, decode(r.stderr)).toBe(0);
		return decode(r.stdout).trim();
	};
	const command = async (...args: string[]) => {
		const result = await exec([process.execPath, cli, ...args, "--json"]);
		const stdout = decode(result.stdout);
		expect(stdout, `${args.join(" ")} exited ${result.rc}: ${decode(result.stderr)}`).not.toBe("");
		return { rc: result.rc, doc: JSON.parse(stdout) };
	};
	const create = (title: string, ...args: string[]) => native("create", title, "--acceptance-criteria", acceptance, "--silent", ...args);
	await native("init", "--prefix", "mission");
	const preview = (id: string) => command("preflight", "claim", id, "--project", repo, "--actor", actor);
	const claim = (id: string) => exec(["sh", shim, "update", id, "--claim", "--actor", actor]);
	const setState = (milestone?: Record<string, unknown>) => writeFileSync(config, JSON.stringify({
		sessions: [{ session: "pilot", repo, milestone }],
	}));
	return { repo, db, config, native, create, setState, command, preview, claim };
}

test("CLAIMMISSION1: off-mission even when pinned, and the shim cannot write the tracker", async () => {
	const f = await setup();
	const epic = await f.create("Mission epic", "--type", "epic");
	const outside = await f.create("Outside mission", "--labels", "mission:pilot-other");
	// An ordinary dependency points to the epic, but is not membership.
	await f.native("dep", "add", outside, epic, "--type", "related");
	f.setState({ epic, pinned: [outside], selection: "mission", mission: { epics: [epic], labels: ["mission:pilot"] } });
	const show = () => f.native("show", outside, "--json", "--no-auto-import", "--no-auto-flush");
	const exportPath = join(f.repo, ".beads", "issues.jsonl");
	const before = { issue: await show(), db: readFileSync(f.db), jsonl: readFileSync(exportPath) };
	const ready = JSON.parse(await f.native("ready", "--json", "--no-auto-import", "--no-auto-flush"));
	expect(ready.map((row: { id: string }) => row.id)).toContain(outside);

	const preview = await f.preview(outside);
	expect(preview.rc, JSON.stringify(preview.doc)).toBe(1);
	expect(preview.doc.data.findings.map((finding: { code: string }) => finding.code)).toEqual(["MISSION_MISMATCH"]);
	const claim = await f.claim(outside);
	expect(claim.rc, decode(claim.stderr)).toBe(4);
	expect(decode(claim.stderr)).toContain("MISSION_MISMATCH:");
	expect(await show()).toBe(before.issue);
	expect(readFileSync(f.db)).toEqual(before.db);
	expect(readFileSync(exportPath)).toEqual(before.jsonl);
}, fixtureDeadlineS() * 1000);

test("CLAIMMISSION1: native writer admits unpinned ancestry or label; legacy modes are unchanged", async () => {
	const f = await setup();
	const epic = await f.create("Mission epic", "--type", "epic");
	const branch = await f.create("Nested branch", "--parent", epic);
	const leaf = await f.create("Nested mission leaf", "--parent", branch);
	const labeled = await f.create("Label-only member", "--labels", "mission:pilot");
	const outside = await f.create("Outside mission");
	const prior = { epic, pinned: [epic], unrelated: "retained" };
	f.setState(prior);
	const legacy = await f.preview(outside);
	expect(legacy.rc, JSON.stringify(legacy.doc)).toBe(0);
	const invalid = await f.command("milestone", "mission", "pilot", "--epic", "missing-fixture-epic", "--reason", "invalid change");
	expect(invalid.rc).not.toBe(0);
	expect(JSON.parse(readFileSync(f.config, "utf8")).sessions[0].milestone).toEqual(prior);
	const declared = await f.command("milestone", "mission", "pilot", "--epic", epic, "--label", "mission:other", "--label", "mission:pilot", "--reason", "pilot scope");
	expect(declared.rc, JSON.stringify(declared.doc)).toBe(0);
	const scope = { epics: [epic], labels: ["mission:other", "mission:pilot"] };
	expect(declared.doc.data).toMatchObject({ selection: "mission", mission: scope, pinned: [epic] });
	expect(JSON.parse(readFileSync(f.config, "utf8")).sessions[0].milestone).toMatchObject({ ...prior, selection: "mission", mission: scope });
	const shown = await f.command("milestone", "show", "pilot");
	expect(shown.rc).toBe(0);
	expect(shown.doc.data).toMatchObject({ selection: "mission", mission: scope });
	for (const id of [leaf, labeled]) {
		const preview = await f.preview(id);
		expect(preview.rc, JSON.stringify(preview.doc)).toBe(0);
		expect(preview.doc.data.findings).toEqual([]);
	}

	const restore = await f.command("milestone", "mission", "pilot", "--pinned", "--reason", "restore pinned selection");
	expect(restore.rc, JSON.stringify(restore.doc)).toBe(0);
	const restored = JSON.parse(readFileSync(f.config, "utf8")).sessions[0].milestone;
	expect(restored).not.toHaveProperty("mission");
	expect(restored).toMatchObject(prior);
	const pinned = await f.preview(outside);
	expect(pinned).toEqual(legacy);
	f.setState();
	const none = await f.preview(outside);
	expect(none).toEqual(pinned);
}, fixtureDeadlineS() * 1000);
