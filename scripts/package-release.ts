#!/usr/bin/env bun
import { createHash, createPrivateKey, sign } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { closeSync, constants, existsSync, fsyncSync, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync, readFileSync, readdirSync, realpathSync, rmSync, unlinkSync, writeSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { run as runBounded } from "../src/kitlib/run.ts";
import { RELEASE_BINARY_NAME, RELEASE_MANIFEST_NAME, validateReleaseManifest } from "../src/kit-release.ts";
import type { ReleaseAsset } from "../src/kit-release.ts";
import { RELEASE_DATA_FILES, RELEASE_SERVICE_ASSETS } from "../src/release-assets.ts";
import { authorizeSourceAct } from "../src/source-authority.ts";
import { record } from "../src/tern/model.ts";
import { parseMap, SHIPPED_ROOTS } from "./check-flywheel-invariants.ts";
import { PACKAGED_RUNTIME_SOURCES, checkPackagedScriptModuleImports } from "./package-script-imports.ts";
export { PACKAGED_RUNTIME_SOURCES, checkPackagedScriptModuleImports } from "./package-script-imports.ts";
import { BUN_LIBRARIES, bunComponentVersion, gzipRelease } from "./bun-components.ts";
const root = resolve(import.meta.dir, "..");
const platformTargets: Record<string, string> = {
	"darwin-arm64-none": "bun-darwin-arm64",
	"darwin-x64-none": "bun-darwin-x64",
	"linux-arm64-gnu": "bun-linux-arm64",
	"linux-x64-gnu": "bun-linux-x64",
	// dsr resolves platform targets to Rust triples; accept those spellings too.
	"aarch64-apple-darwin": "bun-darwin-arm64",
	"x86_64-apple-darwin": "bun-darwin-x64",
	"aarch64-unknown-linux-gnu": "bun-linux-arm64",
	"x86_64-unknown-linux-gnu": "bun-linux-x64",
};
const roots = new Set(["rules", "rules-fleet", "retired", "cases", "policy", "extensions", "examples", "checkers", "config", "scripts/chief", "skills", "plugins/omp-kit-tern"]);
for (const file of RELEASE_DATA_FILES) {
	const directory = dirname(file);
	if (directory !== ".") roots.add(directory);
}
const files = ["CHANGELOG.md", "LICENSE", "package.json", "MANIFEST.fleet.tsv", 	"scripts/kitlib-tools.tsv", "scripts/kitlib_tools.py", "scripts/core-tools.json", "scripts/core_tools_installer.py", "scripts/apply-policy.sh", "scripts/build-manifest.sh",
	"scripts/package-release.sh", "scripts/receipt.py", "scripts/pysafe.py", "scripts/kitlib_run.py", "scripts/pysafe_check.py", "scripts/pysafe_inline.py", "scripts/pysafe_inline_literals.py", "scripts/check-staged-pysafe.sh",
	"scripts/br-shim.sh", "scripts/claim_verdict.py", "scripts/writewatch.py", "scripts/writewatch-producers.json",
	"scripts/br-fixture-scope.py", "scripts/model-mutation.py",
	"scripts/br-create-guard.py", "scripts/seat-channel-send.ts",
	"scripts/full-suite-verdict.sh", "scripts/full-suite-verdict-store.py", "scripts/land-main-verdict.py", "scripts/fresh-gate.sh",
	"scripts/release-preflight.sh", "scripts/fixed-env.sh",
	"scripts/suite-metrics.py", "scripts/suite-hermetic-env.sh", "scripts/suite-lease.sh",
	"scripts/kitlib-findings.sh", "scripts/check-gap-mention.sh",
	"scripts/kitlib_tmp.py", "scripts/kitlib-tmp.sh", "scripts/kitlib-proc.sh", "scripts/kitlib-shimpath.sh", "scripts/kitlib_lock.py", "scripts/kitlib_io.py", "scripts/kitlib_proc.py", "scripts/kitlib_jsonl.py", "scripts/kitlib_poll.py", "scripts/kitlib_artifact.py", "scripts/tempsafe_check.py", "scripts/check-staged-tempsafe.sh", "scripts/plant-parent.sh", "scripts/install-plant-parent.sh",
	"scripts/gate_event_replay.py", "scripts/gate_registry.py", "scripts/cc-credential-shapes.v1.json", "scripts/secret-output-policy.v1.json",
	"scripts/test-budget.ts", "scripts/gate-ci-only.tsv", ".github/test-budget.json",
	"scripts/kitlib_ratchet_core.py", "scripts/kitlib_ratchet.py", "scripts/check-staged-kitlib.sh",
	"scripts/kitlib-ratchet-signal-baseline.json",
	"scripts/check-commit-kitlib-reversal.sh", "scripts/native-br-preserve.py",
	"scripts/br_init_check.py", "scripts/check-staged-br-init.sh",
	"scripts/sources.py", "docs/sources.md",
	"scripts/bead_lint.py", "scripts/bead_shell_syntax.py", "scripts/ac_phase.py", "scripts/acceptance_shape.py", "scripts/check-bead-replayable.py", "scripts/br_create_guard_core.py", "scripts/br-create-lint.py", "scripts/br-update-lint.py", "scripts/box-lint.ts", "scripts/inreview-file-check.py",
	"scripts/tern-docs-census.py", "scripts/tern-script-routes.json",
	"docs/tern-integration.md", "docs/tern-verb-map.md", "docs/tern-coverage.tsv",
	"scripts/context-inventory.ts", "scripts/doctor.sh", "scripts/regex-budget.ts", ...PACKAGED_RUNTIME_SOURCES, "scripts/regex-budget-ladder.ts", "scripts/e2e-live.sh", "scripts/install-extensions.sh", "scripts/install.sh",
	"scripts/install-commit-msg-bead.sh", "scripts/install-pre-push-gate.sh", "scripts/install-pre-commit-storage-root-gate.sh", ...RELEASE_SERVICE_ASSETS, "scripts/pre-push-gate.sh", "scripts/regexploit-gate.py", "scripts/release-verdict-start.py", "scripts/kit-commit.sh", "scripts/kit-commit.py",
	"scripts/release-verdict.sh",
	"scripts/check-portable-paths.sh", "scripts/portable_paths_check.py", "scripts/portable-paths-baseline.json",
	"scripts/check-staged-wallclock.sh", "scripts/wallclock_check.py", "scripts/check-staged-embed.sh", "scripts/check-staged-module-size.sh", "scripts/module-size-check.ts",
	"scripts/commit-msg-bead.sh", "scripts/check-pushed-on-main.sh", "scripts/commit-msg-verification-level.sh", "scripts/pre-push-verification-level.sh", "scripts/check-pushed-beads.sh", "scripts/ref-txn-bead.sh",
	"scripts/ref-txn-witness.py",
	"scripts/check-staged-imports.sh", "scripts/check-commit-imports.sh", "scripts/check-commit-notes.sh", "scripts/release-notes.sh", "scripts/release-notes.ts", "scripts/emit-merge-history.py", "scripts/check-staged-fragments.sh",
	"scripts/check-commit-gate.sh",
	"scripts/check-stale-worktree.sh", "scripts/stale_worktree_hunks.py",
	"scripts/check-staged-regexploit.sh", "scripts/gate-event.sh", "scripts/check-staged-readme.sh", "scripts/readme-check.ts",
	"scripts/ladder.sh", "scripts/test-case-report.sh", "scripts/limit-process-tree.sh", "scripts/rule_pipeline.py", "scripts/rule-class.ts", "scripts/runtime-adapter.sh",
	"scripts/kitlib-manifest-pack.txt",
	"scripts/foundations-runtime.mjs",
	"scripts/check-flywheel-invariants.ts", "scripts/ttsr-harness.ts", "scripts/external-live.mjs", "docs/flywheel-invariants.tsv","scripts/skillpick/common.py","scripts/skillpick/corpus.py","scripts/skillpick/build_index.py","scripts/skillpick/sections.py","scripts/skillpick/query.py","scripts/skillpick/drift.py","scripts/skillpick/frontmatter.py","scripts/skillpick/check_offsets.py", "scripts/autocut-entry.sh", "scripts/autocut.sh", "scripts/release-local.sh", "scripts/release-train.sh", "scripts/release-public-verify.py", "scripts/commit-preflight.sh", "scripts/release_reuse.py", "scripts/devid_release.py", "scripts/next-version-advance.sh", "scripts/stamp-release-line.sh", "scripts/release-load-wait.sh", "scripts/release-local-process.sh", "scripts/release-signing.json", "scripts/release_signing_policy.py", "scripts/autocut-verdict-prefilter.py", "scripts/autocut-qualification-lookup.py", "scripts/qualification-intent.py",
	"scripts/site/render.mjs", "scripts/site/check.mjs", "scripts/site/tierb.mjs", "scripts/site/metrics.mjs",
	"scripts/site/coldstart.mjs", "scripts/site/extract.mjs", "scripts/site/extract.run.mjs",
	"scripts/site/check-negatives.mjs", "scripts/site/render-negatives.mjs", "scripts/site/tierb-negatives.mjs",
	// The spec-v2 verbs (catalog/new/score/visual/review) shell out to these: render.mjs imports visuals.mjs, and
	// new/review/score are invoked directly by src/site.ts. Without them the installed binary reported
	// "Cannot find module .../scripts/site/visuals.mjs" and every site verb but catalog failed.
	"scripts/site/new.mjs", "scripts/site/visuals.mjs", "scripts/site/review.mjs", "scripts/site/score.mjs",
	// visuals.mjs renders the canvas_scene items through ./scenes/render.mjs, which imports the five scene modules
	// and reads client.iife.js at render time. 0.2.218 shipped visuals.mjs without the scenes directory, so
	// `site visual render scene_*` and `site selftest` failed from the installed binary with
	// "Cannot find module './scenes/render.mjs'".
	"scripts/site/scenes/render.mjs", "scripts/site/scenes/colors.mjs", "scripts/site/scenes/field.mjs",
	"scripts/site/scenes/wheel.mjs", "scripts/site/scenes/hex.mjs", "scripts/site/scenes/cells.mjs",
	"scripts/site/scenes/orbit.mjs", "scripts/site/scenes/client.iife.js", "scripts/site/scenes/client.js", "scripts/site/scenes/LICENSE",
	"scripts/site/fixtures/content.btp.json",
];
export const RELEASE_DIRECTORIES = [...roots].sort(), PACKAGE_FILES = files;
export const BUNDLE_ERRORS: Record<string, string | undefined> = {
	"extensions/fleet-guard.ts": "FLEET_GUARD_BUNDLE_FAILED", "extensions/ee-ambient-session-start.ts": "EE_AMBIENT_BUNDLE_FAILED",
	"extensions/dcg-tool-bridge.ts": "DCG_TOOL_BRIDGE_BUNDLE_FAILED",
	"extensions/install-ancestor-prefix.ts": "INSTALL_ANCESTOR_PREFIX_BUNDLE_FAILED",
	// GATEEVENTS1: the ledger library imports src/kitlib; shipped raw it would resolve outside the package.
	"extensions/gate-events.ts": "GATE_EVENTS_BUNDLE_FAILED",
	"extensions/commit-autocomplete.ts": "COMMIT_AUTOCOMPLETE_BUNDLE_FAILED",
	"extensions/kit-flywheel-guard.ts": "FLYWHEEL_GUARD_BUNDLE_FAILED",
	"extensions/kit-goal-keepalive.ts": "GOAL_KEEPALIVE_BUNDLE_FAILED",
	"extensions/kit-inbox-wake.ts": "INBOX_WAKE_BUNDLE_FAILED",
	"extensions/kit-composer-state.ts": "COMPOSER_STATE_BUNDLE_FAILED",
	"extensions/kit-model-activity.ts": "MODEL_ACTIVITY_BUNDLE_FAILED",
	// MAILGUARDSLIM1: the guard reuses src/fleet-guard's shell tokenizer and seat identity; CALLBACKNATIVE1b mail wake reads src/seat-channel.ts and src/fleet-liveset.ts.
	"extensions/kit-agent-mail-guard.ts": "AGENT_MAIL_GUARD_BUNDLE_FAILED", "extensions/kit-mail-wake.ts": "MAIL_WAKE_BUNDLE_FAILED",
	// UNSAVEDAGE1: the turn-end checkpoint imports src/kitlib/tmp.ts; shipped raw it would resolve outside the package.
	"extensions/kit-save-guard.ts": "SAVE_GUARD_BUNDLE_FAILED",
	"extensions/kit-seat.ts": "KIT_SEAT_BUNDLE_FAILED", "extensions/kit-callback.ts": "KIT_CALLBACK_BUNDLE_FAILED",
	"extensions/slb-guard-fail-closed.ts": "SLB_GUARD_BUNDLE_FAILED",
	"extensions/skill-search.ts": "SKILL_SEARCH_BUNDLE_FAILED",
	// UPGRADEHOLD1: the notice reads the fleet upgrade hold through src/upgrade-hold.ts, which the kit-update job shares; shipped raw it would resolve outside the package.
	"extensions/kit-upgrade-notice.ts": "UPGRADE_NOTICE_BUNDLE_FAILED",
"skills/fleet-round/scripts/fleet-round.ts": "FLEET_ROUND_BUNDLE_FAILED",
	"scripts/ttsr-harness.ts": "HARNESS_BUNDLE_FAILED",
	"scripts/external-live.mjs": "EXTERNAL_LIVE_BUNDLE_FAILED",
	"scripts/foundations-runtime.mjs": "FOUNDATIONS_RUNTIME_BUNDLE_FAILED",
	"scripts/box-lint.ts": "BOX_LINT_BUNDLE_FAILED",
	"scripts/seat-channel-send.ts": "SEAT_CHANNEL_SEND_BUNDLE_FAILED",
	"tests/live/admission-extension.mjs": "ADMISSION_FIXTURE_BUNDLE_FAILED",
};
const sha = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
function fail(reason: string): never { throw new Error(reason); }
const octal = (header: Buffer, offset: number, width: number, value: number) => {
	const digits = value.toString(8);
	if (digits.length >= width) fail("USTAR_SIZE_UNSUPPORTED");
	header.write(`${digits.padStart(width - 1, "0")}\0`, offset, width, "ascii");
};
function header(path: string, size: number, directory: boolean): Buffer {
	const entry = directory ? `${path}/` : path;
	if (Buffer.byteLength(entry) > 100 || entry.startsWith("/") || entry.split("/").some(part => part === ".." || part === ".")) fail("USTAR_PATH_UNSUPPORTED");
	const block = Buffer.alloc(512);
	block.write(entry, 0, 100, "utf8");
	octal(block, 100, 8, directory ? 0o755 : path === RELEASE_BINARY_NAME || path === "scripts/receipt.py" || path.endsWith(".sh") ? 0o755 : 0o644);
	octal(block, 108, 8, 0);
	octal(block, 116, 8, 0);
	octal(block, 124, 12, size);
	octal(block, 136, 12, 0);
	block.fill(32, 148, 156);
	block[156] = directory ? 53 : 48;
	block.write("ustar\0", 257, 6, "ascii");
	block.write("00", 263, 2, "ascii");
	octal(block, 148, 8, block.reduce((sum, byte) => sum + byte, 0));
	return block;
}
function writeAll(fd: number, bytes: Uint8Array): void {
	for (let offset = 0; offset < bytes.length;) {
		const count = writeSync(fd, bytes, offset, bytes.length - offset);
		if (count <= 0) fail("ARCHIVE_WRITE_FAILED");
		offset += count;
	}
}
/**
 * STAMP1 (ompkit-fp72.3): stamp the release version into the archived
 * package.json (.version and, when present, .omp.version) so the archive
 * carries the version it was built for, independent of the source tree's
 * working version. Preserve other metadata and bind source_revision to the
 * selected build source. Refuses unparseable package.json fail-closed.
 */
function stampPackageVersion(source: Buffer, version: string, sourceRevision: string): Buffer {
	let parsed: unknown;
	try {
		parsed = JSON.parse(source.toString("utf8"));
	} catch {
		fail("PACKAGE_VERSION_UNSTAMPABLE");
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return fail("PACKAGE_VERSION_UNSTAMPABLE");
	const stamped: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(parsed)) stamped[key] = value;
	stamped.version = version;
	stamped.source_revision = sourceRevision;
	const omp = stamped.omp;
	if (omp && typeof omp === "object" && !Array.isArray(omp)) {
		const ompOut: Record<string, unknown> = {};
		for (const [key, value] of Object.entries(omp)) ompOut[key] = value;
		ompOut.version = version;
		stamped.omp = ompOut;
	}
	return Buffer.from(JSON.stringify(stamped, null, 2) + "\n");
}

/** Bind only the generated pack column to the same final identity as package.json. */
function stampRuleManifest(manifest: Buffer, revision: string): Buffer {
	const rows = manifest.toString("utf8").split("\n");
	for (let i = 1; i < rows.length - 1; i++) {
		const row = rows[i]!;
		const packStart = row.lastIndexOf("\t") + 1;
		if (packStart === 0 || packStart === row.length) fail("MANIFEST_PACK_UNSTAMPABLE");
		rows[i] = row.slice(0, packStart) + revision;
	}
	return Buffer.from(rows.join("\n"));
}

/**
 * Build-source metadata only, not authenticated provenance. An archive's expanded
 * export-subst stamp survives without Git or with a history-free git init;
 * a checkout with a HEAD must still be clean.
 * Never discover an ancestor repository or let inherited GIT_* select another tree.
 * A final observation may only retain the initially observed revision, never upgrade it.
 */
export async function packageSourceRevision(sourceRoot: string, sourcePackage: Uint8Array, initialRevision?: string | null): Promise<string | null> {
	if (initialRevision === null) return null;
	try {
		const physicalRoot = realpathSync(sourceRoot);
		const decode = new TextDecoder();
		let revision: unknown;
		if (lstatSync(join(physicalRoot, ".git"), { throwIfNoEntry: false })) {
			const env: Record<string, string> = {};
			for (const [key, value] of Object.entries(process.env)) {
				if (value !== undefined && !key.startsWith("GIT_")) env[key] = value;
			}
			const git = async (args: string[]) => {
				const result = await runBounded(["git", "--no-optional-locks", "-c", "core.fsmonitor=false", ...args],
					{ cwd: physicalRoot, env, deadline_s: 10, max_output_bytes: 64 * 1024 });
				if (result.timed_out || result.killed || result.truncated) throw new Error("incomplete Git result");
				return result;
			};
			const top = await git(["rev-parse", "--show-toplevel"]);
			if (top.rc !== 0 || realpathSync(decode.decode(top.stdout).trimEnd()) !== physicalRoot) return null;
			const head = await git(["rev-parse", "--verify", "--quiet", "HEAD"]);
			if (head.rc === 0) {
				const status = await git(["status", "--porcelain=v1", "--untracked-files=all"]);
				if (status.rc !== 0 || status.stdout.length !== 0) return null;
				revision = decode.decode(head.stdout).trimEnd();
			} else {
				if (head.rc !== 1 || head.stderr.length !== 0) return null;
				// Only a Git-confirmed unborn repository permits stamp fallback.
				const status = await git(["status", "--porcelain=v2", "--branch", "--untracked-files=no"]);
				if (status.rc !== 0 || status.stderr.length !== 0
					|| !decode.decode(status.stdout).startsWith("# branch.oid (initial)\n")) return null;
			}
		}
		if (revision === undefined) {
			const parsed: unknown = JSON.parse(decode.decode(sourcePackage));
			if (!record(parsed)) return null;
			revision = parsed.source_revision;
		}
		return typeof revision === "string" && (revision.length === 40 || revision.length === 64)
			&& /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(revision)
			&& (initialRevision === undefined || initialRevision === revision) ? revision : null;
	} catch {
		return null;
	}
}
export function packageSecretOutputGuard(source: Buffer): Buffer {
	const file = "extensions/secret-output-guard.ts";
	const from = '"../src/secret-output-policy.v1.json"';
	const text = source.toString("utf8");
	if (text.split(from).length !== 2) fail(`PACKAGE_IMPORT_MISMATCH: ${file}: expected exactly one ${from}`);
	return Buffer.from(text.replace(from, '"../scripts/secret-output-policy.v1.json"'));
}
/**
 * Packaged sources that live beside their consumer under a different path than in
 * the checkout: runtime replay data ships under scripts/, independently of SDK judging sources.
 */
export const RELOCATED_SOURCES: Readonly<Record<string, string>> = {
	"src/cc-credential-shapes.v1.json": "scripts/cc-credential-shapes.v1.json",
	"src/secret-output-policy.v1.json": "scripts/secret-output-policy.v1.json",
};
/** A shipped installer is any packaged scripts/install*.sh. */
export const isShippedInstaller = (name: string): boolean => /^scripts\/install[A-Za-z0-9_.-]*\.sh$/.test(name);
/**
 * Every kit file an installer copies or runs: each INSTALLATION_MANIFEST row's
 * source column, plus each non-comment literal "$KITROOT/x" or "$ROOT/x" path.
 * The package is derived from these (closeOverInstallerReferences) and checked
 * against them (checkShippedInstallerReferences), so no hand list can miss one.
 */
export function installerReferences(text: string): string[] {
	const references = new Set<string>();
	let inManifest = false;
	for (const line of text.split("\n")) {
		if (/<<\s*'INSTALLATION_MANIFEST'\s*$/.test(line)) { inManifest = true; continue; }
		if (inManifest) {
			if (line === "INSTALLATION_MANIFEST") { inManifest = false; continue; }
			const fields = line.trim().split(/\s+/);
			if (fields.length !== 5) fail(`INSTALLER_MANIFEST_ROW_MALFORMED: ${line}`);
			references.add(fields[3]!);
			continue;
		}
		if (/^\s*#/.test(line)) continue;
		for (const match of line.matchAll(/\$\{?(?:KITROOT|ROOT)\}?\/([A-Za-z0-9_][A-Za-z0-9_./-]*)/g)) references.add(match[1]!.replace(/\/+$/, ""));
	}
	if (inManifest) fail("INSTALLER_MANIFEST_UNTERMINATED");
	return [...references].sort();
}
/** Rewrite relocated manifest sources to their packaged path; refuses any remaining src/ reference. */
export function packageInstaller(name: string, source: Buffer): Buffer {
	let inManifest = false;
	const lines = source.toString("utf8").split("\n").map(line => {
		if (/<<\s*'INSTALLATION_MANIFEST'\s*$/.test(line)) { inManifest = true; return line; }
		if (!inManifest) return line;
		if (line === "INSTALLATION_MANIFEST") { inManifest = false; return line; }
		const fields = line.split(" ");
		const relocated = RELOCATED_SOURCES[fields[3] ?? ""];
		if (relocated) fields[3] = relocated;
		return fields.join(" ");
	});
	const packaged = Buffer.from(lines.join("\n"));
	for (const reference of installerReferences(packaged.toString("utf8")))
		if (reference.startsWith("src/")) fail(`INSTALLER_REFERENCE_UNSHIPPED: ${name} -> ${reference}`);
	return packaged;
}
/** Pack-time check: every shipped installer's reference is a packaged regular file or packaged directory. */
export function checkShippedInstallerReferences(stagedRoot: string, names: Iterable<string>): { file: string; error: string }[] {
	const failures: { file: string; error: string }[] = [];
	for (const name of [...names].filter(isShippedInstaller).sort()) {
		for (const reference of installerReferences(readFileSync(join(stagedRoot, name), "utf8"))) {
			const path = join(stagedRoot, reference);
			const stat = existsSync(path) ? lstatSync(path) : undefined;
			if (reference.split("/").includes("..") || !stat || stat.isSymbolicLink() || !(stat.isFile() || stat.isDirectory()))
				failures.push({ file: name, error: `INSTALLER_REFERENCE_UNSHIPPED ${reference}` });
		}
	}
	return failures;
}
/** Close the package list over installer references, following referenced installers. */
export function closeOverInstallerReferences(names: string[], readSource: (name: string) => string): void {
	const queue = names.filter(isShippedInstaller);
	while (queue.length > 0) {
		for (const reference of installerReferences(readSource(queue.shift()!))) {
			const packaged = RELOCATED_SOURCES[reference] ?? reference;
			if (names.includes(packaged) || names.some(name => name.startsWith(`${packaged}/`))) continue;
			names.push(packaged);
			if (isShippedInstaller(packaged)) queue.push(packaged);
		}
	}
}
function safeSource(name: string): Buffer {
	const source = join(root, name);
	const stat = lstatSync(source);
	if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) fail(`UNSAFE_RELEASE_SOURCE: ${name}`);
	return readFileSync(source);
}
// PRIVATELEAK1 (ompkit-jlw58): tests are development files; the installed release is what a stranger runs, so none ships,
// except the proofs the shipped docs/flywheel-invariants.tsv names under a shipped root: `omp-kit test --full` verifies
// those in the installed tree (check-flywheel-invariants.ts, packaged mode), so excluding them would fail that stage.
const TEST_FILE_SUFFIXES = [".test.ts", ".test.tsx", ".test.js", ".test.mjs", ".test.sh", ".test.py"];
export function flywheelProofFiles(sourceRoot: string): Set<string> {
	const proofs = new Set<string>();
	for (const row of parseMap(readFileSync(join(sourceRoot, "docs/flywheel-invariants.tsv"), "utf8")))
		for (const cell of [row.fire, row.quiet]) {
			const file = cell.split("::")[0]!;
			if (SHIPPED_ROOTS.some(prefix => file.startsWith(prefix))) proofs.add(file);
		}
	return proofs;
}
export function releaseExcluded(path: string, requiredProofs: ReadonlySet<string> = new Set()): boolean {
	return ["extensions/zestgraph-danger-gate.ts", "extensions/zeststream-cast-spawn-cap.ts", "skills/frontend-foundations/overlays/zeststream.json"].includes(path) || (TEST_FILE_SUFFIXES.some(suffix => path.endsWith(suffix)) && !requiredProofs.has(path));
}
/** The package members the exclusion rule forbids (a root walk, a judging file or an installer reference may each have added one). */
export function checkPackagedPrivatePaths(names: Iterable<string>, requiredProofs: ReadonlySet<string>): string[] {
	return [...names].filter(name => releaseExcluded(name, requiredProofs)).sort();
}
function expand(directory: string, result: string[], requiredProofs: ReadonlySet<string>): void {
	const absolute = join(root, directory);
	if (!lstatSync(absolute).isDirectory()) fail(`UNSAFE_RELEASE_DIRECTORY: ${directory}`);
	for (const name of readdirSync(absolute).sort()) {
		const child = `${directory}/${name}`;
		const stat = lstatSync(join(root, child));
		if (stat.isDirectory()) expand(child, result, requiredProofs);
		else if (stat.isFile() && !stat.isSymbolicLink() && stat.nlink === 1) { if (!releaseExcluded(child, requiredProofs)) result.push(child); }
		else fail(`UNSAFE_RELEASE_SOURCE: ${child}`);
	}
}
/** Release signing keys: Ed25519 or ML-DSA-65 (FIPS 204). verify-release.ts picks the scheme from the public key. */
export function releaseSigningKey(pem: string): KeyObject {
	let privateKey: KeyObject;
	try {
		privateKey = createPrivateKey(pem);
	} catch { return fail("INVALID_SIGNING_KEY"); }
	if (privateKey.asymmetricKeyType !== "ed25519" && privateKey.asymmetricKeyType !== "ml-dsa-65") fail("INVALID_SIGNING_KEY");
	return privateKey;
}
function argumentsOf(args: string[]) {
	if ((args.length !== 6 && args.length !== 8) || args[0] !== "--version" || args[2] !== "--platform" || args[4] !== "--out"
		|| (args.length === 8 && args[6] !== "--sign-key"))
		fail("Usage: package-release.sh --version [v]X.Y.Z --platform darwin-arm64-none|darwin-x64-none|linux-arm64-gnu|linux-x64-gnu|native --out ABSOLUTE_DIR [--sign-key ED25519_OR_ML_DSA_65_PRIVATE_PEM]");
	const rawVersion = args[1]!;
	// Accept an optional v prefix (dsr displays v-prefixed versions); the archive records bare.
	const version = rawVersion.startsWith("v") ? rawVersion.slice(1) : rawVersion;
	const rawKey = args[3]!;
	const out = args[5]!;
	if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-[0-9A-Za-z.-]+)?$/.test(version)) fail("INVALID_RELEASE_VERSION");
	// dsr resolves platform targets to Rust triples, and builds natively per
	// host without passing a target at all. Normalize every spelling to the
	// kit triple so filenames and asset records keep one naming scheme.
	const kitTriple: Record<string, string> = {
		"aarch64-apple-darwin": "darwin-arm64-none",
		"x86_64-apple-darwin": "darwin-x64-none",
		"aarch64-unknown-linux-gnu": "linux-arm64-gnu",
		"x86_64-unknown-linux-gnu": "linux-x64-gnu",
		"darwin:arm64": "darwin-arm64-none",
		"darwin:x64": "darwin-x64-none",
		"linux:arm64": "linux-arm64-gnu",
		"linux:x64": "linux-x64-gnu",
	};
	const hostKey = `${process.platform}:${process.arch}`;
	const key = kitTriple[rawKey] ?? (rawKey === "native" ? kitTriple[hostKey] : undefined) ?? rawKey;
	if (!Object.hasOwn(platformTargets, key)) fail("UNSUPPORTED_PLATFORM");
	if (!isAbsolute(out) || resolve(out) !== out || !lstatSync(out).isDirectory() || lstatSync(out).isSymbolicLink()) fail("UNSAFE_OUTPUT_DIRECTORY");
	const signKey = args.length === 8 ? args[7]! : null;
	if (signKey !== null) {
		const stat = lstatSync(signKey);
		if (!stat.isFile() || stat.isSymbolicLink()) fail("UNSAFE_SIGNING_KEY");
	}
	return { version, key, out, signKey };
}
/** Packaging always regenerates from the actual rule inputs; a stale source MANIFEST.tsv is never an input. */
export function packageRuleManifest(sourceRoot: string, temporaryRoot: string): Buffer {
 const built = Bun.spawnSync(["/bin/sh", join(sourceRoot, "scripts/build-manifest.sh"), "--stdout"], {
  cwd: sourceRoot, stdout: "pipe", stderr: "pipe", env: { ...process.env, TMPDIR: process.env.TMPDIR ?? temporaryRoot },
 });
 if (built.exitCode !== 0) fail(`MANIFEST_GENERATION_FAILED (${built.exitCode}): ${built.stdout.toString()} ${built.stderr.toString()}`);
 if (built.stdout.length === 0) fail("EMPTY_GENERATED_MANIFEST");
 return built.stdout;
}
/**
 * GUARDLOAD1 (bead ompkit-v66l.31): refuse to seal a package whose shipped
 * extensions do not all import from the packaged tree. v0.2.61 shipped
 * extensions/kit-flywheel-guard.ts with `import ... from "../src/cc-spool.ts"`
 * but no src/ directory, so the flywheel, save and agent-mail guards failed
 * to load on every seat. The gate imports every non-test extensions/*.ts
 * file with the staged root as cwd and reports each failure with its
 * resolution message. Pure filesystem + subprocess probe: safe to run against
 * any expanded tree (staged package, installed release, fixture).
 */
