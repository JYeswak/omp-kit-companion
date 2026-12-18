/**
 * The persistent hook-evidence cases, split out of kit-update-job.test.ts so a whole-file scheduler can run them
 * independently of the other 56 cases. Bodies, deadlines and the generated owned-process driver are unchanged; the
 * driver now imports this file's consumer and the fake package manager from kit-update-job.test.ts, which keeps the
 * kitlib-ratchet allowlisted child spawn at its original path.
 */
import { afterAll, afterEach, expect, test } from "bun:test";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, readlinkSync, readdirSync, realpathSync, rmdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { kitUpdateJobOverall, retainReleases, runKitUpdateJob, type KitUpdateJobConfig, type KitUpdateJobDependencies, type KitUpdateJobResult } from "../../src/kit-update-job.ts";
import { reconcilePendingUpdate } from "../../src/kit-update.ts";
import { inspectPendingKitUpdate } from "../../src/mutations.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";
import { binary, fixtureContractFiles, manifest, tar } from "./kit-update-fixture.ts";
import { liveHookRefreshIo, refreshFleetHooks } from "../../src/hook-refresh.ts";
import { activate, createJobFixture, installSymlink, pluginLink, sha } from "./kit-update-job-fixture.ts";
const fixture = createJobFixture();
const config = fixture.config;
afterEach(() => fixture.cleanup());

const HOOK_EVIDENCE_MEMBER = "hooks.d/pre-commit/40-omp-kit-evidence";
const HOOK_EVIDENCE_OLD = "# managed hook before update\n";
const HOOK_EVIDENCE_NEW = "# managed hook after update\n";
const HOOK_EVIDENCE_ASSERTION = "HOOKJOBEVIDENCE1 persisted member evidence";
const RUNNING_RELEASE = "1.0.0";
const EXPIRED_RELEASE = "1.0.1";
const PINNED_RELEASE = "1.0.2";
const PREDECESSOR_RELEASES = ["1.1.9", "1.2.0", "1.2.1", "1.2.2"];
const UPDATERETAIN_ASSERTION = "UPDATERETAIN1 persisted mixed-hook retention";
type HookEvidenceMode = "untracked" | "tracked-and-failed";
type HookEvidenceContext = {
	value: Pick<KitUpdateJobConfig, "enabled" | "prefix" | "stateRoot" | "home" | "platform">;
	release: { indexPath: string; archivePath: string; version: string; sourceTag: string };
	files: { name: string; file: string }[];
	oldBinary: string;
	repos: { repo: string; source: string; dest: string; tracked: boolean; kind: "managed" | "owner" | "never" }[];
	service: string;
	notes: string;
	retention?: { running: string; expired: string; pinned: string; predecessors: string[] };
};

function hookEvidenceEnv(root: string): Record<string, string> {
	return { PATH: process.env.PATH ?? "", HOME: root, TMPDIR: root, TMP: root, TEMP: root, KITLIB_TMP_ROOT: root,
		XDG_CONFIG_HOME: join(root, "xdg-config"), XDG_STATE_HOME: join(root, "xdg-state"),
		XDG_CACHE_HOME: join(root, "xdg-cache"), XDG_DATA_HOME: join(root, "xdg-data"),
		GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_CEILING_DIRECTORIES: root, NO_COLOR: "1" };
}

async function hookEvidenceGit(repo: string, args: string[]): Promise<string> {
	const result = await runFixtureAsync(["git", "-C", repo, ...args], {
		cwd: repo, env: hookEvidenceEnv(dirname(repo)), floor_s: 30,
	});
	if (result.rc !== 0) throw new Error(new TextDecoder().decode(result.stderr));
	return new TextDecoder().decode(result.stdout).trim();
}

function hookEvidenceBinary(): Buffer {
	const quote = (text: string) => "'" + text.replaceAll("'", "'\\''") + "'";
	const info = JSON.stringify({ version: "1.2.4", source_tag: "v1.2.4", platform: { os: "darwin", arch: "arm64" } });
	return Buffer.from("#!/bin/sh\ncase \"$1 $2\" in\n'--info ') printf '%s\\n' " + quote(info)
		+ ";;\n'--version ') printf '%s\\n' 1.2.4;;\n'apply plugin') exec "
		+ quote(process.execPath) + " --no-env-file " + quote(join(import.meta.dir, "../../src/cli.ts"))
		+ " \"$@\";;\n*) printf '%s\\n' 'fixture refuses unexpected executable command' >&2; exit 2;;\nesac\n");
}

