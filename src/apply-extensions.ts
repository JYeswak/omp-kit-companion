import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, readdirSync, type Stats } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { YAML } from "bun";
import { applyMutation, inspectPendingMutations, planMutation, undoMutation, type ApplyOptions, type FileMutation, type Image, type MutationPlan, type PendingInspection } from "./mutations.ts";
import { relativePathWithinRoot } from "./paths.ts";
import { checkExtensionImports, extractImportSpecifiers } from "./extensions.ts";
import { matchesBounded } from "./regex-guards.ts";
export type ExtensionInput = { root: string; home: string; stateRoot: string; project?: string; profiles?: "all" | readonly string[]; includeDefault?: boolean; fleet?: boolean; only?: readonly string[] };
export type ExtensionStep = { kind: "extension" | "support" | "profile"; path: string; profile?: string; owners?: readonly string[]; beforeSha256: string | null; afterSha256: string; refreshedFrom?: string };
/** Per selected extension: how the installed copy relates to this release. `refresh` means the installed bytes are the file an
 * installed release shipped (`shippedIn`), so replacing them loses no local edit; `unmanaged` bytes match no installed release. */
export type ExtensionState = "absent" | "current" | "refresh" | "unmanaged" | "symlink" | "plugin";
export type ExtensionReport = { name: string; state: ExtensionState; installedSha256: string | null; releaseSha256: string; shippedIn: string | null };
export type ExtensionPlan = {
	readonly destination: string;
	readonly stateRoot: string;
	readonly steps: readonly ExtensionStep[];
	readonly skippedReasons: readonly ProfileSkip[];
	readonly skippedProfiles: readonly string[];
	readonly alreadyListedProfiles: readonly string[];
	readonly extensions: readonly ExtensionReport[];
	readonly guard: GuardInspection;
	readonly mutation: MutationPlan | null;
};
export type GuardInspection = { status: "UNVERIFIED" | "FAIL" | "NOT_APPLICABLE"; loaded: false | null; reason: string };
export type ExtensionApplyResult = { receiptId: string | null; files: number };

const validName = /^[a-zA-Z0-9][a-zA-Z0-9._-]*\.ts$/;
const validProfile = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const configNames = ["config.yml", "config.yaml", "config.json", "settings.json"];
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
const stringArray = (value: unknown): value is string[] => Array.isArray(value) && value.every(item => typeof item === "string");
function stop(code: string): never { throw new Error(code); }
function absolute(path: string): string {
	if (!isAbsolute(path) || resolve(path) !== path || path.includes("\0")) stop("UNSAFE_PATH");
	return path;
}
function inspectDirectory(path: string, absentAllowed = false): boolean {
	const parts: string[] = [];
	for (let cursor = absolute(path); cursor !== resolve(cursor, ".."); cursor = resolve(cursor, "..")) parts.unshift(cursor);
	for (const part of parts) {
		let info: Stats;
		try { info = lstatSync(part); }
		catch (error) {
			if (absentAllowed && (error as NodeJS.ErrnoException).code === "ENOENT") return false;
			stop("UNSAFE_PATH");
		}
		if (!info.isDirectory() || info.isSymbolicLink()) stop("UNSAFE_PATH");
	}
	return true;
}
function readOptional(path: string): { bytes: Buffer; image: Image } | null {
	if (!inspectDirectory(resolve(path, ".."), true)) return null;
	let info: Stats;
	try { info = lstatSync(path); }
	catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
		return stop("UNSAFE_PATH");
	}
	if (!info.isFile() || info.isSymbolicLink()) stop("UNSAFE_PATH");
	const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
	try {
		const first = fstatSync(fd);
		if (first.ino !== info.ino || first.dev !== info.dev || !first.isFile()) stop("FRESH_PLAN");
		const bytes = readFileSync(fd);
		const last = fstatSync(fd);
		if (last.ino !== first.ino || last.size !== first.size || last.mtimeMs !== first.mtimeMs || last.ctimeMs !== first.ctimeMs) stop("FRESH_PLAN");
		return { bytes, image: { sha256: hash(bytes), size: bytes.length, mode: first.mode & 0o7777, uid: first.uid, gid: first.gid } };
	} finally { closeSync(fd); }
}
function required(path: string): { bytes: Buffer; image: Image } { return readOptional(path) ?? stop("MISSING_EXTENSION_INPUT"); }


