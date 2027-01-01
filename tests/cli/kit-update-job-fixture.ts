/**
 * Shared fixtures for the kit-update job cases: the owner config constructor, its per-file cleanup and the package
 * and activation helpers both test files need. Nothing here registers a test or keeps state across files; each file
 * builds its own instance with `createJobFixture()`.
 *
 * `preparePluginUpdate` deliberately stays in kit-update-job.test.ts: its fake package manager spawns a child, and the
 * kitlib ratchet allowlist admits no new spawn site at a new path. The generated hook-evidence driver imports it from
 * there and hands it to `hookJobEvidenceConsumer`.
 */
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { KitUpdateJobConfig } from "../../src/kit-update-job.ts";
import type { KitUpdateResult } from "../../src/kit-update.ts";
import { acquireKitUpdateLock, beginKitUpdateReceipt } from "../../src/mutations.ts";
import { ownedTmp } from "../../src/kitlib/tmp";
export const sha = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");

export type JobFixture = {
	/** An owned job config rooted in a fresh temp dir this file cleans up. */
	config: (enabled?: boolean) => KitUpdateJobConfig;
	/** Registers a root this file created itself for the same cleanup. */
	track: (root: string) => void;
	cleanup: () => void;
};

export function createJobFixture(): JobFixture {
	const dirs: string[] = [];
	return {
		config(enabled = true): KitUpdateJobConfig {
			const root = realpathSync(ownedTmp("l8-job", { root: process.env.TMPDIR ?? join(import.meta.dir, "../../var/agent-tmp") }).path); dirs.push(root);
			writeFileSync(join(root, ".owner"), `pid=${process.pid}\nlabel=ompkit-fp72.22-test\nrepo=${join(import.meta.dir, "../..")}\ncreated=${new Date().toISOString()}\n`, { mode: 0o600 });
			return { enabled, prefix: root, stateRoot: join(root, "state"), home: root, platform: { os: "darwin", arch: "arm64", libc: "none" }, pollRelease: async () => ({ indexPath: join(root, "index.json"), archivePath: join(root, "kit.tar"), version: "1.2.4", sourceTag: "v1.2.4" }) };
		},
		track(root: string): void { dirs.push(root); },
		cleanup(): void { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); },
	};
}

export function pluginLink(home: string, profile: string): string {
	const profileRoot = profile === "default" ? join(home, ".omp", "plugins") : join(home, ".omp", "profiles", profile, "plugins");
	return join(profileRoot, "node_modules", "omp-kit-companion");
}

/** What applyKitUpdate leaves before its postcheck: the new stable link and a READY activation receipt. */
export function activate(value: KitUpdateJobConfig, recordedBinary?: Buffer, scope: "kit" | "all" = "kit",
	[before, after]: readonly [string, string] = ["1.2.3", "1.2.4"]): string {
	rmSync(join(value.prefix, "bin", "omp-kit"));
	installSymlink(value.prefix, after);
	const binary = (version: string) => join(value.prefix, "releases", version, "bin", "omp-kit");
	mkdirSync(dirname(binary(before)), { recursive: true });
	if (!existsSync(binary(before))) writeFileSync(binary(before), "known-good prior binary", { mode: 0o755 });
	const priorSha = sha(readFileSync(binary(before)));
	mkdirSync(value.stateRoot, { recursive: true, mode: 0o700 });
	chmodSync(value.stateRoot, 0o700);
	const lock = acquireKitUpdateLock(value.stateRoot);
	let id: string;
	try { id = beginKitUpdateReceipt(value.stateRoot, lock, { scope, identitySha256: priorSha, kitVersion: before, ompVersion: null, channel: null }).id; }
	finally { lock.release(); }
	const path = join(value.stateRoot, `kit-activation-${id}.json`);
	writeFileSync(path, JSON.stringify({ schema_version: 1, id,
		before: { version: before, sha256: priorSha, target: `../releases/${before}/bin/omp-kit`, binary: binary(before) },
		after: { version: after, sha256: sha(recordedBinary ?? readFileSync(binary(after))), target: `../releases/${after}/bin/omp-kit`, binary: binary(after) },
		state: "READY" }), { mode: 0o600 });
	chmodSync(path, 0o600);
	return id;
}

export function updaterStateEntries(stateRoot: string): string[] {
	return readdirSync(stateRoot).filter(name => !name.startsWith(".nfs."));
}