async function prepareHookEvidence(mode: HookEvidenceMode) {
	const value = config();
	const root = value.prefix;
	const retention = mode === "tracked-and-failed"
		? { running: RUNNING_RELEASE, expired: EXPIRED_RELEASE, pinned: PINNED_RELEASE, predecessors: PREDECESSOR_RELEASES }
		: undefined;
	if (retention) {
		for (const version of [retention.running, retention.expired, retention.pinned, ...retention.predecessors]) {
			const bin = join(root, "releases", version, "bin");
			mkdirSync(bin, { recursive: true });
			if (version === retention.running) {
				copyFileSync(process.execPath, join(bin, "omp-kit"));
				chmodSync(join(bin, "omp-kit"), 0o755);
			} else {
				writeFileSync(join(bin, "omp-kit"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
			}
			writeFileSync(join(root, "releases", version, "retention-marker"), `owned ${version}\n`);
		}
		writeFileSync(join(root, "releases", ".pinned"), `${retention.pinned}\n`);
	}
	const payload = [...fixtureContractFiles(),
		{ name: "package.json", bytes: Buffer.from(JSON.stringify({ name: "omp-kit-companion", version: "1.2.4" })) },
		{ name: "scripts/evidence-member.sh", bytes: Buffer.from(HOOK_EVIDENCE_NEW) }];
	const executable = hookEvidenceBinary();
	const releaseManifest = manifest("1.2.4", executable, payload);
	const entries = [{ name: "bin/omp-kit", bytes: executable }, ...payload,
		{ name: "release-manifest.json", bytes: releaseManifest }];
	const source = join(root, "source");
	mkdirSync(source);
	const files = entries.map((entry, index) => {
		const file = join(source, `payload-${index}`);
		writeFileSync(file, entry.bytes);
		return { name: entry.name, file };
	});
	const archivePath = join(source, "omp-kit-v1.2.4-darwin-arm64-none.tar");
	const archive = tar(entries);
	writeFileSync(archivePath, archive);
	const indexPath = join(source, "release-index.json");
	writeFileSync(indexPath, JSON.stringify({ schema_version: 1, version: "1.2.4", source_tag: "v1.2.4", assets: {
		"darwin-arm64-none": { ...value.platform, filename: "omp-kit-v1.2.4-darwin-arm64-none.tar",
			sha256: sha(archive), manifest_sha256: sha(releaseManifest) },
	} }));
	const oldBinary = join(source, "old-binary");
	writeFileSync(oldBinary, binary("1.2.3"));
	const rows: { name: string; tracked: boolean; kind: "managed" | "owner" | "never" }[] = mode === "untracked"
		? [{ name: "enrolled repo", tracked: false, kind: "managed" }, { name: "never enrolled", tracked: false, kind: "never" }]
		: [{ name: "tracked repo", tracked: true, kind: "managed" }, { name: "owner modified", tracked: false, kind: "owner" },
			{ name: "never enrolled", tracked: false, kind: "never" }];
	const repos: HookEvidenceContext["repos"] = [];
	const before = new Map<string, { bytes: string | null; head: string }>();
	for (const row of rows) {
		const repo = join(root, row.name);
		mkdirSync(repo);
		await hookEvidenceGit(repo, ["init", "-q"]);
		if (row.tracked) await hookEvidenceGit(repo, ["config", "core.hooksPath", ".githooks"]);
		const hooks = row.tracked ? join(repo, ".githooks") : join(repo, ".git", "hooks");
		const dest = join(hooks, HOOK_EVIDENCE_MEMBER);
		const bytes = row.kind === "never" ? null : row.kind === "owner" ? "# owner modified hook\n" : HOOK_EVIDENCE_OLD;
		if (bytes !== null) {
			mkdirSync(dirname(dest), { recursive: true });
			writeFileSync(dest, bytes);
		}
		if (row.tracked) await hookEvidenceGit(repo, ["add", "--", ".githooks"]);
		await hookEvidenceGit(repo, ["-c", "user.name=HookFixture", "-c", "user.email=hook@example.invalid",
			"commit", "-q", "--allow-empty", "-m", "owned hook fixture"]);
		before.set(repo, { bytes, head: await hookEvidenceGit(repo, ["rev-parse", "HEAD"]) });
		repos.push({ repo, dest, tracked: row.tracked, kind: row.kind, source: `owned:${mode}` });
	}
	const context: HookEvidenceContext = { value: { enabled: true, prefix: root, stateRoot: value.stateRoot,
		home: value.home, platform: value.platform }, release: { indexPath, archivePath, version: "1.2.4", sourceTag: "v1.2.4" },
		files, oldBinary, repos, service: join(root, "service-reconciled.json"), notes: join(root, "notifications.json"),
		...(retention ? { retention } : {}) };
	const contextPath = join(root, "consumer-context.json");
	writeFileSync(contextPath, JSON.stringify(context));
	const runner = join(root, "consumer.test.ts");
	writeFileSync(runner, `import { test } from "bun:test";
import { hookJobEvidenceConsumer } from ${JSON.stringify(join(import.meta.dir, "kit-update-job-hook-evidence.test.ts"))};
import { preparePluginUpdate } from ${JSON.stringify(join(import.meta.dir, "kit-update-job.test.ts"))};
import { fixtureDeadlineS } from ${JSON.stringify(join(import.meta.dir, "fixture-process.ts"))};
test("HOOKJOBEVIDENCE1_PROCESS", () => hookJobEvidenceConsumer(${JSON.stringify(contextPath)}, preparePluginUpdate), fixtureDeadlineS(120) * 1000);
`);
	return { context, runner, before };
}

/** The generated owned-process driver imports this helper; ordinary test cases remain filtered out. `prepare` is the
 * kit-update-job.test.ts fake package manager, passed in because this file must not host its raw child spawn. */
export async function hookJobEvidenceConsumer(
	contextPath: string,
	prepare: (value: KitUpdateJobConfig) => { exec: NonNullable<KitUpdateJobDependencies["exec"]> },
): Promise<void> {
	const context: HookEvidenceContext = JSON.parse(readFileSync(contextPath, "utf8"));
	const value: KitUpdateJobConfig = { ...context.value, pollRelease: async () => context.release };
	const oldStore = join(value.prefix, "releases", "1.2.3");
	const newStore = join(value.prefix, "releases", "1.2.4");
	let pluginExec: KitUpdateJobDependencies["exec"];
	mkdirSync(join(oldStore, "bin"), { recursive: true });
	copyFileSync(context.oldBinary, join(oldStore, "bin", "omp-kit"));
	chmodSync(join(oldStore, "bin", "omp-kit"), 0o755);
	writeFileSync(join(oldStore, "release-manifest.json"), manifest("1.2.3", readFileSync(context.oldBinary)));
	installSymlink(value.prefix, "1.2.3");
	const notes: string[] = [];
	const result = await runKitUpdateJob(value, {
		apply: async () => {
			const prepared = prepare(value);
			pluginExec = prepared.exec;
			for (const entry of context.files) {
				const dest = join(newStore, entry.name);
				mkdirSync(dirname(dest), { recursive: true });
				copyFileSync(entry.file, dest);
			}
			chmodSync(join(newStore, "bin", "omp-kit"), 0o755);
			const id = activate(value);
			reconcilePendingUpdate({ stateRoot: value.stateRoot, prefix: value.prefix, id });
			return { status: "UPDATED", exitCode: 0, receiptId: id, activeVersion: "1.2.4",
				postcheck: { status: "PASS", matcher: "PASS", live: "PASS" }, provenance: "INTEGRITY_ONLY" };
		},
		exec: async argv => {
			if (!pluginExec) throw new Error("owned job invoked plugin commands before activation");
			return pluginExec(argv);
		},
		omp: () => null,
		reconcile: async binaryPath => {
			if (readlinkSync(pluginLink(value.home, "codex")) !== newStore)
				throw new Error("hook fixture service reconcile preceded plugin relink");
			writeFileSync(context.service, JSON.stringify({ binary: binaryPath }));
			return { ok: true, detail: "owned service boundary" };
		},
		refreshHooks: async (store, home) => {
			if (store !== newStore || home !== value.home || !existsSync(context.service))
				throw new Error("hook fixture refresh preceded successful activation/relink/reconcile");
			const live = liveHookRefreshIo(home, store);
			const source = join(store, "scripts", "evidence-member.sh");
			const selected = (repo: string) => {
				const row = context.repos.find(candidate => candidate.repo === repo);
				if (!row) throw new Error("hook fixture rejects a foreign repository");
				return row;
			};
			return refreshFleetHooks({ ...live, pullRepos: () => context.repos,
				check: async repo => {
					const { dest } = selected(repo);
					return existsSync(dest) && readFileSync(dest).equals(readFileSync(source))
						? { rc: 0, output: "" }
						: { rc: 3, output: `install-commit-msg-bead: STALE installed member: ${dest} differs from ${source}; rerun install-commit-msg-bead.sh\n` };
				},
				runInstaller: repo => {
					const { dest } = selected(repo);
					if (readFileSync(dest, "utf8") !== HOOK_EVIDENCE_OLD)
						return { ok: false, detail: "owned installer refuses an owner-modified postimage" };
					copyFileSync(source, dest);
					return { ok: true, detail: "owned filesystem member copied" };
				},
			});
		},
		notify: message => { notes.push(message); writeFileSync(context.notes, JSON.stringify(notes)); },
	});
	if (result.status !== "UPDATED" || inspectPendingKitUpdate(value.stateRoot) !== null)
		throw new Error(`owned job did not finish its valid activation: ${JSON.stringify(result)}`);
	if (context.retention) {
		const recordNames = readdirSync(value.stateRoot).filter(name => name.startsWith("kit-update-job-") && name.endsWith(".json"));
		if (recordNames.length !== 1) throw new Error(`${UPDATERETAIN_ASSERTION}: expected one persisted job record, got ${JSON.stringify(recordNames)}`);
		const persisted: KitUpdateJobResult = JSON.parse(readFileSync(join(value.stateRoot, recordNames[0]!), "utf8"));
		const retention = persisted.retention;
		if (!retention || retention.status !== "APPLIED" || persisted.hooks?.status !== "FAILED" || persisted.hooks?.failed !== 1)
			throw new Error(`${UPDATERETAIN_ASSERTION}: persisted hook/retention state wrong: ${JSON.stringify({ retention, hooks: persisted.hooks })}`);
		if (!retention.removed.includes(context.retention.expired) || retention.kept.includes(context.retention.expired))
			throw new Error(`${UPDATERETAIN_ASSERTION}: expired release not removed: ${JSON.stringify(retention)}`);
		if (!retention.kept.includes(context.retention.running) || !retention.kept.includes(context.retention.pinned))
			throw new Error(`${UPDATERETAIN_ASSERTION}: protected release not kept: ${JSON.stringify(retention)}`);
		if (existsSync(join(value.prefix, "releases", context.retention.expired))
			|| !existsSync(join(value.prefix, "releases", context.retention.running))
			|| !existsSync(join(value.prefix, "releases", context.retention.pinned)))
			throw new Error(`${UPDATERETAIN_ASSERTION}: persisted release directory state wrong`);
		if (readFileSync(join(value.prefix, "releases", ".pinned"), "utf8") !== `${context.retention.pinned}\n`)
			throw new Error(`${UPDATERETAIN_ASSERTION}: pinned file was not preserved`);
		if (kitUpdateJobOverall(persisted) !== "FINDINGS")
			throw new Error(`${UPDATERETAIN_ASSERTION}: overall was not FINDINGS`);
	}
}

async function assertHookEvidence(mode: HookEvidenceMode): Promise<void> {
	const { context, runner, before } = await prepareHookEvidence(mode);
	const preload = process.env.HOOKJOBEVIDENCE1_TEST_PRELOAD;
	const executable = context.retention
		? join(context.value.prefix, "releases", context.retention.running, "bin", "omp-kit")
		: process.execPath;
	const result = await runFixtureAsync([executable, "--no-env-file", "test", ...(preload ? ["--preload", preload] : []),
		runner, "-t", "^HOOKJOBEVIDENCE1_PROCESS$"], {
		cwd: context.value.prefix, env: hookEvidenceEnv(context.value.prefix), floor_s: 120,
	});
	const output = new TextDecoder().decode(result.stdout) + new TextDecoder().decode(result.stderr);
	expect(result.rc, output).toBe(0);
	const files = readdirSync(context.value.stateRoot).filter(name => name.startsWith("kit-update-job-") && name.endsWith(".json"));
	expect(files).toHaveLength(1);
	const record: KitUpdateJobResult = JSON.parse(readFileSync(join(context.value.stateRoot, files[0]!), "utf8"));
	const expected = context.repos.map(row => expect.objectContaining({
		repo: row.repo, source: row.source, hooks_dir: dirname(dirname(dirname(row.dest))), tracked: row.tracked,
		status: row.kind === "never" ? "FRESH" : row.kind === "owner" ? "FAILED" : row.tracked ? "PENDING_COMMIT" : "REFRESHED",
		paths: row.kind === "managed" ? [row.dest] : [],
		members: row.kind === "managed" ? [{ member: HOOK_EVIDENCE_MEMBER,
			before_sha256: sha(before.get(row.repo)!.bytes!), after_sha256: sha(HOOK_EVIDENCE_NEW), refreshed: true }] : [],
	}));
	expect(record.hooks?.results, HOOK_EVIDENCE_ASSERTION).toEqual(expect.arrayContaining(expected));
	expect(record.hooks?.results?.map(row => row.repo).sort()).toEqual(context.repos.map(row => row.repo).sort());
	for (const row of context.repos) {
		const prior = before.get(row.repo)!;
		expect(existsSync(row.dest) ? readFileSync(row.dest, "utf8") : null).toBe(
			row.kind === "managed" ? HOOK_EVIDENCE_NEW : prior.bytes);
		expect(await hookEvidenceGit(row.repo, ["rev-parse", "HEAD"])).toBe(prior.head);
	}
	const activations = readdirSync(context.value.stateRoot).filter(name => name.startsWith("kit-activation-") && name.endsWith(".json"));
	expect(activations).toHaveLength(1);
	const activation = JSON.parse(readFileSync(join(context.value.stateRoot, activations[0]!), "utf8"));
	expect(record).toMatchObject({ status: "UPDATED", receiptId: activation.id, receipt: "RECONCILED",
		activeVersion: context.release.version, targetVersion: context.release.version, relink: "APPLIED", service: "APPLIED",
		hooks: { repos: context.repos.length, pending_commit: mode === "untracked" ? 0 : 1, failed: mode === "untracked" ? 0 : 1 } });
	if (context.retention) {
		expect(record.hooks?.status).toBe("FAILED");
		expect(record.hooks?.failed).toBe(1);
		expect(kitUpdateJobOverall(record)).toBe("FINDINGS");
		expect(record.retention?.status).toBe("APPLIED");
		expect(record.retention?.removed).toContain(context.retention.expired);
		expect(record.retention?.removed).not.toContain(context.retention.running);
		expect(record.retention?.removed).not.toContain(context.retention.pinned);
		expect(record.retention?.kept).toEqual(expect.arrayContaining([context.retention.running, context.retention.pinned, context.release.version]));
		expect(existsSync(join(context.value.prefix, "releases", context.retention.expired))).toBe(false);
		expect(existsSync(join(context.value.prefix, "releases", context.retention.running))).toBe(true);
		expect(existsSync(join(context.value.prefix, "releases", context.retention.pinned))).toBe(true);
		expect(readFileSync(join(context.value.prefix, "releases", ".pinned"), "utf8")).toBe(`${context.retention.pinned}\n`);
	}
	expect(activation.after.sha256).toBe(sha(readFileSync(join(context.value.prefix, "releases", "1.2.4", "bin", "omp-kit"))));
	expect(activation.after.target).toBe("../releases/1.2.4/bin/omp-kit");
	expect(readlinkSync(pluginLink(context.value.home, "codex"))).toBe(join(context.value.prefix, "releases", "1.2.4"));
	expect(JSON.parse(readFileSync(context.service, "utf8")).binary).toBe(join(context.value.prefix, "bin", "omp-kit"));
	const notes: string[] = JSON.parse(readFileSync(context.notes, "utf8"));
	expect(notes).toHaveLength(1);
	expect(notes[0]).toContain(record.receiptId!);
}

test("HOOKJOBEVIDENCE1: untracked producer outcomes survive the completed job process", () => assertHookEvidence("untracked"), fixtureDeadlineS(180) * 1000);
test("HOOKJOBEVIDENCE1: tracked and failed producer outcomes survive the completed job process", () => assertHookEvidence("tracked-and-failed"), fixtureDeadlineS(180) * 1000);

test("UPDATERETAIN1: unreadable pin source refuses without deleting releases; absent pins allow pruning", () => {
	const scratch = ownedTmp("updateretain-pinned");
	try {
		const root = realpathSync(scratch.path);
		const prefix = join(root, "kit");
		const stateRoot = join(root, "state");
		for (const version of [EXPIRED_RELEASE, PINNED_RELEASE, ...PREDECESSOR_RELEASES, "1.2.3", "1.2.4"]) {
			const bin = join(prefix, "releases", version, "bin");
			mkdirSync(bin, { recursive: true });
			writeFileSync(join(bin, "omp-kit"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
		}
		mkdirSync(join(prefix, "bin"), { recursive: true });
		symlinkSync("../releases/1.2.4/bin/omp-kit", join(prefix, "bin", "omp-kit"));
		mkdirSync(stateRoot, { recursive: true, mode: 0o700 });
		// EISDIR is not ENOENT: an unreadable pin source must refuse before any delete.
		mkdirSync(join(prefix, "releases", ".pinned"));
		const refused = retainReleases(prefix, stateRoot, "1.2.4", []);
		expect(refused.status).toBe("FAILED");
		expect(refused.reason).toContain("KIT_RETENTION_PINNED_UNREADABLE");
		expect(refused.removed).toEqual([]);
		expect(existsSync(join(prefix, "releases", EXPIRED_RELEASE))).toBe(true);
		// ENOENT means no pin file: safe pruning proceeds.
		rmdirSync(join(prefix, "releases", ".pinned"));
		const absent = retainReleases(prefix, stateRoot, "1.2.4", []);
		expect(absent.status).toBe("APPLIED");
		expect(absent.removed).toContain(EXPIRED_RELEASE);
		expect(absent.removed).toContain(PINNED_RELEASE);
		expect(existsSync(join(prefix, "releases", EXPIRED_RELEASE))).toBe(false);
		expect(existsSync(join(prefix, "releases", PINNED_RELEASE))).toBe(false);
		// EACCES on a real pinned file refuses and preserves old releases when the process is not root.
		for (const version of [EXPIRED_RELEASE, PINNED_RELEASE]) {
			const bin = join(prefix, "releases", version, "bin");
			mkdirSync(bin, { recursive: true });
			writeFileSync(join(bin, "omp-kit"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
		}
		writeFileSync(join(prefix, "releases", EXPIRED_RELEASE, "marker"), "expired\n");
		writeFileSync(join(prefix, "releases", ".pinned"), `${PINNED_RELEASE}\n`);
		chmodSync(join(prefix, "releases", ".pinned"), 0o000);
		if (typeof process.getuid === "function" && process.getuid() !== 0) {
			const denied = retainReleases(prefix, stateRoot, "1.2.4", []);
			expect(denied.status).toBe("FAILED");
			expect(denied.reason).toContain("KIT_RETENTION_PINNED_UNREADABLE");
			expect(denied.removed).toEqual([]);
			expect(existsSync(join(prefix, "releases", EXPIRED_RELEASE))).toBe(true);
		}
		chmodSync(join(prefix, "releases", ".pinned"), 0o600);
		// With the pinned file readable, the pinned release survives and the expired one goes.
		const pinned = retainReleases(prefix, stateRoot, "1.2.4", []);
		expect(pinned.status).toBe("APPLIED");
		expect(pinned.kept).toContain(PINNED_RELEASE);
		expect(pinned.removed).toContain(EXPIRED_RELEASE);
		expect(existsSync(join(prefix, "releases", PINNED_RELEASE))).toBe(true);
		expect(existsSync(join(prefix, "releases", EXPIRED_RELEASE))).toBe(false);
	} finally {
		scratch.cleanup();
	}
});

test("UPDATERETAIN1_MUTANT: restoring the hooks.failed guard fails the mixed persisted retention assertion", async () => {
	const { context, runner } = await prepareHookEvidence("tracked-and-failed");
	const scratch = ownedTmp("updateretain-mutant");
	try {
		const target = realpathSync(join(import.meta.dir, "../../src/kit-update-job.ts"));
		const preload = join(scratch.path, "restore-hook-gate.ts");
		const loaded = join(scratch.path, "mutant-loaded");
		writeFileSync(preload, `import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
const target = ${JSON.stringify(target)};
const loaded = ${JSON.stringify(loaded)};
Bun.plugin({ name: "updateretain-old-hook-gate", setup(builder) {
	builder.onLoad({ filter: /kit-update-job\\.ts$/ }, args => {
		if (realpathSync(args.path) !== target) return;
		const source = readFileSync(target, "utf8");
		const needle = "const retention = args.activeVersion !== null";
		if (source.split(needle).length !== 2) throw new Error("updateretain mutant site is not unique");
		writeFileSync(loaded, "old-hook-gate-restored");
		return { contents: source.replace(needle, "const retention = hooks.failed === 0 && args.activeVersion !== null"), loader: "ts", resolveDir: dirname(target) };
	});
}});
`);
		const executable = join(context.value.prefix, "releases", RUNNING_RELEASE, "bin", "omp-kit");
		const result = await runFixtureAsync([executable, "--no-env-file", "test", "--preload", preload, runner, "-t", "^HOOKJOBEVIDENCE1_PROCESS$"], {
			cwd: context.value.prefix, env: hookEvidenceEnv(context.value.prefix), floor_s: 180,
		});
		const output = new TextDecoder().decode(result.stdout) + new TextDecoder().decode(result.stderr);
		expect(result.rc, output).toBe(1);
		expect(existsSync(loaded), output).toBe(true);
		expect(readFileSync(loaded, "utf8")).toBe("old-hook-gate-restored");
		expect(output).toContain(UPDATERETAIN_ASSERTION);
	} finally {
		scratch.cleanup();
	}
}, fixtureDeadlineS(300) * 1000);

test("HOOKJOBEVIDENCE1_MUTANT: losing only member retention fails the unchanged persisted consumers", async () => {
	const scratch = ownedTmp("hook-job-retention-mutant");
	try {
		const target = realpathSync(join(import.meta.dir, "../../src/kit-update-job.ts"));
		const preload = join(scratch.path, "drop-member-results.ts");
		const loaded = join(scratch.path, "mutant-loaded");
		writeFileSync(preload, `
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
const target = ${JSON.stringify(target)};
const loaded = ${JSON.stringify(loaded)};
Bun.plugin({ name: "hook-job-member-retention-only", setup(builder) {
	builder.onLoad({ filter: /kit-update-job\\.ts$/ }, args => {
		if (realpathSync(args.path) !== target) return;
		const source = readFileSync(target, "utf8");
		const needle = "results: report.results,";
		if (source.split(needle).length !== 2) throw new Error("hook retention mutant site is not unique");
		writeFileSync(loaded, "member-results-removed");
		return { contents: source.replace(needle, ""), loader: "ts", resolveDir: dirname(target) };
	});
}});
`);
		const argv = [process.execPath, "--no-env-file", "test", join(import.meta.dir, "kit-update-job-hook-evidence.test.ts"), "-t", "^HOOKJOBEVIDENCE1:"];
		const env = hookEvidenceEnv(scratch.path);
		const healthy = await runFixtureAsync(argv, { cwd: scratch.path, env, floor_s: 300 });
		const healthyOutput = new TextDecoder().decode(healthy.stdout) + new TextDecoder().decode(healthy.stderr);
		expect(healthy.rc, healthyOutput).toBe(0);
		expect(healthyOutput).toContain("2 pass");
		const mutant = await runFixtureAsync(argv, { cwd: scratch.path,
			env: { ...env, HOOKJOBEVIDENCE1_TEST_PRELOAD: preload }, floor_s: 300 });
		const mutantOutput = new TextDecoder().decode(mutant.stdout) + new TextDecoder().decode(mutant.stderr);
		expect(mutant.rc, mutantOutput).toBe(1);
		expect(existsSync(loaded), mutantOutput).toBe(true);
		expect(readFileSync(loaded, "utf8")).toBe("member-results-removed");
		expect(mutantOutput).toContain(HOOK_EVIDENCE_ASSERTION);
		expect(mutantOutput).toContain("2 fail");
		console.log("HOOKJOBEVIDENCE1_MUTANT_WITNESS " + JSON.stringify({
			healthy_rc: healthy.rc, mutant_rc: mutant.rc,
			persisted_member_assertion_failed: mutantOutput.includes(HOOK_EVIDENCE_ASSERTION),
			two_original_consumers_failed: mutantOutput.includes("2 fail"),
		}));
	} finally { scratch.cleanup(); }
}, fixtureDeadlineS(600) * 1000);

afterAll(() => cleanupAllOwnedTmp());