function addLocalImports(root: string, path: string, bytes: Buffer, pending: string[]): void {
	for (const { specifier } of extractImportSpecifiers(bytes.toString("utf8"))) {
		if (!specifier.startsWith(".")) continue;
		let importedPath: string;
		try { importedPath = resolve(Bun.resolveSync(specifier, dirname(path))); } catch { continue; }
		if (relativePathWithinRoot(root, importedPath)) pending.push(importedPath);
	}
}

function localImportClosure(root: string, entry: string): { relativePath: string; source: { bytes: Buffer; image: Image } }[] {
	const entryPath = resolve(entry);
	const files = new Map<string, { relativePath: string; source: { bytes: Buffer; image: Image } }>();
	const pending = [entryPath];
	while (pending.length) {
		const path = resolve(pending.pop()!);
		if (files.has(path)) continue;
		const relativePath = relativePathWithinRoot(root, path);
		if (!relativePath) continue;
		const source = required(path);
		files.set(path, { relativePath, source });
		addLocalImports(root, path, source.bytes, pending);
	}
	return [...files.entries()].filter(([path]) => path !== entryPath).map(([, file]) => file);
}
type ExtensionFiles = { files: FileMutation[]; steps: ExtensionStep[] };
type SingleExtensionPlan = ExtensionFiles & { installableName: string | null; skippedReason: ProfileSkip | null; report: ExtensionReport };
type InstalledExtensionsPlan = ExtensionFiles & { installableNames: string[]; skippedReasons: ProfileSkip[]; reports: ExtensionReport[] };
type ExtensionPlanState = { seen: Set<string>; dependencyOwners: Map<string, Set<string>>; shipped: Map<string, Map<string, string>> | null };

const releaseVersion = /^[0-9]{1,6}\.[0-9]{1,6}\.[0-9]{1,6}$/;
/** sha256 -> version for every `extensions/<name>` file recorded in the release-manifest.json of an installed release beside
 * `root` (`<releases>/<version>/release-manifest.json` whose `version` equals its directory). Unreadable entries are ignored:
 * they can only make a file look unmanaged, which keeps it untouched. */
function shippedExtensionHashes(root: string): Map<string, Map<string, string>> {
	const byName = new Map<string, Map<string, string>>();
	const releases = resolve(root, "..");
	let entries: string[];
	try { entries = readdirSync(releases).filter(entry => matchesBounded(entry, 20, releaseVersion)).sort(); } catch { return byName; }
	for (const version of entries.slice(-64)) {
		let manifest: unknown;
		try { manifest = JSON.parse((readOptional(join(releases, version, "release-manifest.json"))?.bytes ?? Buffer.from("null")).toString("utf8")); }
		catch { continue; }
		if (!record(manifest) || manifest.version !== version || !Array.isArray(manifest.files)) continue;
		for (const file of manifest.files) {
			if (!record(file) || typeof file.path !== "string" || typeof file.sha256 !== "string" || !file.path.startsWith("extensions/")) continue;
			const name = file.path.slice("extensions/".length);
			if (!byName.has(name)) byName.set(name, new Map());
			byName.get(name)!.set(file.sha256, version);
		}
	}
	return byName;
}
function isSymbolicLink(path: string): boolean {
	try { return lstatSync(path).isSymbolicLink(); }
	catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
		return stop("UNSAFE_PATH");
	}
}

