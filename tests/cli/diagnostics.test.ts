import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import type { Server } from "node:net";
import { delimiter, dirname, join } from "node:path";
import { defaultRchGcRoots, defaultRchReachability, defaultRchWorkerHealth, diagnose as diagnoseNative, health, inspectActionsBilling, inspectDicklesworthstone, inspectEffectiveRules, inspectEffectiveRulesAsync, inspectPaneIdentity, inspectRchGcRoots, inspectRchReachability, inspectRchWorkerHealth, inspectRegexTools, parseRchDaemonWorkers, parseRchProbeWorkers, rchConfigDir, readRchSocketBaseline, writeRchSocketBaseline } from "../../src/diagnostics.ts";
import type { Finding, RchConfigRead, RchDaemonWorker, RchProbeWorker, RchReachabilityDeps, RchSocketBaseline, RchWorkerHealthDeps } from "../../src/diagnostics.ts";
// Separate additive import: the shared import above stays byte-identical (fp72.96).
import { attributeAckSender } from "../../src/diagnostics.ts";
import type { IdentityAck, PaneBinding, ReservationHolder, SeatBindingRow } from "../../src/diagnostics.ts";
import { STACK_SOURCE } from "../../src/diagnostics.ts";
import { RCH_DAEMON_STATUS_TIMEOUT_MS } from "../../src/diagnostics.ts";
import { DOCTOR_INFORMATIONAL_COMPONENTS, readFleetManifest } from "../../src/diagnostics.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import type { OwnedTmp } from "../../src/kitlib/tmp.ts";
import { ompFingerprint, recordTestReceipt } from "../../src/omp-watch.ts";
import { resolveOmpIdentity } from "../../src/paths.ts";
import { snapshotWatched } from "../../src/operator-snapshot.ts";
import { runFixture, runFixtureAsync } from "./fixture-process.ts";
import { run } from "../../src/kitlib/run.ts";

const decoder = new TextDecoder();

const fixtures: OwnedTmp[] = [];
interface Fixture { base: string; root: string; home: string; project: string; bunRoot: string; bytes: string; ompPath: string }
afterEach(() => { for (const owned of fixtures.splice(0)) owned.cleanup(); });
function ownedFixture(label: string): string {
	const owned = ownedTmp(label);
	fixtures.push(owned);
	return owned.path;
}
const hash = (bytes: string) => createHash("sha256").update(bytes).digest("hex");
const environmentKeys = ["PATH", "HOME", "BUN_INSTALL", "OMP_KIT_OMP_SRC_CACHE", "OMP_KIT_OMP_SRC_FETCH", "OMP_PATH", "OMP_BIN", "OMP", "OMP_SRC", "BOARD_URL", "BOARD_TOKEN", "BOARD_PROFILE", "AGENT_NAME", "FLEET_MAIL_BACKEND", "OMP_KIT_BOARD_CLI"] as const;
const mailEnvironmentKeys = ["BOARD_URL", "BOARD_TOKEN", "BOARD_PROFILE", "AGENT_NAME", "FLEET_MAIL_BACKEND", "OMP_KIT_BOARD_CLI"] as const;
/** A doctor subprocess inherits the seat's shell; mail-backend env is not part of the fixture and must not change its verdicts. */
function withoutMailEnvironment(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
	const env: NodeJS.ProcessEnv = { ...base };
	for (const key of mailEnvironmentKeys) delete env[key];
	return env;
}
async function withEnvironment<T>(environment: Record<string, string | undefined>, run: () => Promise<T>): Promise<T> {
	const previous: Record<string, string | undefined> = {};
	for (const key of environmentKeys) {
		previous[key] = process.env[key];
		const value = environment[key];
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
	try {
		return await run();
	} finally {
		for (const key of environmentKeys) {
			const value = previous[key];
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
}
type DiagnoseInput = Parameters<typeof diagnoseNative>[0];
async function diagnose(input: DiagnoseInput): Promise<Finding[]> {
	if (!input.ompPath) return diagnoseNative(input);
	return withEnvironment({
		PATH: dirname(input.ompPath),
		HOME: input.home,
		BUN_INSTALL: dirname(dirname(input.ompPath)),
		OMP_KIT_OMP_SRC_CACHE: join(input.home, "omp-source-cache"),
		OMP_KIT_OMP_SRC_FETCH: "0",
	}, () => diagnoseNative(input));
}

function fixture(): Fixture {
	const base = ownedFixture("omp-kit-diagnostics");
	const root = join(base, "release");
	const home = join(base, "home");
	const project = join(base, "project");
	const bunRoot = join(base, "bun");
	mkdirSync(join(root, "rules"), { recursive: true });
	mkdirSync(join(root, "retired"));
	mkdirSync(home);
	mkdirSync(project);
	const bytes = "# Rule A\n";
	writeFileSync(join(root, "rules", "rule-a.md"), bytes);
	writeFileSync(join(root, "MANIFEST.tsv"), `name\tsha256\tclass\tpack\nrule-a\t${hash(bytes)}\ttripwire\tabc1234\n`);
	return { base, root, home, project, bunRoot, bytes, ompPath: join(bunRoot, "bin", "omp") };
}
function writeOmpPackage(pkg: string, version: string | null, launcherLog: string): void {
	mkdirSync(join(pkg, "dist"), { recursive: true });
	mkdirSync(join(pkg, "src", "export"), { recursive: true });
	mkdirSync(join(pkg, "src", "capability"), { recursive: true });
	mkdirSync(join(pkg, "src", "discovery"), { recursive: true });
	mkdirSync(join(pkg, "node_modules", "@oh-my-pi", "pi-natives"), { recursive: true });
	writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "@oh-my-pi/pi-coding-agent", ...(version ? { version } : {}) }));
	writeFileSync(join(pkg, "node_modules", "@oh-my-pi", "pi-natives", "package.json"), JSON.stringify({ name: "@oh-my-pi/pi-natives" }));
	for (const file of ["export/ttsr.ts", "capability/rule.ts", "discovery/helpers.ts"]) writeFileSync(join(pkg, "src", file), "export {};\n");
	const launcherVersion = version ?? "18.4.0";
	const launcher = join(pkg, "dist", "cli.js");
	writeFileSync(launcher, `#!/bin/sh\nprintf '%s\\n' "$*" >> '${launcherLog}'\nif [ "$#" -ne 1 ] || [ "$1" != "--version" ]; then exit 91; fi\nprintf 'omp/${launcherVersion}\\n'\n`);
	chmodSync(launcher, 0o755);
}
function installOmp(f: Fixture, version: string | null = "18.4.0", launcherLog = join(f.base, "bun-omp-argv.txt")): string {
	const pkg = join(f.bunRoot, "install", "global", "node_modules", "@oh-my-pi", "pi-coding-agent");
	mkdirSync(join(f.bunRoot, "bin"), { recursive: true });
	writeOmpPackage(pkg, version, launcherLog);
	symlinkSync(join(pkg, "dist", "cli.js"), f.ompPath);
	return pkg;
}
function installTernOmp(f: Fixture, version: string, stateVersion = version, sourceVersion = version): { app: string; bin: string; launcher: string; cache: string } {
	const app = join(f.base, "tern-app");
	const bin = join(app, "bin");
	const launcher = join(bin, "omp");
	const binary = join(app, "versions", version);
	const cache = join(f.base, "tern-omp-src");
	mkdirSync(bin, { recursive: true });
	mkdirSync(join(app, "versions"), { recursive: true });
	writeFileSync(binary, `#!/bin/sh\nprintf '%s\\n' "$*" >> '${join(f.base, "tern-omp-argv.txt")}'\nif [ "$#" -ne 1 ] || [ "$1" != "--version" ]; then exit 91; fi\nprintf 'omp/${version}\\n'\n`);
	chmodSync(binary, 0o755);
	symlinkSync(join("..", "versions", version), launcher);
	writeFileSync(join(app, "state.json"), JSON.stringify({ installed: { version: stateVersion } }));
	const versionDir = join(cache, version);
	writeOmpPackage(join(versionDir, "node_modules", "@oh-my-pi", "pi-coding-agent"), sourceVersion, join(f.base, "tern-source-omp-argv.txt"));
	// The source cache serves a version only with its OTel runtime entry (hasRequiredOmpSourceFiles, 78af6e905e).
	mkdirSync(join(versionDir, "node_modules", "@opentelemetry", "api", "dist"), { recursive: true });
	writeFileSync(join(versionDir, "node_modules", "@opentelemetry", "api", "dist", "index.mjs"), "export const context = {};\n");
	return { app, bin, launcher, cache };
}
function installUnmanagedOmp(f: Fixture, version: string): string {
	const root = join(f.base, "unmanaged-omp");
	const bin = join(root, "bin");
	const launcher = join(bin, "omp");
	const pkg = join(root, "package");
	mkdirSync(bin, { recursive: true });
	writeOmpPackage(pkg, version, join(f.base, "unmanaged-omp-argv.txt"));
	symlinkSync(join(pkg, "dist", "cli.js"), launcher);
	return launcher;
}
function tree(dir: string, prefix = ""): string[] {
	return readdirSync(dir).sort().flatMap((name) => {
		const file = join(dir, name);
		const stat = lstatSync(file);
		const relative = join(prefix, name);
		if (stat.isSymbolicLink()) return [`${relative}:link:${readFileSync(file).toString("hex")}`];
		if (stat.isDirectory()) return [`${relative}:dir:${stat.mode & 0o777}`, ...tree(file, relative)];
		return [`${relative}:file:${stat.mode & 0o777}:${readFileSync(file).toString("hex")}`];
	});
}
function finding(rows: readonly Finding[], component: string): Finding {
	const result = rows.find((row) => row.component === component);
	if (!result) throw new Error(`missing ${component}`);
	return result;
}

test("fresh release verifies shipped bytes but does not claim unapplied rules or effective profile", async () => {
	const f = fixture(); installOmp(f);
	const before = tree(f.home);
	const rows = await diagnose({ root: f.root, home: f.home, ompPath: f.ompPath });
	expect(tree(f.home)).toEqual(before);
	expect(finding(rows, "kit").status).toBe("OK");
	expect(finding(rows, "manifest").status).toBe("OK");
	expect(finding(rows, "omp").evidence?.version).toBe("18.4.0");
	expect(finding(rows, "installed_rules").status).toBe("DEGRADED");
	expect(finding(rows, "installed_rules").recommended_action).toContain("omp-kit apply rules --plan");
	expect(finding(rows, "effective_profile").status).toBe("UNVERIFIED");
	expect(finding(rows, "matcher").status).toBe("NOT_RUN");
	expect(finding(rows, "retired_rules").status).toBe("UNVERIFIED");
	expect(finding(rows, "unknown_rules").status).toBe("UNVERIFIED");
	expect(health(rows)).toBe("UNVERIFIED");
});

test("scoped diagnostics retain the corresponding full findings and uncertainty", async () => {
	const f = fixture(); installOmp(f);
	const input = { root: f.root, home: f.home, project: f.project, ompPath: f.ompPath };
	const full = await diagnose(input);
	const scopes: Record<string, string[]> = {
		kit: ["kit", "manifest", "planning_skill"], profile: ["effective_profile"],
		settings: ["policy"], extensions: ["extensions", "extension_imports"], router: ["router"], state_root: ["state_root"],
	};
	for (const [scope, components] of Object.entries(scopes)) {
		const scoped = await diagnose({ ...input, scope });
		// kit deliberately diagnoses the missing planning skill as well.
		expect(scoped.filter(row => components.includes(row.component) && row.component !== "planning_skill"))
			.toEqual(full.filter(row => components.includes(row.component) && row.component !== "planning_skill"));
		expect(scoped.every(row => components.includes(row.component))).toBe(true);
	}
	// Explicit omp scope performs the launcher execution cross-check; unscoped
	// inventory never executes the launcher, so only the probe fields differ.
	const scopedOmp = await diagnose({ ...input, scope: "omp" });
	expect(scopedOmp.map(row => row.component)).toEqual(["omp"]);
	const fullOmp = finding(full, "omp");
	const scopedOmpFinding = finding(scopedOmp, "omp");
	expect(fullOmp.status).toBe(scopedOmpFinding.status);
	expect(fullOmp.evidence?.launcher_version).toBe(null);
	expect(fullOmp.evidence?.launcher_version_proof).toBe("NOT_RUN");
	expect(scopedOmpFinding.evidence?.launcher_version).toBe("18.4.0");
	expect(scopedOmpFinding.evidence?.launcher_version_proof).toBe("OMP_LAUNCHER");
	const maskProbe = (row: Finding) => ({ ...row, reason: "MASKED", recommended_action: "MASKED",
		evidence: { ...row.evidence, launcher_version: "MASKED", launcher_version_proof: "MASKED" } });
	expect(maskProbe(scopedOmpFinding)).toEqual(maskProbe(fullOmp));
	expect(finding(await diagnose({ ...input, scope: "kit" }), "planning_skill").status).toBe("UNVERIFIED");
	expect(finding(await diagnose({ ...input, scope: "omp", ompPath: join(f.base, "missing") }), "omp").status).toBe("FAIL");
	const unknown = await diagnose({ ...input, scope: "not-implemented" });
	expect(unknown).toEqual([]);
	expect(health(unknown)).toBe("UNVERIFIED");
});

test("scope filtering proves launcher-only probing with no unscoped log while the eager negative breaches two seconds", async () => {
	const f = fixture(); installOmp(f);
	mkdirSync(join(f.home, ".omp", "agent"), { recursive: true });
	writeFileSync(join(f.home, ".omp", "agent", "config.yml"), "{}\n");
	const calls = join(f.base, "native-probes.log");
	// A real subprocess delay, not a fake clock. This is a synthetic regression
	// fixture, never evidence about latency of the operator's installed OMP.
	writeFileSync(f.ompPath, `#!/bin/sh\nif [ "$#" -eq 1 ] && [ "$1" = "--version" ]; then printf 'omp/18.4.0\\n'; exit 0; fi\nprintf '%s\\n' "$*" >> '${calls}'\n/bin/sleep 2.1\nprintf '[]\\n'\n`);
	const input = { root: f.root, home: f.home, project: f.project, ompPath: f.ompPath };
	// Scope latency is machine contention, not product behavior (profile: p50
	// ~6ms in-tree, 264ms tails at load ~10, 4118ms under 16-way contention
	// with zero non---version calls; publication 02a2 hit 3261ms the same
	// way). The product property the 2000ms bound stood in for is
	// structural: the scoped path can only invoke the launcher with
	// --version, which the fake answers immediately. Prove that directly:
	// the launcher probe must answer from a live execution, and the
	// unscoped-probe log must stay absent. The unscoped control below keeps
	// its deterministic >2000ms (two real 2.1s sleeps).
	const scoped = await diagnose({ ...input, scope: "omp" });
	expect(scoped.map(row => row.component)).toEqual(["omp"]);
	expect(finding(scoped, "omp").status).toBe("OK");
	expect(finding(scoped, "omp").evidence?.launcher_version).toBe("18.4.0");
	expect(finding(scoped, "omp").evidence?.launcher_version_proof).toBe("OMP_LAUNCHER");
	let unscopedCalls: string | null = null;
	try {
		unscopedCalls = readFileSync(calls, "utf8");
	} catch {
		unscopedCalls = null;
	}
	expect(unscopedCalls, `scoped diagnose must not invoke unscoped probes (fake=${f.ompPath} resolved=${realpathSync(f.ompPath)}): ${unscopedCalls}`).toBeNull();
	const inventory = await diagnose({ ...input, inventoryOnly: true });
	expect(finding(inventory, "effective_rules").status).toBe("NOT_RUN");
	expect(finding(inventory, "effective_rules").recommended_action).toContain("omp-kit doctor --scope rules --json");
	expect(health(inventory)).not.toBe("OK");
	expect(() => readFileSync(calls)).toThrow();
	const eagerStart = performance.now();
	const eager = await diagnose(input);
	expect(performance.now() - eagerStart).toBeGreaterThan(2000);
	expect(readFileSync(calls, "utf8").trim().split("\n").sort()).toEqual(["plugin list --json", "ttsr list --json"]);
	expect(finding(eager, "effective_rules").evidence?.probe_method).toBe("bounded_async_native_spawn");
	// The requested live scope still performs both checks and never reuses the
	// inventory's NOT_RUN or a prior result.
	const live = await diagnose({ ...input, scope: "rules", inventoryOnly: true });
	expect(readFileSync(calls, "utf8").trim().split("\n")).toHaveLength(4);
	expect(finding(live, "effective_rules").status).toBe(finding(eager, "effective_rules").status);
	expect(finding(live, "installed_rules")).toEqual(finding(eager, "installed_rules"));
}, 15_000);

