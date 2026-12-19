// FLEETUPG1 (ompkit-v66l.22): linked plugin vs latest published, per profile and per seat.
import { afterAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, lstatSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { diagnose } from "../../src/diagnostics.ts";
import { compareVersions, inspectPluginRelease, livePluginReleaseIo, seatProfile, type OmpSeat, type PluginLink } from "../../src/plugin-release.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { run } from "../../src/kitlib/run.ts";
import { publishKitLoad, readKitLoad } from "../../src/kit-load-receipt.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
afterAll(cleanupAllOwnedTmp);

const repoRoot = resolve(import.meta.dir, "../..");

const RELINK = Date.parse("2026-10-19T01:40:00Z");
const link = (profile: string, version: string | null, target: string | null = version && `/opt/releases/${version}`): PluginLink =>
	({ profile, path: `/h/${profile}`, target, version, linkedAtMs: target ? RELINK : null });
const io = (latest: string | null, links: PluginLink[], seats: OmpSeat[] | null = []) => ({ latestPublished: () => latest, links: () => links, seats: () => seats });
const verdicts = (rows: unknown) => (rows as { verdict: string }[]).map((row) => row.verdict);

describe("plugin_release", () => {
	test("all links on the latest release are CURRENT and the finding is OK", () => {
		const result = inspectPluginRelease(io("0.2.51", [link("default", "0.2.51"), link("claude", "0.2.51")]));
		expect(result.status).toBe("OK");
		expect(verdicts(result.evidence?.profiles)).toEqual(["CURRENT", "CURRENT"]);
	});

	test("a planted stale link is STALE and degrades the finding", () => {
		const result = inspectPluginRelease(io("0.2.51", [link("default", "0.2.51"), link("codex", "0.2.37")]));
		expect(result.status).toBe("DEGRADED");
		expect(verdicts(result.evidence?.profiles)).toEqual(["CURRENT", "STALE"]);
		expect(result.evidence?.stale_profiles).toEqual(["codex"]);
	});

	test("numeric order: 0.2.9 is behind 0.2.10", () => {
		expect(compareVersions("0.2.9", "0.2.10")).toBe(-1);
		expect(inspectPluginRelease(io("0.2.10", [link("default", "0.2.9")])).evidence?.stale_profiles).toEqual(["default"]);
	});

	test("an unreadable latest release is UNKNOWN, never CURRENT", () => {
		const result = inspectPluginRelease(io(null, [link("default", "0.2.51")]));
		expect(result.status).toBe("UNVERIFIED");
		expect(verdicts(result.evidence?.profiles)).toEqual(["UNKNOWN"]);
		expect(result.reason).toContain("UNKNOWN");
	});

	test("a broken link is STALE", () => {
		expect(verdicts(inspectPluginRelease(io("0.2.51", [link("default", null, null)])).evidence?.profiles)).toEqual(["STALE"]);
	});

	test("KITLOADWITNESS1 a process before or after relink proves no loaded version by itself", () => {
		const seats = [{ pid: 11, startedAtMs: RELINK - 60_000, profile: "claude" }, { pid: 12, startedAtMs: RELINK + 60_000, profile: "claude" }];
		const result = inspectPluginRelease(io("0.2.51", [link("claude", "0.2.51")], seats));
		expect(verdicts(result.evidence?.profiles)).toEqual(["CURRENT"]);
		expect(verdicts(result.evidence?.seats)).toEqual(["UNKNOWN", "UNKNOWN"]);
		expect(result.status).toBe("UNVERIFIED");
	});

	test("KITLOADWITNESS1 only the matching live journal, OS birth and Kit bundle prove loaded", async () => {
		const work = ownedTmp("kit-load-doctor");
		try {
			const home = work.path;
			const entry = "extensions/kit-upgrade-notice.ts";
			const bytes = "export default function fixture() {}\n";
			const digest = createHash("sha256").update(bytes).digest("hex");
			const release = join(home, ".local", "opt", "omp-kit", "releases", "0.2.50");
			mkdirSync(join(release, "extensions"), { recursive: true });
			writeFileSync(join(release, entry), bytes);
			const manifestPath = join(release, "release-manifest.json");
			const manifest = JSON.stringify({
				schema_version: 1, version: "0.2.50", source_tag: "v0.2.50",
				files: [{ path: "bin/omp-kit", sha256: "a".repeat(64) }, { path: entry, sha256: digest }],
			});
			writeFileSync(manifestPath, manifest);
			const manifestSha256 = createHash("sha256").update(manifest).digest("hex");
			const session = join(home, "seat.jsonl");
			const timestamp = "2026-12-12T16:02:22.355Z";
			const activation = { type: "custom", customType: "session_activation", id: "fixture", timestamp };
			const base = `${JSON.stringify(activation)}\n`;
			writeFileSync(session, base);
			const seats = [{ pid: process.pid, startedAtMs: RELINK + 1, profile: "claude" }];
			const finding = (latest = "0.2.50") => inspectPluginRelease({
				...io(latest, [link("claude", latest)], seats), load: pid => readKitLoad(home, pid, session),
			});
			expect(verdicts(finding().evidence?.seats)).toEqual(["UNKNOWN"]);
			expect(publishKitLoad(home, session, { activationId: "fixture", activatedAtMs: Date.parse(timestamp) },
				{ version: "0.2.50", bundleSha256: digest, manifestSha256 })).toBe(true);
			// A plausible per-process receipt plus a self-consistent install-shaped tree is insufficient.
			expect(verdicts(finding().evidence?.seats)).toEqual(["UNKNOWN"]);
			const proof = join(home, ".local", "opt", "omp-kit", "verified-releases");
			mkdirSync(proof, { mode: 0o700 });
			writeFileSync(join(proof, "0.2.50.json"), JSON.stringify({
				schema_version: 1, version: "0.2.50", archive_sha256: "a".repeat(64), manifest_sha256: manifestSha256,
			}), { mode: 0o600 });
			expect(finding().evidence?.seats).toMatchObject([{ verdict: "CURRENT", loaded: "0.2.50", activation_id: "fixture", bundle_sha256: digest }]);
			writeFileSync(manifestPath, `${manifest}\n`);
			expect(verdicts(finding().evidence?.seats)).toEqual(["UNKNOWN"]);
			writeFileSync(manifestPath, manifest);
			const activity = `${JSON.stringify({ type: "message", data: "x".repeat(510) })}\n`.repeat(620);
			writeFileSync(session, `${base}${activity}`);
			expect(verdicts(finding().evidence?.seats)).toEqual(["CURRENT"]);
			const decoder = new TextDecoder();
			const inspect = (id: string, version = "0.2.50", journal = session) => run([
				process.execPath, "--no-env-file", "-e", 'import { runCli } from "./src/cli.ts"; process.exit(await runCli(Bun.argv.slice(1)));',
				"--", "fleet", "kit-load", String(process.pid), "--session-file", journal,
				"--version", version, "--activation", id, "--json",
			], { cwd: repoRoot, env: { ...process.env, HOME: home }, deadline_s: fixtureDeadlineS() });
			const alias = join(home, "seat-alias.jsonl");
			symlinkSync(session, alias);
			const current = await inspect("fixture", "0.2.50", alias);
			expect(current.rc, decoder.decode(current.stderr)).toBe(0);
			expect(JSON.parse(decoder.decode(current.stdout)).data).toMatchObject({
				overall: "CURRENT", expected_version: "0.2.50",
				loaded: { pid: process.pid, activationId: "fixture", sessionFile: realpathSync(session), manifestSha256 },
			});
			const wrongActivation = await inspect("before-restart");
			expect(wrongActivation.rc, decoder.decode(wrongActivation.stderr)).toBe(3);
			expect(JSON.parse(decoder.decode(wrongActivation.stdout)).data).toMatchObject({ overall: "UNKNOWN", loaded: null });
			const other = join(home, "other.jsonl");
			writeFileSync(other, `${base}${activity}`);
			const wrongJournal = await inspect("fixture", "0.2.50", other);
			expect(wrongJournal.rc, decoder.decode(wrongJournal.stderr)).toBe(3);
			expect(JSON.parse(decoder.decode(wrongJournal.stdout)).data).toMatchObject({ overall: "UNKNOWN", loaded: null });
			const differentVersion = await inspect("fixture", "0.2.050");
			expect(differentVersion.rc).toBe(3);
			expect(JSON.parse(decoder.decode(differentVersion.stdout)).data.overall).toBe("UNKNOWN");
			const stale = await inspect("fixture", "0.2.51");
			expect(stale.rc).toBe(1);
			expect(JSON.parse(decoder.decode(stale.stdout)).data.overall).toBe("STALE");
			expect(verdicts(finding("0.2.51").evidence?.seats)).toEqual(["STALE"]);
			expect(verdicts(finding("0.2.49").evidence?.seats)).toEqual(["UNKNOWN"]);
			const path = join(home, ".local", "state", "omp-kit", "composer", `kit-load.${process.pid}.json`);
			const original = readFileSync(path);
			for (const invalid of [{ processStart: "wrong birth" }, { bundleSha256: "0".repeat(64) },
				{ journalOffset: 1 }, { journalSha256: "0".repeat(64) }]) {
				writeFileSync(path, JSON.stringify({ ...JSON.parse(original.toString()), ...invalid }));
				expect(verdicts(finding().evidence?.seats)).toEqual(["UNKNOWN"]);
			}
			writeFileSync(path, original);
			writeFileSync(session, `${base}${JSON.stringify({ ...activation, id: "later" })}\n${activity}`);
			expect(verdicts(finding().evidence?.seats)).toEqual(["UNKNOWN"]);
			renameSync(session, join(home, "old.jsonl"));
			writeFileSync(session, base);
			expect(verdicts(finding().evidence?.seats)).toEqual(["UNKNOWN"]);
		} finally { work.cleanup(); }
	}, fixtureDeadlineS() * 1000);

	test("unreadable process table leaves seats UNKNOWN", () => {
		const result = inspectPluginRelease(io("0.2.51", [link("default", "0.2.51")], null));
		expect(result.status).toBe("UNVERIFIED");
	});

	test("seat profile comes from --profile, else a profile session path, else default", () => {
		expect(seatProfile(" --profile codex --resume /x")).toBe("codex");
		expect(seatProfile(" --restore /Users/j/.omp/profiles/claude/agent/sessions/a.jsonl")).toBe("claude");
		expect(seatProfile(" --resume /Users/j/.omp/agent/sessions/a.jsonl")).toBe("default");
		const started = performance.now();
		expect(seatProfile(` ${"--profile".repeat(20_000)}`)).toBe("default"); // long near-miss
		expect(performance.now() - started).toBeLessThan(200);
	});

	test("live links read the release version and the relink time from planted symlinks", () => {
		const root = ownedTmp("plugin-release").path;
		try {
			const releases = join(root, "releases");
			for (const version of ["0.2.37", "0.2.51"]) mkdirSync(join(releases, version), { recursive: true });
			const home = join(root, "home");
			const plant = (parts: string[], version: string) => {
				mkdirSync(join(home, ...parts), { recursive: true });
				const path = join(home, ...parts, "omp-kit-companion");
				symlinkSync(join(releases, version), path);
				return path;
			};
			plant([".omp", "plugins", "node_modules"], "0.2.51");
			const stale = plant([".omp", "profiles", "codex", "plugins", "node_modules"], "0.2.37");
			mkdirSync(join(home, ".omp", "profiles", "no-kit"), { recursive: true });
			const live = livePluginReleaseIo(home).links();
			expect(live.map((row) => [row.profile, row.version])).toEqual([["default", "0.2.51"], ["codex", "0.2.37"]]);
			expect(live[1]!.linkedAtMs).toBe(lstatSync(stale).mtimeMs);
			const result = inspectPluginRelease(io("0.2.51", live));
			expect(result.evidence?.stale_profiles).toEqual(["codex"]);
		} finally { rmSync(root, { recursive: true, force: true }); }
	});

	test("doctor --scope plugin_release emits the finding from the planted home", async () => {
		const root = ownedTmp("plugin-release-doctor").path;
		try {
			const home = join(root, "home");
			mkdirSync(join(root, "releases", "0.0.1"), { recursive: true });
			mkdirSync(join(home, ".omp", "plugins", "node_modules"), { recursive: true });
			symlinkSync(join(root, "releases", "0.0.1"), join(home, ".omp", "plugins", "node_modules", "omp-kit-companion"));
			const rows = await diagnose({ root, home, scope: "plugin_release" });
			expect(rows.map((row) => row.component)).toEqual(["plugin_release"]);
			const profiles = rows[0]!.evidence?.profiles as { profile: string; linked: string; verdict: string }[];
			expect(profiles.map((row) => [row.profile, row.linked])).toEqual([["default", "0.0.1"]]);
			// 0.0.1 is behind any published release; offline it is UNKNOWN. Never CURRENT.
			expect(["STALE", "UNKNOWN"]).toContain(profiles[0]!.verdict);
		} finally { rmSync(root, { recursive: true, force: true }); }
	});
});

	test("doctor --scope plugin_release through the CLI accepts the scope (grammar) and reports the finding", () => {
		const root = ownedTmp("plugin-release-cli").path;
		try {
			const home = join(root, "home");
			mkdirSync(join(root, "releases", "0.0.1"), { recursive: true });
			mkdirSync(join(home, ".omp", "plugins", "node_modules"), { recursive: true });
			symlinkSync(join(root, "releases", "0.0.1"), join(home, ".omp", "plugins", "node_modules", "omp-kit-companion"));
			const env = { ...process.env, HOME: home, OMP_KIT_OMP_SRC_FETCH: "0" };
			const child = Bun.spawnSync([process.execPath, "run", join(repoRoot, "src", "cli.ts"), "doctor", "--scope", "plugin_release", "--json"],
				{ env: env as Record<string, string>, stdout: "pipe", stderr: "pipe", stdin: "ignore" });
			expect(child.exitCode).toBe(0);
			const body = JSON.parse(child.stdout.toString()) as { data: { findings: { component: string }[] } };
			expect(body.data.findings.map((row) => row.component)).toEqual(["plugin_release"]);
		} finally { rmSync(root, { recursive: true, force: true }); }
	}, 120_000);
