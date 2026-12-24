import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { ensureStateRootDir } from "./state-root.ts";
import { dirname, join, resolve } from "node:path";
import { tryPrivateLock } from "./kitlib/lock.ts";
import { incarnationSync } from "./kitlib/proc.ts";
import { runSync } from "./kitlib/run.ts";
import { ownedTmp } from "./kitlib/tmp.ts";

const PACKAGE_NAME = "@oh-my-pi/pi-coding-agent";
const MATCHER_FILES = ["export/ttsr.ts", "capability/rule.ts", "discovery/helpers.ts"];
const VERSION_RE = /^\d+\.\d+\.\d+$/;
// One bun.lock package line: `"<name>": ["<name>@<version>", "", {...}, "sha512-…"]`.
const INTEGRITY_RE = /"(sha512-[A-Za-z0-9+/]+={0,2})"/;
const KEEP_VERSIONS = 2;

export interface SourceCacheDeps {
	/** Runs `bun add`; injectable so tests never touch the network. */
	install?: (cwd: string, spec: string, env: Record<string, string | undefined>) => { status: number | null; output: string };
	/** Newest version the npm registry publishes; stubbed in tests, `npm view` in production. */
	latestPublished?: () => string | null;
	now?: () => Date;
}

/** Numeric X.Y.Z ordering: negative when a < b, zero when equal, positive when a > b. */
function compareRelease(a: string, b: string): number {
	const [x, y] = [a, b].map(version => version.split(".").map(Number));
	return x[0]! - y[0]! || x[1]! - y[1]! || x[2]! - y[2]!;
}

/** Newest `@oh-my-pi/pi-coding-agent` the npm registry publishes, or null when unknowable. */
function defaultLatestPublished(): string | null {
	try {
		const view = runSync(["npm", "view", PACKAGE_NAME, "dist-tags.latest"], {
			// product-deadline: one npm registry read; a hung registry returns null and the caller keeps the plain bun error.
			deadline_s: 60, env: { PATH: process.env.PATH ?? "", HOME: process.env.HOME ?? "" },
		});
		if (view.rc !== 0 || view.timed_out || view.truncated) return null;
		const version = new TextDecoder().decode(view.stdout).trim();
		return VERSION_RE.test(version) ? version : null;
	} catch {
		return null;
	}
}

/** Bun's missing-version wording, e.g. `No version matching "1.2.3" found ... (but package exists)`. */
const NO_VERSION_RE = /no version matching .* found|failed to resolve/i;

/**
 * Tern (and any compiled OMP) ships one binary with no TypeScript beside it, but the kit matcher runs
 * OMP's own source. This cache holds `@oh-my-pi/pi-coding-agent` of exactly one version per directory,
 * installed from the npm registry by bun (which checks each tarball's sha512) with lifecycle scripts
 * off. A directory is used only if its manifest names the requested version and its receipt exists.
 * Off when OMP_KIT_OMP_SRC_FETCH=0 or when no HOME/OMP_KIT_OMP_SRC_CACHE is set.
 */
export function ompSourceCacheRoot(env: Record<string, string | undefined>): string | null {
	if (env.OMP_KIT_OMP_SRC_CACHE) return env.OMP_KIT_OMP_SRC_CACHE;
	return env.HOME ? join(env.HOME, ".local", "opt", "omp-kit", "omp-src") : null;
}

export const OMP_SOURCE_STAGE_LABEL = "omp-source-stage";

export function ompSourceStagingRoot(cacheRoot: string): string | null {
	const stageRoot = join(resolve(cacheRoot), ".staging");
	try {
		const stat = lstatSync(stageRoot);
		return stat.isDirectory() && stat.uid === process.getuid?.() && (stat.mode & 0o777) === 0o700 &&
			stat.dev === statSync(cacheRoot).dev && realpathSync(stageRoot) === stageRoot ? stageRoot : null;
	} catch { return null; }
}

function packageDir(versionDir: string): string {
	return join(versionDir, "node_modules", ...PACKAGE_NAME.split("/"));
}
const RUNTIME_MODULE_FILES = ["node_modules/@opentelemetry/api/dist/index.mjs"] as const;
/** Source consumers load the package's OTel facade as well as the three matcher files. */
export function hasRequiredOmpSourceFiles(versionDir: string): boolean {
	const pkg = packageDir(versionDir);
	return MATCHER_FILES.every(file => existsSync(join(pkg, "src", file))) &&
		RUNTIME_MODULE_FILES.every(file => existsSync(join(versionDir, file)));
}