test("CLI scopes and bare presence inventory keep explicit unperformed evidence", () => {
	const f = fixture(); installOmp(f);
	const cli = join(import.meta.dir, "../../src/cli.ts");
	const env = { ...withoutMailEnvironment(process.env), HOME: f.home, PATH: `${dirname(f.ompPath)}:/usr/bin:/bin`, XDG_STATE_HOME: join(f.base, "state") };
	const launcherLog = join(f.base, "bun-omp-argv.txt");
	for (const args of [["doctor", "--scope", "omp"], ["doctor", "--scope", "profile"], ["status"], []]) {
		rmSync(launcherLog, { force: true });
		const result = runFixture([process.execPath, cli, ...args, "--json"], { cwd: f.project, env });
		// CLOCKBOUND1: the property is that these surfaces perform no live OMP probe (the stub logs every
		// call and refuses anything but --version), not that the CLI starts within 2 s on a loaded host
		// (measured 2,516 ms at load 19 on 2026-10-31 while the code was unchanged).
		const calls = existsSync(launcherLog) ? readFileSync(launcherLog, "utf8").trim().split("\n").filter(Boolean) : [];
		expect(calls.filter(call => call !== "--version"), `${args.join(" ")}: ${decoder.decode(result.stderr)}`).toEqual([]);
		const envelope = JSON.parse(decoder.decode(result.stdout));
		const rows: Finding[] = envelope.data.findings;
		if (args[0] === "doctor") {
			expect(result.rc, decoder.decode(result.stderr)).toBe(0);
			expect(rows.map(row => row.component)).toEqual([args[2] === "omp" ? "omp" : "effective_profile"]);
			if (args[2] === "profile") expect(rows[0]?.status).toBe("UNVERIFIED");
		} else {
			expect(result.rc).toBe(rows.some(row => ["kit", "manifest", "plugin_links"].includes(row.component) && row.status === "FAIL") ? 1 : 0);
			expect(finding(rows, "effective_rules").status).toBe("NOT_RUN");
			expect(envelope.meta.verification).toBe("UNVERIFIED");
			expect(envelope.data.overall).not.toBe("OK");
		}
	}
	const missing = runFixture([process.execPath, cli, "doctor", "--scope", "omp", "--json"], {
		cwd: f.project, env: { ...env, PATH: "/usr/bin:/bin" },
	});
	expect(missing.rc, decoder.decode(missing.stderr)).toBe(3);
	expect(JSON.parse(decoder.decode(missing.stdout)).errors[0].code).toBe("OMP_UNAVAILABLE");
});
test("stale plugin symlink fails by profile and the installed release target passes", async () => {
	const f = fixture();
	mkdirSync(join(f.root, "extensions"));
	writeFileSync(join(f.root, "package.json"), JSON.stringify({ name: "omp-kit-companion", version: "0.2.24",
		omp: { extensions: ["extensions/install-ancestor-prefix.ts", "extensions/missing.ts"] } }));
	writeFileSync(join(f.root, "extensions", "install-ancestor-prefix.ts"), "export default function installScope() {}\n");
	const oldRoot = join(f.base, "old-release");
	mkdirSync(join(oldRoot, "rules"), { recursive: true });
	mkdirSync(join(oldRoot, "extensions"));
	writeFileSync(join(oldRoot, "package.json"), JSON.stringify({ name: "omp-kit-companion", version: "0.2.20" }));
	mkdirSync(join(f.home, ".omp", "profiles", "claude", "agent"), { recursive: true });
	const defaultLink = join(f.home, ".omp", "plugins", "node_modules", "omp-kit-companion");
	const claudeLink = join(f.home, ".omp", "profiles", "claude", "plugins", "node_modules", "omp-kit-companion");
	mkdirSync(dirname(defaultLink), { recursive: true });
	mkdirSync(dirname(claudeLink), { recursive: true });
	symlinkSync(oldRoot, defaultLink);
	symlinkSync(f.root, claudeLink);

	const staleRows = await diagnose({ root: f.root, home: f.home });
	const stale = finding(staleRows, "plugin_links");
	expect(stale.status).toBe("FAIL");
	expect(stale.reason).toContain("default");
	expect(stale.evidence?.stale_profiles).toEqual(["default"]);
	expect((stale.evidence?.links as Array<{ profile: string; status: string }>).find(row => row.profile === "claude")?.status).toBe("CURRENT");

	rmSync(defaultLink);
	symlinkSync(f.root, defaultLink);
	const current = finding(await diagnose({ root: f.root, home: f.home }), "plugin_links");
	expect(current.status).toBe("OK");
	expect(current.evidence?.stale_profiles).toEqual([]);
	expect(current.evidence?.packaged_extensions).toEqual(["extensions/install-ancestor-prefix.ts"]);
	const previous = finding(await diagnose({ root: oldRoot, home: f.home }), "plugin_links");
	expect(previous.evidence?.packaged_extensions).toEqual([]);
});

test("DOCTORDEGRADED1: fresh plugin rule installation is OK and a removed rule names its file", async () => {
	const f = fixture();
	writeFileSync(join(f.root, "package.json"), JSON.stringify({ name: "omp-kit-companion", version: "0.2.24" }));
	mkdirSync(join(f.root, "extensions"));
	const installed = join(f.base, "installed-plugin");
	mkdirSync(join(installed, "rules"), { recursive: true });
	writeFileSync(join(installed, "package.json"), readFileSync(join(f.root, "package.json")));
	const rule = join(installed, "rules", "rule-a.md");
	writeFileSync(rule, f.bytes);
	const link = join(f.home, ".omp", "plugins", "node_modules", "omp-kit-companion");
	mkdirSync(dirname(link), { recursive: true });
	symlinkSync(installed, link);
	const input = { root: f.root, home: f.home, scope: "rules", project: f.project };
	const healthy = await diagnose(input);
	expect(finding(healthy, "installed_rules").status).toBe("OK");
	expect(health(healthy)).toBe("OK");
	rmSync(rule);
	const degraded = finding(await diagnose(input), "installed_rules");
	expect(degraded.status).toBe("DEGRADED");
	expect(degraded.reason).toContain(join(installed, "rules", "rule-a.md"));
	expect(degraded.recommended_action).toContain("omp-kit apply plugin --plan");
	expect(existsSync(rule)).toBe(false);
});

test("DOCTORDEGRADED1: unknown activation is not a missing-rule claim; confirmed missing rules remain degraded", () => {
	const input = { home: "/fixture", ompPath: "/bin/omp", kitVersion: "0.2.24", ompVersion: "18.4.0", rules: ["rule-a"], profiles: [{ name: "default" }] };
	const unknown = inspectEffectiveRules({ ...input, probe: () => { throw new Error("ttsr exited 3"); } });
	expect(unknown.status).toBe("UNVERIFIED");
	expect(unknown.reason).toContain("could not be verified");
	expect(unknown.recommended_action).toContain("omp ttsr list --json");
	const missing = inspectEffectiveRules({ ...input, probe: (_, command) => command === "ttsr" ? [] : { npm: [], marketplace: [] } });
	expect(missing.status).toBe("DEGRADED");
	expect(missing.reason).toContain("rule-a.md");
	const mixed = inspectEffectiveRules({ ...input, profiles: [{ name: "default" }, { name: "other", issue: "no config" }], probe: (_, command) => command === "ttsr" ? [] : { npm: [], marketplace: [] } });
	expect(mixed.status).toBe("DEGRADED");
});

test("DOCTORDEGRADED1: doctor CLI rules scope accepts a fresh HOME plugin and rejects a removed file", () => {
	const f = fixture(); installOmp(f);
	const root = join(import.meta.dir, "../..");
	const version = JSON.parse(readFileSync(join(root, "package.json"), "utf8")).version;
	const manifest = readFileSync(join(root, "MANIFEST.tsv"), "utf8").trimEnd().split("\n").slice(1);
	const names = manifest.map(row => row.split("\t")[0]!);
	const installed = join(f.base, "plugin");
	mkdirSync(join(installed, "rules"), { recursive: true });
	writeFileSync(join(installed, "package.json"), JSON.stringify({ name: "omp-kit-companion", version }));
	for (const name of names) writeFileSync(join(installed, "rules", `${name}.md`), readFileSync(join(root, "rules", `${name}.md`)));
	const link = join(f.home, ".omp", "plugins", "node_modules", "omp-kit-companion");
	mkdirSync(dirname(link), { recursive: true });
	symlinkSync(installed, link);
	mkdirSync(join(f.home, ".omp", "agent"), { recursive: true });
	writeFileSync(join(f.home, ".omp", "agent", "config.yml"), "{}\n");
	const plugin = JSON.stringify({ npm: [{ name: "omp-kit-companion", version, path: installed }], marketplace: [] });
	const rules = JSON.stringify(names.map(name => ({ name, path: join(installed, "rules", `${name}.md`) })));
	const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
	writeFileSync(f.ompPath, `#!/bin/sh\ncase "$1" in\n--version) printf 'omp/18.4.0\\n';;\nplugin) printf '%s\\n' ${quote(plugin)};;\nttsr) printf '%s\\n' ${quote(rules)};;\n*) exit 91;;\nesac\n`);
	const env = { ...withoutMailEnvironment(process.env), HOME: f.home, PATH: `${dirname(f.ompPath)}:/usr/bin:/bin`, BUN_INSTALL: f.bunRoot, XDG_STATE_HOME: join(f.base, "state") };
	const argv = [process.execPath, join(root, "src/cli.ts"), "doctor", "--scope", "rules", "--json"];
	const healthy = runFixture(argv, { cwd: f.project, env });
	expect(healthy.rc, decoder.decode(healthy.stderr)).toBe(0);
	expect(JSON.parse(decoder.decode(healthy.stdout)).data.overall).toBe("OK");
	const removed = join(installed, "rules", `${names[0]}.md`);
	rmSync(removed);
	const negative = runFixture(argv, { cwd: f.project, env });
	const result = JSON.parse(decoder.decode(negative.stdout));
	expect(result.data.overall).toBe("DEGRADED");
	expect(result.data.findings.find((row: Finding) => row.component === "installed_rules").reason).toContain(removed);
});

test("DOCTORDEGRADED1: fixture install with only structural UNVERIFIED rows reports overall OK", async () => {
	const f = fixture(); installOmp(f);
	writeFileSync(join(f.root, "package.json"), JSON.stringify({ name: "omp-kit-companion", version: "0.2.24" }));
	mkdirSync(join(f.root, "extensions"));
	mkdirSync(join(f.home, ".omp", "agent"), { recursive: true });
	writeFileSync(join(f.home, ".omp", "agent", "config.yml"), "{}\n");
	mkdirSync(join(f.home, ".omp", "agent", "extensions"), { recursive: true });
	writeFileSync(join(f.home, ".omp", "agent", "extensions", "fix.ts"), "export const fix = 1;\n");
	const link = join(f.home, ".omp", "plugins", "node_modules", "omp-kit-companion");
	mkdirSync(dirname(link), { recursive: true });
	symlinkSync(f.root, link);
	const jsmPath = join(f.base, "jsm-bin", "jsm");
	mkdirSync(dirname(jsmPath), { recursive: true });
	writeFileSync(jsmPath, "#!/bin/sh\nexit 0\n");
	chmodSync(jsmPath, 0o755);
	const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
	const plugin = JSON.stringify({ npm: [{ name: "omp-kit-companion", version: "0.2.24", path: f.root }], marketplace: [] });
	const rules = JSON.stringify([{ name: "rule-a", path: join(f.root, "rules", "rule-a.md") }]);
	writeFileSync(f.ompPath, `#!/bin/sh\ncase "$1" in\n--version) printf 'omp/18.4.0\\n';;\nplugin) printf '%s\\n' ${quote(plugin)};;\nttsr) printf '%s\\n' ${quote(rules)};;\n*) exit 91;;\nesac\n`);
	const stateRoot = join(f.base, "state");
	const packageRoot = join(f.bunRoot, "install", "global", "node_modules", "@oh-my-pi", "pi-coding-agent");
	const fingerprint = ompFingerprint({ launcher: realpathSync(f.ompPath), packageRoot });
	expect(recordTestReceipt(stateRoot, { ...fingerprint, schema_version: 1, kit_version: "0.2.24", scope: "fast", status: "PASS", recorded_at: new Date().toISOString() })).toBe(true);
	const savedAgentMailRoot = process.env.AGENT_MAIL_STORAGE_ROOT;
	delete process.env.AGENT_MAIL_STORAGE_ROOT;
	try {
		const input = { root: f.root, home: f.home, project: f.project, ompPath: f.ompPath, stateRoot, jsmPath };
		const rows = await diagnose(input);
		const nonOk = rows.filter((row) => row.status !== "OK");
		expect(nonOk.length).toBeGreaterThan(0);
		for (const row of nonOk) {
			expect(row.status === "UNVERIFIED" || row.status === "NOT_RUN").toBe(true);
			expect(DOCTOR_INFORMATIONAL_COMPONENTS[row.component] ?? false).toBe(true);
		}
		expect(nonOk.map((row) => row.component)).toEqual(expect.arrayContaining(["effective_profile", "matcher"]));
		expect(health(rows)).toBe("OK");
	} finally {
		if (savedAgentMailRoot === undefined) delete process.env.AGENT_MAIL_STORAGE_ROOT;
		else process.env.AGENT_MAIL_STORAGE_ROOT = savedAgentMailRoot;
	}
	// Planted negative in the plugin-copy model (rules scope): removing one
	// installed default rule file degrades the overall and names that file.
	const copy = join(f.base, "plugin-copy");
	mkdirSync(join(copy, "rules"), { recursive: true });
	mkdirSync(join(copy, "extensions"), { recursive: true });
	writeFileSync(join(copy, "package.json"), readFileSync(join(f.root, "package.json")));
	writeFileSync(join(copy, "rules", "rule-a.md"), f.bytes);
	rmSync(link);
	symlinkSync(copy, link);
	const copyPlugin = JSON.stringify({ npm: [{ name: "omp-kit-companion", version: "0.2.24", path: copy }], marketplace: [] });
	const copyRules = JSON.stringify([{ name: "rule-a", path: join(copy, "rules", "rule-a.md") }]);
	writeFileSync(f.ompPath, `#!/bin/sh\ncase "$1" in\n--version) printf 'omp/18.4.0\\n';;\nplugin) printf '%s\\n' ${quote(copyPlugin)};;\nttsr) printf '%s\\n' ${quote(copyRules)};;\n*) exit 91;;\nesac\n`);
	const scopeInput = { root: f.root, home: f.home, project: f.project, ompPath: f.ompPath, scope: "rules" };
	expect(health(await diagnose(scopeInput))).toBe("OK");
	const removed = join(copy, "rules", "rule-a.md");
	rmSync(removed);
	const broken = await diagnose(scopeInput);
	expect(health(broken)).toBe("DEGRADED");
	expect(finding(broken, "installed_rules").reason).toContain(removed);
});

test("DOCTORDEGRADED1: a fleet-manifest rule installed byte-identical is not unknown; changed bytes are DEGRADED", async () => {
	const f = fixture();
	const fleetBytes = "# Fleet rule\n";
	writeFileSync(join(f.root, "MANIFEST.fleet.tsv"), `name\tsha256\tclass\tpack\nfleet-x\t${hash(fleetBytes)}\ttripwire\tabc1234\n`);
	mkdirSync(join(f.root, "rules-fleet"), { recursive: true });
	writeFileSync(join(f.root, "rules-fleet", "fleet-x.md"), fleetBytes);
	expect(readFleetManifest(f.root).rules.map((rule) => rule.name)).toEqual(["fleet-x"]);
	mkdirSync(join(f.home, ".agents", "rules"), { recursive: true });
	writeFileSync(join(f.home, ".agents", "rules", "rule-a.md"), f.bytes);
	writeFileSync(join(f.home, ".agents", "rules", "fleet-x.md"), fleetBytes);
	const input = { root: f.root, home: f.home, scope: "rules", project: f.project };
	const healthy = finding(await diagnose(input), "unknown_rules");
	expect(healthy.status).toBe("OK");
	expect(healthy.evidence?.fleet_managed).toEqual(["fleet-x"]);
	expect(healthy.evidence?.names).toEqual([]);
	// Planted negative: the same fleet name with changed bytes is unknown again.
	writeFileSync(join(f.home, ".agents", "rules", "fleet-x.md"), "locally edited\n");
	const edited = finding(await diagnose(input), "unknown_rules");
	expect(edited.status).toBe("DEGRADED");
	expect(edited.evidence?.names).toEqual(["fleet-x"]);
	// A file in neither manifest stays DEGRADED naming it.
	writeFileSync(join(f.home, ".agents", "rules", "fleet-x.md"), fleetBytes);
	writeFileSync(join(f.home, ".agents", "rules", "stray.md"), "unmanaged\n");
	const stray = finding(await diagnose(input), "unknown_rules");
	expect(stray.status).toBe("DEGRADED");
	expect(stray.evidence?.names).toEqual(["stray"]);
	expect(stray.evidence?.fleet_managed).toEqual(["fleet-x"]);
});

test("STAMP1: lock version differing from the release manifest is DEGRADED with versionMismatch", async () => {
	const f = fixture();
	mkdirSync(join(f.root, "extensions"));
	writeFileSync(join(f.root, "package.json"), JSON.stringify({ name: "omp-kit-companion", version: "0.2.24" }));
	writeFileSync(join(f.root, "release-manifest.json"), JSON.stringify({ version: "0.2.24" }));
	mkdirSync(join(f.home, ".omp", "profiles", "claude", "agent"), { recursive: true });
	const defaultLink = join(f.home, ".omp", "plugins", "node_modules", "omp-kit-companion");
	const claudeLink = join(f.home, ".omp", "profiles", "claude", "plugins", "node_modules", "omp-kit-companion");
	mkdirSync(dirname(defaultLink), { recursive: true });
	mkdirSync(dirname(claudeLink), { recursive: true });
	symlinkSync(f.root, defaultLink);
	symlinkSync(f.root, claudeLink);
	const lock = (version: string) => JSON.stringify({ plugins: { "omp-kit-companion": { version } } });
	mkdirSync(join(f.home, ".omp", "plugins"), { recursive: true });
	writeFileSync(join(f.home, ".omp", "plugins", "omp-plugins.lock.json"), lock("0.2.20"));
	mkdirSync(join(f.home, ".omp", "profiles", "claude", "plugins"), { recursive: true });
	writeFileSync(join(f.home, ".omp", "profiles", "claude", "plugins", "omp-plugins.lock.json"), lock("0.2.24"));

	const degraded = finding(await diagnose({ root: f.root, home: f.home }), "plugin_links");
	expect(degraded.status).toBe("DEGRADED");
	expect(degraded.evidence?.mismatch_profiles).toEqual(["default"]);
	expect((degraded.evidence?.links as Array<{ profile: string; versionMismatch?: string }>).find(row => row.profile === "default" && row.versionMismatch)?.versionMismatch).toBe("0.2.20 vs 0.2.24");

	writeFileSync(join(f.home, ".omp", "plugins", "omp-plugins.lock.json"), lock("0.2.24"));
	const current = finding(await diagnose({ root: f.root, home: f.home }), "plugin_links");
	expect(current.status).toBe("OK");
	expect(current.evidence?.mismatch_profiles).toEqual([]);
});