function planExtensionDependencies(root: string, name: string, destinationDir: string, state: ExtensionPlanState, declaredExtensions: ReadonlySet<string>): ExtensionFiles {
	const files: FileMutation[] = [], steps: ExtensionStep[] = [];
	for (const dependency of localImportClosure(root, join(root, "extensions", name))) {
		const extensionPrefix = `extensions${sep}`;
		const isExtensionFile = dependency.relativePath.startsWith(extensionPrefix);
		const relativePath = isExtensionFile ? dependency.relativePath.slice(extensionPrefix.length) : dependency.relativePath;
		if (isExtensionFile && declaredExtensions.has(relativePath)) {
			const current = readOptional(join(destinationDir, relativePath));
			if (current && !current.bytes.equals(dependency.source.bytes)) stop("UNMANAGED_EXTENSION_DEPENDENCY");
			continue;
		}
		const dependencyRoot = isExtensionFile ? "extensions" : "support";
		const destination = isExtensionFile
			? join(destinationDir, relativePath)
			: join(resolve(destinationDir, ".."), relativePath);
		const owners = state.dependencyOwners.get(destination) ?? new Set<string>();
		owners.add(name);
		state.dependencyOwners.set(destination, owners);
		const current = readOptional(destination);
		if (current && !current.bytes.equals(dependency.source.bytes)) stop("UNMANAGED_EXTENSION_DEPENDENCY");
		if (state.seen.has(destination)) continue;
		state.seen.add(destination);
		if (current) continue;
		files.push({ root: dependencyRoot, relativePath, expectedBefore: null,
			after: { bytes: dependency.source.bytes, mode: dependency.source.image.mode } });
		steps.push({ kind: "support", path: destination, owners: [name], beforeSha256: null, afterSha256: dependency.source.image.sha256 });
	}
	return { files, steps };
}

function planOneExtension(root: string, home: string, name: string, state: ExtensionPlanState, declaredExtensions: ReadonlySet<string>, pluginLoaded: ReadonlySet<string>): SingleExtensionPlan {
	const source = required(join(root, "extensions", name));
	const destinationDir = join(home, ".omp", "omp-extensions");
	inspectDirectory(destinationDir, true);
	const destination = join(destinationDir, name);
	const report = (state_: ExtensionState, installedSha256: string | null, shippedIn: string | null): ExtensionReport =>
		({ name, state: state_, installedSha256, releaseSha256: source.image.sha256, shippedIn });
	if (pluginLoaded.has(name))
		return { files: [], steps: [], installableName: null, report: report("plugin", null, null),
			skippedReason: { name, reason: `SKIPPED_PLUGIN_LOADED: the kit plugin already loads ${name} in every seat` } };
	// A link at the destination belongs to whoever made it: never follow or replace it, and do not let it stop the other files.
	if (isSymbolicLink(destination))
		return { files: [], steps: [], installableName: null, report: report("symlink", null, null),
			skippedReason: { name, reason: `SKIPPED_SYMLINK: ${destination} is a symbolic link; left untouched` } };
	const existing = readOptional(destination);
	let refreshedFrom: string | null = null;
	if (existing && !existing.bytes.equals(source.bytes)) {
		state.shipped ??= shippedExtensionHashes(root);
		refreshedFrom = state.shipped.get(name)?.get(existing.image.sha256) ?? null;
		if (refreshedFrom === null)
			return { files: [], steps: [], installableName: null, report: report("unmanaged", existing.image.sha256, null),
				skippedReason: { name, reason: "SKIPPED_UNMANAGED" } };
	}
	const dependencies = planExtensionDependencies(root, name, destinationDir, state, declaredExtensions);
	if (state.seen.has(destination)) stop("INVALID_EXTENSION_POLICY");
	state.seen.add(destination);
	if (!existing) {
		dependencies.files.push({ root: "extensions", relativePath: name, expectedBefore: null,
			after: { bytes: source.bytes, mode: source.image.mode } });
		dependencies.steps.push({ kind: "extension", path: destination, beforeSha256: null, afterSha256: source.image.sha256 });
	} else if (refreshedFrom !== null) {
		// The receipt keeps the replaced bytes as a private backup with their digest; `omp-kit undo <receipt>` restores them.
		dependencies.files.push({ root: "extensions", relativePath: name, expectedBefore: existing.image,
			after: { bytes: source.bytes, mode: source.image.mode } });
		dependencies.steps.push({ kind: "extension", path: destination, beforeSha256: existing.image.sha256,
			afterSha256: source.image.sha256, refreshedFrom });
	}
	const state_: ExtensionState = !existing ? "absent" : refreshedFrom !== null ? "refresh" : "current";
	return { ...dependencies, installableName: name, skippedReason: null, report: report(state_, existing?.image.sha256 ?? null, refreshedFrom) };
}

/** Extension file names the release's plugin manifest already declares as loaded in every seat.
 * `omp.extensions` is the OMP plugin manifest list; a top-level `extensions` list is accepted too.
 * A missing or unreadable package.json means no names are plugin-loaded: the plan proceeds without plugin skips. */
