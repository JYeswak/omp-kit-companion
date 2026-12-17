// LANDSERVICE1: the loaded Darwin facts are injected on either test host; land, the Board
// fixture, both publication checks, Git transport and the bare ref readback use the existing paths.
import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ParsedCommand } from "../../src/cli.ts";
import { COMMANDS } from "../../src/commands.ts";
import type * as Land from "../../src/land.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { exactParentSetup, writeExactParentGate, type ExactParentSetup } from "./land-exact-parent.helpers.ts";
import { commandEnvironment, git, registerPushCheck, remoteHead, scratch } from "./private-index-land.helpers.ts";

// The parent-plant helper picks a real historical source file at runtime.
const land = (await import(process.env.LAND_MODULE ?? "../../src/land.ts")) as typeof Land;
const caseMs = fixtureDeadlineS(90) * 1_000;
const label = "com.omp-kit.pipeline-serve";
const uid = 501;
const owner = "conveyor";
const epochs = ["Fri Dec 11 06:10:01 2026", "Fri Dec 11 06:10:02 2026", "Fri Dec 11 06:10:03 2026", "Fri Dec 11 06:10:04 2026"] as const;
const pids = [15701, 15702, 15703, 15704] as const;

type Variant = "registered" | "unreachable" | "wrong-label" | "wrong-plist" | "wrong-argv" | "wrong-cwd" | "ambiguous-state"
	| "rogue-supervisor" | "manual-service" | "role-descendant" | "rogue-parent" | "rotated-start" | "rotated-token";
type Flag = [string, string | true];

function nativeFixture(fixture: ExactParentSetup, variant: Variant, gateLog: string) {
	const home = join(scratch, `service-owner-home-${globalThis.fixtureNumber++}`);
	const prefix = join(home, "registered-install");
	const supervisor = join(prefix, "service", "omp-kit-svc");
	const kit = join(prefix, "bin", "omp-kit");
	const plist = join(home, "Library", "LaunchAgents", `${label}.plist`);
	const configDir = join(home, ".config", "omp-kit");
	const stateHome = join(home, "registered-state");
	const claimDir = join(stateHome, "omp-kit", "jobs", "pipeline-serve.lock");
	for (const parent of [join(prefix, "service"), join(prefix, "bin"), join(home, "Library/LaunchAgents"), configDir, claimDir]) {
		mkdirSync(parent, { recursive: true });
	}
	const pipeline = [kit, "pipeline", "serve", "--once", "--repo", realpathSync(fixture.work), "--seat", owner];
	writeFileSync(join(configDir, "fleet-watch.json"), JSON.stringify({ pipelineServe: { argv: pipeline, cwd: realpathSync(fixture.work) } }));
	// These registered subjects live in our private fixture HOME, not the operator's installed scope.
	for (const exe of [kit, supervisor]) writeFileSync(exe, "#!/bin/sh\nexit 92\n", { mode: 0o700 });
	writeFileSync(plist, `${label}\n`);
	const claim = { pid: pids[1], startedAt: 1796969402000, token: "initial-fixture-claim", processStart: epochs[1] };
	const claimPath = join(claimDir, "pid");
	writeFileSync(claimPath, JSON.stringify(claim));
	const commands = [
		`${supervisor} service run pipeline-serve`, `${kit} service run pipeline-serve`, pipeline.join(" "),
		`${kit} land --exact-parent ${fixture.reviewed} --apply --yes --json`,
	];
	const queriedAfterChecks: number[] = [];
	let launchQueries = 0;
	return {
		queriedAfterChecks,
		probe: {
			identity: { uid, home, pid: pids[3], ppid: pids[2], executable: kit },
			query(argv: readonly string[]) {
				if (argv[0] === "/bin/launchctl") {
					expect(argv).toEqual(["/bin/launchctl", "print", `gui/${uid}/${label}`]);
					launchQueries++;
					const gates = readFileSync(gateLog, "utf8").trim().split("\n").filter(Boolean);
					queriedAfterChecks.push(gates.length);
					if (variant === "unreachable") return null;
					if (variant === "rotated-token" && launchQueries > 1) writeFileSync(claimPath, JSON.stringify({ ...claim, token: "new-fixture-acquisition" }));
					return [
						`gui/${uid}/${variant === "wrong-label" ? "com.omp-kit.other" : label} = {`,
						`\tpath = ${variant === "wrong-plist" ? `${plist}.other` : plist}`,
						"\tstate = running", `\tprogram = ${supervisor}`, "\targuments = {",
						`\t\t${supervisor}`, "\t\tservice", "\t\trun", `\t\t${variant === "wrong-argv" ? "another-job" : "pipeline-serve"}`, "\t}",
						`\tworking directory = ${variant === "wrong-cwd" ? home : realpathSync(fixture.work)}`,
						"\tenvironment = {", `\t\tHOME => ${home}`, `\t\tXDG_STATE_HOME => ${stateHome}`, "\t\tOMP_KIT_JOB => pipeline-serve",
						"\t\tOSLogRateLimit => 64", "\t\tPATH => /usr/bin:/bin",
						...(variant === "ambiguous-state" ? [`\t\tXDG_STATE_HOME => ${home}`] : []), "\t}",
						`\tpid = ${pids[0]}`, "}", "",
					].join("\n");
				}
				if (argv[0] !== "/bin/ps") return null;
				return pids.map((pid, index) => {
					let parent: number = index === 0 ? 1 : pids[index - 1]!;
					if (variant === "rogue-supervisor" && index === 0) parent = 1234;
					if (variant === "manual-service" && index === 1) parent = 1234;
					if (variant === "rogue-parent" && index === 2) parent = pids[0];
					if (variant === "role-descendant" && index === 3) parent = 1234;
					const start = variant === "rotated-start" && launchQueries > 1 && index === 1 ? epochs[2] : epochs[index];
					return `${pid} ${parent} ${uid} ${start} ${commands[index]}`;
				}).join("\n");
			},
		},
	};
}