test("plugin-link inventory treats a named profile without an agent directory as unverified", async () => {
	const f = fixture();
	mkdirSync(join(f.root, "extensions"));
	writeFileSync(join(f.root, "package.json"), JSON.stringify({ name: "omp-kit-companion", version: "0.2.24" }));
	const defaultLink = join(f.home, ".omp", "plugins", "node_modules", "omp-kit-companion");
	mkdirSync(dirname(defaultLink), { recursive: true });
	symlinkSync(f.root, defaultLink);
	mkdirSync(join(f.home, ".omp", "profiles", "claude"), { recursive: true });

	const pluginLinks = finding(await diagnose({ root: f.root, home: f.home }), "plugin_links");
	expect(pluginLinks.status).toBe("UNVERIFIED");
	expect(pluginLinks.evidence?.missing_profiles).toEqual([]);
	expect(pluginLinks.evidence?.inventory_issue).toContain("claude");
});

test("effective profile probes do not replace installed-byte diagnostics", async () => {
	const f = fixture(); installOmp(f);
	const rows = await diagnose({ root: f.root, home: f.home, ompPath: f.ompPath });
	const effective = finding(rows, "effective_rules");
	expect(effective.status).toBe("UNVERIFIED");
	expect((effective.evidence?.profiles as Array<{ status: string }>)[0]?.status).toBe("UNVERIFIED");
	expect(finding(rows, "installed_rules").evidence?.missing).toEqual(["rule-a"]);
});

test("without a native profile probe, installed-byte diagnostics remain available", async () => {
	const f = fixture();
	const rows = await diagnose({ root: f.root, home: f.home });
	expect(finding(rows, "installed_rules").status).toBe("DEGRADED");
	expect(finding(rows, "installed_rules").evidence?.missing).toEqual(["rule-a"]);
	expect(rows.some((row) => row.component === "effective_rules")).toBe(false);
});

test("an absent installed directory cannot prove absence of retired or unknown Markdown", async () => {
	const f = fixture(); installOmp(f);
	const rows = await diagnose({ root: f.root, home: f.home, ompPath: f.ompPath });
	expect(finding(rows, "installed_rules").evidence?.missing).toEqual(["rule-a"]);
	expect(finding(rows, "retired_rules").status).toBe("UNVERIFIED");
	expect(finding(rows, "unknown_rules").status).toBe("UNVERIFIED");
	expect(finding(rows, "retired_rules").reason).toContain("not inspected");
	expect(finding(rows, "unknown_rules").recommended_action).toContain("rules");
});

test("unknown profile takes precedence over optional deterioration without concealing either finding", () => {
	const rows: Finding[] = [
		{ component: "profile", status: "UNVERIFIED", reason: "Profile not inspected", recommended_action: "Inspect with consent." },
		{ component: "rules", status: "DEGRADED", reason: "Rule missing", recommended_action: "Review apply plan." },
	];
	expect(health(rows)).toBe("UNVERIFIED");
	expect(rows[0]?.status).toBe("UNVERIFIED");
	expect(health([...rows, { component: "manifest", status: "FAIL", reason: "Bad source", recommended_action: "Replace release." }])).toBe("FAIL");
	// DOCTORDEGRADED1 (ompkit-1ra0d.9): an unexercised matcher is structural: on-disk
	// evidence can never promote it to OK. It does not degrade a run that judged other rows,
	// but a run whose only row is unexercised proved nothing, so it is never OK.
	expect(health([{ component: "matcher", status: "NOT_RUN", reason: "Not tested", recommended_action: "Run test." }])).toBe("UNVERIFIED");
	expect(health([{ component: "manifest", status: "OK", reason: "Verified", recommended_action: "None." }, { component: "matcher", status: "NOT_RUN", reason: "Not tested", recommended_action: "Run test." }])).toBe("OK");
});

test("matching installed bytes establish equality but an old record never confers ownership", async () => {
	const f = fixture(); installOmp(f);
	mkdirSync(join(f.home, ".agents", "rules"), { recursive: true });
	writeFileSync(join(f.home, ".agents", "rules", "rule-a.md"), f.bytes);
	// Production creates the state root 0700 and the scratch-users lock refuses any group/other bit (PERMISSIVE_MODE),
	// so a fixture that makes it with the default umask poisons every later lock in the same test process.
	mkdirSync(join(f.home, ".local", "state", "omp-kit"), { recursive: true, mode: 0o700 });
	writeFileSync(join(f.home, ".local", "state", "omp-kit", "installed.tsv"), `name\tsha256\tpack\tinstalled_utc\nrule-a\t${hash(f.bytes)}\tabc1234\t2026-09-28T00:00:00Z\n`);
	const rows = await diagnose({ root: f.root, home: f.home, ompPath: f.ompPath });
	expect(finding(rows, "installed_rules").status).toBe("UNVERIFIED");
	expect(finding(rows, "installed_rules").evidence?.matching).toEqual(["rule-a"]);
	expect(finding(rows, "installed_rules").evidence?.ownership).toBe("LEGACY_RECORD_ONLY");
	expect(finding(rows, "installed_rules").recommended_action).toContain("omp-kit apply rules --plan");
});

test("installed byte drift cannot inherit a legacy ownership claim", async () => {
	const f = fixture(); installOmp(f);
	mkdirSync(join(f.home, ".agents", "rules"), { recursive: true });
	writeFileSync(join(f.home, ".agents", "rules", "rule-a.md"), "user edit\n");
	const rows = await diagnose({ root: f.root, home: f.home, ompPath: f.ompPath });
	expect(finding(rows, "installed_rules").status).toBe("DEGRADED");
	expect(finding(rows, "installed_rules").evidence?.drifted).toEqual(["rule-a"]);
	expect(finding(rows, "installed_rules").evidence?.ownership).toBe("UNVERIFIED");
	expect(finding(rows, "installed_rules").recommended_action).toContain("omp-kit apply rules --plan");
});

test.each(["rule-a\tbad\ttripwire\tabc1234", "rule-a\tHASH\ttripwire\tabc1234\nrule-a\tHASH\ttripwire\tabc1234", "../outside\tHASH\ttripwire\tabc1234", "rule-a\tHASH\tunknown\tabc1234", "rule-a\tHASH\ttripwire\t../bad"]) ("invalid manifest row rejects inventory: %s", async (row) => {
	const f = fixture(); installOmp(f);
	writeFileSync(join(f.root, "MANIFEST.tsv"), `name\tsha256\tclass\tpack\n${row.replaceAll("HASH", hash(f.bytes))}\n`);
	const rows = await diagnose({ root: f.root, home: f.home, ompPath: f.ompPath });
	expect(finding(rows, "manifest").status).toBe("FAIL");
	expect(finding(rows, "installed_rules").status).toBe("UNVERIFIED");
	expect(finding(rows, "manifest").recommended_action).toContain("release");
	expect(health(rows)).toBe("FAIL");
});

test("documented uncommitted pack is valid source bytes but not verified release provenance", async () => {
	const f = fixture(); installOmp(f);
	writeFileSync(join(f.root, "MANIFEST.tsv"), `name\tsha256\tclass\tpack\nrule-a\t${hash(f.bytes)}\ttripwire\tuncommitted-2026-09-28\n`);
	const rows = await diagnose({ root: f.root, home: f.home, ompPath: f.ompPath });
	expect(finding(rows, "manifest").status).toBe("UNVERIFIED");
	expect(finding(rows, "manifest").evidence?.source_proof).toBe("SOURCE_UNVERIFIED");
	expect(finding(rows, "kit").status).toBe("UNVERIFIED");
	expect(finding(rows, "installed_rules").status).toBe("DEGRADED");
	expect(finding(rows, "manifest").recommended_action).toContain("release");
});

test("shipped rule byte mismatch invalidates source manifest even when installed copy matches declared hash", async () => {
	const f = fixture(); installOmp(f);
	writeFileSync(join(f.root, "rules", "rule-a.md"), "tampered source\n");
	const rows = await diagnose({ root: f.root, home: f.home, ompPath: f.ompPath });
	expect(finding(rows, "manifest").status).toBe("FAIL");
	expect(finding(rows, "installed_rules").status).toBe("UNVERIFIED");
});

test("retired and unknown Markdown remain observable without being removed", async () => {
	const f = fixture(); installOmp(f);
	writeFileSync(join(f.root, "retired", "old-rule.md"), "retired\n");
	mkdirSync(join(f.home, ".agents", "rules"), { recursive: true });
	writeFileSync(join(f.home, ".agents", "rules", "old-rule.md"), "user owned\n");
	writeFileSync(join(f.home, ".agents", "rules", "other.md"), "other\n");
	const before = tree(f.home);
	const rows = await diagnose({ root: f.root, home: f.home, ompPath: f.ompPath });
	expect(tree(f.home)).toEqual(before);
	expect(finding(rows, "retired_rules").evidence?.present).toEqual(["old-rule"]);
	expect(finding(rows, "unknown_rules").evidence?.names).toEqual(["other"]);
	expect(finding(rows, "retired_rules").recommended_action).toContain("omp-kit apply rules --plan");
	expect(finding(rows, "unknown_rules").status).toBe("DEGRADED");
});

test("symlinked shipped rule and installed target never read outside their roots", async () => {
	const f = fixture(); installOmp(f);
	const outside = join(f.base, "outside.md");
	writeFileSync(outside, f.bytes);
	rmSync(join(f.root, "rules", "rule-a.md"));
	symlinkSync(outside, join(f.root, "rules", "rule-a.md"));
	let rows = await diagnose({ root: f.root, home: f.home, ompPath: f.ompPath });
	expect(finding(rows, "manifest").status).toBe("FAIL");
	rmSync(join(f.root, "rules", "rule-a.md"));
	writeFileSync(join(f.root, "rules", "rule-a.md"), f.bytes);
	mkdirSync(join(f.home, ".agents", "rules"), { recursive: true });
	symlinkSync(outside, join(f.home, ".agents", "rules", "rule-a.md"));
	rows = await diagnose({ root: f.root, home: f.home, ompPath: f.ompPath });
	expect(finding(rows, "installed_rules").status).toBe("DEGRADED");
	expect(finding(rows, "installed_rules").evidence?.unsafe).toEqual(["rule-a"]);
});

test("project shadow with different bytes reports precedence risk without executing project contents", async () => {
	const f = fixture(); installOmp(f);
	const local = join(f.project, ".omp", "rules");
	mkdirSync(local, { recursive: true });
	writeFileSync(join(local, "rule-a.md"), "#!/bin/sh\nexit 72\n");
	const before = tree(f.project);
	const rows = await diagnose({ root: f.root, home: f.home, project: f.project, ompPath: f.ompPath });
	expect(tree(f.project)).toEqual(before);
	expect(finding(rows, "project_rules").status).toBe("DEGRADED");
	expect(finding(rows, "project_rules").evidence?.mismatched_shadows).toEqual(["rule-a"]);
	expect(finding(rows, "project_rules").recommended_action).toContain("project");
});

test("missing selected project is not a verified absence of shadow rules", async () => {
	const f = fixture(); installOmp(f);
	const missing = join(f.base, "missing-project");
	const rows = await diagnose({ root: f.root, home: f.home, project: missing, ompPath: f.ompPath });
	expect(finding(rows, "project_rules").status).toBe("UNVERIFIED");
	expect(finding(rows, "project_rules").reason).toContain("not inspected");
	expect(finding(rows, "project_rules").recommended_action).toContain("project");
});

test("missing OMP and unverifiable package version stay distinct from verified OMP", async () => {
	const f = fixture();
	let rows = await diagnose({ root: f.root, home: f.home, ompPath: f.ompPath });
	expect(finding(rows, "omp").status).toBe("FAIL");
	expect(finding(rows, "omp").evidence?.availability).toBe("UNAVAILABLE");
	expect(finding(rows, "omp").recommended_action).toContain("OMP");
	installOmp(f, null);
	rows = await diagnose({ root: f.root, home: f.home, ompPath: f.ompPath });
	expect(finding(rows, "omp").status).toBe("UNVERIFIED");
	expect(finding(rows, "omp").evidence?.version).toBe(null);
});
test("OMP doctor reports both manager-installed versions and the exact PATH winner without mutation", async () => {
	const f = fixture();
	const tern = installTernOmp(f, "18.4.0");
	installOmp(f, "18.5.0");
	const homeBefore = tree(f.home);
	const ternBefore = tree(tern.app);
	const bunBefore = tree(f.bunRoot);
	const ternEnvironment = {
		PATH: `${tern.bin}${delimiter}${dirname(f.ompPath)}`,
		HOME: f.home,
		BUN_INSTALL: f.bunRoot,
		OMP_KIT_OMP_SRC_CACHE: tern.cache,
		OMP_KIT_OMP_SRC_FETCH: "0",
	};
	const ternFinding = finding(await withEnvironment(ternEnvironment, () => diagnoseNative({ root: f.root, home: f.home, scope: "omp", ompPath: tern.launcher })), "omp");
	expect(ternFinding.status).toBe("OK");
	expect(ternFinding.evidence).toMatchObject({
		availability: "PRESENT",
		location: realpathSync(tern.launcher),
		manager_source: "tern",
		manager_versions: {
			tern: { status: "PRESENT", version: "18.4.0", provenance: "TERN_STATE" },
			bun: { status: "PRESENT", version: "18.5.0", provenance: "BUN_PACKAGE_METADATA" },
		},
		version: "18.4.0",
		version_proof: "PACKAGE_METADATA",
		launcher_version: "18.4.0",
		launcher_version_proof: "OMP_LAUNCHER",
	});
	const bunEnvironment = { ...ternEnvironment, PATH: `${dirname(f.ompPath)}${delimiter}${tern.bin}` };
	const bunFinding = finding(await withEnvironment(bunEnvironment, () => diagnoseNative({ root: f.root, home: f.home, scope: "omp", ompPath: f.ompPath })), "omp");
	expect(bunFinding.status).toBe("OK");
	expect(bunFinding.evidence).toMatchObject({
		availability: "PRESENT",
		location: realpathSync(f.ompPath),
		manager_source: "bun",
		manager_versions: {
			tern: { status: "PRESENT", version: "18.4.0", provenance: "TERN_STATE" },
			bun: { status: "PRESENT", version: "18.5.0", provenance: "BUN_PACKAGE_METADATA" },
		},
		version: "18.5.0",
		version_proof: "PACKAGE_METADATA",
		launcher_version: "18.5.0",
		launcher_version_proof: "OMP_LAUNCHER",
	});
	expect(tree(f.home)).toEqual(homeBefore);
	expect(tree(tern.app)).toEqual(ternBefore);
	expect(tree(f.bunRoot)).toEqual(bunBefore);
	expect(readFileSync(join(f.base, "tern-omp-argv.txt"), "utf8").trim().split("\n").every(arg => arg === "--version")).toBe(true);
	expect(readFileSync(join(f.base, "bun-omp-argv.txt"), "utf8").trim().split("\n").every(arg => arg === "--version")).toBe(true);
});
test("native doctor CLI reports exact Tern and Bun manager observations", () => {
	const f = fixture();
	const tern = installTernOmp(f, "18.4.0");
	installOmp(f, "18.5.0");
	const cli = join(import.meta.dir, "../../src/cli.ts");
	const common = {
		...process.env,
		HOME: f.home,
		BUN_INSTALL: f.bunRoot,
		OMP_KIT_OMP_SRC_CACHE: tern.cache,
		OMP_KIT_OMP_SRC_FETCH: "0",
		XDG_STATE_HOME: join(f.base, "state"),
		OMP_PATH: "",
		OMP_BIN: "",
		OMP: "",
		OMP_SRC: "",
	};
	const agentConfigDir = join(f.home, ".omp", "agent");
	mkdirSync(agentConfigDir, { recursive: true });
	writeFileSync(join(agentConfigDir, "config.yml"), "extensions: []\n");
	const before = { config: tree(agentConfigDir), tern: tree(tern.app), bun: tree(f.bunRoot) };
	for (const [manager, bin, expectedVersion] of [
		["tern", tern.bin, "18.4.0"],
		["bun", dirname(f.ompPath), "18.5.0"],
	] as const) {
		const env = { ...common, PATH: `${bin}${delimiter}${manager === "tern" ? dirname(f.ompPath) : tern.bin}${delimiter}/usr/bin:/bin` };
		const result = runFixture([process.execPath, cli, "doctor", "--scope", "omp", "--json"], {
			cwd: f.project, env,
		});
		expect(result.rc, decoder.decode(result.stderr)).toBe(0);
		const envelope = JSON.parse(decoder.decode(result.stdout));
		const rows: Finding[] = envelope.data.findings;
		expect(rows.map(row => row.component)).toEqual(["omp"]);
		expect(finding(rows, "omp")).toMatchObject({
			status: "OK",
			evidence: {
				location: realpathSync(join(bin, "omp")),
				manager_source: manager,
				manager_versions: {
					tern: { status: "PRESENT", version: "18.4.0", provenance: "TERN_STATE" },
					bun: { status: "PRESENT", version: "18.5.0", provenance: "BUN_PACKAGE_METADATA" },
				},
				version: expectedVersion,
				version_proof: "PACKAGE_METADATA",
				launcher_version: expectedVersion,
				launcher_version_proof: "OMP_LAUNCHER",
			},
		});
	}
	expect({ config: tree(agentConfigDir), tern: tree(tern.app), bun: tree(f.bunRoot) }).toEqual(before);
	expect(readFileSync(join(f.base, "tern-omp-argv.txt"), "utf8").trim().split("\n").every(arg => arg === "--version")).toBe(true);
	expect(readFileSync(join(f.base, "bun-omp-argv.txt"), "utf8").trim().split("\n").every(arg => arg === "--version")).toBe(true);
});
test("an unknown OMP manager is explicit and cannot yield a verified current finding", async () => {
	const f = fixture();
	const launcher = installUnmanagedOmp(f, "18.6.0");
	const environment = {
		PATH: dirname(launcher),
		HOME: f.home,
		BUN_INSTALL: join(f.base, "missing-bun"),
		OMP_KIT_OMP_SRC_CACHE: join(f.home, "omp-source-cache"),
		OMP_KIT_OMP_SRC_FETCH: "0",
	};
	const row = finding(await withEnvironment(environment, () => diagnoseNative({ root: f.root, home: f.home, scope: "omp", ompPath: launcher })), "omp");
	expect(row.status).toBe("UNVERIFIED");
	expect(row.evidence).toMatchObject({
		availability: "UNVERIFIED",
		location: realpathSync(launcher),
		manager_source: "unknown",
		manager_versions: {
			tern: { status: "UNAVAILABLE", version: null, provenance: "TERN_STATE" },
			bun: { status: "UNAVAILABLE", version: null, provenance: "BUN_PACKAGE_METADATA" },
		},
		version: "18.6.0",
		launcher_version: "18.6.0",
	});
});
test("a conflicting requested launcher cannot override the PATH winner", async () => {
	const f = fixture();
	const tern = installTernOmp(f, "18.4.0");
	installOmp(f, "18.5.0");
	const environment = {
		PATH: `${dirname(f.ompPath)}${delimiter}${tern.bin}`,
		HOME: f.home,
		BUN_INSTALL: f.bunRoot,
		OMP_KIT_OMP_SRC_CACHE: tern.cache,
		OMP_KIT_OMP_SRC_FETCH: "0",
	};
	const row = finding(await withEnvironment(environment, () => diagnoseNative({ root: f.root, home: f.home, scope: "omp", ompPath: tern.launcher })), "omp");
	expect(row.status).toBe("UNVERIFIED");
	expect(row.reason).toContain("PATH-selected launcher");
	expect(row.evidence).toMatchObject({
		availability: "UNVERIFIED",
		location: realpathSync(f.ompPath),
		requested_location: realpathSync(tern.launcher),
		manager_source: "bun",
	});
});
test("stale Tern manager state and wrong-version source remain unverified", async () => {
	const stale = fixture();
	const staleTern = installTernOmp(stale, "18.4.0", "18.3.0");
	const staleEnvironment = {
		PATH: staleTern.bin,
		HOME: stale.home,
		BUN_INSTALL: join(stale.base, "missing-bun"),
		OMP_KIT_OMP_SRC_CACHE: staleTern.cache,
		OMP_KIT_OMP_SRC_FETCH: "0",
	};
	const staleRow = finding(await withEnvironment(staleEnvironment, () => diagnoseNative({ root: stale.root, home: stale.home, scope: "omp", ompPath: staleTern.launcher })), "omp");
	expect(staleRow.status).toBe("UNVERIFIED");
	expect(staleRow.evidence).toMatchObject({
		manager_source: "tern",
		manager_versions: { tern: { status: "UNVERIFIED", version: "18.3.0", provenance: "TERN_STATE" } },
	});

	const wrongSource = fixture();
	const wrongTern = installTernOmp(wrongSource, "18.4.0", "18.4.0", "18.3.0");
	const wrongEnvironment = {
		PATH: wrongTern.bin,
		HOME: wrongSource.home,
		BUN_INSTALL: join(wrongSource.base, "missing-bun"),
		OMP_KIT_OMP_SRC_CACHE: wrongTern.cache,
		OMP_KIT_OMP_SRC_FETCH: "0",
	};
	const wrongRow = finding(await withEnvironment(wrongEnvironment, () => diagnoseNative({ root: wrongSource.root, home: wrongSource.home, scope: "omp", ompPath: wrongTern.launcher })), "omp");
	expect(wrongRow.status).toBe("UNVERIFIED");
	expect(wrongRow.evidence).toMatchObject({
		manager_source: "tern",
		manager_versions: { tern: { status: "PRESENT", version: "18.4.0", provenance: "TERN_STATE" } },
		version: null,
	});
});