function pluginLoadedExtensions(root: string): Set<string> {
	const loaded = new Set<string>();
	let manifest: unknown;
	try {
		const source = readOptional(join(root, "package.json"));
		if (!source) return loaded;
		manifest = JSON.parse(source.bytes.toString("utf8"));
	} catch { return loaded; }
	if (!record(manifest)) return loaded;
	const omp = record(manifest.omp) ? manifest.omp : null;
	for (const list of [manifest.extensions, omp?.extensions]) {
		if (!stringArray(list)) continue;
		for (const entry of list) {
			const name = entry.startsWith("extensions/") ? entry.slice("extensions/".length) : entry;
			if (matchesBounded(name, 256, validName)) loaded.add(name);
		}
	}
	return loaded;
}

function planInstalledExtensions(root: string, home: string, names: readonly string[]): InstalledExtensionsPlan {
	const result: InstalledExtensionsPlan = { files: [], steps: [], installableNames: [], skippedReasons: [], reports: [] };
	const declaredExtensions = new Set(names);
	const pluginLoaded = pluginLoadedExtensions(root);
	const state: ExtensionPlanState = { seen: new Set<string>(), dependencyOwners: new Map(), shipped: null };
	for (const name of names) {
		const planned = planOneExtension(root, home, name, state, declaredExtensions, pluginLoaded);
		result.reports.push(planned.report);
		result.files.push(...planned.files);
		result.steps.push(...planned.steps);
		if (planned.skippedReason) result.skippedReasons.push(planned.skippedReason);
		if (planned.installableName) result.installableNames.push(planned.installableName);
	}
	for (const step of result.steps) if (step.kind === "support")
		step.owners = [...(state.dependencyOwners.get(step.path) ?? [])].sort();
	return result;
}


type ProfileConfig = { name: string; path: string; source: { bytes: Buffer; image: Image } | null; data: Record<string, unknown> };
export interface ProfileSkip { name: string; reason: string }
function profiles(home: string, skip: readonly string[], requested: "all" | readonly string[] = "all", includeDefault = false): { selected: ProfileConfig[]; skipped: ProfileSkip[] } {
	const skipped: ProfileSkip[] = [];
	const paths: { name: string; dir: string }[] = [{ name: "default", dir: join(home, ".omp", "agent") }];
	const named = join(home, ".omp", "profiles");
	if (inspectDirectory(named, true)) for (const name of readdirSync(named).sort()) {
		if (!matchesBounded(name, 128, validProfile) || name === "default" || name.endsWith(".")) {
			skipped.push({ name, reason: "UNREADABLE: profile directory name is not addressable" });
			continue;
		}
		const dir = join(named, name, "agent");
		if (!inspectDirectory(dir, true)) {
			skipped.push({ name, reason: "UNREADABLE: profile agent directory is missing or unsafe" });
			continue;
		}
		paths.push({ name, dir });
	}
	let names: Set<string>;
	if (requested === "all") {
		names = new Set(paths.length === 1 || includeDefault ? paths.map(({ name }) => name) : paths.slice(1).map(({ name }) => name));
	} else {
		if (!Array.isArray(requested) || !requested.length || requested.some(name => name !== "default" && !matchesBounded(name, 128, validProfile))) stop("INVALID_PROFILE_SELECTION");
		names = new Set(requested);
		if (includeDefault) names.add("default");
		for (const name of names) if (!paths.some(profile => profile.name === name)) stop("MISSING_PROFILE");
	}
	const chosen = paths.filter(({ name }) => names.has(name));
	for (const { name } of chosen.filter(({ name }) => skip.includes(name))) {
		skipped.push({ name, reason: "policy skipProfiles: profile opted out of extension installs" });
	}
	const selected = chosen.filter(({ name }) => !skip.includes(name)).map(({ name, dir }) => {
		if (!inspectDirectory(dir, true)) {
			if (name === "default") return { name, path: join(dir, "config.yml"), source: null, data: {} };
			skipped.push({ name, reason: "UNREADABLE: profile agent directory is missing or unsafe" });
			return null;
		}
		const present = configNames.filter(file => readOptional(join(dir, file)) !== null);
		if (!present.length) {
			if (name === "default") return { name, path: join(dir, "config.yml"), source: null, data: {} };
			skipped.push({ name, reason: "NO_CONFIG: no config.yml/yaml present; the kit creates nothing unasked" });
			return null;
		}
		if (present.length !== 1 || !["config.yml", "config.yaml"].includes(present[0]!)) {
			skipped.push({ name, reason: `DUAL_CONFIG: ${present.join(" + ")} present; OMP loads config.yml first and merges settings.json separately, so a single-file edit cannot be proven effective` });
			return null;
		}
		const path = join(dir, present[0]!);
		const source = readOptional(path);
		if (!source) {
			skipped.push({ name, reason: "UNREADABLE: config file vanished or is unsafe" });
			return null;
		}
		let data: unknown;
		try { data = YAML.parse(source.bytes.toString("utf8")); } catch {
			skipped.push({ name, reason: "UNPARSEABLE: config YAML does not parse; left untouched for operator review" });
			return null;
		}
		if (!record(data) || (Object.hasOwn(data, "extensions") && !stringArray(data.extensions))) {
			skipped.push({ name, reason: "UNPARSEABLE: config root is not a mapping with a string extensions list" });
			return null;
		}
		return { name, path, source, data };
	}).filter((entry): entry is ProfileConfig => entry !== null);
	return { selected, skipped };
}