async function runLand(fixture: ExactParentSetup, variant: Variant, holds = [{ agent: owner, path: "reviewed.txt", exclusive: true, remaining_seconds: 3600 }], flags?: Flag[]) {
	const gateLog = join(scratch, `service-owner-gates-${globalThis.fixtureNumber++}.log`);
	writeFileSync(gateLog, "");
	writeExactParentGate(fixture.work, `printf 'FRESH-GATE: GREEN commit=%s\n' "$2"`, gateLog);
	git(fixture.work, ["branch", "-m", "fixture-before-check"]);
	git(fixture.work, ["switch", "-q", "-c", "main", fixture.base]);
	registerPushCheck(fixture.work, `#!/bin/sh\nprintf 'push-check\n' >> ${JSON.stringify(gateLog)}\n`);
	fixture.base = remoteHead(fixture.work);
	git(fixture.work, ["switch", "-q", "-c", "service-candidate"]);
	git(fixture.work, ["cherry-pick", fixture.reviewed]);
	fixture.reviewed = git(fixture.work, ["rev-parse", "HEAD"]).trim();
	git(fixture.work, ["switch", "-q", "main"]);
	const native = nativeFixture(fixture, variant, gateLog);
	const env = commandEnvironment(fixture.work, holds, { amDir: fixture.fakeBin, gitEnv: fixture.env, tmuxPane: null, claimed: "not-the-service" });
	delete env.PI_SESSION_FILE;
	delete env.PRE_PUSH_FULL_SUITE;
	env.OMP_KIT_RELEASE_VERDICT = "0";
	// The test supplies only platform facts. Caller-selected identity/config paths are poison.
	env.HOME = join(scratch, "untrusted-caller-home");
	env.XDG_STATE_HOME = join(scratch, "untrusted-caller-state");
	env.OMP_KIT_INSTALL_PREFIX = join(scratch, "untrusted-caller-prefix");
	env.OMP_KIT_FLEET_WATCH_CONFIG = join(scratch, "untrusted-caller-config.json");
	env.OMP_KIT_TEST_LABEL_NAMESPACE = "com.omp-kit.test.wrong";
	const savedEnv = { ...process.env };
	const savedCwd = process.cwd();
	try {
		for (const key of Object.keys(process.env)) delete process.env[key];
		for (const [key, value] of Object.entries(env)) if (value !== undefined) process.env[key] = value;
		process.chdir(fixture.work);
		const command = COMMANDS.find(entry => entry.name === "land");
		if (!command) throw new Error("land command not installed in fixture");
		const request: ParsedCommand = { command, flags: new Map<string, string | true>(flags ?? [["--exact-parent", fixture.reviewed], ["--apply", true], ["--yes", true]]), json: true, robot: false };
		const result = await land.landCommand(request, native.probe);
		return { result, queriedAfterChecks: native.queriedAfterChecks, gates: readFileSync(gateLog, "utf8").trim().split("\n").filter(Boolean) };
	} finally {
		process.chdir(savedCwd);
		for (const key of Object.keys(process.env)) delete process.env[key];
		Object.assign(process.env, savedEnv);
	}
}