test("recognized default and named YAML compare policy and extension bytes without asserting runtime activation", async () => {
	const f = fixture(); installOmp(f);
	const config = "ttsr:\n  enabled: true\n  repeatMode: after-gap\n  repeatGap: 0\n  contextMode: keep\n  disabledRules: []\nextensions:\n  - PATH\n";
	mkdirSync(join(f.root, "policy")); mkdirSync(join(f.root, "extensions"));
	writeFileSync(join(f.root, "policy", "ttsr.json"), '{"enabled":true,"repeatMode":"after-gap","repeatGap":0,"contextMode":"keep","disabledRules":[]}');
	writeFileSync(join(f.root, "policy", "extensions.json"), '{"extensions":["kit-guard-optin.ts"],"skipProfiles":[]}');
	writeFileSync(join(f.root, "extensions", "kit-guard-optin.ts"), "export const guard = true;\n");
	const extension = join(f.home, ".omp", "omp-extensions", "kit-guard-optin.ts");
	mkdirSync(join(f.home, ".omp", "omp-extensions"), { recursive: true });
	writeFileSync(extension, "export const guard = true;\n");
	for (const dir of [join(f.home, ".omp", "agent"), join(f.home, ".omp", "profiles", "work", "agent")]) {
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "config.yml"), config.replace("PATH", extension));
	}
	const before = tree(f.home);
	const rows = await diagnose({ root: f.root, home: f.home, ompPath: f.ompPath });
	expect(tree(f.home)).toEqual(before);
	expect(finding(rows, "policy").status).toBe("OK");
	expect(finding(rows, "policy").evidence?.matching_profiles).toEqual(["default", "work"]);
	expect(finding(rows, "extensions").status).toBe("OK");
	expect(finding(rows, "extensions").evidence?.listed_profiles).toEqual(["default", "work"]);
	expect(finding(rows, "effective_profile").status).toBe("UNVERIFIED");
	expect(finding(rows, "effective_profile").evidence?.backup_scope).toContain(join(f.home, ".omp", "profiles", "work", "agent", "settings.json"));
});

test("profile YAML takes precedence over ignored legacy settings without migrating them", async () => {
	const f = fixture(); installOmp(f);
	const policy = { enabled: true, repeatMode: "after-gap", repeatGap: 0, contextMode: "keep", disabledRules: [] };
	mkdirSync(join(f.root, "policy"));
	writeFileSync(join(f.root, "policy", "ttsr.json"), JSON.stringify(policy));
	for (const [name, filename] of [["default", "config.yml"], ["claude", "config.yaml"]] as const) {
		const dir = name === "default" ? join(f.home, ".omp", "agent") : join(f.home, ".omp", "profiles", name, "agent");
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, filename), `ttsr: ${JSON.stringify(policy)}\n`);
		writeFileSync(join(dir, "settings.json"), '{"ttsr":{"enabled":false},"packages":[]}');
	}
	writeFileSync(join(f.home, ".omp", "agent", "config.yaml"), "ttsr:\n  enabled: false\n");
	const before = tree(f.home);
	const rows = await diagnose({ root: f.root, home: f.home, ompPath: f.ompPath, scope: "settings" });
	expect(finding(rows, "policy").status).toBe("OK");
	expect(finding(rows, "policy").evidence?.matching_profiles).toEqual(["default", "claude"]);
	expect(tree(f.home)).toEqual(before);
	// Neither valid legacy settings nor lower-priority YAML may hide invalid selected YAML.
	writeFileSync(join(f.home, ".omp", "agent", "config.yml"), "ttsr: [\n");
	const broken = await diagnose({ root: f.root, home: f.home, ompPath: f.ompPath, scope: "settings" });
	expect(finding(broken, "policy").status).toBe("UNVERIFIED");
	expect(finding(broken, "policy").evidence?.unverified_profiles).toEqual(["default"]);
});

test("opaque or malformed profile remains unverified with concrete backup and consent boundary", async () => {
	const f = fixture(); installOmp(f);
	mkdirSync(join(f.root, "policy"));
	writeFileSync(join(f.root, "policy", "ttsr.json"), '{"enabled":true,"repeatMode":"after-gap","repeatGap":0,"contextMode":"keep","disabledRules":[]}');
	const agent = join(f.home, ".omp", "agent");
	mkdirSync(agent, { recursive: true });
	writeFileSync(join(agent, "config.yml"), "ttsr: [not a mapping]\n");
	const before = tree(f.home);
	const rows = await diagnose({ root: f.root, home: f.home, ompPath: f.ompPath });
	expect(tree(f.home)).toEqual(before);
	expect(finding(rows, "policy").status).toBe("UNVERIFIED");
	const effective = finding(rows, "effective_profile");
	expect(effective.evidence?.backup_scope).toEqual(expect.arrayContaining([join(agent, "config.yml"), join(agent, "settings.json")]));
	expect(effective.recommended_action).toContain("omp config list");
	expect(effective.recommended_action).not.toContain("--deep");
});

test("removed named profile is not recreated or treated as an observed config", async () => {
	const f = fixture(); installOmp(f);
	mkdirSync(join(f.home, ".omp", "profiles", "gone"), { recursive: true });
	const before = tree(f.home);
	const rows = await diagnose({ root: f.root, home: f.home, ompPath: f.ompPath });
	expect(tree(f.home)).toEqual(before);
	expect(finding(rows, "effective_profile").evidence?.profiles).toEqual(["default"]);
	expect(finding(rows, "policy").status).toBe("UNVERIFIED");
});

test("disabled global, project, and unknown-provider names remain disabled and distinctly conflicted", async () => {
	const f = fixture(); installOmp(f);
	mkdirSync(join(f.root, "policy"));
	writeFileSync(join(f.root, "policy", "ttsr.json"), '{"enabled":true,"repeatMode":"after-gap","repeatGap":0,"contextMode":"keep","disabledRules":[]}');
	const agent = join(f.home, ".omp", "agent");
	mkdirSync(agent, { recursive: true });
	writeFileSync(join(agent, "config.yml"), "ttsr:\n  enabled: true\n  repeatMode: after-gap\n  repeatGap: 0\n  contextMode: keep\n  disabledRules: [rule-a, project-only, builtin-only]\n");
	mkdirSync(join(f.home, ".agents", "rules"), { recursive: true });
	writeFileSync(join(f.home, ".agents", "rules", "rule-a.md"), f.bytes);
	mkdirSync(join(f.project, ".omp", "rules"), { recursive: true });
	writeFileSync(join(f.project, ".omp", "rules", "project-only.md"), "local\n");
	const before = tree(f.home);
	const rows = await diagnose({ root: f.root, home: f.home, project: f.project, ompPath: f.ompPath });
	expect(tree(f.home)).toEqual(before);
	expect(finding(rows, "policy").status).toBe("DEGRADED");
	expect(finding(rows, "policy").evidence?.disabled_conflicts).toEqual([
		{ profile: "default", name: "rule-a", provider: "global" },
		{ profile: "default", name: "project-only", provider: "project" },
		{ profile: "default", name: "builtin-only", provider: "unknown" },
	]);
	expect(finding(rows, "policy").recommended_action).toContain("Do not re-enable");
});

test("skipProfiles and project extensions empty override never count installed bytes as loaded", async () => {
	const f = fixture(); installOmp(f);
	mkdirSync(join(f.root, "policy")); mkdirSync(join(f.root, "extensions"));
	writeFileSync(join(f.root, "policy", "extensions.json"), '{"extensions":["kit-guard-optin.ts"],"skipProfiles":["work"]}');
	writeFileSync(join(f.root, "extensions", "kit-guard-optin.ts"), "guard\n");
	const ext = join(f.home, ".omp", "omp-extensions", "kit-guard-optin.ts");
	mkdirSync(join(f.home, ".omp", "omp-extensions"), { recursive: true });
	writeFileSync(ext, "guard\n");
	const config = `extensions:\n  - ${ext}\n`;
	for (const dir of [join(f.home, ".omp", "agent"), join(f.home, ".omp", "profiles", "work", "agent")]) {
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "config.yml"), config);
	}
	mkdirSync(join(f.project, ".omp"), { recursive: true });
	writeFileSync(join(f.project, ".omp", "config.yml"), "extensions: []\n");
	const before = tree(f.home); const projectBefore = tree(f.project);
	const rows = await diagnose({ root: f.root, home: f.home, project: f.project, ompPath: f.ompPath });
	expect(tree(f.home)).toEqual(before);
	expect(tree(f.project)).toEqual(projectBefore);
	expect(finding(rows, "extensions").status).toBe("UNVERIFIED");
	expect(finding(rows, "extensions").evidence?.skipped_profiles).toEqual(["work"]);
	expect(finding(rows, "extensions").evidence?.project_override).toBe("EMPTY_ARRAY");
	expect(finding(rows, "extensions").reason).toContain("inactive");
});

test("fresh and partial opt-in installs remain separate from rule hash findings and optional JSM", async () => {
	const f = fixture(); installOmp(f);
	mkdirSync(join(f.root, "policy")); mkdirSync(join(f.root, "extensions"));
	writeFileSync(join(f.root, "policy", "ttsr.json"), '{"enabled":true,"repeatMode":"after-gap","repeatGap":0,"contextMode":"keep","disabledRules":[]}');
	writeFileSync(join(f.root, "policy", "extensions.json"), '{"extensions":["kit-guard-optin.ts"],"skipProfiles":[]}');
	writeFileSync(join(f.root, "extensions", "kit-guard-optin.ts"), "shipped\n");
	let rows = await diagnose({ root: f.root, home: f.home, ompPath: f.ompPath, jsmPath: join(f.base, "missing-jsm") });
	expect(finding(rows, "policy").status).toBe("UNVERIFIED");
	expect(finding(rows, "extensions").status).toBe("UNVERIFIED");
	expect(finding(rows, "extensions").evidence?.missing).toEqual(["kit-guard-optin.ts"]);
	expect(finding(rows, "router").status).toBe("DEGRADED");
	expect(finding(rows, "router").evidence?.optional).toBe(true);
	expect(finding(rows, "installed_rules").status).toBe("DEGRADED");
	const dir = join(f.home, ".omp", "agent");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "config.yml"), "extensions: []\n");
	rows = await diagnose({ root: f.root, home: f.home, ompPath: f.ompPath, jsmPath: join(f.base, "missing-jsm") });
	expect(finding(rows, "extensions").status).toBe("DEGRADED");
	expect(finding(rows, "extensions").evidence?.missing).toEqual(["kit-guard-optin.ts", "profile:default"]);
});
test("profile entry pointing at an unversioned file is reported by doctor", async () => {
	const f = fixture(); installOmp(f);
	mkdirSync(join(f.root, "policy")); mkdirSync(join(f.root, "extensions"));
	writeFileSync(join(f.root, "policy", "extensions.json"), '{"extensions":["kit-guard-optin.ts"],"skipProfiles":[]}');
	writeFileSync(join(f.root, "extensions", "kit-guard-optin.ts"), "shipped\n");
	const ext = join(f.home, ".omp", "omp-extensions", "kit-guard-optin.ts");
	mkdirSync(join(f.home, ".omp", "omp-extensions"), { recursive: true });
	writeFileSync(ext, "shipped\n");
	const stray = join(f.home, ".omp", "omp-extensions", "hand-placed.ts");
	writeFileSync(stray, "operator bytes\n");
	const agent = join(f.home, ".omp", "agent");
	mkdirSync(agent, { recursive: true });
	writeFileSync(join(agent, "config.yml"), `extensions:\n  - ${ext}\n  - ${stray}\n`);
	const before = tree(f.home);
	const rows = await diagnose({ root: f.root, home: f.home, ompPath: f.ompPath });
	expect(tree(f.home)).toEqual(before);
	expect(finding(rows, "extensions").status).toBe("DEGRADED");
	const unversioned = finding(rows, "extensions").evidence?.unversioned_extensions as { profile: string; path: string }[];
	expect(unversioned.map((entry) => entry.path)).toEqual([stray]);
	expect(unversioned[0]?.profile).toBe("default");
});

test("unsafe profile config symlink does not read outside HOME", async () => {
	const f = fixture(); installOmp(f);
	mkdirSync(join(f.root, "policy"));
	writeFileSync(join(f.root, "policy", "ttsr.json"), '{"enabled":true,"repeatMode":"after-gap","repeatGap":0,"contextMode":"keep","disabledRules":[]}');
	const outside = join(f.base, "outside.yml");
	writeFileSync(outside, "ttsr:\n  enabled: true\n  repeatMode: after-gap\n  repeatGap: 0\n  contextMode: keep\n  disabledRules: []\n");
	const agent = join(f.home, ".omp", "agent");
	mkdirSync(agent, { recursive: true });
	symlinkSync(outside, join(agent, "config.yml"));
	const before = tree(f.home);
	const rows = await diagnose({ root: f.root, home: f.home, ompPath: f.ompPath });
	expect(tree(f.home)).toEqual(before);
	expect(finding(rows, "policy").status).toBe("UNVERIFIED");
	expect(finding(rows, "policy").evidence?.unverified_profiles).toEqual(["default"]);
});

test("project-level disabledRules overlay is not hidden by a matching global policy", async () => {
	const f = fixture(); installOmp(f);
	mkdirSync(join(f.root, "policy"));
	writeFileSync(join(f.root, "policy", "ttsr.json"), '{"enabled":true,"repeatMode":"after-gap","repeatGap":0,"contextMode":"keep","disabledRules":[]}');
	mkdirSync(join(f.home, ".omp", "agent"), { recursive: true });
	writeFileSync(join(f.home, ".omp", "agent", "config.yml"), "ttsr:\n  enabled: true\n  repeatMode: after-gap\n  repeatGap: 0\n  contextMode: keep\n  disabledRules: []\n");
	mkdirSync(join(f.project, ".omp", "rules"), { recursive: true });
	writeFileSync(join(f.project, ".omp", "rules", "project-only.md"), "local\n");
	writeFileSync(join(f.project, ".omp", "config.yml"), "ttsr:\n  disabledRules: [project-only]\n");
	const rows = await diagnose({ root: f.root, home: f.home, project: f.project, ompPath: f.ompPath });
	expect(finding(rows, "policy").status).toBe("DEGRADED");
	expect(finding(rows, "policy").evidence?.matching_profiles).toEqual(["default"]);
	expect(finding(rows, "policy").evidence?.disabled_conflicts).toEqual([{ profile: "project", name: "project-only", provider: "project" }]);
});