/** Pure append decision; never removes an existing path, an unrelated key, or a skipped profile. */
export function planExtensionChanges(destination: string, profile: string, current: readonly string[], skip: readonly string[]): { action: "skip" | "already-listed" | "append"; extensions: readonly string[] } {
	if (skip.includes(profile)) return { action: "skip", extensions: current };
	if (current.includes(destination)) return { action: "already-listed", extensions: current };
	return { action: "append", extensions: [...current, destination] };
}

/** On-disk evidence cannot establish activation; a project empty-list override establishes inactivation. */
export function inspectExtensionGuard(input: ExtensionInput): GuardInspection {
	if (!input.project) return { status: "UNVERIFIED", loaded: null, reason: "No project selected; runtime guard loading was not observed" };
	const project = absolute(input.project);
	if (!inspectDirectory(project)) stop("UNSAFE_PROJECT");
	const marker = readOptional(join(project, ".omp", "kit-guard.json"));
	if (!marker) return { status: "NOT_APPLICABLE", loaded: false, reason: "Project does not opt in to the kit guard" };
	if (inspectDirectory(join(project, ".omp", "extensions", "kit-guard"), true))
		return { status: "UNVERIFIED", loaded: null, reason: "Project provides its own guard; kit loader deliberately deduplicates it; runtime loading not observed" };
	if (readOptional(join(project, ".omp", "settings.json")) || readOptional(join(project, ".claude", "settings.json")))
		return { status: "UNVERIFIED", loaded: null, reason: "Additional project settings make effective extensions precedence unverified" };
	const config = readOptional(join(project, ".omp", "config.yml"));
	if (config) {
		let data: unknown;
		try { data = YAML.parse(config.bytes.toString("utf8")); }
		catch { return { status: "UNVERIFIED", loaded: null, reason: "Project config cannot be parsed; effective guard loading is unverified" }; }
		if (!record(data) || (Object.hasOwn(data, "extensions") && !stringArray(data.extensions)))
			return { status: "UNVERIFIED", loaded: null, reason: "Project extensions setting is unrecognized; effective guard loading is unverified" };
		if (Array.isArray(data.extensions) && data.extensions.length === 0)
			return { status: "FAIL", loaded: false, reason: "Project extensions: [] shadows the profile list; opted-in guard is not loaded and fail-closed handler cannot run" };
	}
	return { status: "UNVERIFIED", loaded: null, reason: "Project opts in, but installed bytes and profile list cannot establish effective guard loading" };
}

