// Affected-test source dependencies: src/land.ts
// LANDCHECKROOT1 (ompkit-kevpv, split from land-ovnfs-cwd.test.ts for the per-file test budget, SUITEDISKFLAKE1 ompkit-r7ke4):
// an exact-parent land from the canonical checkout runs the tree's registered .omp/push-check program against the exact
// reviewed candidate bytes (exported under the canonical repository, never the checkout), and refuses the candidate before
// the program starts when the destination cannot hold its source. The three samples force their own disk admission readings
// so the outcome never depends on the runner's free disk.
import { expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type * as LandModule from "../../src/land.ts";
import type { ParsedCommand } from "../../src/cli.ts";
import { COMMANDS } from "../../src/commands.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";
import { LAND_DEFAULT_TIMEOUT_MS, commandEnvironment, git, remoteHead, scratch, templateBare } from "./private-index-land.helpers.ts";

// The module is runtime-selected: a planted box sets LAND_MODULE to the parent commit's src/land.ts (relative to this
// file), so this one test file runs against either implementation. A static import cannot express that.
const land = (await import(process.env.LAND_MODULE ?? "../../src/land.ts")) as typeof LandModule;

setDefaultTimeout(Math.max(LAND_DEFAULT_TIMEOUT_MS, Math.round(fixtureDeadlineS(90) * 1000)));

/** `ovnfs new --name N --rev R` as a git clone of the calling repository detached at R (no cpSync: the suite also runs in an
 * ovnfs NFS checkout, where copyfile fails ENOTSUP), keeping the same origin; `rm N` removes it. */
function writeOvnfs(fakeBin: string): void {
	const script = [
		"#!/bin/sh",
		'case "$1" in',
		"  new)",
		'    shift; name=""; rev=""',
		'    while [ $# -gt 0 ]; do case "$1" in --name) name="$2"; shift 2 ;; --rev) rev="$2"; shift 2 ;; *) shift ;; esac; done',
		'    dest="$OVNFS_COPY_ROOT/$name"',
		'    git clone -q --no-hardlinks "$PWD" "$dest" || exit 1',
		'    git -C "$dest" remote set-url origin "$(git remote get-url origin)" || exit 1',
		'    git -C "$dest" checkout -q --detach "$rev" || exit 1',
		'    printf "%s\\n" "$dest" ;;',
		"  rm)",
		'    rm -rf "$OVNFS_COPY_ROOT/$2" ;;',
		"  *) exit 2 ;;",
		"esac",
		"",
	].join("\n");
	writeFileSync(join(fakeBin, "ovnfs"), script);
	chmodSync(join(fakeBin, "ovnfs"), 0o755);
}

/** A work clone of a bare origin whose parent ships its own gate (so land exports and runs the parent's gate), one reviewed
 * commit built directly on the origin tip, and a fake-ovnfs state root (OVNFS_STATE) under which checkouts keep their git dirs. */
function setup(gateLog: string, registered?: { script: string; input: string; hidden?: boolean }) {
	const id = globalThis.fixtureNumber++;
	const bare = join(scratch, `cwd-origin-${id}.git`);
	const work = realpathSync((() => { const path = join(scratch, `cwd-work-${id}`); git(scratch, ["clone", "-q", "--bare", "--no-hardlinks", templateBare, bare]); git(scratch, ["clone", "-q", "--no-hardlinks", bare, path]); return path; })());
	mkdirSync(join(work, ".git", "info"), { recursive: true });
	writeFileSync(join(work, ".git", "info", "exclude"), "/var/agent-tmp/\n", { flag: "a" });
	mkdirSync(join(work, "scripts"), { recursive: true });
	mkdirSync(join(work, "var", "agent-tmp"), { recursive: true });
	// The parent's own gate: records the repository it was told judges objects and the directory it runs from.
	writeFileSync(join(work, "scripts", "fresh-gate.sh"), `#!/bin/sh\nprintf 'repo=%s cwd=%s\\n' "$FRESH_GATE_REPO" "$(pwd)" >> ${JSON.stringify(gateLog)}\nprintf 'FRESH-GATE: GREEN commit=%s\\n' "$2"\n`);
	git(work, ["add", "--", "scripts/fresh-gate.sh"]);
	if (registered !== undefined) {
		mkdirSync(join(work, ".omp"), { recursive: true });
		writeFileSync(join(work, ".omp", "push-check"), registered.script, { mode: 0o755 });
		git(work, ["add", "--", ".omp/push-check"]);
	}
	git(work, ["commit", "-m", "feat(gate): the parent ships its own gate [test]"]);
	git(work, ["-c", "core.hooksPath=/dev/null", "push", "-q", "origin", "HEAD:refs/heads/main"]);
	const base = remoteHead(work);
	git(work, ["switch", "-q", "-c", "reviewed"]);
	writeFileSync(join(work, "reviewed.txt"), registered?.input ?? "reviewed bytes\n");
	git(work, ["add", "--", "reviewed.txt"]);
	if (registered?.hidden) {
		writeFileSync(join(work, ".gitattributes"), "/reviewed.txt export-ignore export-subst\n");
		git(work, ["add", "--", ".gitattributes"]);
	}
	git(work, ["commit", "-m", "feat(land): reviewed exact-parent commit [test]"]);
	const reviewed = git(work, ["rev-parse", "HEAD"]).trim();
	git(work, ["switch", "-q", "main"]);
	const fakeBin = join(scratch, `cwd-bin-${id}`);
	mkdirSync(fakeBin);
	writeOvnfs(fakeBin);
	const copyRoot = join(scratch, `cwd-co-${id}`);
	mkdirSync(copyRoot);
	const state = join(scratch, `cwd-ovnfs-state-${id}`);
	mkdirSync(join(state, "git"), { recursive: true });
	const hold = [{ agent: "DarkFern", path: "reviewed.txt", exclusive: true, remaining_seconds: 3600 }];
	return { id, work, bare, base, reviewed, fakeBin, hold, state, env: { OVNFS_COPY_ROOT: copyRoot, OVNFS_STATE: state } };
}

/** Run landCommand in this process from `cwd` under exactly `env`, restoring cwd and every variable afterwards. */
async function landIn(cwd: string, env: NodeJS.ProcessEnv, flags: [string, string | true][]) {
	const before = process.cwd();
	const saved = { ...process.env };
	for (const key of Object.keys(process.env)) delete process.env[key];
	for (const [key, value] of Object.entries(env)) if (value !== undefined) process.env[key] = value;
	try {
		process.chdir(cwd);
		const command = COMMANDS.find((entry) => entry.name === "land");
		if (command === undefined) throw new Error("land is not registered");
		const request: ParsedCommand = { command, flags: new Map(flags), json: true, robot: false };
		return await land.landCommand(request);
	} finally {
		process.chdir(before);
		for (const key of Object.keys(process.env)) delete process.env[key];
		Object.assign(process.env, saved);
	}
}

test.each(["good", "bad", "disk"] as const)("LANDCHECKROOT1 exact-parent registered check: %s", async (sample) => {
	const id = globalThis.fixtureNumber;
	const gateLog = join(scratch, `registered-gate-${id}.log`);
	const checkLog = join(scratch, `registered-check-${id}.log`);
	// The healthy case also proves that committed archive attributes cannot hide or
	// change the checked bytes. It needs no second checkout or publication fixture.
	const input = sample === "good" ? "candidate good $Format:%H$\n" : "candidate bad\n";
	const canonical = sample === "good" ? "candidate bad\n" : "candidate good $Format:%H$\n";
	const body = [
		"#!/bin/sh",
		"set -eu",
		'body=$(cat reviewed.txt)',
		'printf "%s\\n" "$OMP_LAND_REPOSITORY" "$OMP_LAND_CANDIDATE_SHA" "$body" >> "$REGISTERED_CHECK_LOG"',
		'[ "$body" = \'candidate good $Format:%H$\' ]',
		"",
	].join("\n");
	const fixture = setup(gateLog, { script: body, input, hidden: sample === "good" });
	writeFileSync(join(fixture.work, "reviewed.txt"), canonical);
	const hold = sample === "good"
		? [...fixture.hold, { agent: "DarkFern", path: ".gitattributes", exclusive: true, remaining_seconds: 3600 }]
		: fixture.hold;
	const env = commandEnvironment(fixture.work, hold, { amDir: fixture.fakeBin, gitEnv: fixture.env });
	delete env.OMP_KIT_GH;
	env.REGISTERED_CHECK_LOG = checkLog;
	// Hermetic disk admission for all three samples: without the forced free bytes the good/bad
	// lands read the host's real disk, and on a suite worker near the admission floor the bad
	// sample failed DISK_ADMISSION_REFUSED before the registered check could start (SUITEDISKFLAKE1
	// ompkit-r7ke4: remote qualification of ca6251410f, free 19.66 GB vs floor 19.77 GB). The disk
	// sample keeps its own forced values and fake sbh below.
	delete env.OMP_KIT_DISK_BURST_BYTES;
	env.OMP_KIT_TEST_DISK_FREE_BYTES = "1000000000000000";
	env.OMP_KIT_TEST_CASE_CWD = fixture.work;
	if (sample === "disk") {
		// Start Bun with the fixture PATH: spawnSync's implicit environment is the
		// launch environment, not the process.env edits made by landIn.
		env.TMPDIR = join(fixture.work, "var", "agent-tmp", "check-source");
		mkdirSync(env.TMPDIR);
		env.PROBE_LOG = join(scratch, `registered-disk-${id}.log`);
		writeFileSync(join(fixture.fakeBin, "sbh"), [
			"#!/bin/sh",
			'set -- "$OVNFS_COPY_ROOT"/*',
			'q=0',
			'if [ -d "$1" ]; then',
			'  q=9000000000000000',
			'  set -- "$TMPDIR"/land-check-source.*',
			'  if [ -e "$1" ]; then echo created; else echo absent; fi >> "$PROBE_LOG"',
			'fi',
			`printf '{"reserve_state":{"burst":{"q99_bytes":%s}}}\\n' "$q"`,
			"",
		].join("\n"), { mode: 0o755 });
		const replay = await runFixtureAsync([process.execPath, "-e", `
			const { landCommand } = await import(process.argv[1]);
			const { COMMANDS } = await import(process.argv[2]);
			const result = await landCommand({ command: COMMANDS.find((entry) => entry.name === "land"),
				flags: new Map([["--exact-parent", process.argv[3]], ["--apply", true], ["--yes", true]]),
				json: true, robot: false });
			console.log(JSON.stringify(result));
			process.exitCode = result.code;
		`, process.env.LAND_MODULE ?? resolve(import.meta.dir, "../../src/land.ts"),
			resolve(import.meta.dir, "../../src/commands.ts"), fixture.reviewed],
			{ cwd: fixture.work, env, label: "LANDCHECKROOT1 destination disk refusal" });
		const output = new TextDecoder().decode(replay.stdout);
		expect(replay.rc, output).toBe(77);
		expect(JSON.parse(output).data).toMatchObject({ check: { status: "UNRUN", reason: "candidate_source_disk_refused" } });
		expect(readFileSync(env.PROBE_LOG, "utf8")).toBe("absent\n");
		expect(existsSync(checkLog)).toBe(false);
		expect(remoteHead(fixture.work)).toBe(fixture.base);
		return;
	}
	const result = await landIn(fixture.work, env, [["--exact-parent", fixture.reviewed], ["--apply", true], ["--yes", true]]);
	const output = JSON.stringify(result);
	// Read the actual registered program's observation first so the planted parent
	// fails for the wrong root, not for setup, a refused gate, or missing tooling.
	expect(existsSync(checkLog), output).toBe(true);
	expect(readFileSync(checkLog, "utf8"), "LANDCHECKROOT1 registered program read the wrong source root")
		.toBe(`${fixture.work}\n${fixture.reviewed}\n${input}`);
	const passed = sample !== "bad";
	expect(result.code, output).toBe(passed ? 0 : 1);
	expect(result.data).toMatchObject({ check: { status: passed ? "PASS" : "FAIL", checked_sha: fixture.reviewed } });
	expect(remoteHead(fixture.work)).toBe(passed ? fixture.reviewed : fixture.base);
	expect(readFileSync(join(fixture.work, "reviewed.txt"), "utf8")).toBe(canonical);
});