function manifestVersion(pkgDir: string): unknown {
	try {
		const parsed: unknown = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8"));
		if (typeof parsed === "object" && parsed !== null && "name" in parsed && parsed.name === PACKAGE_NAME && "version" in parsed) return parsed.version;
	} catch {}
	return undefined;
}

/** The cached package root for exactly `version`, or null. Never returns another version. */
export function cachedOmpPackage(version: string, env: Record<string, string | undefined>): string | null {
	const root = ompSourceCacheRoot(env);
	if (!root || !VERSION_RE.test(version)) return null;
	const versionDir = join(root, version);
	const pkg = packageDir(versionDir);
	if (!existsSync(join(versionDir, ".verified.json"))) return null;
	if (manifestVersion(pkg) !== version) return null;
	try {
		const receipt: unknown = JSON.parse(readFileSync(join(versionDir, ".verified.json"), "utf8"));
		const integrity = lockIntegrity(versionDir, version);
		if (typeof receipt !== "object" || receipt === null ||
			!("package" in receipt) || receipt.package !== PACKAGE_NAME ||
			!("version" in receipt) || receipt.version !== version ||
			!("integrity" in receipt) || integrity === null || receipt.integrity !== integrity) return null;
	} catch {
		return null;
	}
	if (!hasRequiredOmpSourceFiles(versionDir)) return null;
	return pkg;
}

function defaultInstall(cwd: string, spec: string, env: Record<string, string | undefined>) {
	// A killed kit must not retire a directory still used by Bun. Pin extraction
	// and the owned staging parent for the package manager's whole lifetime.
	const extraction = ownedTmp("omp-source-extract", { autoCleanup: false });
	try {
		const result = runSync(["/bin/sh", "-c",
			'exec 3< "$1" 4< "$3" || exit 126; exec bun add "$2" --exact --ignore-scripts --cache-dir="$1/cache"',
			"omp-source-extract", extraction.path, spec, dirname(cwd),
		], {
			// product-deadline: keep the existing ten-minute bound for a cold registry install.
			cwd, deadline_s: 600, env: { PATH: env.PATH ?? "", HOME: env.HOME ?? "", TMPDIR: extraction.path },
		});
		const decoder = new TextDecoder();
		return { status: result.rc, output: decoder.decode(result.stdout) + decoder.decode(result.stderr) };
	} finally {
		extraction.cleanup();
	}
}

function lockIntegrity(versionDir: string, version: string): string | null {
	let text: string;
	try {
		text = readFileSync(join(versionDir, "bun.lock"), "utf8");
	} catch {
		return null;
	}
	const token = `"${PACKAGE_NAME}@${version}"`;
	for (const line of text.split("\n")) {
		if (!line.includes(token)) continue;
		const m = INTEGRITY_RE.exec(line.slice(0, 4000));
		if (m) return m[1];
	}
	return null;
}

function prune(root: string, keep: string): void {
	const versions = readdirSync(root).filter(name => VERSION_RE.test(name));
	const byNewest = versions.sort((a, b) => {
		const [x, y] = [a, b].map(v => v.split(".").map(Number));
		return y[0] - x[0] || y[1] - x[1] || y[2] - x[2];
	});
	for (const old of byNewest.slice(KEEP_VERSIONS)) {
		if (old !== keep) rmSync(join(root, old), { recursive: true, force: true });
	}
}

/** Serialize only publication, not downloads. A published winner is never removed by a contender. */
function publishSource(staging: string, stageRoot: string, root: string, version: string, env: Record<string, string | undefined>): void {
	const final = join(root, version);
	const resource = { namespace: "omp-source-publish", path: stageRoot };
	const options = { state_dir: stageRoot };
	const deadline = performance.now() + 2_000;
	let lock = tryPrivateLock(resource, options);
	while (lock === null && performance.now() < deadline) {
		Bun.sleepSync(10);
		lock = tryPrivateLock(resource, options);
	}
	if (lock === null) throw new Error(`OMP_SOURCE_PUBLISH_BUSY: ${root}`);
	try {
		if (cachedOmpPackage(version, env)) return;
		const invalid = join(dirname(staging), "invalid");
		let displaced = false;
		try {
			renameSync(final, invalid);
			displaced = true;
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
		}
		try {
			renameSync(staging, final);
		} catch (error) {
			if (displaced) renameSync(invalid, final);
			throw error;
		}
	} finally { lock.release(); }
}