test("omp_drift tracks the OMP of the last recorded test and clears only after a recorded re-test", async () => {
	const f = fixture(); installOmp(f, "18.4.4");
	const stateRoot = join(f.base, "state", "omp-kit");
	const drift = async () => finding(await diagnose({ root: f.root, home: f.home, ompPath: f.ompPath, stateRoot }), "omp_drift");
	const record = (status: string) => expect(recordTestReceipt(stateRoot, { schema_version: 1, kit_version: "0.0.0-test", scope: "fast",
		status, recorded_at: "2026-10-01T00:00:00.000Z", ...ompFingerprint(resolveOmpIdentity({ PATH: dirname(f.ompPath) })) })).toBe(true);
	expect(await drift()).toMatchObject({ status: "NOT_RUN", recommended_action: expect.stringContaining("omp-kit test --record") });
	record("PASS");
	expect((await drift()).status).toBe("OK");
	// An updater rewrites the package: same launcher bytes, new version.
	const pkg = join(f.bunRoot, "install", "global", "node_modules", "@oh-my-pi", "pi-coding-agent");
	writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "@oh-my-pi/pi-coding-agent", version: "18.4.5" }));
	const updated = await drift();
	expect(updated.status).toBe("DEGRADED");
	expect(updated.reason).toContain("18.4.4 → 18.4.5");
	expect(updated.recommended_action).toContain("omp-kit test --record");
	record("PASS");
	expect((await drift()).status).toBe("OK");
	// Same version string but different launcher bytes (a rebuilt or replaced OMP) is still a change.
	writeFileSync(join(pkg, "dist", "cli.js"), "#!/bin/sh\nexit 92\n");
	expect((await drift()).status).toBe("DEGRADED");
	record("FAIL");
	expect(await drift()).toMatchObject({ status: "DEGRADED", reason: expect.stringContaining("did not pass (FAIL)") });
});

test("agent_mail_guard flags an unset or dangling storage root and passes a live one", async () => {
	const f = fixture(); installOmp(f);
	const saved = process.env.AGENT_MAIL_STORAGE_ROOT;
	const liveTmp = ownedTmp("omp-kit-am1");
	const live = liveTmp.path;
	try {
		delete process.env.AGENT_MAIL_STORAGE_ROOT;
		let rows = await diagnose({ root: f.root, home: f.home, ompPath: f.ompPath });
		expect(finding(rows, "agent_mail_guard").status).toBe("UNVERIFIED");
		expect(finding(rows, "agent_mail_guard").reason).toContain("fails open");
		process.env.AGENT_MAIL_STORAGE_ROOT = join(live, "missing");
		rows = await diagnose({ root: f.root, home: f.home, ompPath: f.ompPath });
		expect(finding(rows, "agent_mail_guard").status).toBe("DEGRADED");
		process.env.AGENT_MAIL_STORAGE_ROOT = live;
		rows = await diagnose({ root: f.root, home: f.home, ompPath: f.ompPath });
		expect(finding(rows, "agent_mail_guard").status).toBe("OK");
		expect(finding(rows, "agent_mail_guard").evidence?.storage_root).toBe(live);
	} finally {
		if (saved === undefined) delete process.env.AGENT_MAIL_STORAGE_ROOT; else process.env.AGENT_MAIL_STORAGE_ROOT = saved;
		liveTmp.cleanup();
	}
});

test("dicklesworthstone scope reports installed vs latest with one source per tool", async () => {
	const bindirTmp = ownedTmp("omp-kit-js1");
	const bindir = bindirTmp.path;
	const bin = (name: string, version: string) => {
		writeFileSync(join(bindir, name), `#!/bin/sh\necho '${version}'\n`);
		chmodSync(join(bindir, name), 0o755);
	};
	bin("br", "br 0.6.0");
	bin("ntm", "ntm 1.36.1");
	bin("dsr", "dsr 0.2.1");
	bin("ms", "ms 0.1.0");
	// Aliases are declaration indices in STACK_SOURCE, so derive them: a hardcoded r3/r18/r11 silently
	// stops naming br/ntm/dsr the moment any earlier registry row is added or removed.
	const alias = (name: string): string => `r${Object.keys(STACK_SOURCE).indexOf(name)}`;
	const latest = {
		[alias("br")]: { latestRelease: { tagName: "v0.7.4" } },
		[alias("ntm")]: { latestRelease: { tagName: "v1.36.1" } },
		[alias("dsr")]: { latestRelease: { tagName: "v0.2.1" } },
	};
	writeFileSync(join(bindir, "gh"), `#!/bin/sh\necho '${JSON.stringify({ data: latest })}'\n`);
	chmodSync(join(bindir, "gh"), 0o755);
	const savedPath = process.env.PATH;
	process.env.PATH = bindir;
	try {
		const found = await inspectDicklesworthstone();
		expect(found.component).toBe("dicklesworthstone");
		expect(found.status).toBe("DEGRADED");
		const tools = found.evidence?.tools as { bin: string; source: string; installed_version: string | null; latest_release: string | null; state: string }[];
		const requiredBins = Object.keys(STACK_SOURCE).sort();
		const assertCompleteBins = (reports: typeof tools) => {
			expect(reports.map((tool) => tool.bin).sort()).toEqual(requiredBins);
		};
		expect(requiredBins).toContain("ntm");
		assertCompleteBins(tools);
		expect(() => assertCompleteBins(tools.filter((tool) => tool.bin !== "ntm"))).toThrow();
		assertCompleteBins(tools);
		const byBin = Object.fromEntries(tools.map((tool) => [tool.bin, tool]));
		expect(byBin.br?.state).toBe("behind");
		expect(byBin.ntm?.state).toBe("current");
		expect(byBin.dsr?.state).toBe("current");
		expect(byBin.dsr?.source).toContain("undecided");
		expect(byBin.br?.source).toBe("homebrew dicklesworthstone/tap/br");
		expect(byBin.ms?.state).toBe("unknown");
		expect(byBin.xf?.state).toBe("absent");
		expect(found.evidence?.behind).toEqual(["br"]);
	} finally {
		if (savedPath === undefined) delete process.env.PATH; else process.env.PATH = savedPath;
		bindirTmp.cleanup();
	}
});

test("YAML plus legacy settings is covered while policy-skipped profiles name their opt-out", async () => {
	const f = fixture(); installOmp(f);
	mkdirSync(join(f.root, "policy")); mkdirSync(join(f.root, "extensions"));
	writeFileSync(join(f.root, "policy", "extensions.json"), '{"extensions":["kit-guard-optin.ts"],"skipProfiles":["work"]}');
	writeFileSync(join(f.root, "extensions", "kit-guard-optin.ts"), "export const guard = true;\n");
	const extension = join(f.home, ".omp", "omp-extensions", "kit-guard-optin.ts");
	mkdirSync(join(f.home, ".omp", "omp-extensions"), { recursive: true });
	writeFileSync(extension, "export const guard = true;\n");
	const good = `extensions:\n  - ${extension}\n`;
	for (const dir of [join(f.home, ".omp", "agent"), join(f.home, ".omp", "profiles", "work", "agent")]) {
		mkdirSync(dir, { recursive: true });
		writeFileSync(join(dir, "config.yml"), good);
	}
	const dual = join(f.home, ".omp", "profiles", "claude", "agent");
	mkdirSync(dual, { recursive: true });
	writeFileSync(join(dual, "config.yml"), good);
	writeFileSync(join(dual, "settings.json"), "{}\n");
	const rows = await diagnose({ root: f.root, home: f.home, ompPath: f.ompPath });
	const notCovered = finding(rows, "extensions").evidence?.not_covered_profiles as { profile: string; reason: string }[];
	const reasons = Object.fromEntries(notCovered.map(entry => [entry.profile, entry.reason]));
	expect(reasons.work).toContain("policy skipProfiles");
	expect(reasons.claude).toBeUndefined();
	expect(finding(rows, "extensions").evidence?.listed_profiles).toEqual(["default", "claude"]);
	expect(finding(rows, "extensions").evidence?.skipped_profiles).toEqual(["work"]);
});

test("a same-named rule from a foreign plugin is not a kit win", () => {
	const home = "/test-home";
	const kitDir = "/test-home/.omp/plugins/node_modules/omp-kit-companion";
	const pluginEntry = { name: "omp-kit-companion", version: "0.2.5", path: kitDir };
	const base = { home, ompPath: "/bin/omp", kitVersion: "0.2.5", ompVersion: "18.6.1", rules: ["rule-a"], profiles: [{ name: "p" }] };
	const kitRow = inspectEffectiveRules({ ...base, probe: (profile, command) => command === "ttsr"
		? [{ name: "rule-a", path: `${kitDir}/rules/rule-a.md`, provider: "plugin" }]
		: { npm: [pluginEntry], marketplace: [] } });
	expect(kitRow.status).toBe("OK");
	const foreignRow = inspectEffectiveRules({ ...base, probe: (profile, command) => command === "ttsr"
		? [{ name: "rule-a", path: "/test-home/.omp/plugins/node_modules/other/rules/rule-a.md", provider: "plugin" }]
		: { npm: [pluginEntry], marketplace: [] } });
	expect(foreignRow.status).toBe("DEGRADED");
	const profiles = foreignRow.evidence !== undefined && "profiles" in foreignRow.evidence ? foreignRow.evidence.profiles : undefined;
	expect(Array.isArray(profiles)).toBe(true);
	const first = Array.isArray(profiles) ? profiles[0] : undefined;
	const kitRules = first !== null && typeof first === "object" && "kit_rules" in first ? first.kit_rules : undefined;
	expect(kitRules !== null && typeof kitRules === "object" && "plugin" in kitRules ? kitRules.plugin : undefined).toEqual([]);
	expect(kitRules !== null && typeof kitRules === "object" && "missing" in kitRules ? kitRules.missing : undefined).toEqual(["rule-a"]);
});

test("regex tools finder names the install command per missing tool", () => {
	const empty = inspectRegexTools("");
	expect(empty.status).toBe("DEGRADED");
	const missing = empty.evidence?.missing;
	expect(Array.isArray(missing) && missing.includes("grex")).toBe(true);
	expect(empty.reason).toContain("cargo install grex");
	expect(empty.reason).toContain("pip3 install --user regexploit");
});

test("planted missing grex is reported with its install command", () => {
	const dir = ownedFixture("regex-tools");
	for (const bin of ["pomsky", "regexploit", "regexploit-js", "regexploit-py", "rgx"]) {
		const path = join(dir, bin);
		writeFileSync(path, "#!/bin/sh\n");
		chmodSync(path, 0o755);
	}
	const row = inspectRegexTools(dir);
	expect(row.status).toBe("DEGRADED");
	expect(row.evidence?.missing).toEqual(["grex"]);
	expect(row.reason).toContain("grex (cargo install grex)");
});

test("all regex tools present reports OK", () => {
	const dir = ownedFixture("regex-tools");
	for (const bin of ["grex", "pomsky", "regexploit", "regexploit-js", "regexploit-py", "rgx"]) {
		const path = join(dir, bin);
		writeFileSync(path, "#!/bin/sh\n");
		chmodSync(path, 0o755);
	}
	expect(inspectRegexTools(dir).status).toBe("OK");
});

test("one identity on two live panes fails with both panes named", () => {
	const row = inspectPaneIdentity({
		project: "owned-project",
		listPanes: () => [
			{ session: "s", window: "0", index: "0", id: "%101" },
			{ session: "s", window: "0", index: "1", id: "%102" },
		],
		resolvePane: () => null,
		resolvePaneBinding: () => ({ name: "SharedName", source: "agent-mail:resolve-pane", strength: "verified" as const, seat: "s" }),
		listAgents: () => [],
	});
	expect(row.status).toBe("FAIL");
	expect(row.reason).toContain("SharedName");
	expect(row.reason).toContain("%101");
	expect(row.reason).toContain("%102");
});

test("a live pane without an identity file degrades", () => {
	const row = inspectPaneIdentity({
		listPanes: () => [{ session: "s", window: "0", index: "1", id: "%103" }],
		resolvePane: () => null,
		listAgents: () => [],
	});
	expect(row.status).toBe("DEGRADED");
});

test("an idle registration with no live pane degrades as stale", () => {
	const now = Date.now();
	const row = inspectPaneIdentity({
		now,
		listPanes: () => [{ session: "s", window: "0", index: "0", id: "%101" }],
		resolvePane: () => null,
		resolvePaneBinding: () => ({ name: "LiveAgent", source: "agent-mail:resolve-pane", strength: "verified" as const, seat: "s" }),
		listAgents: () => [
			{ name: "LiveAgent", lastActiveMs: now - 1000 },
			{ name: "DeadAgent", lastActiveMs: now - 8 * 24 * 3600 * 1000 },
		],
	});
	expect(row.status).toBe("DEGRADED");
	expect(row.reason).toContain("DeadAgent");
});

test("distinct identities on live panes pass, unavailable tmux is unverified", () => {
	const clean = inspectPaneIdentity({
		project: "owned-project",
		listPanes: () => [
			{ session: "s", window: "0", index: "0", id: "%101" },
			{ session: "s", window: "0", index: "1", id: "%102" },
		],
		resolvePane: () => null,
		resolvePaneBinding: (id) => ({ name: id === "%101" ? "AgentA" : "AgentB", source: "agent-mail:resolve-pane", strength: "verified" as const, seat: "s" }),
		listAgents: () => [],
	});
	expect(clean.status).toBe("OK");
	expect(clean.evidence?.project).toBe("owned-project");
	expect(clean.evidence?.checked_panes).toBe(2);
	expect(clean.evidence?.unchecked_panes).toBe(0);
	expect(clean.evidence?.seats).toEqual(["s"]);
	expect(inspectPaneIdentity({ listPanes: () => null, resolvePane: () => null, listAgents: () => null }).status).toBe("UNVERIFIED");
});

test("name-only resolver never verifies a sender", () => {
	const row = inspectPaneIdentity({
		listPanes: () => [{ session: "s", window: "0", index: "0", id: "%101" }],
		resolvePane: () => "AssertedAgent",
		listAgents: () => [],
	});
	expect(row.status).toBe("DEGRADED");
	expect(row.evidence?.checked_panes).toBe(0);
	expect(row.evidence?.unchecked_panes).toBe(1);
	expect(JSON.stringify(row.evidence?.unverified ?? [])).toContain("AssertedAgent");
});

test("legacy-unverified and adopted-dead bindings never verify", () => {
	const now = Date.now();
	const row = inspectPaneIdentity({
		now,
		listPanes: () => [{ session: "s", window: "0", index: "0", id: "%101" }],
		resolvePane: () => null,
		resolvePaneBinding: () => ({ name: "LegacyAgent", source: "legacy-roster", strength: "unverified" as const, reason: "legacy roster entry with no live load observation" }),
		listAgents: () => [
			{ name: "AdoptedDead", lastActiveMs: now - 30 * 24 * 3600 * 1000 },
		],
	});
	expect(row.status).toBe("DEGRADED");
	expect(row.evidence?.checked_panes).toBe(0);
	expect(row.reason).toContain("legacy roster entry");
	expect(row.reason).toContain("AdoptedDead");
});

test("director-seat override binding never verifies without qualified source", () => {
	const row = inspectPaneIdentity({
		listPanes: () => [{ session: "s", window: "0", index: "0", id: "%101" }],
		resolvePane: () => null,
		resolvePaneBinding: () => ({ name: "WorkerAgent", source: "director-seat-override", strength: "unverified" as const, reason: "director seat substituted for worker process", seat: "director-seat" }),
		listAgents: () => [],
	});
	expect(row.status).toBe("DEGRADED");
	expect(row.evidence?.checked_panes).toBe(0);
	expect(row.reason).toContain("director seat substituted");
});

test("doctor identity scope reaches the pane finder through diagnose", async () => {
	const f = fixture();
	const bin = join(f.base, "bin");
	mkdirSync(bin, { recursive: true });
	writeFileSync(join(bin, "tmux"), "#!/bin/sh\nprintf 's 0 0 %%101\\ns 0 1 %%102\\n'\n");
	chmodSync(join(bin, "tmux"), 0o755);
	writeFileSync(join(bin, "am"), "#!/bin/sh\nprintf '{\"name\":\"SharedName\"}'\n");
	chmodSync(join(bin, "am"), 0o755);
	const savedPath = process.env.PATH;
	process.env.PATH = `${bin}${process.platform === "win32" ? ";" : ":"}${savedPath ?? ""}`;
	try {
		const rows = await diagnose({ root: f.root, home: f.home, project: f.project, scope: "identity" });
		const row = finding(rows, "identity");
		expect(row.status).toBe("FAIL");
		expect(row.reason).toContain("SharedName");
	} finally {
		if (savedPath === undefined) delete process.env.PATH;
		else process.env.PATH = savedPath;
	}
});

test("private repo with Actions enabled fails billing with remedy", () => {
	const row = inspectActionsBilling({ repo: "o/r", isPrivate: true, actionsEnabled: true });
	expect(row.status).toBe("FAIL");
	expect(row.reason).toContain("billable");
	expect(row.recommended_action).toContain("enabled=false");
});

test("public repo with Actions enabled and private repo without are OK", () => {
	expect(inspectActionsBilling({ repo: "o/r", isPrivate: false, actionsEnabled: true }).status).toBe("OK");
	expect(inspectActionsBilling({ repo: "o/r", isPrivate: true, actionsEnabled: false }).status).toBe("OK");
});

test("unknown visibility or Actions state is UNVERIFIED, never OK", () => {
	expect(inspectActionsBilling({ repo: "o/r", isPrivate: null, actionsEnabled: true }).status).toBe("UNVERIFIED");
	expect(inspectActionsBilling({ repo: "o/r", isPrivate: true, actionsEnabled: null }).status).toBe("UNVERIFIED");
});

test("diagnose includes the billing row only when a probe is supplied", async () => {
	const f = fixture();
	const plain = await diagnose({ root: f.root, home: f.home });
	expect(plain.some(row => row.component === "actions-billing")).toBe(false);
	const flagged = await diagnose({ root: f.root, home: f.home, actionsBilling: { repo: "o/r", isPrivate: true, actionsEnabled: true } });
	expect(finding(flagged, "actions-billing").status).toBe("FAIL");
});