test("authorized-service publishes exactly the reviewed candidate", async () => {
	const fixture = exactParentSetup();
	const { result, gates } = await runLand(fixture, "registered");
	const observed = result.errors?.[0]?.code;
	const ref = remoteHead(fixture.work);
	if (process.env.LAND_MODULE && observed === "OWNER_UNKNOWN" && ref === fixture.base) {
		console.log("LANDSERVICE1_PARENT_ASSERTION observed=OWNER_UNKNOWN ref=base");
	}
	expect(result.code, JSON.stringify(result)).toBe(0);
	expect(result.data).toMatchObject({ owner, pushed_sha: fixture.reviewed, service_witness: { domain: `gui/${uid}`, label, holder_pid: pids[1], holder_start: epochs[1] } });
	expect(JSON.stringify(result.data)).not.toContain("initial-fixture-claim");
	expect(gates).toEqual([`--commit ${fixture.reviewed} --base ${fixture.base}`, "push-check"]);
	expect(ref).toBe(fixture.reviewed);
}, caseMs);

test("impersonation and missing custody do not publish", async () => {
	for (const variant of ["unreachable","wrong-label","wrong-plist","wrong-argv","wrong-cwd","ambiguous-state","rogue-supervisor","manual-service","role-descendant","rogue-parent"] as const) {
		const fixture = exactParentSetup();
		const { result } = await runLand(fixture, variant);
		expect(result.errors?.[0]?.code, JSON.stringify(result)).toBe("OWNER_UNKNOWN");
		expect(remoteHead(fixture.work)).toBe(fixture.base);
	}
	for (const holder of [null, "other-seat"]) {
		const fixture = exactParentSetup();
		const holds = holder === null ? [] : [{ agent: holder, path: "reviewed.txt", exclusive: true, remaining_seconds: 3600 }];
		const { result } = await runLand(fixture, "registered", holds);
		expect(result.errors?.[0]?.code, JSON.stringify(result)).toBe(holder === null ? "RESERVATION_REQUIRED" : "RESERVATION_HELD_BY_OTHER");
		expect(remoteHead(fixture.work)).toBe(fixture.base);
	}
	const selections: Flag[][] = [[["--paths", "reviewed.txt"]], [["--checkout", "owned"], ["--review", "auto"], ["--bead", "fixture-review"]]];
	for (const mode of selections) {
		const fixture = exactParentSetup();
		const flags: Flag[] = [...mode, ["--message", "feat(service): prove exact-only owner [test]"], ["--apply", true], ["--yes", true]];
		const { result, queriedAfterChecks } = await runLand(fixture, "registered", undefined, flags);
		expect(result.errors?.[0]?.code, JSON.stringify(result)).toBe("OWNER_UNKNOWN");
		expect(queriedAfterChecks).toEqual([]);
		expect(remoteHead(fixture.work)).toBe(fixture.base);
	}
}, caseMs);

test("recycled-claim after green checks refuses before transport", async () => {
	for (const variant of ["rotated-token", "rotated-start"] as const) {
		const fixture = exactParentSetup();
		const { result, gates, queriedAfterChecks } = await runLand(fixture, variant);
		expect(gates, JSON.stringify(result)).toEqual([`--commit ${fixture.reviewed} --base ${fixture.base}`, "push-check"]);
		expect(queriedAfterChecks).toEqual([0, 2]);
		expect(result.errors?.[0]?.code).toBe("OWNER_UNKNOWN");
		expect(remoteHead(fixture.work)).toBe(fixture.base);
		expect(() => git(fixture.bare, ["cat-file", "-e", `${fixture.reviewed}^{commit}`])).toThrow();
	}
}, caseMs);