/**
 * Return the package root for exactly `version`, installing it into the cache when absent.
 * OMP_KIT_OMP_SRC_FETCH=0 stops installs only; an already verified entry is still served.
 * Throws with the reason when no cache root exists, the install fails, or the result is not that version.
 * A version the registry has not published yet refuses OMP_SOURCE_NPM_LAG naming the launcher version
 * and the newest published one, so a Tern-installed OMP newer than npm does not look like a broken cache.
 */
export function ensureOmpSource(version: string, env: Record<string, string | undefined>, deps: SourceCacheDeps = {}): string {
	if (!VERSION_RE.test(version)) throw new Error(`refusing to fetch OMP source for a non-release version: ${version}`);
	const root = ompSourceCacheRoot(env);
	if (!root) throw new Error("no HOME or OMP_KIT_OMP_SRC_CACHE for the OMP source cache");
	const hit = cachedOmpPackage(version, env);
	if (hit) return hit;
	if (env.OMP_KIT_OMP_SRC_FETCH === "0") throw new Error("OMP source fetch is off (OMP_KIT_OMP_SRC_FETCH=0)");
	// STATEUMASK1: env-overridable cache root; missing dirs are born 0700, an existing one is used as it is.
	ensureStateRootDir(root, { keepExisting: true });
	const canonicalRoot = realpathSync(root);
	mkdirSync(join(canonicalRoot, ".staging"), { recursive: true, mode: 0o700 });
	const stageRoot = ompSourceStagingRoot(canonicalRoot);
	if (!stageRoot) throw new Error(`OMP_SOURCE_STAGING_UNSAFE: ${canonicalRoot}`);
	const owner = incarnationSync(process.pid);
	if (!owner) throw new Error("OMP_SOURCE_STAGING_OWNER_UNKNOWN: cannot identify this process");
	const owned = ownedTmp(OMP_SOURCE_STAGE_LABEL, { root: stageRoot, autoCleanup: false, processStart: owner.start });
	const staging = join(owned.path, "payload");
	try {
		mkdirSync(staging);
		writeFileSync(join(staging, "package.json"), `${JSON.stringify({ name: "omp-kit-omp-src", private: true })}\n`);
		const spec = `${PACKAGE_NAME}@${version}`;
		const result = (deps.install ?? defaultInstall)(staging, spec, env);
		if (result.status !== 0) {
			if (NO_VERSION_RE.test(result.output)) {
				let latest: string | null = null;
				try {
					latest = (deps.latestPublished ?? defaultLatestPublished)();
				} catch {
					latest = null;
				}
				if (latest !== null && compareRelease(version, latest) > 0) {
					throw new Error(`OMP_SOURCE_NPM_LAG: npm has no ${spec} (newest published is ${PACKAGE_NAME}@${latest}); the launcher is newer than the registry — retry once npm publishes it`);
				}
			}
			throw new Error(`bun add ${spec} failed (exit ${result.status}): ${result.output.trim().slice(-400)}`);
		}
		const got = manifestVersion(packageDir(staging));
		if (got !== version) throw new Error(`installed ${PACKAGE_NAME} reports version ${String(got)}, not ${version}`);
		const missing = MATCHER_FILES.filter(file => !existsSync(join(packageDir(staging), "src", file)));
		if (missing.length) throw new Error(`installed ${spec} lacks matcher source: ${missing.join(", ")}`);
		const missingRuntime = RUNTIME_MODULE_FILES.filter(file => !existsSync(join(staging, file)));
		if (missingRuntime.length) throw new Error(`installed ${spec} lacks required runtime source: ${missingRuntime.join(", ")}`);
		const integrity = lockIntegrity(staging, version);
		if (!integrity) throw new Error(`bun.lock has no sha512 integrity for ${spec}`);
		const receipt = { package: PACKAGE_NAME, version, integrity, installed_at: (deps.now ?? (() => new Date()))().toISOString(), installer: "bun add --exact --ignore-scripts" };
		writeFileSync(join(staging, ".verified.json"), `${JSON.stringify(receipt, null, 1)}\n`);
		publishSource(staging, stageRoot, canonicalRoot, version, env);
	} finally {
		owned.cleanup();
	}
	prune(root, version);
	const pkg = cachedOmpPackage(version, env);
	if (!pkg) throw new Error(`OMP source cache for ${version} failed its own check after install`);
	return pkg;
}