test("effective-rules probe leaves the inspected HOME byte- and mtime-identical", async () => {
	// RELEASE BLOCKER A: OMP initializes SQLite state (agent.db-wal/shm)
	// under $HOME on startup, so probing with the inspected HOME mutated it.
	// The probe runs OMP against an isolated copy carrying only small configs.
	const omp = resolveOmpIdentity(process.env).launcher;
	const home = ownedFixture("omp-kit-probe-home");
	mkdirSync(join(home, ".omp", "agent"), { recursive: true });
	writeFileSync(join(home, ".omp", "agent", "config.yml"), "memory:\n  backend: off\n");
	mkdirSync(join(home, ".omp", "profiles", "native-fixture", "agent"), { recursive: true });
	writeFileSync(join(home, ".omp", "profiles", "native-fixture", "agent", "config.yml"), "memory:\n  backend: off\n");
	const snapshot = (dir: string): Record<string, string> => {
		const out: Record<string, string> = {};
		const stack: string[] = [dir];
		while (stack.length) {
			const current = stack.pop() as string;
			let entries: string[];
			try {
				entries = readdirSync(current);
			} catch {
				continue;
			}
			for (const entry of entries) {
				if (entry === "." || entry === "..") continue;
				const path = join(current, entry);
				let stat;
				try {
					stat = lstatSync(path);
				} catch {
					continue;
				}
				out[path] = `${stat.mode & 0o777}:${stat.size}:${stat.mtimeMs}`;
				if (stat.isDirectory() && !stat.isSymbolicLink()) stack.push(path);
			}
		}
		return out;
	};
	const before = snapshot(home);
	const report = await inspectEffectiveRulesAsync({ home, ompPath: omp, kitVersion: null, ompVersion: null, rules: [], profiles: [{ name: "native-fixture" }] });
	expect(snapshot(home)).toEqual(before);
	expect(JSON.stringify(report)).toContain("native-fixture");
}, 120_000);
test("doctor lists tmux socket paths without a live server", async () => {
	const f = fixture();
	const directory = join(f.home, ".tmux-sockets", "tmux-" + process.getuid());
	mkdirSync(directory, { recursive: true });
	const stale = join(directory, "default");
	writeFileSync(stale, "orphaned socket path\n");
	const rows = await diagnose({ root: f.root, home: f.home });
	const sockets = rows.find(row => row.component === "tmux_sockets");
	expect(sockets?.status).toBe("DEGRADED");
	expect(sockets?.evidence?.stale_sockets).toEqual([stale]);
	expect(sockets?.reason).toContain(stale);
});

// --- RCHSOCK1 reachability (ompkit-774u.6.4) ------------------------------------

function unixListener(path: string): Promise<Server> {
	const server = createServer();
	return new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(path, () => {
			server.off("error", reject);
			resolve();
		});
	}).then(() => server);
}

function rchDeps(sockPath: string, over: Partial<RchReachabilityDeps> = {}): RchReachabilityDeps {
	return {
		uid: 501,
		daemon: () => ({ running: true, socketPath: sockPath }),
		platform: "darwin",
		daemonPid: () => 424242,
		lsofUnixSockets: () => [sockPath],
		statSocket: () => ({ kind: "missing", ino: null }),
		...over,
	};
}

function noCapacity(row: Finding): void {
	expect(`${row.reason} ${row.recommended_action}`.toLowerCase()).not.toContain("capacity");
}

test("rch: live listener on a present socket is RUNNING", async () => {
	const dir = ownedFixture("rch-run");
	const sock = join(dir, "rch.sock");
	const server = await unixListener(sock);
	try {
		const row = inspectRchReachability(rchDeps(sock, { statSocket: () => ({ kind: "socket", ino: 7 }) }));
		expect(row.component).toBe("rch");
		expect(row.status).toBe("OK");
		expect(row.evidence?.state).toBe("RUNNING");
		noCapacity(row);
	} finally {
		await new Promise<void>((resolve) => server.close(() => resolve()));
	}
});

test("rch: unlinked path under a live holder is SOCKET_UNLINKED, never capacity", async () => {
	const dir = ownedFixture("rch-unlink");
	const sock = join(dir, "rch.sock");
	const server = await unixListener(sock);
	try {
		rmSync(sock);
		const row = inspectRchReachability(rchDeps(sock));
		expect(row.status).toBe("FAIL");
		expect(row.evidence?.state).toBe("SOCKET_UNLINKED");
		expect(row.reason).toContain("unlinked");
		expect(row.recommended_action).toContain("launchctl kickstart");
		noCapacity(row);
	} finally {
		await new Promise<void>((resolve) => server.close(() => resolve()));
	}
});

test("rch: path replaced by a regular file is SOCKET_UNLINKED", async () => {
	const dir = ownedFixture("rch-replaced");
	const sock = join(dir, "rch.sock");
	writeFileSync(sock, "not a socket\n");
	const row = inspectRchReachability(rchDeps(sock, { statSocket: () => ({ kind: "other", ino: null }) }));
	expect(row.status).toBe("FAIL");
	expect(row.evidence?.state).toBe("SOCKET_UNLINKED");
	noCapacity(row);
});

function rchInoDeps(sockPath: string, initial: RchSocketBaseline | null, over: Partial<RchReachabilityDeps> = {}): { deps: RchReachabilityDeps; written: RchSocketBaseline[] } {
	let current = initial;
	const written: RchSocketBaseline[] = [];
	return {
		written,
		deps: rchDeps(sockPath, {
			readSocketBaseline: () => current,
			recordSocketBaseline: (baseline) => { current = baseline; written.push(baseline); },
			...over,
		}),
	};
}

test("rch: path replaced by a different socket (same path, new ino) is SOCKET_UNLINKED", async () => {
	const dir = ownedFixture("rch-replaced-sock");
	const sock = join(dir, "rch.sock");
	const server = await unixListener(sock);
	try {
		const { deps, written } = rchInoDeps(sock,
			{ path: sock, ino: 11, at: new Date().toISOString(), pid: 424242 },
			{ statSocket: () => ({ kind: "socket", ino: 22 }) });
		const row = inspectRchReachability(deps);
		expect(row.status).toBe("FAIL");
		expect(row.evidence?.state).toBe("SOCKET_UNLINKED");
		expect(row.recommended_action).toContain("launchctl kickstart");
		expect(written).toEqual([]);
		noCapacity(row);
	} finally {
		await new Promise<void>((resolve) => server.close(() => resolve()));
	}
});

test("rch: same path and same ino stays RUNNING; a stale or moved baseline is refreshed, not failed", async () => {
	const dir = ownedFixture("rch-ino-match");
	const sock = join(dir, "rch.sock");
	const server = await unixListener(sock);
	try {
		const fresh = rchInoDeps(sock,
			{ path: sock, ino: 7, at: new Date().toISOString(), pid: 424242 },
			{ statSocket: () => ({ kind: "socket", ino: 7 }) });
		const row = inspectRchReachability(fresh.deps);
		expect(row.status).toBe("OK");
		expect(row.evidence?.state).toBe("RUNNING");
		expect(fresh.written).toEqual([]);
		noCapacity(row);
		const stale = rchInoDeps(sock,
			{ path: sock, ino: 7, at: new Date(Date.now() - 8 * 24 * 3600 * 1000).toISOString(), pid: 424242 },
			{ statSocket: () => ({ kind: "socket", ino: 7 }) });
		const refreshed = inspectRchReachability(stale.deps);
		expect(refreshed.status).toBe("OK");
		expect(refreshed.evidence?.state).toBe("RUNNING");
		expect(refreshed.reason).toContain("baseline");
		expect(stale.written).toHaveLength(1);
		const moved = rchInoDeps(sock,
			{ path: join(dir, "old.sock"), ino: 7, at: new Date().toISOString(), pid: 424242 },
			{ statSocket: () => ({ kind: "socket", ino: 7 }) });
		const rerecorded = inspectRchReachability(moved.deps);
		expect(rerecorded.status).toBe("OK");
		expect(rerecorded.evidence?.state).toBe("RUNNING");
		expect(moved.written).toHaveLength(1);
	} finally {
		await new Promise<void>((resolve) => server.close(() => resolve()));
	}
});

test("RCHBOOT1: a restarted rchd (new pid, new inode) retakes the baseline; the same pid with a new inode still fails", async () => {
	const dir = ownedFixture("rch-ino-reboot");
	const sock = join(dir, "rch.sock");
	const server = await unixListener(sock);
	try {
		// 2026-11-10: after a reboot rchd 3600 bound ino 2950512536; the baseline held another daemon's ino.
		for (const prior of [{ path: sock, ino: 11, at: new Date().toISOString(), pid: 1111 }, { path: sock, ino: 11, at: new Date().toISOString() }]) {
			const store = rchInoDeps(sock, prior, { statSocket: () => ({ kind: "socket", ino: 22 }) });
			const row = inspectRchReachability(store.deps);
			expect(row.status, JSON.stringify(prior)).toBe("OK");
			expect(row.evidence?.state).toBe("RUNNING");
			expect(store.written).toEqual([expect.objectContaining({ path: sock, ino: 22, pid: 424242 })]);
		}
		// Planted: the same daemon pid with a replaced inode is still SOCKET_UNLINKED.
		const same = rchInoDeps(sock, { path: sock, ino: 11, at: new Date().toISOString(), pid: 424242 },
			{ statSocket: () => ({ kind: "socket", ino: 22 }) });
		expect(inspectRchReachability(same.deps)).toMatchObject({ status: "FAIL", evidence: { state: "SOCKET_UNLINKED" } });
		expect(same.written).toEqual([]);
	} finally {
		await new Promise<void>((resolve) => server.close(() => resolve()));
	}
});

test("rch: missing path after a healthy baseline is SOCKET_UNLINKED", () => {
	const dir = ownedFixture("rch-ino-missing");
	const sock = join(dir, "rch.sock");
	const { deps, written } = rchInoDeps(sock,
		{ path: sock, ino: 7, at: new Date().toISOString(), pid: 424242 });
	const row = inspectRchReachability(deps);
	expect(row.status).toBe("FAIL");
	expect(row.evidence?.state).toBe("SOCKET_UNLINKED");
	expect(row.reason).toContain("unlinked");
	expect(written).toEqual([]);
	noCapacity(row);
});

test("rch: first healthy sight records the baseline and never fails; the next read compares", async () => {
	const dir = ownedFixture("rch-ino-first");
	const sock = join(dir, "rch.sock");
	const server = await unixListener(sock);
	try {
		const store = rchInoDeps(sock, null, { statSocket: () => ({ kind: "socket", ino: 7 }) });
		const first = inspectRchReachability(store.deps);
		expect(first.status).toBe("OK");
		expect(first.evidence?.state).toBe("RUNNING");
		expect(first.reason).toContain("baseline");
		expect(store.written).toHaveLength(1);
		expect(store.written[0]).toMatchObject({ path: sock, ino: 7 });
		const second = inspectRchReachability(rchDeps(sock, {
			statSocket: () => ({ kind: "socket", ino: 9 }),
			readSocketBaseline: () => store.written[0] ?? null,
			recordSocketBaseline: () => { throw new Error("must not re-record on a mismatch"); },
		}));
		expect(second.status).toBe("FAIL");
		expect(second.evidence?.state).toBe("SOCKET_UNLINKED");
		noCapacity(second);
	} finally {
		await new Promise<void>((resolve) => server.close(() => resolve()));
	}
});

test("rch: socket ino baseline round-trips through the state root file; corrupt reads as absent", () => {
	const dir = ownedFixture("rch-ino-state");
	const root = join(dir, "state");
	expect(readRchSocketBaseline(root)).toBeNull();
	const baseline: RchSocketBaseline = { path: join(dir, "rch.sock"), ino: 42, at: new Date().toISOString(), pid: 4242 };
	expect(writeRchSocketBaseline(root, baseline)).toBe(true);
	expect(readRchSocketBaseline(root)).toEqual(baseline);
	writeFileSync(join(root, "rch-socket-ino.json"), "not json\n");
	expect(readRchSocketBaseline(root)).toBeNull();
	expect(readRchSocketBaseline(join(root, "absent-dir"))).toBeNull();
});

test("rch: only a recording diagnose writes the socket baseline; a read-only one still compares it and never rewrites it", async () => {
	const dir = ownedFixture("rch-ino-flag");
	const sock = join(dir, "rch.sock"), bin = join(dir, "bin"), home = join(dir, "home"), state = join(dir, "state");
	const baselineFile = join(state, "rch-socket-ino.json");
	mkdirSync(bin);
	mkdirSync(home);
	// Fixture rch, daemon-pid lookups and lsof name a daemon holding the real socket below; the host rchd is never consulted.
	const fakes: Record<string, string> = {
		rch: `[ "$*" = "--json daemon status" ] || exit 1\nprintf '%s\\n' '${JSON.stringify({ data: { running: true, socket_path: sock } })}'`,
		launchctl: "echo 'pid = 424242'",
		pgrep: "echo 424242",
		lsof: `printf 'p424242\\nn%s\\n' '${sock}'`,
	};
	for (const [name, body] of Object.entries(fakes)) {
		writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
		chmodSync(join(bin, name), 0o755);
	}
	// New executable fixtures incur macOS's first-exec assessment. Finish it
	// before the product's deliberately short daemon/pid/lsof probes start;
	// otherwise the baseline assertion observes PID_UNKNOWN, not the fixture.
	for (const name of Object.keys(fakes)) {
		const ready = await run([join(bin, name), ...(name === "rch" ? ["--json", "daemon", "status"] : [])], { deadline_s: 30 });
		expect({ name, rc: ready.rc, timedOut: ready.timed_out }).toEqual({ name, rc: 0, timedOut: false });
	}
	const server = await unixListener(sock);
	try {
		const ino = lstatSync(sock).ino;
		const rch = async (recordRchBaseline: boolean) => finding(await withEnvironment({ PATH: bin, HOME: home },
			() => diagnoseNative({ root: dir, home, scope: "rch", stateRoot: state, recordRchBaseline })), "rch");
		expect(await rch(false)).toMatchObject({ status: "OK", evidence: { state: "RUNNING", ino, baseline: "absent" } });
		expect(readdirSync(dir)).not.toContain("state");
		expect(await rch(true)).toMatchObject({ status: "OK", evidence: { state: "RUNNING", ino, baseline: "recorded" } });
		expect(readRchSocketBaseline(state)).toMatchObject({ path: sock, ino });
		const replaced: RchSocketBaseline = { ...readRchSocketBaseline(state)!, ino: ino + 1, at: new Date().toISOString() };
		expect(writeRchSocketBaseline(state, replaced)).toBe(true);
		const planted = readFileSync(baselineFile);
		expect(await rch(false)).toMatchObject({ status: "FAIL", evidence: { state: "SOCKET_UNLINKED", ino, expected_ino: ino + 1 } });
		expect(readFileSync(baselineFile)).toEqual(planted);
	} finally {
		await new Promise<void>((resolve) => server.close(() => resolve()));
	}
}, 60_000);

test("rch: stopped daemon is NOT_RUNNING, unknown daemon/path/pid/lsof is UNVERIFIED", async () => {
	const sock = join(ownedFixture("rch-absent"), "rch-absent.sock");
	const stopped = inspectRchReachability(rchDeps(sock, { daemon: () => ({ running: false, socketPath: sock }) }));
	expect(stopped.status).toBe("OK");
	expect(stopped.evidence?.state).toBe("NOT_RUNNING");
	for (const [state, over] of [
		["RCH_UNAVAILABLE", { daemon: () => null }],
		["RCH_PROBE_TIMEOUT", { daemon: () => "TIMEOUT" as const }],
		["SOCKET_PATH_UNKNOWN", { daemon: () => ({ running: true, socketPath: null }) }],
		["PID_UNKNOWN", { daemonPid: () => null }],
		["LSOF_UNAVAILABLE", { lsofUnixSockets: () => null }],
	] as const) {
		const row = inspectRchReachability(rchDeps(sock, over));
		expect(row.evidence?.state).toBe(state);
		expect(row.status).toBe("UNVERIFIED");
		noCapacity(row);
	}
});

test("RCHPROBE1: a timed-out rch daemon probe is RCH_PROBE_TIMEOUT, never RCH_UNAVAILABLE (the state the unscoped inventory drops)", () => {
	const calls: Array<[string, readonly string[], number]> = [];
	const deps = (answer: { code: number; out: string; timedOut?: boolean } | null) =>
		defaultRchReachability((binary, args, timeoutMs) => { calls.push([binary, args, timeoutMs]); return binary === "rch" ? answer : null; }, "darwin");
	// Planted: rch ran and was killed at its deadline.
	const slow = deps({ code: -1, out: "", timedOut: true });
	expect(slow.daemon()).toBe("TIMEOUT");
	const row = inspectRchReachability(slow);
	expect(row.status).toBe("UNVERIFIED");
	expect(row.evidence?.state).toBe("RCH_PROBE_TIMEOUT");
	expect(calls[0]).toEqual(["rch", ["--json", "daemon", "status"], RCH_DAEMON_STATUS_TIMEOUT_MS]);
	expect(RCH_DAEMON_STATUS_TIMEOUT_MS).toBe(15000);
	// Controls: a missing binary stays RCH_UNAVAILABLE; a stopped daemon still reads NOT_RUNNING.
	expect(inspectRchReachability(deps(null))).toMatchObject({ status: "UNVERIFIED", evidence: { state: "RCH_UNAVAILABLE" } });
	expect(inspectRchReachability(deps({ code: 0, out: '{"data":{"running":false}}' })))
		.toMatchObject({ status: "OK", evidence: { state: "NOT_RUNNING" } });
});

test("rch: default statSocket reads real fixture socket state", async () => {
	const dir = ownedFixture("rch-default");
	const sock = join(dir, "rch.sock");
	const server = await unixListener(sock);
	try {
		const deps = defaultRchReachability();
		expect(deps.statSocket(sock).kind).toBe("socket");
		rmSync(sock);
		expect(deps.statSocket(sock).kind).toBe("missing");
		writeFileSync(sock, "not a socket\n");
		expect(deps.statSocket(sock).kind).toBe("other");
	} finally {
		await new Promise<void>((resolve) => server.close(() => resolve()));
	}
});