export function installSymlink(root: string, version: string): void {
	mkdirSync(join(root, "bin"), { recursive: true });
	mkdirSync(join(root, "releases", version, "bin"), { recursive: true });
	symlinkSync(`../releases/${version}/bin/omp-kit`, join(root, "bin", "omp-kit"));
}

// These cases exercise activation and relink, not the host OMP startup probe.
export const fixtureActivation = {
	omp: () => null,
	startProbe: async () => ({ started: true, timedOut: false, exit: 0, tail: "" }),
};

export async function withPollEnv(repo: string | null, fn: () => Promise<void>): Promise<void> {
	const savedPoll = process.env.OMP_KIT_UPDATE_POLL, savedRepo = process.env.OMP_KIT_UPDATE_REPO;
	try {
		if (repo === null) { delete process.env.OMP_KIT_UPDATE_POLL; delete process.env.OMP_KIT_UPDATE_REPO; }
		else { process.env.OMP_KIT_UPDATE_POLL = "github"; process.env.OMP_KIT_UPDATE_REPO = repo; }
		await fn();
	} finally {
		if (savedPoll === undefined) delete process.env.OMP_KIT_UPDATE_POLL; else process.env.OMP_KIT_UPDATE_POLL = savedPoll;
		if (savedRepo === undefined) delete process.env.OMP_KIT_UPDATE_REPO; else process.env.OMP_KIT_UPDATE_REPO = savedRepo;
	}
}

/** A full-test postcheck that failed only because a live fleet agent wrote the kit state root while it ran. */
export function contaminatedPostcheck(changed: string): KitUpdateResult["postcheck"] {
	return { status: "FAIL", matcher: "PASS", live: "PASS", reason: "KIT_POSTCHECK_FAILED", report: {
		status: "FAIL", omp_version: "18.12.1", fast: { status: "PASS" }, current_stage: null, cause: null,
		stages: { "e2e-live": { status: "PASS", producer_rc: 0, duration_ms: 1 } },
		proofs: { G4_live: { status: "PASS", expected_scenarios: 110, observed_scenarios: 110, plant: "PASS" } },
		snapshots: { home: { changed_paths: [changed] }, project: { changed_paths: [] } },
		failures: [`Operator file changed during isolated test: ${changed}`],
	} as never };
}

function writePluginStore(root: string, version: string): void {
	mkdirSync(join(root, "rules"), { recursive: true });
	mkdirSync(join(root, "extensions"), { recursive: true });
	writeFileSync(join(root, "package.json"), JSON.stringify({ name: "omp-kit-companion", version }));
	writeFileSync(join(root, "rules", "rule-a.md"), `# ${version}\n`);
}

/**
 * The plugin stores, profile links and stable 1.2.4 payload a case needs before it drives the job. Moved verbatim
 * out of preparePluginUpdate: that function keeps the fake package manager and its child spawn at the one path the
 * kitlib ratchet allowlists, and calls this for the layout.
 */
export function preparePluginStores(value: KitUpdateJobConfig): {
	oldStore: string;
	newStore: string;
	uncoveredLink: string;
} {
	const oldStore = join(value.prefix, "releases", "1.2.3");
	const newStore = join(value.prefix, "releases", "1.2.4");
	const sentinelStore = join(value.prefix, "uncovered-store");
	writePluginStore(oldStore, "1.2.3");
	writePluginStore(newStore, "1.2.4");
	mkdirSync(sentinelStore);
	for (const profile of ["default", "claude", "codex", "muse"]) {
		const agent = profile === "default"
			? join(value.home, ".omp", "agent")
			: join(value.home, ".omp", "profiles", profile, "agent");
		mkdirSync(agent, { recursive: true });
		writeFileSync(join(agent, "config.yml"), "ttsr:\n  disabledRules: []\n");
		const link = pluginLink(value.home, profile);
		mkdirSync(dirname(link), { recursive: true });
		symlinkSync(oldStore, link);
	}
	const uncoveredLink = pluginLink(value.home, "not covered");
	mkdirSync(dirname(uncoveredLink), { recursive: true });
	symlinkSync(sentinelStore, uncoveredLink);

	const cliEntry = join(import.meta.dir, "../../src/cli.ts");
	mkdirSync(join(newStore, "bin"), { recursive: true });
	writeFileSync(join(newStore, "bin", "omp-kit"),
		`#!/bin/sh\nexec '${process.execPath.replaceAll("'", "'\\''")}' '${cliEntry.replaceAll("'", "'\\''")}' "$@"\n`, { mode: 0o755 });
	return { oldStore, newStore, uncoveredLink };
}

