import { afterAll, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { acquireReleaseLease, inspectReleaseLease } from "../../src/release-lease.ts";
import type { ReleaseCommandPlan } from "../../src/release-controller.ts";
import {
	RELEASE_QUALIFICATION_COST_MS, RELEASE_QUALIFICATION_SHARDS, RELEASE_SHARD_SECONDS, releaseServiceArgv,
} from "../../src/release-service.ts";
import { KNOWN_JOBS, renderLaunchdPlist, renderSystemdUnits, systemdTimer } from "../../src/service.ts";
import { RUN_TIME_CAPS_MS } from "../../src/service-run.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";
import { fixtureGit } from "./lib/fixture-git.ts";

// AUTORELEASE1 slice 2: the supervised release service. The fixture owns every
// command, so no live signing key, hosted CI or published release is touched;
// git is real because the selection must read a real first-parent walk.
const CLI = resolve(import.meta.dir, "../../src/cli.ts");
const scratch = ownedTmp("release-service", { root: join(import.meta.dir, "../../var/agent-tmp") });
const root = scratch.path;
afterAll(() => scratch.cleanup());

const home = join(root, "home");
const repo = join(root, "repo");
const stubs = join(root, "stubs");
const configPath = join(home, ".config", "omp-kit", "fleet-watch.json");
const launcher = join(home, ".local", "bin", "omp-kit");

/** A repository whose first-parent main holds `first`, `second`, `third`, oldest first. */
function fixtureRepo(): string[] {
	mkdirSync(repo, { recursive: true });
	fixtureGit(repo, ["init", "--quiet"]);
	const shas: string[] = [];
	for (const subject of ["first", "second", "third"]) {
		writeFileSync(join(repo, "package.json"), `${JSON.stringify({ name: "release-service-fixture", version: "0.2.200" }, null, 2)}\n`);
		writeFileSync(join(repo, `${subject}.txt`), `${subject}\n`);
		fixtureGit(repo, ["add", "--", "."]);
		fixtureGit(repo, ["commit", "--quiet", "-m", subject]);
		shas.push(fixtureGit(repo, ["rev-parse", "HEAD"]).stdout.trim());
	}
	return shas;
}

/** A stub command that records its argv and then exits `code`, optionally writing stdout or stderr. */
function stubScript(name: string, code: 0 | 1, output: { stdout?: string; stderr?: string } = {}): string {
	const path = join(stubs, `${name}.stub`);
	const lines = ["#!/bin/sh", `printf '%s\\n' "$*" >> "${join(stubs, `${name}.log`)}"`];
	if (output.stdout !== undefined) lines.push(`printf '%s\\n' "${output.stdout}"`);
	if (output.stderr !== undefined) lines.push(`printf '%s\\n' "${output.stderr}" >&2`);
	lines.push(`exit ${code}`);
	writeFileSync(path, `${lines.join("\n")}\n`);
	chmodSync(path, 0o755);
	return path;
}

/** A stub verdict: exit 0 exactly when its `--sha` argument is listed. */
function listStub(name: string, listed: readonly string[]): string {
	const path = join(stubs, `${name}.stub`);
	writeFileSync(join(stubs, `${name}.list`), listed.map(sha => `${sha}\n`).join(""));
	writeFileSync(path, `#!/bin/sh\nprintf '%s\\n' "$*" >> "${join(stubs, `${name}.log`)}"\ngrep -qx -- "$2" "${join(stubs, `${name}.list`)}"\n`);
	chmodSync(path, 0o755);
	return path;
}

function recorded(name: string): string[] {
	const path = join(stubs, `${name}.log`);
	if (!existsSync(path)) return [];
	return readFileSync(path, "utf8").split("\n").filter(line => line !== "");
}

/** The plan the fixture service runs: the middle commit is green and unreleased, the oldest shipped. */
function plan(shas: readonly string[]): ReleaseCommandPlan {
	const [oldest, middle] = shas as [string, string, string];
	return {
		green: ["sh", listStub("green", [middle]), "--sha", "%sha%"],
		released: ["sh", listStub("released", [oldest]), "--sha", "%sha%"],
		version: ["sh", stubScript("version", 0, { stdout: "9.9.9" })],
		qualify: ["sh", stubScript("qualify", 0), "--sha", "%sha%"],
		sign: ["sh", stubScript("sign", 0), "--sha", "%sha%", "--version", "%version%"],
		publish: ["sh", stubScript("publish", 0), "--sha", "%sha%", "--version", "%version%"],
	};
}

function writeConfig(shas: readonly string[]): void {
	mkdirSync(dirname(configPath), { recursive: true });
	writeFileSync(configPath, `${JSON.stringify({
		sessions: [],
		release: {
			// The documented supervised command: the kit's own leased entry, never a second publisher.
			argv: releaseServiceArgv(launcher), cwd: repo,
			repo, plan: plan(shas),
		},
	}, null, 2)}\n`);
}

function env(): Record<string, string> {
	const base: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (typeof value === "string") base[key] = value;
	return {
		...base,
		HOME: home,
		XDG_STATE_HOME: join(home, ".local", "state"),
		TMPDIR: join(home, "tmp"),
		OMP_KIT_FLEET_WATCH_CONFIG: configPath,
		OMP_KIT_LOAD_OVERRIDE: "0/8",
		OMP_KIT_TEST_LABEL_NAMESPACE: `com.omp-kit.test.releasesvc${Math.random().toString(36).slice(2, 10)}`,
		GIT_CONFIG_NOSYSTEM: "1",
		GIT_CONFIG_GLOBAL: "/dev/null",
		GIT_CEILING_DIRECTORIES: root,
	};
}

/** Run the job's own command: the supervised release entry the plist invokes. */
async function runReleaseJob(): Promise<{ rc: number | null; envelope: { data: Record<string, unknown>; errors?: { code: string; message: string }[] } }> {
	const result = await runFixtureAsync([process.execPath, CLI, "service", "run", "release", "--json"], {
		cwd: home, env: env(), floor_s: 60, label: "service run release",
	});
	const text = new TextDecoder().decode(result.stdout);
	let envelope: { data: Record<string, unknown>; errors?: { code: string; message: string }[] };
	try {
		envelope = JSON.parse(text);
	} catch {
		throw new Error(`release job emitted no JSON envelope (rc ${result.rc}): ${text}${new TextDecoder().decode(result.stderr)}`);
	}
	return { rc: result.rc, envelope };
}

mkdirSync(join(home, "tmp"), { recursive: true });
mkdirSync(join(home, ".local", "state"), { recursive: true });
mkdirSync(join(home, ".local", "bin"), { recursive: true });
mkdirSync(stubs, { recursive: true });
const shas = fixtureRepo();
writeConfig(shas);

test("(i) the release job is an hourly interval job whose rendered plist/unit invokes the release command", () => {
	const job = KNOWN_JOBS["release"]!;
	expect(job).toMatchObject({
		name: "release", label: "com.omp-kit.release", kind: "interval", intervalSeconds: 3600,
		runAtLoad: false, commandConfigKey: "release",
	});
	const program = { argv: releaseServiceArgv(launcher), cwd: repo };
	const plist = renderLaunchdPlist(home, { ...job, program }, launcher, null).text;
	expect(plist).toContain("<key>Label</key>\n\t<string>com.omp-kit.release</string>");
	expect(plist).toContain("<key>StartInterval</key>\n\t<integer>3600</integer>");
	expect(plist).toContain("<key>RunAtLoad</key>\n\t<false/>");
	expect(plist).toContain(`<string>${launcher}</string>\n\t\t<string>service</string>\n\t\t<string>run</string>\n\t\t<string>release</string>`);
	// A command-config job without its command must not render a half-built plist.
	expect(() => renderLaunchdPlist(home, { ...job }, launcher, null)).toThrow("RELEASE_UNCONFIGURED");
	const unit = renderSystemdUnits(home, { ...job, program }, launcher, null).service;
	expect(unit).toContain('"service" "run" "release"');
	// The systemd start timeout is the configured cap, never the 600 s default a qualification would outlive.
	const start = Number(/TimeoutStartSec=(\d+)/.exec(unit)?.[1]);
	expect(start * 1_000).toBeGreaterThanOrEqual(RELEASE_QUALIFICATION_COST_MS);
	expect(systemdTimer(job)).toContain("OnUnitActiveSec=3600s");
});

test("(ii) a second issuer refuses while the real lease is held; the same command cuts once when it is free", async () => {
	const [, middle] = shas as [string, string, string];
	// Reuse the real lease, not a re-implementation: hold it, then run the job's command.
	const holder = acquireReleaseLease({ repo, issuer: "HoldingSeat", ttlMs: 600_000 });
	const refused = await runReleaseJob();
	expect(refused.rc).toBe(1);
	expect(refused.envelope.data.refusal).toBe("RELEASE_LEASE_HELD");
	expect(refused.envelope.errors?.[0]?.code).toBe("RELEASE_LEASE_HELD");
	expect(recorded("qualify")).toEqual([]);
	expect(recorded("sign")).toEqual([]);
	expect(recorded("publish")).toEqual([]);
	expect(inspectReleaseLease({ repo })).toMatchObject({ state: "live", record: { issuer: "HoldingSeat" } });
	expect(holder.release()).toBe("RELEASED");

	// Control: with the lease free the identical command cuts exactly once and releases it.
	const cut = await runReleaseJob();
	expect(cut.rc).toBe(0);
	expect(cut.envelope.data).toMatchObject({ overall: "OK", sha: middle, version: "9.9.9" });
	expect(recorded("qualify")).toEqual([`--sha ${middle}`]);
	expect(recorded("sign")).toEqual([`--sha ${middle} --version 9.9.9`]);
	expect(recorded("publish")).toEqual([`--sha ${middle} --version 9.9.9`]);
	expect(inspectReleaseLease({ repo }).state).toBe("absent");
}, fixtureDeadlineS(120) * 1_000);

test("(iii) the configured run cap is at least the measured qualification cost", () => {
	// The measurement: four remote shards of ~150 files at ~250-265 s each.
	expect(RELEASE_QUALIFICATION_SHARDS).toBe(4);
	expect(RELEASE_SHARD_SECONDS).toBe(265);
	expect(RELEASE_QUALIFICATION_COST_MS).toBe(4 * 265 * 1_000);
	const cap = RUN_TIME_CAPS_MS["release"]!;
	expect(cap).toBeGreaterThanOrEqual(RELEASE_QUALIFICATION_COST_MS);
	// ... and still ends before the next hourly tick could find it running.
	expect(cap).toBeLessThan(KNOWN_JOBS["release"]!.intervalSeconds * 1_000);
});