// ---- oq1h.5: a fresh install without fleet tools is judged on what exists ------------------------------------
function planningSkillFixture(f: Fixture, localCopy: "absent" | "same" | "different"): void {
	const kit = Buffer.from("kit-owned planning protocol\n");
	mkdirSync(join(f.root, "skills", "jeff-planning-enhanced"), { recursive: true });
	writeFileSync(join(f.root, "skills", "jeff-planning-enhanced", "SKILL.md"), kit);
	if (localCopy === "absent") return;
	const local = join(f.home, ".agents", "skills", "jeff-planning-enhanced");
	mkdirSync(local, { recursive: true });
	writeFileSync(join(local, "SKILL.md"), localCopy === "same" ? kit : "a local edit\n");
}

test("oq1h.5: an unscoped inventory does not judge a planning skill the user never installed", async () => {
	const f = fixture(); installOmp(f); planningSkillFixture(f, "absent");
	const input = { root: f.root, home: f.home, ompPath: f.ompPath };
	expect((await diagnose(input)).map((row) => row.component)).not.toContain("planning_skill");
	// An explicit scope still reports the missing copy as drift.
	expect(finding(await diagnose({ ...input, scope: "kit" }), "planning_skill").status).toBe("DRIFT");
	expect(finding(await diagnose({ ...input, scope: "planning_skill" }), "planning_skill").status).toBe("DRIFT");
	// Planted negatives: an installed copy is judged again, so a dropped judgment cannot hide real drift.
	planningSkillFixture(f, "same");
	expect(finding(await diagnose(input), "planning_skill").status).toBe("OK");
	planningSkillFixture(f, "different");
	expect(finding(await diagnose(input), "planning_skill").status).toBe("DRIFT");
});

test("DOCTORDEGRADED1: planning skill drift supplies an executable explicit repair", async () => {
	const f = fixture();
	planningSkillFixture(f, "different");
	const input = { root: f.root, home: f.home, scope: "kit" };
	const drift = finding(await diagnose(input), "planning_skill");
	expect(drift.status).toBe("DRIFT");
	const command = drift.recommended_action.split("run: ")[1];
	expect(command).toBeDefined();
	const repaired = runFixture(["/bin/sh", "-c", command!], { cwd: f.project, env: process.env });
	expect(repaired.rc, decoder.decode(repaired.stderr)).toBe(0);
	expect(finding(await diagnose(input), "planning_skill").status).toBe("OK");
});

test("oq1h.5: an unscoped inventory omits rch when it is not installed, and the rch diagnostic scope still says so", async () => {
	const f = fixture(); installOmp(f);
	const input = { root: f.root, home: f.home, ompPath: f.ompPath };
	// Positive control for the planted state: the diagnose PATH (only the omp bin directory) must lack rch.
	expect(runFixture(["/bin/sh", "-c", "command -v rch"], { cwd: f.project, env: { PATH: dirname(f.ompPath) } }).rc).not.toBe(0);
	expect((await diagnose(input)).map((row) => row.component)).not.toContain("rch");
	const scoped = finding(await diagnose({ ...input, scope: "rch" }), "rch");
	expect(scoped.status).toBe("UNVERIFIED");
	expect(scoped.evidence?.state).toBe("RCH_UNAVAILABLE");
	// Planted negative: with an rch on PATH the unscoped inventory judges it again.
	const bin = join(f.base, "rch-bin");
	mkdirSync(bin);
	writeFileSync(join(bin, "rch"), `#!/bin/sh\nprintf '%s\\n' '{"data":{"running":false}}'\n`);
	chmodSync(join(bin, "rch"), 0o755);
	const present = await withEnvironment({
		PATH: `${dirname(f.ompPath)}${delimiter}${bin}`, HOME: f.home, BUN_INSTALL: dirname(dirname(f.ompPath)),
		OMP_KIT_OMP_SRC_CACHE: join(f.home, "omp-source-cache"), OMP_KIT_OMP_SRC_FETCH: "0",
	}, () => diagnoseNative(input));
	expect(finding(present, "rch")).toMatchObject({ status: "OK", evidence: { state: "NOT_RUNNING" } });
});

type RchRunCall = [string, readonly string[]];
function rchRunner(answers: Record<string, { code: number; out: string } | null>, calls: RchRunCall[] = []) {
	return (binary: string, args: readonly string[]) => {
		calls.push([binary, args]);
		return answers[binary] ?? null;
	};
}

test("oq1h.5: on Linux the rchd pid is the single rchd process of this uid, never a guess", () => {
	const uid = process.getuid?.() ?? 0;
	const calls: RchRunCall[] = [];
	expect(defaultRchReachability(rchRunner({ pgrep: { code: 0, out: "424242\n" } }, calls), "linux").daemonPid()).toBe(424242);
	expect(calls).toEqual([["pgrep", ["-u", String(uid), "-x", "rchd"]]]);
	// Several rchd processes are ambiguous (a real Mac showed three while launchd supervised one): unknown, not the first.
	expect(defaultRchReachability(rchRunner({ pgrep: { code: 0, out: "93530\n75440\n89873\n" } }), "linux").daemonPid()).toBeNull();
	expect(defaultRchReachability(rchRunner({ pgrep: { code: 1, out: "" } }), "linux").daemonPid()).toBeNull();
	expect(defaultRchReachability(rchRunner({}), "linux").daemonPid()).toBeNull();
	// macOS keeps its launchd lookup and never consults pgrep.
	const darwinCalls: RchRunCall[] = [];
	const darwin = defaultRchReachability(rchRunner({ launchctl: { code: 0, out: "state = running\n\tpid = 31337\n" } }, darwinCalls), "darwin");
	expect(darwin.daemonPid()).toBe(31337);
	expect(darwinCalls.map(([binary]) => binary)).toEqual(["launchctl"]);
});

test("oq1h.5: a live rchd on Linux reaches RUNNING through the same checks, and an ambiguous pid stays UNVERIFIED", async () => {
	const dir = ownedFixture("rch-linux");
	const sock = join(dir, "rch.sock");
	const server = await unixListener(sock);
	try {
		const status = { code: 0, out: JSON.stringify({ data: { running: true, socket_path: sock } }) };
		const running = inspectRchReachability(defaultRchReachability(rchRunner({
			rch: status, pgrep: { code: 0, out: "777\n" }, lsof: { code: 0, out: `p777\nn${sock}\n` },
		}), "linux"));
		expect(running.status).toBe("OK");
		expect(running.evidence?.state).toBe("RUNNING");
		expect(running.evidence?.pid).toBe(777);
		const ambiguous = inspectRchReachability(defaultRchReachability(rchRunner({ rch: status, pgrep: { code: 0, out: "1\n2\n" } }), "linux"));
		expect(ambiguous.status).toBe("UNVERIFIED");
		expect(ambiguous.evidence?.state).toBe("PID_UNKNOWN");
		expect(ambiguous.recommended_action).not.toContain("launchctl");
		// An unlinked socket under a live daemon is a FAIL on Linux too, with advice that is not launchd-only.
		rmSync(sock);
		const unlinked = inspectRchReachability(defaultRchReachability(rchRunner({
			rch: status, pgrep: { code: 0, out: "777\n" }, lsof: { code: 0, out: `p777\nn${sock}\n` },
		}), "linux"));
		expect(unlinked.status).toBe("FAIL");
		expect(unlinked.evidence?.state).toBe("SOCKET_UNLINKED");
		expect(unlinked.recommended_action).not.toContain("launchctl");
	} finally {
		await new Promise<void>((resolve) => server.close(() => resolve()));
	}
});

test("RCHRO1: unscoped doctor preserves caller HOME and XDG bytes despite a native-cache writer", async () => {
	const f = fixture(); installOmp(f);
	const bin = join(f.base, "probe-bin");
	const configHome = join(f.base, "caller-config");
	const cacheHome = join(f.base, "caller-cache");
	const dataHome = join(f.base, "caller-data");
	const stateHome = join(f.base, "caller-state");
	const runtime = join(f.base, "caller-runtime");
	const privateTmp = join(f.base, "private-tmp");
	// The work root must be canonical (runtime.ts callerScratchRoot refuses a symlinked
	// root). tmpdir() is /var/folders/... on a stock Mac, a symlink to /private/var, and
	// a refused root makes the probe report rch unavailable, which drops the row.
	const project = realpathSync(f.project);
	const ownedWork = join(project, "var", "agent-tmp", "rch-probe");
	mkdirSync(ownedWork, { recursive: true });
	writeFileSync(join(ownedWork, ".owner"), `pid=${process.pid}\nlabel=rch-probe\nrepo=${project}\ncreated=${new Date().toISOString()}\n`, { mode: 0o600 });
	for (const path of [bin, cacheHome, dataHome, stateHome, runtime, privateTmp, join(configHome, "rch")]) mkdirSync(path, { recursive: true });
	const selected = join(runtime, "selected.sock");
	writeFileSync(join(configHome, "rch", "config.toml"), `[general]\nsocket_path = ${JSON.stringify(selected)}\n`);
	// A controlled external process, not an assertion that native RCH ran.
	// It reads the selected config and writes the same native cache families
	// that caused the real caller-HOME regression.
	writeFileSync(join(bin, "rch"), `#!${process.execPath}
const { mkdirSync, readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");
if (process.argv.slice(2).join(" ") !== "--json daemon status") process.exit(91);
const home = process.env.HOME;
const config = process.env.RCH_CONFIG_DIR || join(process.env.XDG_CONFIG_HOME || join(home, ".config"), "rch");
const line = readFileSync(join(config, "config.toml"), "utf8").split("\\n").find(line => line.startsWith("socket_path = "));
const socket = JSON.parse(line.slice("socket_path = ".length));
for (const directory of [join(home, "Library/Caches/com.rch.rch"), join(home, "Library/Caches/rch"), join(process.env.XDG_CACHE_HOME || join(home, ".cache"), "rch")]) {
  mkdirSync(directory, { recursive: true });
  writeFileSync(join(directory, "config.cache.json"), "native-cache-canary\\n");
}
console.log(JSON.stringify({data:{running:false,socket_path:socket}}));
`, { mode: 0o755 });
	// The source CLI derives its release root from Bun.main. A real entrypoint
	// in the fixture keeps unscoped doctor on its manifest/rules, not on the
	// shared checkout's independently changing, ignored MANIFEST.tsv.
	const entrypoint = join(f.root, "src", "cli.ts");
	mkdirSync(dirname(entrypoint));
	writeFileSync(entrypoint, `import { runCli } from ${JSON.stringify(join(import.meta.dir, "../../src/cli.ts"))};\nprocess.exitCode = await runCli();\n`);
	const watched = [f.home, configHome, cacheHome, dataHome, stateHome, runtime];
	const before = snapshotWatched(watched);
	expect(before.incomplete).toEqual([]);
	const result = await runFixtureAsync([process.execPath, entrypoint, "doctor", "--json"], {
		cwd: project,
		env: {
			PATH: `${bin}${delimiter}${dirname(f.ompPath)}${delimiter}/usr/bin:/bin`,
			HOME: f.home, TMPDIR: privateTmp, BUN_INSTALL: f.bunRoot,
			XDG_CONFIG_HOME: configHome, XDG_CACHE_HOME: cacheHome, XDG_DATA_HOME: dataHome,
			XDG_STATE_HOME: stateHome, XDG_RUNTIME_DIR: runtime,
			BUN_RUNTIME_TRANSPILER_CACHE_PATH: join(privateTmp, "bun-transpiler"),
			OMP_KIT_TEST_WORK_ROOT: ownedWork, OMP_KIT_CASE_CWD: project,
			OMP_KIT_OMP_SRC_FETCH: "0",
		},
	});
	const output = decoder.decode(result.stdout);
	expect(result.rc, output + decoder.decode(result.stderr)).toBe(0);
	const report = JSON.parse(output).data;
	expect(report.kit.release.root).toBe(realpathSync(f.root));
	const rows: Finding[] = report.findings;
	expect(finding(rows, "rch")).toMatchObject({ status: "OK", evidence: { state: "NOT_RUNNING" } });
	expect(snapshotWatched(watched)).toEqual(before);
}, 60_000);

test("RCHRO1: unavailable probe leaves nested caller-HOME temp metadata untouched", () => {
	const f = fixture();
	const callerTmp = join(f.home, "tmp");
	const emptyBin = join(f.base, "empty-bin");
	// Canonical, as above: a refused symlinked work root would return before the probe runs.
	const project = realpathSync(f.project);
	const ownedWork = join(project, "var", "agent-tmp", "rch-probe");
	for (const path of [callerTmp, emptyBin, ownedWork]) mkdirSync(path, { recursive: true });
	writeFileSync(join(ownedWork, ".owner"), `pid=${process.pid}\nlabel=rch-probe\nrepo=${project}\ncreated=${new Date().toISOString()}\n`, { mode: 0o600 });
	const script = `
import { lstatSync } from "node:fs";
import { defaultRchReachability } from ${JSON.stringify(join(import.meta.dir, "../../src/diagnostics.ts"))};
const before = lstatSync(process.env.TMPDIR, { bigint: true });
const daemon = await defaultRchReachability().daemon();
const after = lstatSync(process.env.TMPDIR, { bigint: true });
console.log(JSON.stringify({
  daemon,
  before: [String(before.mtimeNs), String(before.ctimeNs)],
  after: [String(after.mtimeNs), String(after.ctimeNs)],
}));
`;
	const run = runFixture([process.execPath, "--no-env-file", "-e", script], {
		cwd: project,
		env: {
			PATH: emptyBin, HOME: f.home, TMPDIR: callerTmp, TMP: callerTmp, TEMP: callerTmp,
			BUN_RUNTIME_TRANSPILER_CACHE_PATH: join(f.base, "bun-transpiler"),
			OMP_KIT_TEST_WORK_ROOT: ownedWork, OMP_KIT_CASE_CWD: project,
		},
	});
	expect(run.rc, decoder.decode(run.stdout) + decoder.decode(run.stderr)).toBe(0);
	const result = JSON.parse(decoder.decode(run.stdout));
	expect(result.daemon).toBeNull();
	expect(result.after).toEqual(result.before);
});

// ompkit-5vph: doctor flags a missing gc_extra_roots.
const GC_HOME = "/home/agent";
const GC_ROOT = `${GC_HOME}/rch-build/rch-remote`;
const GC_CONFIG = `${GC_HOME}/.config/rch/config.toml`;
function gcRoots(read: RchConfigRead) {
	return inspectRchGcRoots({ home: GC_HOME, readConfig: () => read });
}

test("5vph: a config without gc_extra_roots is a finding that names the key, the file and the exact fix line", () => {
	const row = gcRoots({ path: GC_CONFIG, text: `[general]\nsocket_path = "/x"\n\n[remediation.pooled_target]\npooling_enabled = true\n` });
	expect(row.component).toBe("rch_gc_roots");
	expect(row.status).toBe("DEGRADED");
	expect(row.evidence?.state).toBe("GC_ROOTS_MISSING");
	expect(row.reason).toContain("remediation.pooled_target.gc_extra_roots");
	expect(row.reason).toContain(GC_CONFIG);
	expect(row.recommended_action).toContain(`gc_extra_roots = ["${GC_ROOT}"]`);
	expect(row.recommended_action).toContain("[remediation.pooled_target]");
});

test("5vph: the same config with the key listing ~/rch-build/rch-remote is OK", () => {
	for (const root of [GC_ROOT, `${GC_ROOT}/`]) {
		const row = gcRoots({ path: GC_CONFIG, text: `[remediation.pooled_target]\ngc_extra_roots = ["${root}"]\n` });
		expect(row.status).toBe("OK");
		expect(row.evidence?.state).toBe("GC_ROOTS_OK");
	}
	// Other roots do not hide the required one, and the fix line keeps them.
	const other = gcRoots({ path: GC_CONFIG, text: `[remediation.pooled_target]\ngc_extra_roots = ["/srv/other"]\n` });
	expect(other.status).toBe("DEGRADED");
	expect(other.recommended_action).toContain(`gc_extra_roots = ["/srv/other", "${GC_ROOT}"]`);
});

test("5vph: a near-miss never satisfies the check: ~ form, wrong table, wrong path, non-string entry", () => {
	for (const text of [
		`[remediation.pooled_target]\ngc_extra_roots = ["~/rch-build/rch-remote"]\n`,
		`[remediation.other]\ngc_extra_roots = ["${GC_ROOT}"]\n`,
		`gc_extra_roots = ["${GC_ROOT}"]\n`,
		`[remediation.pooled_target]\ngc_extra_roots = ["${GC_HOME}/rch-build"]\n`,
		`[remediation.pooled_target]\ngc_extra_roots = [7]\n`,
		`[remediation.pooled_target]\ngc_extra_roots = []\n`,
	]) {
		const row = gcRoots({ path: GC_CONFIG, text });
		expect(row.status, text).toBe("DEGRADED");
		expect(row.evidence?.state, text).toBe("GC_ROOTS_MISSING");
	}
});

test("5vph: an absent config file is missing roots; an unreadable or invalid one is UNVERIFIED, never OK", () => {
	const absent = gcRoots({ path: GC_CONFIG, text: null, reason: "missing" });
	expect(absent.status).toBe("DEGRADED");
	expect(absent.reason).toContain("does not exist");
	expect(absent.recommended_action).toContain(`gc_extra_roots = ["${GC_ROOT}"]`);
	for (const read of [{ path: GC_CONFIG, text: null, reason: "unreadable" }, { path: GC_CONFIG, text: "[remediation\n" }, { path: GC_CONFIG, text: `[remediation.pooled_target]\ngc_extra_roots = "${GC_ROOT}"\n` }] as const) {
		const row = gcRoots(read);
		expect(row.status).toBe("UNVERIFIED");
		expect(row.evidence?.state).toBe("GC_ROOTS_UNVERIFIED");
	}
});