export function checkPackagedExtensionLoads(stagedRoot: string): { file: string; error: string }[] {
	const failures: { file: string; error: string }[] = [];
	let entries: string[];
	try {
		entries = readdirSync(join(stagedRoot, "extensions"));
	} catch {
		return [{ file: "extensions/", error: "MISSING_EXTENSIONS_DIR" }];
	}
	for (const entry of entries.sort()) {
		if (!entry.endsWith(".ts") || entry.endsWith(".test.ts")) continue;
		const probed = Bun.spawnSync([process.execPath, "-e", `import("./extensions/${entry}")`], {
			cwd: stagedRoot, stdout: "pipe", stderr: "pipe",
		});
		if (probed.exitCode !== 0) {
			const detail = `${probed.stdout.toString()}${probed.stderr.toString()}`.trim().split("\n").slice(0, 3).join(" | ");
			failures.push({ file: `extensions/${entry}`, error: detail.slice(0, 300) || `EXIT_${probed.exitCode}` });
		}
	}
	return failures;
}

/**
 * SHIPSCRIPTS1: validate lazy filesystem dependencies against the staged package,
 * not the checkout. Imports alone cannot exercise a tool callback's shell script.
 */
export async function checkPackagedScriptDependencies(stagedRoot: string): Promise<{ file: string; error: string }[]> {
	const failures: { file: string; error: string }[] = [];
	const extensionRoot = join(stagedRoot, "extensions");
	for (const entry of readdirSync(extensionRoot).sort()) {
		if (!entry.endsWith(".ts") || entry.endsWith(".test.ts")) continue;
		const source = readFileSync(join(extensionRoot, entry), "utf8");
		// Literal package-relative scripts; the repeated class excludes quotes and
		// delimiters, so even a long near-miss has no backtracking ambiguity.
		for (const match of source.matchAll(/["'`]\.\.\/(scripts\/[A-Za-z0-9_./-]+)["'`]/g)) {
			const dependency = match[1]!;
			const path = join(stagedRoot, dependency);
			if (dependency.split("/").includes("..") || !existsSync(path)
				|| !lstatSync(path).isFile() || lstatSync(path).isSymbolicLink()) {
				failures.push({ file: `extensions/${entry}`, error: `MISSING_SCRIPT_DEPENDENCY ${dependency}` });
			}
		}
	}
	return failures;
}
/** Never publish a standalone installer whose generated runner predates canonical source. */
export async function checkInstallerBootstrap(sourceRoot: string): Promise<void> {
	const checked = await runBounded(["python3", "-I", "installer/embed-bootstrap.py", "--check"],
		{ cwd: sourceRoot, deadline_s: 30, grace_s: 2, max_output_bytes: 64 * 1024 });
	if (checked.rc !== 0 || checked.timed_out || checked.truncated) {
		fail(`INSTALLER_BOOTSTRAP_STALE_OR_UNAVAILABLE (${checked.rc}): ${new TextDecoder().decode(checked.stdout)} ${new TextDecoder().decode(checked.stderr)}`);
	}
}
async function run(): Promise<void> {
	const { version, key, out, signKey } = argumentsOf(process.argv.slice(2));
	try {
		const privateRoots = join(root, "var", "agent-tmp");
		authorizeSourceAct({ canonicalRoot: root, privateRoots: existsSync(privateRoots) ? [privateRoots] : [] }, { path: root, act: "build" });
	} catch (error) {
		fail(error instanceof Error ? error.message : String(error));
	}
	const sourcePackage = safeSource("package.json");
	const initialSourceRevision = await packageSourceRevision(root, sourcePackage);
	if (initialSourceRevision === null) fail("SOURCE_REVISION_UNKNOWN: package a clean checkout or a stamped git export");
	const judging = await runBounded(["python3", "-B", "-m", "suite-metrics", "judging-files"], {
		cwd: root, env: { ...process.env, PYTHONPATH: join(root, "scripts") }, deadline_s: 10,
	});
	if (judging.rc !== 0 || judging.timed_out || judging.killed || judging.truncated)
		fail(`JUDGING_FILES_FAILED: ${new TextDecoder().decode(judging.stderr)}`);
	const judgingFiles = new TextDecoder().decode(judging.stdout).trim().split("\n");
	await checkInstallerBootstrap(root);
	const components = releaseComponents(root, undefined, key);
	const filename = `omp-kit-v${version}-${key}.tar.gz`;
	const output = join(out, filename);
	try { lstatSync(output); fail("RELEASE_ARCHIVE_EXISTS"); } catch (error) {
		if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
	}
	const ruleManifest = packageRuleManifest(root, out);
	const directory = mkdtempSync(join(root, ".tmp-kit-package-")); // tempsafe: Bun embeds compile argument paths; a child under the source root gives identical relative paths on every host.
	const compileTmp = mkdtempSync(join(root, ".tmp-kit-compile-")); // tempsafe: the compile child is paired with the source-root child and removed in the finally block.
	try {
		const binary = join(directory, RELEASE_BINARY_NAME);
		mkdirSync(dirname(binary), { recursive: true, mode: 0o700 });
		const build = Bun.spawnSync([process.execPath, "build", "--compile", "--no-compile-autoload-dotenv",
			"--no-compile-autoload-bunfig", `--target=${platformTargets[key]}`, join("..", "src", "cli.ts"), `--outfile=${RELEASE_BINARY_NAME}`], {
			// Bun's cross-target compiler stages a runtime image in TMPDIR. Keep
			// that scratch tree separate from cwd: when both are the package
			// directory, Bun attempts to copy its scratch image onto itself.
			cwd: directory, stdout: "pipe", stderr: "pipe", env: { ...process.env, TMPDIR: compileTmp },
		});
		if (build.exitCode !== 0) fail(`COMPILE_FAILED (${build.exitCode}): ${build.stdout.toString()} ${build.stderr.toString()}`);
		const names = [...files, ...RELEASE_DATA_FILES.filter(path => dirname(path) === ".")];
		const proofFiles = flywheelProofFiles(root);
		for (const path of roots) expand(path, names, proofFiles);
		names.push(RELEASE_BINARY_NAME, "MANIFEST.tsv", "licenses/tern-sdk/LICENSE", "release-components.json");
		const namedSources = new Set(names);
		if (namedSources.size !== names.length) fail("DUPLICATE_RELEASE_SOURCE");
		for (const name of judgingFiles) {
			if (namedSources.has(name)) continue;
			namedSources.add(name);
			names.push(name);
		}
		// Ship every file a shipped installer copies or runs (ompkit-fp72.120.16.151:
		// 0.2.86/0.2.87 installers named check-deploy-step.sh, absent from the package).
		closeOverInstallerReferences(names, name => safeSource(name).toString("utf8"));
		names.sort();
		const privateMembers = checkPackagedPrivatePaths(names, proofFiles);
		if (privateMembers.length > 0) fail(`PRIVATE_PATH_SHIPPED: ${privateMembers.join(", ")}`);
		const content = new Map<string, Buffer>();
		for (const name of names) {
			if (name === RELEASE_BINARY_NAME) content.set(name, safeCompiled(binary));
			else if (name === "MANIFEST.tsv") content.set(name, ruleManifest);
			else if (name === "release-components.json") content.set(name, Buffer.from(JSON.stringify({ bunVersion: Bun.version, components })));
			else if (name === "licenses/tern-sdk/LICENSE") content.set(name, safeSource("src/tern/LICENSE"));
			else if (Object.values(RELOCATED_SOURCES).includes(name))
				// Runtime replay data lives beside its Python consumer, never in a source-only tree.
				content.set(name, safeSource(Object.keys(RELOCATED_SOURCES).find(key => RELOCATED_SOURCES[key] === name)!));
			else if (isShippedInstaller(name))
				content.set(name, packageInstaller(name, safeSource(name)));
			else if (name === "extensions/secret-output-guard.ts")
				content.set(name, packageSecretOutputGuard(safeSource(name)));
			else if (BUNDLE_ERRORS[name]) {
				// Bundle local helpers so the installed script needs no checkout source tree.
				const bundled = await Bun.build({ entrypoints: [join(root, name)], target: "bun", format: "esm", minify: false });
				if (!bundled.success || bundled.outputs.length !== 1) fail(BUNDLE_ERRORS[name]!);
				content.set(name, Buffer.from(await bundled.outputs[0]!.text()));
			} else if (name === "package.json") continue;
			else content.set(name, safeSource(name));
		}
		// GUARDLOAD1 (bead ompkit-v66l.31): load every packaged extension from
		// the exact bytes about to be sealed, with no checkout src/ to fall
		// back on. A packaged extension that resolves outside the package
		// (e.g. ../src/cc-spool.ts in v0.2.61) refuses the build here.
		const loadStage = join(directory, "load-gate");
		mkdirSync(loadStage, { recursive: true, mode: 0o700 });
		for (const [name, bytes] of content) {
			const staged = join(loadStage, name);
			mkdirSync(dirname(staged), { recursive: true, mode: 0o700 });
			const stageFd = openSync(staged, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
			try { writeAll(stageFd, bytes); } finally { closeSync(stageFd); }
		}
		const loadFailures = checkPackagedExtensionLoads(loadStage);
		if (loadFailures.length > 0) fail(`EXTENSION_LOAD_FAILED: ${loadFailures.map(failure => `${failure.file} (${failure.error})`).join("; ")}`);
		const scriptFailures = await checkPackagedScriptDependencies(loadStage);
		if (scriptFailures.length > 0) fail(`EXTENSION_SCRIPT_DEPENDENCY_FAILED: ${scriptFailures.map(failure => `${failure.file} (${failure.error})`).join("; ")}`);
		const moduleFailures = checkPackagedScriptModuleImports(loadStage);
		if (moduleFailures.length > 0) fail(`SCRIPT_MODULE_IMPORT_FAILED: ${moduleFailures.map(failure => `${failure.file} (${failure.error})`).join("; ")}`);
		const installerFailures = checkShippedInstallerReferences(loadStage, content.keys());
		if (installerFailures.length > 0) fail(`INSTALLER_REFERENCE_UNSHIPPED: ${installerFailures.map(failure => `${failure.file} (${failure.error})`).join("; ")}`);
		// Reobserve after compilation and resource reads. This detects an observed
		// changed/dirty HEAD, not transient edit-and-revert or authenticated source binding.
		const finalSourcePackage = safeSource("package.json");
		const source_revision = finalSourcePackage.equals(sourcePackage)
			? await packageSourceRevision(root, finalSourcePackage, initialSourceRevision) : null;
		if (source_revision === null) fail("SOURCE_REVISION_UNKNOWN: source revision changed during packaging");
		content.set("package.json", stampPackageVersion(sourcePackage, version, source_revision));
		content.set("MANIFEST.tsv", stampRuleManifest(ruleManifest, source_revision));
		const manifest = Buffer.from(`${JSON.stringify({ schema_version: 1, version, source_tag: `v${version}`,
			files: names.map(path => ({ path, sha256: sha(content.get(path)!) })) })}\n`);
		validateReleaseManifest(JSON.parse(manifest.toString("utf8")));
		content.set(RELEASE_MANIFEST_NAME, manifest);
		const dirs = new Set<string>();
		for (const name of content.keys()) for (let parent = dirname(name); parent !== "."; parent = dirname(parent)) dirs.add(parent);
		const entries = [...content.keys(), ...dirs].sort();
		const draft = join(directory, "candidate.tar");
		const fd = openSync(draft, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
		try {
			for (const name of entries) {
				const bytes = content.get(name);
				writeAll(fd, header(name, bytes?.length ?? 0, !bytes));
				if (bytes) {
					writeAll(fd, bytes);
					const padding = (512 - bytes.length % 512) % 512;
					if (padding) writeAll(fd, Buffer.alloc(padding));
				}
			}
			writeAll(fd, Buffer.alloc(1024));
			fsyncSync(fd);
		} finally { closeSync(fd); }
		const gzipDraft = `${draft}.gz`;
		const gzipFd = openSync(gzipDraft, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o600);
		try { writeAll(gzipFd, gzipRelease(readFileSync(draft))); fsyncSync(gzipFd); } finally { closeSync(gzipFd); }
		// Publishing via hard link cannot overwrite an existing candidate, even if another build raced us.
		linkSync(gzipDraft, output);
		unlinkSync(gzipDraft);
		const archiveBytes = readFileSync(output);
		const archiveSha = sha(archiveBytes);
		const sbomFilename = `${filename}.sbom.spdx.json`;
		const sbom = Buffer.from(`${JSON.stringify(spdxSbom({ version, key, filename, archiveSha, bunVersion: Bun.version, components,
			binarySha: sha(content.get(RELEASE_BINARY_NAME)!),
			files: names.map(path => ({ path, sha256: sha(content.get(path)!) })) }))}\n`);
		const sbomPath = join(out, sbomFilename);
		const sbomFd = openSync(sbomPath, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o644);
		try {
			writeAll(sbomFd, sbom);
			fsyncSync(sbomFd);
		} finally { closeSync(sbomFd); }
		if (signKey !== null) {
			const privateKey = releaseSigningKey(readFileSync(signKey, "utf8"));
			for (const [name, bytes] of [[filename, archiveBytes], [sbomFilename, sbom]] as const) {
				const sigFd = openSync(join(out, `${name}.sig`), constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY, 0o644);
				try {
					writeAll(sigFd, sign(null, bytes, privateKey));
					fsyncSync(sigFd);
				} finally { closeSync(sigFd); }
			}
		}
		const [os, arch, libc] = key.split("-");
		const asset: ReleaseAsset = { os: os as ReleaseAsset["os"], arch: arch as ReleaseAsset["arch"],
			libc: libc as ReleaseAsset["libc"], filename, sha256: archiveSha, manifest_sha256: sha(manifest) };
		process.stdout.write(`${JSON.stringify(asset)}\n`);
	} finally {
		rmSync(directory, { recursive: true, force: true });
		rmSync(compileTmp, { recursive: true, force: true });
	}
}
type Component = { name: string; version: string; parent: "bun" | "binary"; purl?: string };

export function releaseComponents(sourceRoot: string, lockfile?: string, target?: string): Component[] {
	const components: Component[] = [];
	const lockPath = lockfile ?? join(sourceRoot, "bun.lock");
	// Older dependency-free trees can omit the lock. When one is present or
	// explicitly requested, refuse a read or parse failure.
	if (lockfile !== undefined || lstatSync(lockPath, { throwIfNoEntry: false }) !== undefined) {
		let text: string;
		try { text = readFileSync(lockPath, "utf8"); } catch { return fail("SBOM_LOCKFILE_UNREADABLE"); }
		let lock: unknown;
		try { lock = Bun.JSON5.parse(text); } catch { return fail("SBOM_LOCKFILE_INVALID"); }
		if (!record(lock) || (lock.lockfileVersion !== 1 && lock.lockfileVersion !== 2) || !record(lock.packages)
			|| Object.keys(lock.packages).length === 0 || !record(lock.workspaces)
			|| !record(lock.workspaces[""])) return fail("SBOM_LOCKFILE_INVALID");
		const packages = lock.packages;
		const seen = new Set<string>();
		const visit = (dependencies: unknown, parent = ""): void => {
			if (dependencies === undefined) return;
			if (!record(dependencies)) fail("SBOM_LOCKFILE_INVALID");
			for (const name of Object.keys(dependencies)) {
				let scope = parent;
				let key = scope ? `${scope}/${name}` : name;
				while (!(key in packages) && scope) {
					scope = scope.slice(0, Math.max(0, scope.lastIndexOf("/")));
					key = scope ? `${scope}/${name}` : name;
				}
				if (seen.has(key)) continue;
				const entry = packages[key];
				if (!Array.isArray(entry) || typeof entry[0] !== "string" || !entry[0].startsWith(`${name}@`)
					|| !entry[0].slice(name.length + 1).trim() || !record(entry[2])) fail("SBOM_LOCKFILE_INVALID");
				seen.add(key);
				const version = entry[0].slice(name.length + 1);
				components.push({ name, version, parent: "binary",
					purl: `pkg:npm/${name.replace("@", "%40")}@${encodeURIComponent(version)}` });
				visit(entry[2].dependencies, key);
			}
		};
		visit(lock.workspaces[""].dependencies);
	}
	for (const name of BUN_LIBRARIES) {
		const version = bunComponentVersion(name, target);
		if (version) components.push({ name, version, parent: "bun" });
	}
	const catalog: unknown = JSON.parse(readFileSync(join(sourceRoot, "src/tern/catalog.json"), "utf8"));
	if (!record(catalog) || typeof catalog.sdk_commit !== "string" || !catalog.sdk_commit.trim()) fail("SBOM_SDK_VERSION_MISSING");
	components.push({ name: "tern-sdk", version: catalog.sdk_commit, parent: "binary" });
	return components;
}

type SpdxInput = { version: string; key: string; filename: string; archiveSha: string; bunVersion: string; binarySha: string; files: { path: string; sha256: string }[]; components: Component[] };
/** SPDX 2.3 from sealed archive bytes and the builder's embedded component inventory. */
export function spdxSbom(input: SpdxInput) {
	const created = `${(process.env.SOURCE_DATE_EPOCH !== undefined && /^\d+$/.test(process.env.SOURCE_DATE_EPOCH) && Number.isSafeInteger(Number(process.env.SOURCE_DATE_EPOCH)) ? new Date(Number(process.env.SOURCE_DATE_EPOCH) * 1000) : new Date()).toISOString().slice(0, 19)}Z`;
	const fileEntries = input.files.map((file, index) => ({
		fileName: file.path,
		SPDXID: `SPDXRef-File-${index + 1}`,
		checksums: [{ algorithm: "SHA256", checksumValue: file.sha256 }],
		licenseConcluded: "NOASSERTION",
		copyrightText: "NOASSERTION",
	}));
	return {
		spdxVersion: "SPDX-2.3",
		dataLicense: "CC0-1.0",
		SPDXID: "SPDXRef-DOCUMENT",
		name: `omp-kit-v${input.version}-${input.key}`,
		documentNamespace: `https://omp-kit.invalid/sbom/v${input.version}/${input.key}`,
		creationInfo: {
			created,
			creators: ["Tool: omp-kit-package-release"],
			licenseListVersion: "3.24",
		},
		packages: [
			{
				name: input.filename,
				SPDXID: "SPDXRef-Archive",
				versionInfo: input.version,
				downloadLocation: "NOASSERTION",
				filesAnalyzed: false,
				checksums: [{ algorithm: "SHA256", checksumValue: input.archiveSha }],
				licenseConcluded: "NOASSERTION",
				copyrightText: "NOASSERTION",
				primaryPackagePurpose: "ARCHIVE",
			},
			{
				name: RELEASE_BINARY_NAME,
				SPDXID: "SPDXRef-Binary",
				versionInfo: input.version,
				downloadLocation: "NOASSERTION",
				filesAnalyzed: false,
				checksums: [{ algorithm: "SHA256", checksumValue: input.binarySha }],
				licenseConcluded: "NOASSERTION",
				copyrightText: "NOASSERTION",
				primaryPackagePurpose: "APPLICATION",
				comment: "Single-file compiled binary; embeds the Bun runtime and the components below.",
			},
			{
				name: "bun",
				SPDXID: "SPDXRef-Runtime-Bun",
				versionInfo: input.bunVersion,
				downloadLocation: "NOASSERTION",
				filesAnalyzed: false,
				licenseConcluded: "NOASSERTION",
				copyrightText: "NOASSERTION",
				primaryPackagePurpose: "OTHER",
				comment: "Bundled runtime, reported by the compiler that produced this binary.",
			},
			...input.components.map((component, index) => ({
				name: component.name, versionInfo: component.version, SPDXID: `SPDXRef-Component-${index + 1}`,
				downloadLocation: "NOASSERTION", filesAnalyzed: false, licenseConcluded: "NOASSERTION",
				copyrightText: "NOASSERTION", primaryPackagePurpose: "LIBRARY",
				...(component.purl ? { externalRefs: [{ referenceCategory: "PACKAGE-MANAGER", referenceType: "purl", referenceLocator: component.purl }] } : {}),
			})),
		],
		files: fileEntries,
		relationships: [
			{ spdxElementId: "SPDXRef-DOCUMENT", relationshipType: "DESCRIBES", relatedSpdxElement: "SPDXRef-Archive" },
			{ spdxElementId: "SPDXRef-Archive", relationshipType: "CONTAINS", relatedSpdxElement: "SPDXRef-Binary" },
			...fileEntries.map(file => ({ spdxElementId: "SPDXRef-Archive", relationshipType: "CONTAINS", relatedSpdxElement: file.SPDXID })),
			{ spdxElementId: "SPDXRef-Binary", relationshipType: "GENERATED_FROM", relatedSpdxElement: "SPDXRef-Runtime-Bun" },
			...input.components.map((component, index) => ({
				spdxElementId: component.parent === "bun" ? "SPDXRef-Runtime-Bun" : "SPDXRef-Binary",
				relationshipType: "CONTAINS", relatedSpdxElement: `SPDXRef-Component-${index + 1}`,
			})),
		],
	};
}

/** Re-signing changes archive/binary digests, not the packaged build-time inventory.
 * The attestation runner must never substitute its own Bun/Linux component versions. */
export async function sbomFromArchive(archive: Uint8Array, filename: string) {
	const members = await new Bun.Archive(archive).files();
	const inventoryFile = members.get("release-components.json");
	if (!inventoryFile) fail("SBOM_INVENTORY_MISSING");
	const inventory: unknown = JSON.parse(await inventoryFile.text());
	if (!record(inventory) || typeof inventory.bunVersion !== "string" || !inventory.bunVersion.trim()
		|| !Array.isArray(inventory.components) || inventory.components.length === 0
		|| !inventory.components.every((item: unknown) => record(item)
			&& typeof item.name === "string" && item.name.trim() && typeof item.version === "string" && item.version.trim()
			&& (item.parent === "bun" || item.parent === "binary")
			&& (item.purl === undefined || typeof item.purl === "string"))) fail("SBOM_INVENTORY_INVALID");
	const manifestFile = members.get(RELEASE_MANIFEST_NAME);
	if (!manifestFile) fail("SBOM_MANIFEST_MISSING");
	const manifest = validateReleaseManifest(JSON.parse(await manifestFile.text()));
	const prefix = `omp-kit-v${manifest.version}-`;
	const key = filename.startsWith(prefix) && filename.endsWith(".tar.gz") ? filename.slice(prefix.length, -7) : "";
	if (!platformTargets[key]) fail("SBOM_PLATFORM_INVALID");
	const binary = members.get(RELEASE_BINARY_NAME);
	if (!binary) fail("SBOM_BINARY_MISSING");
	return spdxSbom({ version: manifest.version, key, filename, archiveSha: sha(archive),
		bunVersion: inventory.bunVersion, binarySha: sha(new Uint8Array(await binary.arrayBuffer())),
		files: manifest.files, components: inventory.components as Component[] });
}

function safeCompiled(binary: string): Buffer {
	const stat = lstatSync(binary);
	if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) fail("UNSAFE_COMPILED_BINARY");
	return readFileSync(binary);
}
if (import.meta.main) {
 try {
  const args = process.argv.slice(2);
  if (args[0] === "--sbom-archive" && args[2] === "--sbom-output" && args.length === 4) {
   const sbom = await sbomFromArchive(readFileSync(args[1]!), args[1]!.split("/").pop()!);
   await Bun.write(args[3]!, `${JSON.stringify(sbom)}\n`);
  } else await run();
 } catch (error) {
  process.stderr.write(`package-release: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
 }
}
