import { afterAll, afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, readlinkSync, readdirSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { KIT_UPDATE_REPEAT_WINDOW_MS, kitUpdateJobOverall, kitUpdateStatus, pollPublishedRelease, runKitUpdateJob, type KitUpdateJobConfig, type KitUpdateJobDependencies, type KitUpdateJobResult } from "../../src/kit-update-job.ts";
import { undoKitUpdate } from "../../src/kit-update.ts";
import { acquireKitUpdateLock, auditMutations, inspectPendingKitUpdate } from "../../src/mutations.ts";
import type { PluginReceipt } from "../../src/apply-plugin.ts";
import { resolveOmpLauncher } from "../../src/paths.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp";
import { domain, KNOWN_JOBS, plistPath, renderLaunchdPlist, wakePublishedKitUpdate, type ServiceRunner } from "../../src/service.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { readCanaryPass } from "../../src/kit-release-canary.ts";
import { runStartProbe, startProbeLoadFactor, START_PROBE_MAX_LOAD_FACTOR, type StartProbeOptions, type StartProbeResult } from "../../src/start-probe.ts";
import { activate, contaminatedPostcheck, createJobFixture, fixtureActivation, installSymlink, pluginLink, preparePluginStores, sha, updaterStateEntries, withPollEnv } from "./kit-update-job-fixture.ts";
const fixture = createJobFixture();
const config = fixture.config;
afterEach(() => fixture.cleanup());

/**
 * The fake package manager and its plugin stores. Exported because the generated hook-evidence driver imports it from
 * here: this file is the one kitlib-ratchet allowlisted path for its `Bun.spawnSync`, and the allowlist admits no new
 * spawn site, so the helper stays at its original path instead of moving into the shared fixture module.
 */
export function preparePluginUpdate(value: KitUpdateJobConfig, skipLinkProfile = ""): {
	oldStore: string;
	newStore: string;
	uncoveredLink: string;
	exec: NonNullable<KitUpdateJobDependencies["exec"]>;
} {
	const { oldStore, newStore, uncoveredLink } = preparePluginStores(value);

	const ompBin = join(value.prefix, "omp-bin");
	mkdirSync(ompBin);
	writeFileSync(join(ompBin, "omp"), String.raw`#!/bin/sh
set -e
profile=default
if [ "$1" = "--profile" ]; then profile=$2; shift 2; fi
if [ "$profile" = default ]; then plugin_dir="$HOME/.omp/plugins"; else plugin_dir="$HOME/.omp/profiles/$profile/plugins"; fi
link="$plugin_dir/node_modules/omp-kit-companion"
case "$1 $2" in
  "plugin list")
    if [ -L "$link" ]; then
      printf '{"npm":[{"name":"omp-kit-companion","path":"%s"}]}\n' "$(readlink "$link")"
    else
      printf '{"npm":[]}\n'
    fi
    ;;
  "plugin link")
    if [ "$OMP_FAKE_SKIP_LINK" = "$profile" ]; then exit 0; fi
    target=$3
    rm -f "$link"
    mkdir -p "$plugin_dir/node_modules"
    ln -s "$target" "$link"
    ;;
  "plugin uninstall")
    rm -f "$link"
    ;;
  "config get")
    printf '{"key":"ttsr.disabledRules","value":[]}\n'
    ;;
  *)
    printf 'unsupported OMP command\n' >&2
    exit 2
    ;;
esac
`, { mode: 0o755 });
	writeFileSync(join(ompBin, "package.json"), JSON.stringify({ name: "@oh-my-pi/pi-coding-agent", version: "1.2.3" }));
	for (const relativePath of ["export/ttsr.ts", "capability/rule.ts", "discovery/helpers.ts"]) {
		const sourcePath = join(ompBin, "src", relativePath);
		mkdirSync(dirname(sourcePath), { recursive: true });
		writeFileSync(sourcePath, "export {};\n");
	}
	const nativePackage = join(ompBin, "node_modules", "@oh-my-pi", "pi-natives");
	mkdirSync(nativePackage, { recursive: true });
	writeFileSync(join(nativePackage, "package.json"), JSON.stringify({ name: "@oh-my-pi/pi-natives" }));
	const exec: NonNullable<KitUpdateJobDependencies["exec"]> = async argv => {
		const result = Bun.spawnSync([...argv], {
			cwd: value.home,
			env: {
				...process.env,
				HOME: value.home,
				XDG_CONFIG_HOME: join(value.prefix, "xdg-config"),
				XDG_STATE_HOME: join(value.prefix, "xdg-state"),
				XDG_DATA_HOME: join(value.prefix, "xdg-data"),
				XDG_CACHE_HOME: join(value.prefix, "xdg-cache"),
				PATH: `${ompBin}:/usr/bin:/bin`,
				OMP: "",
				OMP_BIN: "",
				OMP_PATH: "",
				OMP_SRC: "",
				NO_COLOR: "1",
				OMP_FAKE_SKIP_LINK: skipLinkProfile,
			},
			stdin: "ignore",
			stdout: "pipe",
			stderr: "pipe",
		});
		return { exit: result.exitCode ?? 1, stdout: result.stdout.toString(), stderr: result.stderr.toString() };
	};
	return { oldStore, newStore, uncoveredLink, exec };
}

test("UPDATEWAKE1 verified publisher wakes only the existing enabled kit updater once", () => {
	const value = config();
	const job = KNOWN_JOBS["kit-update"]!;
	const plist = plistPath(value.home, job.label);
	const xdg = join(value.home, "state");
	const updateRoot = join(xdg, "omp-kit");
	mkdirSync(updateRoot, { recursive: true, mode: 0o700 });
	mkdirSync(join(updateRoot, "jobs"), { mode: 0o755 });
	const repo = "fixture/omp-kit";
	const source = "a".repeat(40);
	const input = { home: value.home, prefix: value.prefix, receiptPath: join(value.home, "published.json"), repo, version: "1.2.4", source };
	mkdirSync(dirname(plist), { recursive: true });
	writeFileSync(plist, `<plist><dict><key>EnvironmentVariables</key><dict>
		<key>XDG_STATE_HOME</key><string>${xdg}</string>
		<key>OMP_KIT_UPDATE_ENABLED</key><string>1</string>
		<key>OMP_KIT_UPDATE_POLL</key><string>github</string>
		<key>OMP_KIT_UPDATE_REPO</key><string>${repo}</string>
	</dict></dict></plist>`);
	installSymlink(value.prefix, "1.2.3");
	let disabled = false, busy = false, foreign = false;
	const kicks: string[][] = [];
	const run: ServiceRunner = argv => {
		const answer = (stdout: string) => ({ code: 0, stdout, stderr: "" });
		if (argv[1] === "print-disabled") return answer(`disabled services = {\n"${job.label}" => ${disabled}\n}\n`);
		if (argv[1] === "print") return answer(`path = ${foreign ? `${plist}.other` : plist}\nstate = ${busy ? "running" : "not running"}\n`);
		kicks.push([...argv]);
		return answer("");
	};
	const publish = (phase = "released", version = input.version, content = source, digest = "b".repeat(64)) =>
		writeFileSync(input.receiptPath, JSON.stringify({ schema_version: 1, phase, installed: false, version,
			source_sha: content, release_url: `https://github.com/${repo}/releases/tag/v${version}`, attest_run_id: "123",
			sha256: { [`omp-kit-v${version}-darwin-arm64-none.tar.gz`]: digest } }));

	publish("draft");
	expect(wakePublishedKitUpdate(input, run)).toBe("UNVERIFIED_PUBLICATION");
	publish("released", input.version, "c".repeat(40));
	expect(wakePublishedKitUpdate(input, run)).toBe("UNVERIFIED_PUBLICATION");
	publish();
	disabled = true;
	expect(wakePublishedKitUpdate(input, run)).toBe("UPDATER_DISABLED");
	disabled = false;
	busy = true;
	expect(wakePublishedKitUpdate(input, run)).toBe("UPDATER_BUSY");
	busy = false;
	foreign = true;
	expect(wakePublishedKitUpdate(input, run)).toBe("UPDATER_STATE_UNVERIFIED");
	foreign = false;
	expect(kicks).toEqual([]);
	const started = performance.now();
	expect(wakePublishedKitUpdate(input, run)).toBe("WAKE_REQUESTED");
	expect(performance.now() - started).toBeLessThan(5000);
	expect(wakePublishedKitUpdate(input, run)).toBe("ALREADY_REQUESTED");
	publish("released", input.version, input.source, "d".repeat(64));
	expect(wakePublishedKitUpdate(input, run)).toBe("PUBLICATION_IDENTITY_CONFLICT");
	publish("released", "1.2.3");
	expect(wakePublishedKitUpdate({ ...input, version: "1.2.3" }, run)).toBe("CURRENT_OR_OLDER");
	expect(kicks).toEqual([["launchctl", "kickstart", `${domain()}/${job.label}`]]);
	expect(renderLaunchdPlist(value.home, job, "/kit", null).text).toContain("<key>StartInterval</key>\n\t<integer>300</integer>");
});

test("kit-update job is disabled by default and does not poll", async () => {
	let polled = false; const value = config(false); value.pollRelease = async () => { polled = true; return await config().pollRelease(); };
	const result = await runKitUpdateJob(value);
	expect(result).toMatchObject({ status: "DISABLED", notification: false }); expect(polled).toBe(false);
});

test("fake newer certified release becomes UPDATED, relinks the plugin and notifies one line", () => withPollEnv(null, async () => {
	const value = config(); let applied = false; const notes: string[] = [];
	const result = await runKitUpdateJob(value, {
		...fixtureActivation,
		plan: async () => ({ ...value, status: "UPDATE_AVAILABLE", exitCode: 0, provenance: "INTEGRITY_ONLY", current: { version: "1.2.3", sha256: "a".repeat(64), target: "../releases/1.2.3/bin/omp-kit", binary: "/x" }, release: {} } as never),
		apply: async () => { applied = true; return { status: "UPDATED", exitCode: 0, receiptId: "r1", activeVersion: "1.2.4", postcheck: { status: "PASS", matcher: "PASS", live: "PASS" }, provenance: "INTEGRITY_ONLY" }; },
		relink: async (binary, store) => { expect(binary).toBe(join(value.prefix, "bin", "omp-kit")); expect(store).toBe(join(value.prefix, "releases", "1.2.4")); return { ok: true, detail: "linked", receiptId: "plugin-r1", undoCommand: "omp-kit undo plugin-r1 --yes" }; },
		reconcile: async binary => { expect(binary).toBe(join(value.prefix, "bin", "omp-kit")); return { ok: true, detail: "reconciled" }; },
		notify: message => { notes.push(message); },
	});
	expect(applied).toBe(true); expect(result).toMatchObject({ status: "UPDATED", receiptId: "r1", activeVersion: "1.2.4", notification: true, relink: "APPLIED", pluginReceiptId: "plugin-r1", pluginUndoCommand: "omp-kit undo plugin-r1 --yes", service: "APPLIED" });
	expect(notes).toHaveLength(1); expect(notes[0]).toContain("1.2.4"); expect(notes[0]).toContain("r1"); expect(notes[0]).toContain("plugin-r1"); expect(notes[0]).toContain("omp-kit undo plugin-r1 --yes");
	expect(readdirSync(value.stateRoot)).toHaveLength(1);
}));

test("service update applies a receipt-backed plugin relink to covered profiles and undo restores them", async () => {
	await withPollEnv(null, async () => {
		const value = config();
		const { oldStore, newStore, uncoveredLink, exec } = preparePluginUpdate(value);
		installSymlink(value.prefix, "1.2.3");
		const stableLink = join(value.prefix, "bin", "omp-kit");
		const notes: string[] = [];
		const result = await runKitUpdateJob(value, {
			...fixtureActivation,
			plan: async input => ({ ...input, status: "UPDATE_AVAILABLE", exitCode: 0, provenance: "INTEGRITY_ONLY" } as never),
			apply: async () => {
				rmSync(stableLink);
				installSymlink(value.prefix, "1.2.4");
				return { status: "UPDATED", exitCode: 0, receiptId: "kit-r7", activeVersion: "1.2.4", postcheck: { status: "PASS", matcher: "PASS", live: "PASS" }, provenance: "INTEGRITY_ONLY" };
			},
			exec,
			reconcile: async () => ({ ok: true, detail: "" }),
			notify: message => { notes.push(message); },
		});
		// Bun's asymmetric matcher can rewrite fields; retain real recovery values first.
		const pluginReceiptId = result.pluginReceiptId;
		const pluginUndoCommand = result.pluginUndoCommand;
		expect(result).toMatchObject({ status: "UPDATED", receiptId: "kit-r7", pluginReceiptId: expect.any(String), pluginUndoCommand: expect.any(String), relink: "APPLIED", service: "APPLIED" });
		if (!pluginReceiptId || !pluginUndoCommand) throw new Error("plugin receipt recovery data is missing");
		const pluginReceiptPath = join(value.prefix, "xdg-state", "omp-kit", `plugin-${pluginReceiptId}.json`);
		const receipt = JSON.parse(readFileSync(pluginReceiptPath, "utf8")) as PluginReceipt;
		expect(receipt.rows.map(row => row.profile).sort()).toEqual(["claude", "codex", "default", "muse"]);
		expect(receipt.rows.every(row => row.status === "APPLIED" && row.before?.target === oldStore && row.after?.target === newStore)).toBe(true);
		for (const profile of ["default", "claude", "codex", "muse"]) expect(readlinkSync(pluginLink(value.home, profile))).toBe(newStore);
		expect(readlinkSync(uncoveredLink)).toBe(join(value.prefix, "uncovered-store"));
		expect(notes).toHaveLength(1);
		expect(notes[0]).toContain(pluginReceiptId);
		expect(notes[0]).toContain(pluginUndoCommand);

		const undone = await exec([stableLink, "undo", pluginReceiptId, "--yes", "--json"]);
		expect(undone.exit).toBe(0);
		for (const profile of ["default", "claude", "codex", "muse"]) expect(readlinkSync(pluginLink(value.home, profile))).toBe(oldStore);
		expect(readlinkSync(uncoveredLink)).toBe(join(value.prefix, "uncovered-store"));
	});
});

test("planted: an OMP no-op cannot claim a complete update when a profile remains on the old release", async () => {
	await withPollEnv(null, async () => {
		const value = config();
		const { oldStore, newStore, uncoveredLink, exec } = preparePluginUpdate(value, "claude");
		installSymlink(value.prefix, "1.2.3");
		const stableLink = join(value.prefix, "bin", "omp-kit");
		const result = await runKitUpdateJob(value, {
			...fixtureActivation,
			plan: async input => ({ ...input, status: "UPDATE_AVAILABLE", exitCode: 0, provenance: "INTEGRITY_ONLY" } as never),
			apply: async () => {
				rmSync(stableLink);
				installSymlink(value.prefix, "1.2.4");
				return { status: "UPDATED", exitCode: 0, receiptId: "kit-r8", activeVersion: "1.2.4", postcheck: { status: "PASS", matcher: "PASS", live: "PASS" }, provenance: "INTEGRITY_ONLY" };
			},
			exec,
			reconcile: async () => ({ ok: true, detail: "" }),
		});
		// Retain the receipt before the asymmetric matcher rewrites result fields.
		const pluginReceiptId = result.pluginReceiptId;
		expect(result).toMatchObject({ status: "UPDATED", reason: "PLUGIN_RELINK_FAILED", relink: "FAILED", pluginReceiptId: expect.any(String), pluginUndoCommand: expect.any(String) });
		expect(readlinkSync(pluginLink(value.home, "default"))).toBe(newStore);
		expect(readlinkSync(pluginLink(value.home, "claude"))).toBe(oldStore);
		expect(readlinkSync(uncoveredLink)).toBe(join(value.prefix, "uncovered-store"));
		if (!pluginReceiptId) throw new Error("partial plugin receipt is missing");
		const undone = await exec([stableLink, "undo", pluginReceiptId, "--yes", "--json"]);
		expect(undone.exit).toBe(0);
		for (const profile of ["default", "claude", "codex", "muse"]) expect(readlinkSync(pluginLink(value.home, profile))).toBe(oldStore);
	});
});

// Floor 30: two full job runs with real exec cost ~11 s on a quiet host; the old floor-10
// watchdog fired before the compensation path could finish (RELFLAKE1, failed at 10,031 ms).
test("KITREC1: safe PARTIAL automatically undoes to the prior release with compensated recovery and preserves failure detail", async () => {
	await withPollEnv(null, async () => {
		const value = config();
		const { oldStore, exec } = preparePluginUpdate(value);
		installSymlink(value.prefix, "1.2.3");
		let receiptId = "";
		const result = await runKitUpdateJob(value, {
			plan: async input => ({ ...input, status: "UPDATE_AVAILABLE", exitCode: 0, provenance: "INTEGRITY_ONLY" } as never),
			apply: async () => {
				receiptId = activate(value);
				// A live agent's send-drop lands in the kit state root mid-postcheck, as at 16:05Z on 2026-10-18.
				mkdirSync(join(value.stateRoot, "send-drop"));
				writeFileSync(join(value.stateRoot, "send-drop", "cfsios-1.json"), "{}");
				return { status: "PARTIAL", exitCode: 1, receiptId, activeVersion: "1.2.4", postcheck: contaminatedPostcheck("~/state/send-drop/cfsios-1.json"), provenance: "SIGSTORE_VERIFIED" };
			},
			exec,
			reconcile: async () => ({ ok: true, detail: "" }),
			notify: () => {},
		});
		const detail = result.postcheckDetail;
		expect(result).toMatchObject({ status: "UNDONE", receiptId, activeVersion: "1.2.3", receipt: "ABORTED_AFTER_COMPENSATION", postcheck: "FAIL",
			postcheckReason: "KIT_POSTCHECK_FAILED", relink: "NOT_RUN", service: "NOT_RUN" });
		expect(detail).toMatchObject({ changed_operator_paths: ["~/state/send-drop/cfsios-1.json"], failures: ["Operator file changed during isolated test: ~/state/send-drop/cfsios-1.json"] });
		expect(kitUpdateJobOverall(result)).toBe("FINDINGS");
		expect(inspectPendingKitUpdate(value.stateRoot)).toBeNull();
		expect(auditMutations(value.stateRoot)).toEqual(expect.arrayContaining([expect.objectContaining({ id: receiptId, status: "ABORTED_AFTER_COMPENSATION" })]));
		expect(readlinkSync(join(value.prefix, "bin", "omp-kit"))).toBe("../releases/1.2.3/bin/omp-kit");
		expect(JSON.parse(readFileSync(join(value.stateRoot, `kit-activation-${receiptId}.json`), "utf8")).state).toBe("RESTORED");
		for (const profile of ["default", "claude", "codex", "muse"]) expect(readlinkSync(pluginLink(value.home, profile))).toBe(oldStore);
		value.pollRelease = async () => null;
		expect(await runKitUpdateJob(value)).toMatchObject({ status: "CURRENT", activeVersion: "1.2.3" });
		const records = readdirSync(value.stateRoot).filter(name => name.startsWith("kit-update-job-"))
			.map(name => JSON.parse(readFileSync(join(value.stateRoot, name), "utf8")));
		expect(records.find(record => record.status === "UNDONE")).toMatchObject({ receipt: "ABORTED_AFTER_COMPENSATION",
			postcheckReason: "KIT_POSTCHECK_FAILED", postcheckDetail: { changed_operator_paths: ["~/state/send-drop/cfsios-1.json"] } });
	});
}, fixtureDeadlineS(30) * 1000);

test("planted: a live install that does not match its activation record stays PENDING and never relinks", async () => {
	await withPollEnv(null, async () => {
		const value = config(); installSymlink(value.prefix, "1.2.3");
		mkdirSync(join(value.prefix, "releases", "1.2.4", "bin"), { recursive: true });
		writeFileSync(join(value.prefix, "releases", "1.2.4", "bin", "omp-kit"), "#!/bin/sh\n", { mode: 0o755 });
		const notes: string[] = []; let receiptId = ""; let relinked = false;
		const result = await runKitUpdateJob(value, {
			plan: async input => ({ ...input, status: "UPDATE_AVAILABLE", exitCode: 0, provenance: "INTEGRITY_ONLY" } as never),
			apply: async () => {
				receiptId = activate(value, Buffer.from("bytes the activation recorded, not the live binary"));
				return { status: "PARTIAL", exitCode: 1, receiptId, activeVersion: "1.2.4", postcheck: contaminatedPostcheck("~/state/send-drop/cfsios-1.json"), provenance: "SIGSTORE_VERIFIED" };
			},
			relink: async () => { relinked = true; return { ok: true, detail: "", receiptId: "plugin-r2", undoCommand: "omp-kit undo plugin-r2 --yes" }; },
			reconcile: async () => { throw new Error("service reconcile must not run for a pending receipt"); },
			notify: message => { notes.push(message); },
		});
		expect(result).toMatchObject({ status: "PENDING", receiptId, receipt: "PENDING", reason: "POSTIMAGE_CHANGED", postcheck: "FAIL",
			postcheckReason: "KIT_POSTCHECK_FAILED", relink: "NOT_RUN", service: "NOT_RUN", notification: true });
		expect(relinked).toBe(false);
		expect(inspectPendingKitUpdate(value.stateRoot)?.id).toBe(receiptId);
		expect(kitUpdateJobOverall(result)).toBe("FINDINGS");
		expect(notes).toHaveLength(1);
		expect(notes[0]).toContain("Inspect");
		expect(notes[0]).not.toContain("omp-kit undo");
	});
});

test("the job never hands a project to plan or apply, even when its config carries one", async () => {
	const value = config(); const seen: object[] = [];
	await runKitUpdateJob({ ...value, project: value.home } as KitUpdateJobConfig, {
		...fixtureActivation,
		plan: async input => { seen.push(input); return { ...input, status: "UPDATE_AVAILABLE", exitCode: 0, provenance: "INTEGRITY_ONLY" } as never; },
		apply: async plan => { seen.push(plan); return { status: "UPDATED", exitCode: 0, receiptId: "r9", activeVersion: "1.2.4", postcheck: { status: "PASS", matcher: "PASS", live: "PASS" }, provenance: "SIGSTORE_VERIFIED" }; },
		relink: async () => ({ ok: true, detail: "", receiptId: "plugin-r9", undoCommand: "omp-kit undo plugin-r9 --yes" }),
		reconcile: async () => ({ ok: true, detail: "" }),
	});
	expect(seen).toHaveLength(2);
	for (const input of seen) expect(Object.keys(input)).not.toContain("project");
});

test("a failed relink, service reconcile or postcheck after a verified activation is FINDINGS, never OK", () => {
	const activated: KitUpdateJobResult = { status: "UPDATED", receiptId: "r", activeVersion: "1.2.4", notification: true, receipt: "RECONCILED", postcheck: "PASS", relink: "APPLIED", service: "APPLIED" };
	expect(kitUpdateJobOverall(activated)).toBe("OK");
	expect(kitUpdateJobOverall({ ...activated, reason: "PLUGIN_RELINK_FAILED", relink: "FAILED" })).toBe("FINDINGS");
	expect(kitUpdateJobOverall({ ...activated, reason: "SERVICE_RECONCILE_FAILED", service: "FAILED" })).toBe("FINDINGS");
	expect(kitUpdateJobOverall({ ...activated, postcheck: "FAIL" })).toBe("FINDINGS");
	expect(kitUpdateJobOverall({ status: "CURRENT", receiptId: null, activeVersion: "1.2.4", notification: false, relink: "NOT_RUN" })).toBe("OK");
});

test("planted: relink failure keeps the update, reports BLOCKED and keeps the receipt", async () => {
	const value = config(); const notes: string[] = [];
	const result = await runKitUpdateJob(value, {
		plan: async () => ({ ...value, status: "UPDATE_AVAILABLE", exitCode: 0, provenance: "INTEGRITY_ONLY" } as never),
		apply: async () => ({ status: "UPDATED", exitCode: 0, receiptId: "r3", activeVersion: "1.2.4", postcheck: { status: "PASS", matcher: "PASS", live: "PASS" }, provenance: "INTEGRITY_ONLY" }),
		notify: message => { notes.push(message); },
		relink: async () => ({ ok: false, detail: "exit 1: link refused", receiptId: "plugin-r3", undoCommand: "omp-kit undo plugin-r3 --yes" }),
	});
	expect(result).toMatchObject({ status: "UPDATED", receiptId: "r3", activeVersion: "1.2.4", notification: true, reason: "PLUGIN_RELINK_FAILED", relink: "FAILED", pluginReceiptId: "plugin-r3", pluginUndoCommand: "omp-kit undo plugin-r3 --yes" });
	expect(notes).toHaveLength(1); expect(notes[0]).toContain("BLOCKED"); expect(notes[0]).toContain("r3"); expect(notes[0]).toContain("plugin-r3"); expect(notes[0]).toContain("omp-kit undo plugin-r3 --yes");
	expect(kitUpdateJobOverall(result)).toBe("FINDINGS");
});

test("planted: reconcile failure keeps the update, reports BLOCKED and keeps the receipt", async () => {
	const value = config(); const notes: string[] = [];
	const result = await runKitUpdateJob(value, {
		plan: async () => ({ ...value, status: "UPDATE_AVAILABLE", exitCode: 0, provenance: "INTEGRITY_ONLY" } as never),
		apply: async () => ({ status: "UPDATED", exitCode: 0, receiptId: "r5", activeVersion: "1.2.4", postcheck: { status: "PASS", matcher: "PASS", live: "PASS" }, provenance: "INTEGRITY_ONLY" }),
		notify: message => { notes.push(message); },
		relink: async () => ({ ok: true, detail: "", receiptId: "plugin-r5", undoCommand: "omp-kit undo plugin-r5 --yes" }),
		reconcile: async () => ({ ok: false, detail: "exit 1: bootstrap refused" }),
	});
	expect(result).toMatchObject({ status: "UPDATED", receiptId: "r5", activeVersion: "1.2.4", notification: true, reason: "SERVICE_RECONCILE_FAILED", relink: "APPLIED", pluginReceiptId: "plugin-r5", pluginUndoCommand: "omp-kit undo plugin-r5 --yes", service: "FAILED" });
	expect(notes).toHaveLength(1); expect(notes[0]).toContain("BLOCKED"); expect(notes[0]).toContain("r5"); expect(notes[0]).toContain("plugin-r5"); expect(notes[0]).toContain("omp-kit undo plugin-r5 --yes");
});

test("KITUPDATELIVE1: each run prunes old run records to the bound and keeps pending receipts", async () => {
	const value = config();
	mkdirSync(value.stateRoot, { recursive: true, mode: 0o700 });
	const old = new Date(Date.now() - 30 * 86400000);
	for (let i = 0; i < 50; i++) {
		const path = join(value.stateRoot, `kit-update-job-00000000-0000-4000-8000-${String(i).padStart(12, "0")}.json`);
		writeFileSync(path, JSON.stringify({ schema_version: 1, run_id: `old-${i}`, status: "REFUSED", receiptId: null, activeVersion: null, notification: false, reason: "KIT_TEST_OLD" }));
		utimesSync(path, old, old);
	}
	// Several wedged PENDING records: only the newest one is the recovery trail.
	const pendingNames = ["aaaaaaaa", "bbbbbbbb", "cccccccc"].map(stem =>
		`kit-update-job-${stem}-ffff-4000-8000-ffffffffffff.json`);
	pendingNames.forEach((pendingName, index) => {
		const pendingPath = join(value.stateRoot, pendingName);
		writeFileSync(pendingPath, JSON.stringify({ schema_version: 1, run_id: `old-pending-${index}`, status: "PENDING", receiptId: "old-receipt", activeVersion: "1.2.3", notification: true, reason: "KIT_RECOVERY_UNVERIFIED", receipt: "PENDING", relink: "NOT_RUN", service: "NOT_RUN" }));
		utimesSync(pendingPath, new Date(old.getTime() + index * 60000), new Date(old.getTime() + index * 60000));
	});
	// A hand-placed lookalike is not a run record: never parsed, never deleted. Shaped like an
	// old terminal record so a prefix-matching pruner would eat it.
	const backupPath = join(value.stateRoot, "kit-update-job-backup.json");
	const backupBytes = JSON.stringify({ schema_version: 1, run_id: "operator-copy", status: "REFUSED", receiptId: null, activeVersion: null, notification: false, reason: "KIT_TEST_OLD" });
	writeFileSync(backupPath, backupBytes);
	utimesSync(backupPath, old, old);
	const result = await runKitUpdateJob(value, {
		plan: async () => ({ status: "REFUSED", exitCode: 2, reason: "KIT_TEST_REFUSAL", provenance: "UNVERIFIED" } as never),
	});
	expect(result.status).toBe("REFUSED");
	const anchored = /^kit-update-job-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.json$/;
	const records = readdirSync(value.stateRoot).filter(name => anchored.test(name));
	// The bound keeps the newest 30 terminal records plus the single newest PENDING receipt.
	expect(records.length).toBeLessThanOrEqual(31);
	expect(records).toContain(pendingNames[2]);
	expect(records).not.toContain(pendingNames[0]);
	expect(records).not.toContain(pendingNames[1]);
	expect(readFileSync(backupPath, "utf8")).toBe(backupBytes);
}, fixtureDeadlineS() * 1000);

test("poll is inert without OMP_KIT_UPDATE_POLL: the static tuple still flows", async () => {
	await withPollEnv(null, async () => {
		const value = config(); let polled = false;
		value.pollRelease = async () => { polled = true; return { indexPath: join(value.prefix, "i"), archivePath: join(value.prefix, "a"), version: "9.9.9", sourceTag: "v9.9.9" }; };
		const seen = await pollPublishedRelease(value.prefix, value.stateRoot, value.platform, { exec: async () => { throw new Error("network must not be touched"); } });
		expect(seen).toBeNull(); expect(polled).toBe(false);
		const result = await runKitUpdateJob(value, { plan: async input => ({ ...input, status: "CURRENT", exitCode: 0, provenance: "INTEGRITY_ONLY", current: { version: "9.9.9", sha256: "b".repeat(64), target: "t", binary: "b" } } as never) });
		expect(polled).toBe(true); expect(result).toMatchObject({ status: "CURRENT", relink: "NOT_RUN" });
	});
});

test("poll downloads a newer published release into one directory", async () => {
	await withPollEnv("o/r", async () => {
		const value = config(); installSymlink(value.prefix, "1.2.3");
		const calls: string[][] = [];
		const fetched: string[] = [];
		const tuple = await pollPublishedRelease(value.prefix, value.stateRoot, value.platform, { exec: async argv => {
			calls.push([...argv]);
			if (argv[2] === "view") return { exit: 0, stdout: "v1.2.4\n", stderr: "" };
			const dir = argv[argv.indexOf("--dir") + 1]!;
			mkdirSync(dir, { recursive: true });
			writePolledIndex(dir, "archive");
			writeFileSync(join(dir, "omp-kit-v1.2.4-darwin-arm64-none.tar"), "archive");
			return { exit: 0, stdout: "", stderr: "" };
		}, fetchBundle: bundleFetch(fetched, '{"fixture":true}\n') });
		expect(tuple).toMatchObject({ version: "1.2.4", sourceTag: "v1.2.4" });
		expect(tuple!.indexPath).toBe(join(value.stateRoot, "poll-1.2.4", "release-index.json"));
		expect(tuple!.archivePath).toBe(join(value.stateRoot, "poll-1.2.4", "omp-kit-v1.2.4-darwin-arm64-none.tar"));
		expect(readFileSync(`${tuple!.archivePath}.sigstore.json`, "utf8")).toBe('{"fixture":true}\n');
		// The bundle was asked for the published archive's bytes through the installer's anonymous fetch, never through `gh api`.
		expect(fetched).toEqual([sha("archive")]);
		expect(calls.some(argv => argv[1] === "api")).toBe(false);
		expect(calls[0]).toContain("view");
		expect(calls.filter(argv => argv[2] === "download").map(argv => argv[argv.indexOf("--pattern") + 1])).toEqual(["release-index.json", POLLED_ASSET]);
	});
});

const POLLED_ASSET = "omp-kit-v1.2.4-darwin-arm64-none.tar";
/** Writes the published index for `published` archive bytes into `dir`. */
function writePolledIndex(dir: string, published: string, version = "1.2.4"): void {
	writeFileSync(join(dir, "release-index.json"), JSON.stringify({ schema_version: 1, version, source_tag: `v${version}`, assets: {
		"darwin-arm64-none": { os: "darwin", arch: "arm64", libc: "none", filename: `omp-kit-v${version}-darwin-arm64-none.tar`, sha256: sha(published), manifest_sha256: "b".repeat(64) },
	} }));
}
/** The attestation-bundle fetch seam: records the sha256 of the archive bytes it is asked about and answers `bytes` as the bundle. */
function bundleFetch(seen: string[], bytes: string): NonNullable<KitUpdateJobDependencies["fetchBundle"]> {
	return async archivePath => { seen.push(sha(readFileSync(archivePath, "utf8"))); return Buffer.from(bytes); };
}
/** gh as it behaves: `release download` refuses an existing target file unless --clobber, then writes the published bytes. */
function publishedGh(calls: string[][], published: string, version = "1.2.4"): NonNullable<KitUpdateJobDependencies["exec"]> {
	return async argv => {
		calls.push([...argv]);
		if (argv[2] === "view") return { exit: 0, stdout: `v${version}\n`, stderr: "" };
		const dir = argv[argv.indexOf("--dir") + 1]!;
		const asset = `omp-kit-v${version}-darwin-arm64-none.tar`;
		for (const name of ["release-index.json", asset])
			if (existsSync(join(dir, name)) && !argv.includes("--clobber"))
				return { exit: 1, stdout: "", stderr: `${join(dir, name)} already exists (use \`--clobber\` to overwrite file or \`--skip-existing\` to skip file)` };
		writePolledIndex(dir, published, version);
		writeFileSync(join(dir, asset), published);
		return { exit: 0, stdout: "", stderr: "" };
	};
}
/** The poll directory a cycle interrupted mid-poll leaves: the published index, `archive` bytes and a stale bundle. */
function interruptedPoll(stateRoot: string, published: string, archive: string): string {
	const dir = join(stateRoot, "poll-1.2.4");
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	writePolledIndex(dir, published);
	writeFileSync(join(dir, POLLED_ASSET), archive);
	writeFileSync(join(dir, `${POLLED_ASSET}.sigstore.json`), "stale");
	return join(dir, POLLED_ASSET);
}

test("an interrupted poll directory whose index and archive verify is reused: no download, a fresh bundle", async () => {
	await withPollEnv("o/r", async () => {
		const value = config(); installSymlink(value.prefix, "1.2.3");
		const archivePath = interruptedPoll(value.stateRoot, "archive", "archive");
		const calls: string[][] = [];
		const fetched: string[] = [];
		const tuple = await pollPublishedRelease(value.prefix, value.stateRoot, value.platform, { exec: publishedGh(calls, "archive"), fetchBundle: bundleFetch(fetched, '{"fresh":true}\n') });
		expect(tuple).toMatchObject({ version: "1.2.4", sourceTag: "v1.2.4", archivePath });
		expect(calls.some(argv => argv[2] === "download")).toBe(false);
		expect(fetched).toEqual([sha("archive")]);
		expect(readFileSync(`${archivePath}.sigstore.json`, "utf8")).toBe('{"fresh":true}\n');
		expect(readdirSync(dirname(archivePath)).sort()).toEqual([POLLED_ASSET, `${POLLED_ASSET}.sigstore.json`, "release-index.json"].sort());
	});
});

test("planted: a corrupted archive in an interrupted poll directory is re-downloaded with --clobber, never reused", async () => {
	await withPollEnv("o/r", async () => {
		const value = config(); installSymlink(value.prefix, "1.2.3");
		const archivePath = interruptedPoll(value.stateRoot, "archive", "archive cut short by a reboot");
		const calls: string[][] = [];
		const fetched: string[] = [];
		const tuple = await pollPublishedRelease(value.prefix, value.stateRoot, value.platform, { exec: publishedGh(calls, "archive"), fetchBundle: bundleFetch(fetched, '{"fresh":true}\n') });
		const downloads = calls.filter(argv => argv[2] === "download");
		expect(downloads.map(argv => argv[argv.indexOf("--pattern") + 1])).toEqual(["release-index.json", POLLED_ASSET]);
		expect(downloads.every(argv => argv.includes("--clobber"))).toBe(true);
		expect(tuple?.archivePath).toBe(archivePath);
		expect(readFileSync(archivePath, "utf8")).toBe("archive");
		// The bundle is fetched for the published bytes, never for the corrupted ones.
		expect(fetched).toEqual([sha("archive")]);
	});
});

test("published archive without retrievable provenance refuses before planning or activation", async () => {
	await withPollEnv("o/r", async () => {
		const value = config(); installSymlink(value.prefix, "1.2.3");
		await expect(pollPublishedRelease(value.prefix, value.stateRoot, value.platform, {
			exec: async argv => {
				if (argv[2] === "view") return { exit: 0, stdout: "v1.2.4\n", stderr: "" };
				const dir = argv[argv.indexOf("--dir") + 1]!;
				mkdirSync(dir, { recursive: true });
				writePolledIndex(dir, "archive");
				writeFileSync(join(dir, "omp-kit-v1.2.4-darwin-arm64-none.tar"), "archive");
				return { exit: 0, stdout: "", stderr: "" };
			},
			fetchBundle: async () => { throw new Error("KIT_ATTESTATION_BUNDLE_UNAVAILABLE: attestation unavailable"); },
		})).rejects.toThrow("KIT_ATTESTATION_BUNDLE_UNAVAILABLE");
	});
});
test("published poll defers without touching cache while updater lock is held, then proceeds after release", async () => {
	await withPollEnv("o/r", async () => {
		const value = config(); installSymlink(value.prefix, "1.2.3");
		const lock = acquireKitUpdateLock(value.stateRoot); writeFileSync(join(value.stateRoot, ".nfs.2007b1ac.375a"), "");
		const calls: string[][] = [];
		const dependencies = { exec: publishedGh(calls, "archive"), fetchBundle: bundleFetch([], '{"fixture":true}\n') };
		try {
			await expect(pollPublishedRelease(value.prefix, value.stateRoot, value.platform, dependencies))
				.rejects.toThrow("KIT_UPDATE_POLL_DEFERRED");
			value.pollRelease = async () => { throw new Error("contended poll must not fall back to static"); };
			expect(await runKitUpdateJob(value, dependencies)).toMatchObject({
				status: "SKIPPED", reason: "KIT_UPDATE_POLL_DEFERRED", receiptId: null, notification: false,
			});
			expect(updaterStateEntries(value.stateRoot)).toEqual([".kit-update.lock"]);
			expect(calls.some(argv => argv[2] === "download")).toBe(false);
		} finally { lock.release(); }
		const tuple = await pollPublishedRelease(value.prefix, value.stateRoot, value.platform, dependencies);
		expect(tuple?.version).toBe("1.2.4");
		expect(calls.filter(argv => argv[2] === "download").map(argv => argv[argv.indexOf("--pattern") + 1]))
			.toEqual(["release-index.json", POLLED_ASSET]);
		expect(readdirSync(value.stateRoot)).toContain("poll-1.2.4");
	});
});
test("published poll defers: updater state filter ignores only .nfs. silly-rename leftovers", () => {
	const value = config(); mkdirSync(value.stateRoot, { recursive: true, mode: 0o700 }); [".nfs.2007b1ac.375a", ".nfs.deadbeef.1", ".nfs", "stray-entry"].forEach(name => writeFileSync(join(value.stateRoot, name), "")); expect(updaterStateEntries(value.stateRoot).sort()).toEqual([".nfs", "stray-entry"]); });

test("planted: poll returns null when the published release is not newer (no downgrade, no download)", async () => {
	await withPollEnv("o/r", async () => {
		for (const installed of ["1.2.4", "1.2.9"]) {
			const value = config(); installSymlink(value.prefix, installed);
			let downloads = 0;
			const tuple = await pollPublishedRelease(value.prefix, value.stateRoot, value.platform, { exec: async argv => {
				if (argv[2] === "view") return { exit: 0, stdout: "v1.2.4\n", stderr: "" };
				downloads++;
				return { exit: 0, stdout: "", stderr: "" };
			} });
			expect(tuple).toBeNull(); expect(downloads).toBe(0);
		}
	});
});

test("planted: poll refuses a non-semver latest tag instead of installing it", async () => {
	await withPollEnv("o/r", async () => {
		const value = config(); installSymlink(value.prefix, "1.2.3");
		await expect(pollPublishedRelease(value.prefix, value.stateRoot, value.platform,
			{ exec: async () => ({ exit: 0, stdout: "v1.2.4-rehearsal.1.1\n", stderr: "" }) })).rejects.toThrow("KIT_UPDATE_POLL_UNVERIFIED");
	});
});

test("planted: poll refuses a missing repo slug instead of querying blindly", async () => {
	await withPollEnv("not a slug!", async () => {
		const value = config();
		await expect(pollPublishedRelease(value.prefix, value.stateRoot, value.platform,
			{ exec: async () => { throw new Error("network must not be touched"); } })).rejects.toThrow("KIT_UPDATE_POLL_CONFIG");
	});
});

test("planted: poll-only with the published tag equal to installed returns CURRENT with no download", async () => {
	await withPollEnv("o/r", async () => {
		const value = config(); installSymlink(value.prefix, "1.2.4");
		value.pollRelease = async () => null;
		let downloads = 0;
		const result = await runKitUpdateJob(value, {
			exec: async argv => {
				if (argv[2] === "view") return { exit: 0, stdout: "v1.2.4\n", stderr: "" };
				downloads++;
				return { exit: 0, stdout: "", stderr: "" };
			},
			plan: async () => { throw new Error("plan must not run with no source"); },
		});
		expect(downloads).toBe(0);
		expect(result).toMatchObject({ status: "CURRENT", activeVersion: "1.2.4", notification: false, relink: "NOT_RUN", service: "NOT_RUN" });
	});
});

test("poll-only install uses the published tuple when the static fallback is null", async () => {
	await withPollEnv("o/r", async () => {
		const value = config(); installSymlink(value.prefix, "1.2.3");
		value.pollRelease = async () => null;
		const seen: string[] = [];
		const result = await runKitUpdateJob(value, {
			...fixtureActivation,
			exec: async argv => {
				if (argv[2] === "view") return { exit: 0, stdout: "v1.2.4\n", stderr: "" };
				const dir = argv[argv.indexOf("--dir") + 1]!;
				mkdirSync(dir, { recursive: true });
				writePolledIndex(dir, "archive");
				writeFileSync(join(dir, "omp-kit-v1.2.4-darwin-arm64-none.tar"), "archive");
				return { exit: 0, stdout: "", stderr: "" };
			},
			fetchBundle: async () => Buffer.from('{"fixture":true}\n'),
			plan: async input => { seen.push(input.version); return { ...input, status: "UPDATE_AVAILABLE", exitCode: 0, provenance: "INTEGRITY_ONLY" } as never; },
			apply: async () => ({ status: "UPDATED", exitCode: 0, receiptId: "r6", activeVersion: "1.2.4", postcheck: { status: "PASS", matcher: "PASS", live: "PASS" }, provenance: "INTEGRITY_ONLY" }),
			relink: async () => ({ ok: true, detail: "", receiptId: "plugin-r6", undoCommand: "omp-kit undo plugin-r6 --yes" }),
			reconcile: async () => ({ ok: true, detail: "" }),
			notify: () => {},
		});
		expect(seen).toEqual(["1.2.4"]);
		expect(result).toMatchObject({ status: "UPDATED", receiptId: "r6", activeVersion: "1.2.4", relink: "APPLIED", pluginReceiptId: "plugin-r6", pluginUndoCommand: "omp-kit undo plugin-r6 --yes", service: "APPLIED" });
	});
});

/** A standalone omp install the kit matcher can bind: package, matcher source and natives. */
function ompInstall(root: string, version: string): void {
	mkdirSync(root, { recursive: true });
	writeFileSync(join(root, "package.json"), JSON.stringify({ name: "@oh-my-pi/pi-coding-agent", version }));
	for (const relativePath of ["export/ttsr.ts", "capability/rule.ts", "discovery/helpers.ts"]) {
		const sourcePath = join(root, "src", relativePath);
		mkdirSync(dirname(sourcePath), { recursive: true });
		writeFileSync(sourcePath, "export {};\n");
	}
	const nativePackage = join(root, "node_modules", "@oh-my-pi", "pi-natives");
	mkdirSync(nativePackage, { recursive: true });
	writeFileSync(join(nativePackage, "package.json"), JSON.stringify({ name: "@oh-my-pi/pi-natives" }));
}

type SeatOmpProbe = {
	selectUpdateOmp?: (env: Record<string, string | undefined>) => { launcher: string; version: string; resolvedFrom: "tern-bundle" | "path" } | null;
	updatePostcheckEnv?: (env: Record<string, string | undefined>) => Record<string, string | undefined>;
};

test("KITUPDATEOMP1: the update postcheck judges the seat omp, not the stale service PATH", async () => {
	// Intentional module-loading boundary (not a literal-specifier shortcut):
	// the planted negative is that the unchanged code has no seat-aware
	// selection at all, so a static import would fail the whole file there
	// instead of failing just this test.
	const probed = await import("../../src/kit-update.ts") as unknown as SeatOmpProbe;
	expect(typeof probed.selectUpdateOmp).toBe("function");
	expect(typeof probed.updatePostcheckEnv).toBe("function");
	const selectUpdateOmp = probed.selectUpdateOmp!;
	const updatePostcheckEnv = probed.updatePostcheckEnv!;
	const root = realpathSync(ownedTmp("l8-seat-omp", { root: process.env.TMPDIR ?? join(import.meta.dir, "../../var/agent-tmp") }).path); fixture.track(root);
	// The stale service PATH: a first-on-PATH omp no seat runs.
	const staleBin = join(root, "service-bin");
	mkdirSync(staleBin, { recursive: true });
	ompInstall(staleBin, "18.10.3");
	writeFileSync(join(staleBin, "omp"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
	// The seat's Tern bundle: the wrapper seats run plus its versioned binary.
	const home = join(root, "home");
	const ternBin = join(home, "Library", "Application Support", "Tern", "omp", "bin");
	const ternVersions = join(home, "Library", "Application Support", "Tern", "omp", "versions");
	mkdirSync(ternVersions, { recursive: true });
	mkdirSync(ternBin, { recursive: true });
	ompInstall(join(home, "Library", "Application Support", "Tern", "omp"), "18.18.8");
	writeFileSync(join(ternVersions, "18.18.8"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
	symlinkSync(join("..", "versions", "18.18.8"), join(ternBin, "omp"));
	const staleEnv = { PATH: `${staleBin}:/usr/bin:/bin`, HOME: join(root, "no-tern-home") };
	const seatEnv = { PATH: `${staleBin}:/usr/bin:/bin`, HOME: home };
	// Planted negative, still true after the fix: the old PATH-first resolver
	// picks the stale binary the defect judged. The update must not use it.
	expect(resolveOmpLauncher(staleEnv)).toBe(realpathSync(join(staleBin, "omp")));
	expect(resolveOmpLauncher(seatEnv)).toBe(realpathSync(join(staleBin, "omp")));
	const selected = selectUpdateOmp(seatEnv);
	expect(selected).toMatchObject({ version: "18.18.8", resolvedFrom: "tern-bundle" });
	expect(selected!.launcher).toBe(realpathSync(join(ternBin, "omp")));
	// PATH stays the portable default where no Tern bundle is present.
	expect(selectUpdateOmp(staleEnv)).toMatchObject({ launcher: realpathSync(join(staleBin, "omp")), version: "18.10.3", resolvedFrom: "path" });
	// The postcheck child env judges the same launcher the parent selected.
	const childEnv = updatePostcheckEnv(seatEnv);
	expect(childEnv.PATH!.split(":")[0]).toBe(ternBin);
	expect(resolveOmpLauncher(childEnv)).toBe(selected!.launcher);
	expect(seatEnv.PATH).toBe(`${staleBin}:/usr/bin:/bin`);
	// A packaged version the launcher itself disagrees with is unverified, never stamped.
	const otherHome = join(root, "other-home");
	const otherBin = join(otherHome, "Library", "Application Support", "Tern", "omp", "bin");
	const otherVersions = join(otherHome, "Library", "Application Support", "Tern", "omp", "versions");
	mkdirSync(otherVersions, { recursive: true });
	mkdirSync(otherBin, { recursive: true });
	ompInstall(join(otherHome, "Library", "Application Support", "Tern", "omp"), "18.18.8");
	writeFileSync(join(otherVersions, "18.18.8"), "#!/bin/sh\nprintf '18.10.3\\n'\n", { mode: 0o755 });
	symlinkSync(join("..", "versions", "18.18.8"), join(otherBin, "omp"));
	expect(selectUpdateOmp({ PATH: `${staleBin}:/usr/bin:/bin`, HOME: otherHome })).toBeNull();

});

test("KITROLLBACKHOLD1: d20-shaped evidence holds .180 before download and lets .181 supersede the static tuple", async () => {
	const value = config();
	const restored = "0.2.177", rejected = "0.2.180", newer = "0.2.181";
	installSymlink(value.prefix, restored);
	const rejectedBin = join(value.prefix, "releases", rejected, "bin");
	mkdirSync(rejectedBin, { recursive: true });
	writeFileSync(join(rejectedBin, "omp-kit"), "rejected release bytes", { mode: 0o755 });
	const id = activate(value, undefined, "kit", [restored, rejected]);
	undoKitUpdate({ prefix: value.prefix, stateRoot: value.stateRoot, receiptId: id });
	value.pollRelease = async () => ({ indexPath: join(value.prefix, "i"), archivePath: join(value.prefix, "a"), version: rejected, sourceTag: `v${rejected}` });
	const file = join(value.stateRoot, `kit-activation-${id}.json`);
	const aged = new Date(Date.now() - 120 * 86400_000);
	utimesSync(file, aged, aged);
	writeFileSync(join(value.stateRoot, "kit-update-job-11111111-1111-4111-8111-111111111111.json"), JSON.stringify({
		schema_version: 1, run_id: "11111111-1111-4111-8111-111111111111", status: "UNDONE",
		receiptId: id, targetVersion: restored, activeVersion: restored, ompVersion: "19.4.9",
		receipt: "ABORTED_AFTER_COMPENSATION", postcheck: "FAIL", postcheckReason: "KIT_LIVE_TEST_FAILED",
	}));
	const state = readdirSync(value.stateRoot).sort();
	const calls: string[][] = [];
	const seen: string[] = [];
	let plans = 0;
	const deps: KitUpdateJobDependencies = {
		...fixtureActivation, exec: publishedGh(calls, "archive", rejected), fetchBundle: bundleFetch(seen, "{}"),
		plan: async input => { plans++; return { ...input, status: "UPDATE_AVAILABLE", exitCode: 0, provenance: "INTEGRITY_ONLY" } as never; },
		apply: async plan => {
			rmSync(join(value.prefix, "bin", "omp-kit"));
			installSymlink(value.prefix, plan.version);
			return { status: "UPDATED", exitCode: 0, receiptId: "new-version", activeVersion: plan.version, postcheck: { status: "PASS", matcher: "PASS", live: "PASS" }, provenance: "SIGSTORE_VERIFIED" };
		},
		relink: async () => ({ ok: true, detail: "", receiptId: "plugin", undoCommand: "omp-kit undo plugin --yes" }),
		reconcile: async () => ({ ok: true, detail: "" }),
	};
	await withPollEnv("o/r", async () => {
		expect(await runKitUpdateJob(value, deps)).toMatchObject({ status: "SKIPPED", activeVersion: restored, targetVersion: rejected,
			receiptId: id, reason: "KIT_UPDATE_ROLLBACK_HELD", relink: "NOT_RUN", service: "NOT_RUN", notification: false });
	});
	expect(calls.map(argv => argv[2])).toEqual(["view"]);
	expect(seen).toEqual([]);
	expect(plans).toBe(0);
	expect(readdirSync(value.stateRoot).filter(name => name !== ".kit-update.lock").sort()).toEqual(state.filter(name => name !== ".kit-update.lock"));
	expect(readlinkSync(join(value.prefix, "bin", "omp-kit"))).toBe(`../releases/${restored}/bin/omp-kit`);
	await withPollEnv(null, async () => {
		for (const omp of [{ launcher: "/seat/omp", version: "19.4.9", resolvedFrom: "tern-bundle" as const },
			{ launcher: "/seat/omp", version: "19.5.0", resolvedFrom: "tern-bundle" as const }]) {
			expect(await runKitUpdateJob(value, { ...deps, omp: () => omp })).toMatchObject({ status: "SKIPPED", targetVersion: rejected,
				receiptId: id, reason: "KIT_UPDATE_ROLLBACK_HELD" });
		}
	});
	expect(plans).toBe(0);
	await withPollEnv("o/r", async () => {
		expect(await runKitUpdateJob(value, { ...deps, exec: publishedGh(calls, "new archive", newer) })).toMatchObject({
			status: "UPDATED", targetVersion: newer, activeVersion: newer, relink: "APPLIED", service: "APPLIED",
		});
	});
	expect(plans).toBe(1);
	expect(seen).toEqual([sha("new archive")]);
	expect(readlinkSync(join(value.prefix, "bin", "omp-kit"))).toBe(`../releases/${newer}/bin/omp-kit`);
});

test("KITROLLBACKHOLD1: a symlinked install prefix cannot bypass a rollback hold", async () => {
	const value = config();
	const restored = "0.2.177", rejected = "0.2.180";
	installSymlink(value.prefix, restored);
	const rejectedBin = join(value.prefix, "releases", rejected, "bin");
	mkdirSync(rejectedBin, { recursive: true });
	writeFileSync(join(rejectedBin, "omp-kit"), "rejected release bytes", { mode: 0o755 });
	const id = activate(value, undefined, "kit", [restored, rejected]);
	undoKitUpdate({ prefix: value.prefix, stateRoot: value.stateRoot, receiptId: id });
	const link = join(value.home, "prefix-link");
	symlinkSync(value.prefix, link);
	expect(kitUpdateStatus(link, value.stateRoot)).toMatchObject({ status: "HELD", held: [{ version: rejected, receipt_id: id }] });
	value.pollRelease = async () => ({ indexPath: join(value.prefix, "i"), archivePath: join(value.prefix, "a"), version: rejected, sourceTag: `v${rejected}` });
	const calls: string[][] = [];
	await withPollEnv("o/r", async () => {
		await expect(pollPublishedRelease(link, value.stateRoot, value.platform, { exec: publishedGh(calls, "archive", rejected) }))
			.rejects.toThrow("KIT_UPDATE_ROLLBACK_HELD");
	});
	expect(calls.map(argv => argv[2])).toEqual(["view"]);
	let plans = 0;
	let held: KitUpdateJobResult | undefined;
	await withPollEnv(null, async () => {
		held = await runKitUpdateJob({ ...value, prefix: link }, {
			...fixtureActivation,
			plan: async () => { plans++; throw new Error("a symlinked held prefix reached planning"); },
			apply: async () => { throw new Error("a symlinked held prefix reached apply"); },
		});
	});
	expect(held).toMatchObject({ status: "SKIPPED", receiptId: id, activeVersion: restored, targetVersion: rejected,
		reason: "KIT_UPDATE_ROLLBACK_HELD", relink: "NOT_RUN", service: "NOT_RUN", notification: false });
	expect(plans).toBe(0);
});

test("KITROLLBACKHOLD1: degenerate or mixed-prefix RESTORED evidence fails closed even for a newer target", async () => {
	await withPollEnv(null, async () => {
		const value = config();
		installSymlink(value.prefix, "1.2.3");
		preparePluginStores(value);
		const id = activate(value);
		undoKitUpdate({ prefix: value.prefix, stateRoot: value.stateRoot, receiptId: id });
		const path = join(value.stateRoot, `kit-activation-${id}.json`);
		const receipt = JSON.parse(readFileSync(path, "utf8"));
		value.pollRelease = async () => ({ indexPath: join(value.prefix, "i"), archivePath: join(value.prefix, "a"), version: "1.2.5", sourceTag: "v1.2.5" });
		let plans = 0;
		for (const after of [{ ...receipt.after, sha256: receipt.before.sha256 },
			{ ...receipt.before, sha256: receipt.after.sha256 },
			{ ...receipt.after, version: [receipt.after.version] },
			{ ...receipt.after, binary: join(value.prefix, "foreign", "releases", receipt.after.version, "bin", "omp-kit") }]) {
			writeFileSync(path, JSON.stringify({ ...receipt, after }));
			const result = await runKitUpdateJob(value, {
				...fixtureActivation,
				plan: async () => { plans++; throw new Error("invalid activation proof reached planning"); },
			});
			expect(result).toMatchObject({ status: "REFUSED", reason: "KIT_UPDATE_HOLD_INVALID", receiptId: id });
			expect(readlinkSync(join(value.prefix, "bin", "omp-kit"))).toBe("../releases/1.2.3/bin/omp-kit");
			expect(inspectPendingKitUpdate(value.stateRoot)).toBeNull();
		}
		expect(plans).toBe(0);
	});
});

test("KITUPDATEOMP1-once: a second scheduled run after an UNDONE for the same cause skips without unpacking", async () => {
	await withPollEnv(null, async () => {
		const value = config(); installSymlink(value.prefix, "1.2.3");
		mkdirSync(value.stateRoot, { recursive: true, mode: 0o700 });
		writeFileSync(join(value.stateRoot, "kit-update-job-11111111-1111-4111-8111-111111111111.json"), JSON.stringify({
			schema_version: 1, run_id: "11111111-1111-4111-8111-111111111111", status: "UNDONE", receiptId: "r-old", activeVersion: "1.2.3",
			notification: true, receipt: "ABORTED_AFTER_COMPENSATION", postcheck: "FAIL", postcheckReason: "KIT_LIVE_TEST_FAILED",
			targetVersion: "1.2.4", ompResolvedFrom: "path", ompVersion: "18.10.3", ompLauncher: "/service/omp", relink: "NOT_RUN", service: "NOT_RUN",
		}));
		const staleOmp = { launcher: "/service/omp", version: "18.10.3", resolvedFrom: "path" as const };
		const notes: string[] = [];
		let applied = 0;
		const skipped = await runKitUpdateJob(value, {
			...fixtureActivation,
			plan: async input => ({ ...input, status: "UPDATE_AVAILABLE", exitCode: 0, provenance: "INTEGRITY_ONLY" } as never),
			apply: async () => { applied++; throw new Error("a suppressed repeat must not unpack or postcheck"); },
			omp: () => staleOmp,
			notify: message => { notes.push(String(message)); },
		});
		expect(applied).toBe(0);
		expect(notes).toHaveLength(0);
		expect(skipped).toMatchObject({ status: "SKIPPED", targetVersion: "1.2.4", postcheckReason: "KIT_LIVE_TEST_FAILED",
			ompResolvedFrom: "path", ompVersion: "18.10.3", ompLauncher: "/service/omp", notification: false, reason: "KIT_UPDATE_REPEAT_SUPPRESSED" });
		expect(kitUpdateJobOverall(skipped)).toBe("OK");
		// A changed omp version retries the same target instead of skipping.
		const freshOmp = { launcher: "/seat/omp", version: "18.18.8", resolvedFrom: "tern-bundle" as const };
		const retried = await runKitUpdateJob(value, {
			...fixtureActivation,
			plan: async input => ({ ...input, status: "UPDATE_AVAILABLE", exitCode: 0, provenance: "INTEGRITY_ONLY" } as never),
			apply: async () => { applied++; return { status: "UPDATED", exitCode: 0, receiptId: "r-new", activeVersion: "1.2.4", postcheck: { status: "PASS", matcher: "PASS", live: "PASS" }, provenance: "INTEGRITY_ONLY", omp: freshOmp }; },
			relink: async () => ({ ok: true, detail: "", receiptId: "plugin-new", undoCommand: "omp-kit undo plugin-new --yes" }),
			reconcile: async () => ({ ok: true, detail: "" }),
			omp: () => freshOmp,
			notify: message => { notes.push(String(message)); },
		});
		expect(applied).toBe(1);
		expect(retried).toMatchObject({ status: "UPDATED", targetVersion: "1.2.4", ompResolvedFrom: "tern-bundle", ompVersion: "18.18.8" });
		// A changed kit version retries even when the omp is unchanged.
		value.pollRelease = async () => ({ indexPath: join(value.prefix, "i"), archivePath: join(value.prefix, "a"), version: "1.2.5", sourceTag: "v1.2.5" });
		const newer = await runKitUpdateJob(value, {
			...fixtureActivation,
			plan: async input => ({ ...input, status: "UPDATE_AVAILABLE", exitCode: 0, provenance: "INTEGRITY_ONLY" } as never),
			apply: async () => { applied++; return { status: "UPDATED", exitCode: 0, receiptId: "r-newer", activeVersion: "1.2.5", postcheck: { status: "PASS", matcher: "PASS", live: "PASS" }, provenance: "INTEGRITY_ONLY", omp: freshOmp }; },
			relink: async () => ({ ok: true, detail: "", receiptId: "plugin-newer", undoCommand: "omp-kit undo plugin-newer --yes" }),
			reconcile: async () => ({ ok: true, detail: "" }),
			omp: () => freshOmp,
			notify: message => { notes.push(String(message)); },
		});
		expect(applied).toBe(2);
		expect(newer).toMatchObject({ status: "UPDATED", targetVersion: "1.2.5" });
	});
});

function retryClockFixture() {
	const value = config();
	installSymlink(value.prefix, "1.2.3");
	mkdirSync(value.stateRoot, { mode: 0o700 });
	const omp = { launcher: "/seat/omp", version: "19.5.1", resolvedFrom: "tern-bundle" as const };
	const observed = { probes: 0, applied: 0, timedOut: false };
	const deps: KitUpdateJobDependencies = {
		omp: () => omp,
		plan: async input => ({ ...input, status: "UPDATE_AVAILABLE", exitCode: 0, provenance: "INTEGRITY_ONLY" } as never),
		startProbe: async () => {
			observed.probes += 1;
			return { started: true, timedOut: observed.timedOut, exit: observed.timedOut ? null : 1, tail: "" };
		},
		apply: async () => {
			observed.applied += 1;
			return { status: "UPDATED", exitCode: 0, receiptId: "kit-retry", activeVersion: "1.2.4",
				postcheck: { status: "PASS", matcher: "PASS", live: "PASS" }, provenance: "SIGSTORE_VERIFIED", omp };
		},
		relink: async () => ({ ok: true, detail: "", receiptId: "plugin-retry", undoCommand: "omp-kit undo plugin-retry --yes" }),
		reconcile: async () => ({ ok: true, detail: "" }),
	};
	return { value, deps, observed };
}

function writeRetryClockRecord(
	value: KitUpdateJobConfig,
	id: string,
	rec: Pick<KitUpdateJobResult, "status" | "receipt" | "postcheckReason" | "reason">,
	ageMs: number,
) {
	const path = join(value.stateRoot, `kit-update-job-${id}.json`);
	writeFileSync(path, JSON.stringify({ schema_version: 1, run_id: id, targetVersion: "1.2.4", ompVersion: "19.5.1", ...rec }));
	const timestamp = new Date(Date.now() - ageMs);
	utimesSync(path, timestamp, timestamp);
	return path;
}

test("UPDATERRETRYCLOCK1-startup: a no-effect startup hold never suppresses the next healthy exact tick", async () => {
	await withPollEnv(null, async () => {
		const { value, deps, observed } = retryClockFixture();
		observed.timedOut = true;
		const held = await runKitUpdateJob(value, deps);
		expect(held).toMatchObject({ status: "SKIPPED", reason: "UPGRADE_HELD", relink: "NOT_RUN" });
		expect(observed).toMatchObject({ probes: 1, applied: 0 });
		observed.timedOut = false;
		const retried = await runKitUpdateJob(value, deps);
		expect(retried).toMatchObject({ status: "UPDATED", activeVersion: "1.2.4" });
		expect(observed).toMatchObject({ probes: 2, applied: 1 });
	});
});

test("UPDATERRETRYCLOCK1-window: fresh legacy skips cannot renew a real transient failure", async () => {
	await withPollEnv(null, async () => {
		const { value, deps, observed } = retryClockFixture();
		const failed = writeRetryClockRecord(value, "11111111-1111-4111-8111-111111111111",
			{ status: "UNDONE", receipt: "ABORTED_AFTER_COMPENSATION", postcheckReason: "KIT_LIVE_TEST_FAILED" }, 0);
		expect(await runKitUpdateJob(value, deps)).toMatchObject({ status: "SKIPPED", reason: "KIT_UPDATE_REPEAT_SUPPRESSED" });
		expect(observed).toMatchObject({ probes: 0, applied: 0 });
		const old = new Date(Date.now() - KIT_UPDATE_REPEAT_WINDOW_MS - 60_000);
		utimesSync(failed, old, old);
		writeRetryClockRecord(value, "22222222-2222-4222-8222-222222222222",
			{ status: "SKIPPED", reason: "KIT_UPDATE_REPEAT_SUPPRESSED" }, 0);
		writeRetryClockRecord(value, "33333333-3333-4333-8333-333333333333",
			{ status: "UNDONE", postcheckReason: "OMP_VERSION_MISMATCH" }, 0);
		expect(await runKitUpdateJob(value, deps)).toMatchObject({ status: "UPDATED", activeVersion: "1.2.4" });
		expect(observed).toMatchObject({ probes: 1, applied: 1 });
	});
});

test("UPDATERRETRYCLOCK1-deterministic: an old executed OMP mismatch remains held without re-recording it", async () => {
	await withPollEnv(null, async () => {
		const { value, deps, observed } = retryClockFixture();
		const id = "11111111-1111-4111-8111-111111111111";
		const failed = writeRetryClockRecord(value, id,
			{ status: "UNDONE", receipt: "ABORTED_AFTER_COMPENSATION", postcheckReason: "OMP_VERSION_MISMATCH" },
			KIT_UPDATE_REPEAT_WINDOW_MS + 60_000);
		const original = readFileSync(failed);
		for (let i = 0; i < 2; i++) {
			expect(await runKitUpdateJob(value, deps)).toMatchObject({ status: "SKIPPED", reason: "KIT_UPDATE_REPEAT_SUPPRESSED",
				postcheckReason: "OMP_VERSION_MISMATCH" });
		}
		expect(observed).toMatchObject({ probes: 0, applied: 0 });
		expect(readdirSync(value.stateRoot)).toEqual([`kit-update-job-${id}.json`]);
		expect(readFileSync(failed)).toEqual(original);
	});
});

test("UPGRADEHOLD1: an active upgrade hold keeps the installed release (nothing polled, planned or installed, no run record), and the job installs once the hold file is gone", async () => {
	await withPollEnv(null, async () => {
		const value = config(); installSymlink(value.prefix, "1.2.3");
		mkdirSync(value.stateRoot, { recursive: true, mode: 0o700 });
		const holdFile = join(value.stateRoot, "upgrade-hold.json");
		writeFileSync(holdFile, JSON.stringify({ reason: "consent prompt pending", by: "PeachLeopard", until: new Date(Date.now() + 3_600_000).toISOString() }));
		const freshOmp = { launcher: "/seat/omp", version: "18.18.8", resolvedFrom: "tern-bundle" as const };
		let planned = 0;
		let applied = 0;
		const dependencies: KitUpdateJobDependencies = {
			...fixtureActivation,
			plan: async input => { planned++; return { ...input, status: "UPDATE_AVAILABLE", exitCode: 0, provenance: "INTEGRITY_ONLY" } as never; },
			apply: async () => { applied++; return { status: "UPDATED", exitCode: 0, receiptId: "r-held", activeVersion: "1.2.4", postcheck: { status: "PASS", matcher: "PASS", live: "PASS" }, provenance: "INTEGRITY_ONLY", omp: freshOmp }; },
			relink: async () => ({ ok: true, detail: "", receiptId: "plugin-held", undoCommand: "omp-kit undo plugin-held --yes" }),
			reconcile: async () => ({ ok: true, detail: "" }),
			omp: () => freshOmp,
		};
		const held = await runKitUpdateJob(value, dependencies);
		expect(held).toMatchObject({ status: "SKIPPED", reason: "KIT_UPDATE_HELD", notification: false, activeVersion: "1.2.3" });
		expect(kitUpdateJobOverall(held)).toBe("OK");
		expect({ planned, applied }).toEqual({ planned: 0, applied: 0 });
		expect(readdirSync(value.stateRoot).filter(name => name.startsWith("kit-update-job-"))).toEqual([]);
		rmSync(holdFile);
		const released = await runKitUpdateJob(value, dependencies);
		expect(applied).toBe(1);
		expect(released).toMatchObject({ status: "UPDATED", targetVersion: "1.2.4" });
	});
});

test("KITUPDATEOMP1-once: transient causes retry after six hours, deterministic causes never do", async () => {
	await withPollEnv(null, async () => {
		const staleOmp = { launcher: "/service/omp", version: "18.10.3", resolvedFrom: "path" as const };
		const old = new Date(Date.now() - 7 * 3600 * 1000);
		const seedUndone = (value: KitUpdateJobConfig, postcheckReason: string, postcheckDetail?: unknown) => {
			mkdirSync(value.stateRoot, { recursive: true, mode: 0o700 });
			const name = "kit-update-job-22222222-2222-4222-8222-222222222222.json";
			writeFileSync(join(value.stateRoot, name), JSON.stringify({ schema_version: 1, run_id: "22222222-2222-4222-8222-222222222222",
				status: "UNDONE", receiptId: "r-old", activeVersion: "1.2.3", notification: true, receipt: "ABORTED_AFTER_COMPENSATION",
				postcheck: "FAIL", postcheckReason, ...(postcheckDetail === undefined ? {} : { postcheckDetail }),
				targetVersion: "1.2.4", ompResolvedFrom: "path", ompVersion: "18.10.3", ompLauncher: "/service/omp", relink: "NOT_RUN", service: "NOT_RUN" }));
			utimesSync(join(value.stateRoot, name), old, old);
		};
		const skipRun = (value: KitUpdateJobConfig, notes: string[], applied: { count: number }) => runKitUpdateJob(value, {
			...fixtureActivation,
			plan: async input => ({ ...input, status: "UPDATE_AVAILABLE", exitCode: 0, provenance: "INTEGRITY_ONLY" } as never),
			apply: async () => { applied.count++; throw new Error("a suppressed repeat must not unpack or postcheck"); },
			omp: () => staleOmp,
			notify: message => { notes.push(String(message)); },
		});
		// A transient live-test failure older than the window retries.
		const aged = config(); installSymlink(aged.prefix, "1.2.3"); seedUndone(aged, "KIT_LIVE_TEST_FAILED");
		const agedNotes: string[] = []; const agedApplied = { count: 0 };
		const retried = await runKitUpdateJob(aged, {
			...fixtureActivation,
			plan: async input => ({ ...input, status: "UPDATE_AVAILABLE", exitCode: 0, provenance: "INTEGRITY_ONLY" } as never),
			apply: async () => { agedApplied.count++; return { status: "UPDATED", exitCode: 0, receiptId: "r-new", activeVersion: "1.2.4", postcheck: { status: "PASS", matcher: "PASS", live: "PASS" }, provenance: "INTEGRITY_ONLY", omp: staleOmp }; },
			relink: async () => ({ ok: true, detail: "", receiptId: "plugin-new", undoCommand: "omp-kit undo plugin-new --yes" }),
			reconcile: async () => ({ ok: true, detail: "" }),
			omp: () => staleOmp,
			notify: message => { agedNotes.push(String(message)); },
		});
		expect(agedApplied.count).toBe(1);
		expect(retried).toMatchObject({ status: "UPDATED", targetVersion: "1.2.4" });
		// A deterministic omp cause never retries, however old.
		const deterministic = config(); installSymlink(deterministic.prefix, "1.2.3"); seedUndone(deterministic, "OMP_VERSION_MISMATCH");
		const deterministicNotes: string[] = []; const deterministicApplied = { count: 0 };
		const deterministicSkipped = await skipRun(deterministic, deterministicNotes, deterministicApplied);
		expect(deterministicApplied.count).toBe(0);
		expect(deterministicNotes).toHaveLength(0);
		expect(deterministicSkipped).toMatchObject({ status: "SKIPPED", postcheckReason: "OMP_VERSION_MISMATCH" });
		expect(kitUpdateJobOverall(deterministicSkipped)).toBe("OK");
		// A cause that names the judged omp never retries, however old.
		const named = config(); installSymlink(named.prefix, "1.2.3");
		seedUndone(named, "KIT_POSTCHECK_FAILED", { status: "FAIL", omp_version: "18.10.3",
			live: { status: "FAIL", expected_scenarios: 1, observed_scenarios: 0, plant: "NOT_RUN" }, failed_stages: [], deferred_stages: [],
			current_stage: null, cause: { cause_code: "Error", cause_name: "Error", cause_message: "live check against judged omp 18.10.3 failed", cause_stack_head: null },
			changed_operator_paths: [], live_state_paths: [], failures: ["live check against judged omp 18.10.3 failed"] });
		const namedNotes: string[] = []; const namedApplied = { count: 0 };
		const namedSkipped = await skipRun(named, namedNotes, namedApplied);
		expect(namedApplied.count).toBe(0);
		expect(namedSkipped).toMatchObject({ status: "SKIPPED", postcheckReason: "KIT_POSTCHECK_FAILED" });
	});
});

afterAll(() => cleanupAllOwnedTmp());

// PENDINGSTUCK1-probe (ompkit-hhqsz box [b]): the default start-probe deadline grows with load per CPU, and a start that never finishes still holds.
async function probeWithFakeOmp(body: string, options: StartProbeOptions): Promise<StartProbeResult> {
	const dir = realpathSync(ownedTmp("start-probe-fake", { root: process.env.TMPDIR ?? join(import.meta.dir, "../../var/agent-tmp") }).path); fixture.track(dir);
	writeFileSync(join(dir, "omp"), `#!/bin/sh\n${body}\n`, { mode: 0o755 });
	const savedPath = process.env.PATH; const savedDeadline = process.env.OMP_KIT_START_PROBE_DEADLINE_S;
	process.env.PATH = `${dir}:${savedPath ?? ""}`; delete process.env.OMP_KIT_START_PROBE_DEADLINE_S;
	try { return await runStartProbe(options); } finally {
		if (savedPath === undefined) delete process.env.PATH; else process.env.PATH = savedPath;
		if (savedDeadline !== undefined) process.env.OMP_KIT_START_PROBE_DEADLINE_S = savedDeadline;
	}
}

test("PENDINGSTUCK1-probe: the load factor is 1 up to one CPU's worth of load per CPU, grows with it, and stops at the cap", () => {
	expect(startProbeLoadFactor(0, 12)).toBe(1);
	expect(startProbeLoadFactor(12, 12)).toBe(1);
	expect(startProbeLoadFactor(24, 12)).toBe(2);
	expect(startProbeLoadFactor(400, 12)).toBe(START_PROBE_MAX_LOAD_FACTOR);
	expect(startProbeLoadFactor(Number.NaN, 12)).toBe(1);
	expect(startProbeLoadFactor(30, 0)).toBe(1);
});

test("PENDINGSTUCK1-probe: a slow start on a loaded host finishes inside the scaled deadline, while the same start on an idle host holds", async () => {
	const slowStart = "sleep 2\nexit 1";
	const loaded = await probeWithFakeOmp(slowStart, { load1: 48, cpus: 12, baseDeadlineS: 1 });
	expect(loaded).toMatchObject({ started: true, timedOut: false, exit: 1 });
	const idle = await probeWithFakeOmp(slowStart, { load1: 0, cpus: 12, baseDeadlineS: 1 });
	expect(idle.timedOut).toBe(true);
}, fixtureDeadlineS() * 1000);

test("PENDINGSTUCK1-probe planted: a probe that never finishes still holds, however loaded the host", async () => {
	const hung = await probeWithFakeOmp("sleep 30", { load1: 48, cpus: 12, baseDeadlineS: 1 });
	expect(hung).toMatchObject({ started: true, timedOut: true });
}, fixtureDeadlineS() * 1000);

// CANARYPASS1 (ompkit-v66l.22.4): the upgrade notice asks a seat on its own host to restart, so the pass that matters is
// this host's observation of the release it just activated. These pin the three outcomes apart: measured and written,
// measured and failed, and never measured at all.

const canaryObservation = (version: string) => ({ pid: 4242, processStart: "start", activationId: "canary-act",
	activatedAtMs: 1_000, version, manifestSha256: "a".repeat(64), bundleSha256: "b".repeat(64), journalSha256: "c".repeat(64) });

const activatedValue = (value: KitUpdateJobConfig) => ({
	plan: async () => ({ ...value, status: "UPDATE_AVAILABLE", exitCode: 0, provenance: "INTEGRITY_ONLY",
		current: { version: "1.2.3", sha256: "a".repeat(64), target: "../releases/1.2.3/bin/omp-kit", binary: "/x" }, release: {} } as never),
	apply: async () => ({ status: "UPDATED", exitCode: 0, receiptId: "r1", activeVersion: "1.2.4",
		postcheck: { status: "PASS", matcher: "PASS", live: "PASS" }, provenance: "INTEGRITY_ONLY" }),
	relink: async () => ({ ok: true, detail: "linked", receiptId: "plugin-r1", undoCommand: "omp-kit undo plugin-r1 --yes" }),
	reconcile: async () => ({ ok: true, detail: "reconciled" }),
});

test("CANARYPASS1 control: an activated release leaves a readable byte-bound canary pass for this host and says so in the receipt", () => withPollEnv(null, async () => {
	const value = config();
	let asked: unknown = null;
	const result = await runKitUpdateJob(value, {
		...fixtureActivation, ...activatedValue(value),
		omp: () => ({ launcher: "/fake/omp", version: "19.5.1", resolvedFrom: "path" }),
		observeCanary: async input => { asked = input; return canaryObservation("1.2.4"); },
	});
	expect(asked).toMatchObject({ prefix: value.prefix, stateRoot: value.stateRoot, version: "1.2.4", launcher: "/fake/omp" });
	expect(result).toMatchObject({ status: "UPDATED", canary: { status: "PASS" } });
	expect(readCanaryPass(value.stateRoot, "1.2.4", "a".repeat(64), "b".repeat(64))).toMatchObject({ verdict: "pass", version: "1.2.4" });
}));

test("CANARYPASS1 planted: a canary that fails is recorded as FAILED with its reason and never relabels the update", () => withPollEnv(null, async () => {
	const value = config();
	const result = await runKitUpdateJob(value, {
		...fixtureActivation, ...activatedValue(value),
		omp: () => ({ launcher: "/fake/omp", version: "19.5.1", resolvedFrom: "path" }),
		observeCanary: async () => { throw new Error("KIT_CANARY_TIMEOUT"); },
	});
	expect(result).toMatchObject({ status: "UPDATED", canary: { status: "FAILED", reason: "KIT_CANARY_TIMEOUT" } });
	expect(readCanaryPass(value.stateRoot, "1.2.4", "a".repeat(64), "b".repeat(64))).toBeNull();
}));

test("CANARYPASS1 planted: with no omp launcher nothing is measured, so the receipt omits the canary rather than calling it failed", () => withPollEnv(null, async () => {
	const value = config();
	let called = false;
	const result = await runKitUpdateJob(value, {
		...fixtureActivation, ...activatedValue(value),
		observeCanary: async () => { called = true; return canaryObservation("1.2.4"); },
	});
	expect(called).toBe(false);
	expect(result.canary).toBeUndefined();
	expect(result).toMatchObject({ status: "UPDATED" });
}));