/** Read-only plan. Existing differing extension bytes are never adopted, even with generic --apply consent. */
export function planExtensions(input: ExtensionInput): ExtensionPlan {
	const root = absolute(input.root), home = absolute(input.home), stateRoot = absolute(input.stateRoot);
	if (!inspectDirectory(root) || !inspectDirectory(home)) stop("UNSAFE_PATH");
	const policy = required(join(root, "policy", input.fleet ? "extensions-fleet.json" : "extensions.json"));
	let manifest: unknown;
	try { manifest = JSON.parse(policy.bytes.toString("utf8")); } catch { stop("INVALID_EXTENSION_POLICY"); }
	if (!record(manifest) || !stringArray(manifest.extensions) || !stringArray(manifest.skipProfiles) ||
		Object.keys(manifest).length !== 2 || manifest.extensions.length < 1 || !manifest.extensions.every(name => matchesBounded(name, 256, validName)) || !manifest.skipProfiles.every(name => name === "default" || matchesBounded(name, 128, validProfile))) stop("INVALID_EXTENSION_POLICY");
	let names = [...new Set(manifest.extensions)];
	if (names.length !== manifest.extensions.length) stop("INVALID_EXTENSION_POLICY");
	if (input.only !== undefined) {
		if (!Array.isArray(input.only) || !input.only.length || input.only.some(name => !matchesBounded(name, 256, validName)))
			stop("INVALID_EXTENSION_SELECTION: --only requires extension file names");
		const unknown = input.only.filter(name => !names.includes(name));
		if (unknown.length) stop(`INVALID_EXTENSION_SELECTION: unknown extension name(s): ${unknown.join(", ")}`);
		const requested = new Set(input.only);
		names = names.filter(name => requested.has(name));
	}
	const { selected, skipped } = profiles(home, manifest.skipProfiles, input.profiles, input.includeDefault);
	const installed = planInstalledExtensions(root, home, names);
	const steps = installed.steps, files = installed.files, installableNames = installed.installableNames;
	const roots = [
		{ id: "extensions", path: join(home, ".omp", "omp-extensions") },
		{ id: "support", path: join(home, ".omp") },
	];
	const skippedReasons: ProfileSkip[] = [...skipped, ...installed.skippedReasons];
	const skippedProfiles = skipped.map(entry => entry.name), alreadyListedProfiles: string[] = [];
	const destinations = installableNames.map(name => join(home, ".omp", "omp-extensions", name));
	for (const profile of selected) {
		let current: readonly string[] = stringArray(profile.data.extensions) ? profile.data.extensions as string[] : [];
		let listed = true;
		const addedExtensions: string[] = [];
		for (const destination of destinations) {
			const decision = planExtensionChanges(destination, profile.name, current, manifest.skipProfiles);
			if (decision.action === "skip") { listed = false; break; }
			if (decision.action !== "already-listed") {
				listed = false;
				addedExtensions.push(relative(join(home, ".omp", "omp-extensions"), destination));
			}
			current = decision.extensions;
		}
		if (listed) { alreadyListedProfiles.push(profile.name); continue; }
		const next = Buffer.from(YAML.stringify({ ...profile.data, extensions: current }));
		const rootId = `profile-${steps.length}`;
		roots.push({ id: rootId, path: resolve(profile.path, "..") });
		files.push({ root: rootId, relativePath: basename(profile.path), expectedBefore: profile.source?.image ?? null,
			after: { bytes: next, mode: profile.source?.image.mode ?? 0o600, ...(profile.source ? { uid: profile.source.image.uid, gid: profile.source.image.gid } : {}) } });
		steps.push({ kind: "profile", path: profile.path, profile: profile.name, owners: addedExtensions, beforeSha256: profile.source?.image.sha256 ?? null, afterSha256: hash(next) });
	}
	return { destination: destinations[0] ?? join(home, ".omp", "omp-extensions"), stateRoot, steps, skippedProfiles, skippedReasons, alreadyListedProfiles,
		extensions: installed.reports, guard: inspectExtensionGuard(input),
		mutation: files.length ? planMutation({ stateRoot, roots, files }) : null };
}

export function applyExtensions(plan: ExtensionPlan, options?: ApplyOptions): ExtensionApplyResult {
	if (!plan.mutation) {
		if (inspectPendingMutations(plan.stateRoot).length) stop("PENDING_RECOVERY");
		return { receiptId: null, files: 0 };
	}
	const receipt = applyMutation(plan.mutation, options);
	if (plan.steps.some(step => step.kind === "extension" || step.kind === "support")) {
		const imports = checkExtensionImports({ home: resolve(plan.destination, "..", "..", "..") });
		if (imports.status === "DEGRADED") {
			undoMutation(plan.stateRoot, receipt.id, { confirmed: true });
			stop("EXTENSION_IMPORTS_UNRESOLVED");
		}
	}
	return { receiptId: receipt.id, files: receipt.files };
}
export function inspectPendingExtensions(stateRoot: string): PendingInspection[] { return inspectPendingMutations(stateRoot); }