test("5vph: the default reader selects rch's own config dir and reads config.toml from it", () => {
	const base = ownedFixture("rch-gc");
	const home = join(base, "home");
	const dir = join(base, "cfg");
	mkdirSync(home);
	mkdirSync(dir);
	const env = { RCH_CONFIG_DIR: dir };
	expect(rchConfigDir(home, env)).toBe(dir);
	expect(rchConfigDir(home, { RCH_CONFIG_DIR: "~/c" })).toBe(join(home, "c"));
	expect(rchConfigDir(home, { XDG_CONFIG_HOME: join(base, "xdg") })).toBe(join(base, "xdg", "rch"));
	const absent = inspectRchGcRoots(defaultRchGcRoots(home, env));
	expect(absent.evidence?.state).toBe("GC_ROOTS_MISSING");
	expect(absent.reason).toContain(join(dir, "config.toml"));
	writeFileSync(join(dir, "config.toml"), `[remediation.pooled_target]\ngc_extra_roots = ["${join(home, "rch-build", "rch-remote")}"]\n`);
	expect(inspectRchGcRoots(defaultRchGcRoots(home, env)).evidence?.state).toBe("GC_ROOTS_OK");
	// A directory where the file should be is unreadable, not missing.
	rmSync(join(dir, "config.toml"));
	mkdirSync(join(dir, "config.toml"));
	expect(inspectRchGcRoots(defaultRchGcRoots(home, env)).evidence?.state).toBe("GC_ROOTS_UNVERIFIED");
});

test("5vph: rch diagnostic scope reports the gc roots through diagnose, from the fixture config, not the real one", async () => {
	const f = fixture(); installOmp(f);
	const bin = join(f.base, "rch-bin");
	const cfg = join(f.base, "rch-cfg");
	mkdirSync(bin);
	mkdirSync(cfg);
	writeFileSync(join(bin, "rch"), `#!/bin/sh\nprintf '%s\\n' '{"data":{"running":false}}'\n`);
	chmodSync(join(bin, "rch"), 0o755);
	const input = { root: f.root, home: f.home, ompPath: f.ompPath, scope: "rch" };
	const previous = process.env.RCH_CONFIG_DIR;
	process.env.RCH_CONFIG_DIR = cfg;
	try {
		const env = { PATH: `${dirname(f.ompPath)}${delimiter}${bin}`, HOME: f.home, BUN_INSTALL: dirname(dirname(f.ompPath)), OMP_KIT_OMP_SRC_CACHE: join(f.home, "omp-source-cache"), OMP_KIT_OMP_SRC_FETCH: "0" };
		const missing = await withEnvironment(env, () => diagnoseNative(input));
		expect(finding(missing, "rch_gc_roots").evidence?.state).toBe("GC_ROOTS_MISSING");
		expect(finding(missing, "rch_gc_roots").recommended_action).toContain(`gc_extra_roots = ["${join(f.home, "rch-build", "rch-remote")}"]`);
		writeFileSync(join(cfg, "config.toml"), `[remediation.pooled_target]\ngc_extra_roots = ["${join(f.home, "rch-build", "rch-remote")}"]\n`);
		const present = await withEnvironment(env, () => diagnoseNative(input));
		expect(finding(present, "rch_gc_roots").status).toBe("OK");
		// A stopped daemon has no worker view to compare.
		expect(present.map(row => row.component)).not.toContain("rch_workers");
	} finally {
		if (previous === undefined) delete process.env.RCH_CONFIG_DIR;
		else process.env.RCH_CONFIG_DIR = previous;
	}
});

// ompkit-5vph: the daemon marks workers degraded, a direct probe finds them healthy.
function daemonWorker(id: string, over: Partial<RchDaemonWorker> = {}): RchDaemonWorker {
	return { id, status: "healthy", circuitState: "closed", consecutiveFailures: 0, lastError: null, telemetryFresh: true, telemetryAgeSecs: 10, ...over };
}
function probed(id: string, ok = true): RchProbeWorker {
	return { id, status: ok ? "ok" : "unreachable", ok };
}
function healthDeps(daemon: RchDaemonWorker[] | null, probe: RchProbeWorker[] | null, calls: { probes: number } = { probes: 0 }): RchWorkerHealthDeps {
	return { uid: 501, platform: "darwin", daemonWorkers: () => daemon, probeWorkers: () => { calls.probes++; return probe; } };
}
const staleFleet = ["w1", "w2", "w3", "w4"].map(id => daemonWorker(id, { status: "unreachable", circuitState: "open", consecutiveFailures: 3, lastError: "ssh timeout", telemetryFresh: false, telemetryAgeSecs: 900 }));

test("5vph: stale daemon health against a healthy probe is reported with its cause and the documented recovery only", () => {
	const calls = { probes: 0 };
	const row = inspectRchWorkerHealth(healthDeps(staleFleet, ["w1", "w2", "w3", "w4"].map(id => probed(id)), calls));
	expect(row.component).toBe("rch_workers");
	expect(row.status).toBe("DEGRADED");
	expect(row.evidence?.state).toBe("DAEMON_PROBE_DISAGREE");
	expect(row.evidence?.cause).toBe("STALE_DAEMON_HEALTH");
	expect(row.evidence?.probe_ok).toBe(4);
	expect(row.evidence?.workers_healthy).toBe(0);
	expect(row.reason).toContain("0/4 healthy");
	expect(row.reason).toContain("4/4 ok");
	expect(row.reason).toContain("900s old");
	expect(calls.probes).toBe(1);
	// Recovery is the documented restart, quoted from docs/rch-lease.md, and never `rch daemon restart`.
	const docs = readFileSync(join(import.meta.dir, "..", "..", "docs", "rch-lease.md"), "utf8");
	for (const command of ["rch status --jobs", "launchctl kickstart -k gui/$(id -u)/com.rch.daemon"]) expect(docs).toContain(command);
	expect(row.recommended_action).toContain("`rch status --jobs`");
	expect(row.recommended_action).toContain("launchctl kickstart -k gui/501/com.rch.daemon");
	expect(row.recommended_action).toContain("never `rch daemon restart`");
	expect(row.recommended_action).toContain("Then rerun omp-kit doctor: the rch finding must be RUNNING");
});

test("5vph: an open circuit with fresh telemetry is named as the cause, not stale health", () => {
	const flagged = [daemonWorker("w1", { status: "degraded", circuitState: "open", consecutiveFailures: 4, lastError: "ssh timeout" }), daemonWorker("w2")];
	const row = inspectRchWorkerHealth(healthDeps(flagged, [probed("w1"), probed("w2")]));
	expect(row.evidence?.cause).toBe("DAEMON_CIRCUIT_NOT_RECOVERED");
	expect(row.reason).toContain("ssh timeout");
	expect(row.reason).toContain("1/2 healthy");
	const bare = inspectRchWorkerHealth(healthDeps([daemonWorker("w1", { status: "degraded" })], [probed("w1")]));
	expect(bare.evidence?.cause).toBe("DAEMON_HEALTH_UNEXPLAINED");
	expect(bare.status).toBe("DEGRADED");
});

test("5vph: when the probe agrees the worker is down it is a worker fault, with no daemon restart advice", () => {
	const row = inspectRchWorkerHealth(healthDeps([daemonWorker("w1", { status: "unreachable" }), daemonWorker("w2")], [probed("w1", false), probed("w2")]));
	expect(row.status).toBe("DEGRADED");
	expect(row.evidence?.state).toBe("WORKERS_UNHEALTHY_CONFIRMED");
	expect(row.recommended_action).not.toContain("kickstart");
	// A mixed fleet still reports the disagreeing worker, and keeps the confirmed one in evidence.
	const mixed = inspectRchWorkerHealth(healthDeps([daemonWorker("w1", { status: "unreachable" }), daemonWorker("w2", { status: "degraded" })], [probed("w1", false), probed("w2")]));
	expect(mixed.evidence?.state).toBe("DAEMON_PROBE_DISAGREE");
	expect((mixed.evidence?.workers as { id: string; verdict: string }[]).map(w => `${w.id}:${w.verdict}`)).toEqual(["w1:confirmed", "w2:disagree"]);
	expect(mixed.reason).toContain("w2 degraded");
	expect(mixed.reason).not.toContain("w1 unreachable");
});

test("5vph: a healthy daemon never runs the probe; operator-chosen states and missing evidence are not findings or OK", () => {
	const calls = { probes: 0 };
	const ok = inspectRchWorkerHealth(healthDeps([daemonWorker("w1"), daemonWorker("w2", { status: "draining" }), daemonWorker("w3", { status: "disabled" })], [], calls));
	expect(ok.status).toBe("OK");
	expect(ok.evidence?.state).toBe("WORKERS_HEALTHY");
	expect(calls.probes).toBe(0);
	expect(inspectRchWorkerHealth(healthDeps(null, [])).evidence?.state).toBe("WORKER_STATUS_UNAVAILABLE");
	const noProbe = inspectRchWorkerHealth(healthDeps(staleFleet, null));
	expect(noProbe.status).toBe("UNVERIFIED");
	expect(noProbe.evidence?.state).toBe("PROBE_UNAVAILABLE");
	const incomplete = inspectRchWorkerHealth(healthDeps(staleFleet, []));
	expect(incomplete.status).toBe("UNVERIFIED");
	expect(incomplete.evidence?.state).toBe("PROBE_INCOMPLETE");
});

test("5vph: on Linux the recovery names the service manager, not launchctl", () => {
	const row = inspectRchWorkerHealth({ ...healthDeps(staleFleet, ["w1", "w2", "w3", "w4"].map(id => probed(id))), platform: "linux" });
	expect(row.recommended_action).not.toContain("launchctl");
	expect(row.recommended_action).toContain("service manager");
});

test("5vph: the real rch status and probe JSON shapes parse; a malformed row makes the view unknown", () => {
	const status = JSON.stringify({ data: { daemon: { daemon: { workers_total: 2 }, workers: [
		{ id: "w1", status: "healthy", circuit_state: "closed", consecutive_failures: 0, last_error: null, pressure_telemetry_fresh: true, pressure_telemetry_age_secs: 59 },
		{ id: "w2", status: "degraded", circuit_state: "open", consecutive_failures: 3, last_error: "ssh timeout", pressure_telemetry_fresh: false, pressure_telemetry_age_secs: 900 },
	] } } });
	expect(parseRchDaemonWorkers(status)).toEqual([
		{ id: "w1", status: "healthy", circuitState: "closed", consecutiveFailures: 0, lastError: null, telemetryFresh: true, telemetryAgeSecs: 59 },
		{ id: "w2", status: "degraded", circuitState: "open", consecutiveFailures: 3, lastError: "ssh timeout", telemetryFresh: false, telemetryAgeSecs: 900 },
	]);
	expect(parseRchDaemonWorkers(JSON.stringify({ data: { daemon: { workers: [{ id: "w1" }] } } }))).toBeNull();
	expect(parseRchDaemonWorkers("not json")).toBeNull();
	expect(parseRchDaemonWorkers(JSON.stringify({ data: {} }))).toBeNull();
	expect(parseRchProbeWorkers(JSON.stringify({ data: { results: [{ id: "w1", status: "ok", latency_ms: 5 }, { id: "w2", status: "timeout" }] } }))).toEqual([{ id: "w1", status: "ok", ok: true }, { id: "w2", status: "timeout", ok: false }]);
	expect(parseRchProbeWorkers(JSON.stringify({ data: { results: [{ id: "w1" }] } }))).toBeNull();
	expect(parseRchProbeWorkers("")).toBeNull();
});

test("5vph: the default health deps run only `rch --json status`, then the probe only when asked, and read probe rows even on a nonzero exit", () => {
	const calls: RchRunCall[] = [];
	const statusOut = JSON.stringify({ data: { daemon: { workers: [{ id: "w1", status: "degraded", pressure_telemetry_fresh: false, pressure_telemetry_age_secs: 900 }] } } });
	const probeOut = JSON.stringify({ data: { results: [{ id: "w1", status: "ok" }] } });
	const run = (binary: string, args: readonly string[]) => {
		calls.push([binary, args]);
		return args.includes("probe") ? { code: 1, out: probeOut } : { code: 0, out: statusOut };
	};
	const deps = defaultRchWorkerHealth(501, run, "darwin");
	const row = inspectRchWorkerHealth(deps);
	expect(row.evidence?.state).toBe("DAEMON_PROBE_DISAGREE");
	expect(row.evidence?.cause).toBe("STALE_DAEMON_HEALTH");
	expect(calls).toEqual([["rch", ["--json", "status"]], ["rch", ["--json", "workers", "probe", "--all"]]]);
	expect(inspectRchWorkerHealth(defaultRchWorkerHealth(501, () => null, "darwin")).evidence?.state).toBe("WORKER_STATUS_UNAVAILABLE");
	expect(inspectRchWorkerHealth(defaultRchWorkerHealth(501, (_binary, args) => args.includes("probe") ? null : { code: 0, out: statusOut }, "darwin")).evidence?.state).toBe("PROBE_UNAVAILABLE");
});

// ompkit-fp72.96: self-custody readback — every project/name binding per seat, same-seat
// holders as held-by-this-pane, exact acking-seat attribution, UNKNOWN otherwise.
const fp96Bindings = (id: string): PaneBinding[] | null => {
	if (id === "%101") return [
		{ name: "SeatAgent", project: "proj-a", source: "agent-mail:resolve-pane", strength: "verified", seat: "s" },
		{ name: "SeatAgentAlt", project: "proj-b", source: "agent-mail:resolve-pane", strength: "verified", seat: "s" },
	];
	if (id === "%102") return [
		{ name: "OtherAgent", project: "proj-a", source: "agent-mail:resolve-pane", strength: "verified", seat: "t" },
	];
	return null;
};
const fp96Deps = (listReservations: () => ReservationHolder[] | null = () => [
	{ holder: "SeatAgent", seat: "s", exclusive: true, project: "proj-a" },
	{ holder: "OtherAgent", seat: "t", exclusive: true, project: "proj-a" },
]) => ({
	project: "proj-a",
	listPanes: () => [
		{ session: "s", window: "0", index: "0", id: "%101" },
		{ session: "t", window: "0", index: "0", id: "%102" },
	],
	resolvePane: () => null,
	resolvePaneBindings: fp96Bindings,
	listReservations,
	listAgents: () => [],
});
const fp96SeatRows = (row: Finding): SeatBindingRow[] => row.evidence?.seat_rows as SeatBindingRow[];

test("fp72.96: one seat lists every project/name binding and its own lease reads self", () => {
	const row = inspectPaneIdentity(fp96Deps());
	expect(row.status).toBe("OK");
	expect(row.evidence?.checked_panes).toBe(2);
	const seatRows = fp96SeatRows(row);
	const self = seatRows.find((candidate) => candidate.seat === "s");
	expect(self?.bindings).toEqual([
		{ project: "proj-a", name: "SeatAgent", source: "agent-mail:resolve-pane" },
		{ project: "proj-b", name: "SeatAgentAlt", source: "agent-mail:resolve-pane" },
	]);
	expect(self?.holders.find((holder) => holder.holder === "SeatAgent")).toMatchObject({ seat: "s", custody: "held-by-this-pane", exclusive: true });
	expect(self?.holders.find((holder) => holder.holder === "OtherAgent")).toMatchObject({ seat: "t", custody: "peer" });
	const ack: IdentityAck = { seat: "s", name: "SeatAgentAlt" };
	expect(attributeAckSender(seatRows, ack)).toMatchObject({ sender: "SeatAgentAlt", attribution: "verified" });
	expect(attributeAckSender(seatRows, { seat: "t" })).toMatchObject({ sender: "OtherAgent", attribution: "verified" });
});

test("fp72.96: holder custody follows the resolved seat, never a bare name", () => {
	const row = inspectPaneIdentity(fp96Deps(() => [
		{ holder: "OtherAgent", seat: "s", exclusive: true },
		{ holder: "GhostAgent", exclusive: true },
	]));
	const seatRows = fp96SeatRows(row);
	const self = seatRows.find((candidate) => candidate.seat === "s");
	expect(self?.holders.find((holder) => holder.holder === "OtherAgent")).toMatchObject({ custody: "held-by-this-pane", seat: "s" });
	const ghost = self?.holders.find((holder) => holder.holder === "GhostAgent");
	expect(ghost?.custody).toBe("unresolved");
	expect(ghost?.reason).toContain("no observed live-seat binding");
});

test("fp72.96: a name verified on two seats never attributes a seat-less holder", () => {
	const row = inspectPaneIdentity({
		listPanes: () => [
			{ session: "s", window: "0", index: "0", id: "%101" },
			{ session: "t", window: "0", index: "0", id: "%102" },
		],
		resolvePane: () => null,
		resolvePaneBindings: (id) => [{ name: "Roamer", project: "proj-a", source: "agent-mail:resolve-pane", strength: "verified", seat: id === "%101" ? "s" : "t" }],
		listReservations: () => [{ holder: "Roamer", exclusive: true }],
		listAgents: () => [],
	});
	expect(row.status).toBe("FAIL");
	expect(row.reason).toContain("Roamer");
	for (const seatRow of fp96SeatRows(row)) {
		expect(seatRow.holders).toEqual([{
			holder: "Roamer",
			seat: null,
			custody: "unresolved",
			exclusive: true,
			reason: expect.stringContaining("multiple seats"),
		}]);
	}
});

test("fp72.96: substituted, stale, and missing ack bindings stay unknown", () => {
	const seatRows = fp96SeatRows(inspectPaneIdentity(fp96Deps()));
	expect(attributeAckSender(seatRows, { seat: "s", name: "OtherAgent" })).toMatchObject({ sender: null, attribution: "unknown" });
	expect(attributeAckSender(seatRows, { seat: "gone", name: "SeatAgent" })).toMatchObject({ sender: null, attribution: "unknown" });
	expect(attributeAckSender(seatRows, {})).toMatchObject({ sender: null, attribution: "unknown" });
	expect(attributeAckSender(seatRows, { seat: "s" })).toMatchObject({ sender: null, attribution: "unknown" });
});
