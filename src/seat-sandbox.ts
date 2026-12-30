/**
 * SANDBOXTRIAL1 (ompkit-abevc): opt-in macOS Seatbelt profile generator for one agent seat.
 *
 * The profile is derived from the seat's declared roots (repo, checkout, scratch, profile) plus
 * OS/toolchain roots discovered from PATH and the running executable, never from hand-written
 * seat paths. `sandbox-exec -f <profile>` then enforces:
 *   - reads allowed only from system/toolchain paths and the seat's declared roots;
 *   - writes allowed only inside the seat checkout, scratch and profile dirs;
 *   - reads and writes of ~/.ssh, browser profiles and keychains denied even if a root overlaps HOME;
 * default deny leaves every other repo and path unreadable.
 *
 * Opt-in is off by default (OMP_KIT_SEAT_SANDBOX=1); there is no fleet rollout.
 */
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";

export const SEAT_SANDBOX_OPT_IN_ENV = "OMP_KIT_SEAT_SANDBOX";
export const SEAT_SANDBOX_EXECUTABLE = "/usr/bin/sandbox-exec";
const SEAT_NAME_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** Platform/toolchain paths every seat may read; generic OS roots, not seat-specific paths. */
const SYSTEM_READ_ROOTS = [
	"/usr",
	"/bin",
	"/sbin",
	"/System",
	"/Library",
	"/private/etc",
	"/private/var/db/dyld",
	"/private/var/select",
	"/dev",
	"/opt/homebrew",
	"/usr/local",
] as const;
const SYSTEM_EXEC_ROOTS = ["/usr", "/bin", "/sbin", "/System", "/opt/homebrew", "/usr/local"] as const;

/** Home-relative paths denied even when a declared root overlaps HOME. Emitted after allows (last match wins). */
const DENIED_HOME_SUBPATHS = [
	".ssh",
	"Library/Keychains",
	"Library/Cookies",
	"Library/Safari",
	"Library/Application Support/Google/Chrome",
	"Library/Application Support/Google/Chrome Canary",
	"Library/Application Support/Chromium",
	"Library/Application Support/Arc",
	"Library/Application Support/BraveSoftware",
	"Library/Application Support/Firefox",
	"Library/Application Support/Microsoft Edge",
	".config/google-chrome",
	".config/chromium",
	".mozilla",
] as const;

export class SeatSandboxError extends Error {
	readonly code: string;
	constructor(code: string, message: string) {
		super(message);
		this.name = "SeatSandboxError";
		this.code = code;
	}
}

export interface SeatSandboxDeclaredRoots {
	/** Source repo the seat works from; readable, writable only when it is also the checkout. */
	readonly repo: string;
	/** The seat's isolated checkout (e.g. an ovnfs checkout); readable and writable. */
	readonly checkout: string;
	/** The seat's scratch directory; readable and writable. */
	readonly scratch: string;
	/** Directory holding generated sandbox profiles; readable and writable. */
	readonly profile: string;
}

export interface SeatSandboxProfileInput {
	readonly seat: string;
	readonly roots: SeatSandboxDeclaredRoots;
	readonly home?: string;
	readonly env?: Readonly<Record<string, string | undefined>>;
	/** Defaults to process.execPath; its directory becomes a read/exec toolchain root. */
	readonly executablePath?: string;
	readonly toolchainRoots?: readonly string[];
}

export interface SeatSandboxLaunchInput extends SeatSandboxProfileInput {
	/** Defaults to process.platform. */
	readonly platform?: NodeJS.Platform;
	/** Defaults to /usr/bin/sandbox-exec. */
	readonly executable?: string;
}

export interface SeatSandboxProfile {
	readonly seat: string;
	readonly profile: string;
	readonly sha256: string;
	readonly readRoots: readonly string[];
	readonly writeRoots: readonly string[];
	readonly deniedReads: readonly string[];
}

export interface SeatSandboxLaunch extends SeatSandboxProfile {
	readonly enabled: true;
	readonly executable: string;
	readonly profilePath: string;
	/** Prefix `[sandbox-exec, "-f", profilePath]` for the seat command. */
	readonly argv: readonly string[];
}

export type SeatSandboxPlan =
	| SeatSandboxLaunch
	| { readonly enabled: false; readonly reason: "opt-in-required" | "platform-not-darwin" | "sandbox-exec-unavailable" };

/** A seat must opt in explicitly; unset or any value other than "1" is off. */
export function seatSandboxOptedIn(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
	return env[SEAT_SANDBOX_OPT_IN_ENV] === "1";
}

function seatName(seat: string): string {
	if (typeof seat !== "string" || !SEAT_NAME_PATTERN.test(seat)) {
		throw new SeatSandboxError("SEAT_NAME_INVALID", `seat name ${JSON.stringify(seat)} must match ${SEAT_NAME_PATTERN}`);
	}
	return seat;
}

function absolutePath(value: string, field: string): string {
	if (typeof value !== "string" || value.trim() === "" || !isAbsolute(value) || /["\x00-\x1f\x7f]/.test(value)) {
		throw new SeatSandboxError("ROOT_INVALID", `${field} must be a non-empty absolute path without quotes or control characters`);
	}
	return resolve(value);
}

function declaredRoot(value: string, field: string): string {
	const path = absolutePath(value, field);
	if (path === "/") throw new SeatSandboxError("ROOT_TOO_BROAD", `${field} must not be the filesystem root`);
	return canonical(path);
}

function canonical(path: string): string {
	const resolved = resolve(path);
	try {
		return realpathSync(resolved);
	} catch {
		return resolved;
	}
}

function toolchainRoots(input: SeatSandboxProfileInput): string[] {
	const env = input.env ?? process.env;
	const roots = new Set<string>();
	const add = (path: string, field: string) => {
		const canonicalPath = declaredRoot(path, field);
		if (canonicalPath !== "/") roots.add(canonicalPath);
	};
	for (const root of input.toolchainRoots ?? []) add(root, "toolchainRoots");
	const executablePath = input.executablePath ?? process.execPath;
	if (typeof executablePath === "string" && executablePath !== "" && isAbsolute(executablePath)) {
		add(dirname(executablePath), "executablePath");
	}
	for (const entry of (env.PATH ?? "").split(delimiter)) {
		if (entry === "" || !isAbsolute(entry)) continue;
		const canonicalEntry = canonical(entry);
		if (canonicalEntry !== "/") roots.add(canonicalEntry);
	}
	return [...roots].sort();
}

function unique(values: readonly string[]): string[] {
	return [...new Set(values)];
}

function subpath(path: string): string {
	return `(subpath ${JSON.stringify(path)})`;
}

/** Pure profile generator: every seat-specific path comes from the declared roots, HOME or derived toolchain. */
export function renderSeatSandboxProfile(input: SeatSandboxProfileInput): SeatSandboxProfile {
	const seat = seatName(input.seat);
	const home = declaredRoot(input.home ?? homedir(), "home");
	const repo = declaredRoot(input.roots.repo, "roots.repo");
	const checkout = declaredRoot(input.roots.checkout, "roots.checkout");
	const scratch = declaredRoot(input.roots.scratch, "roots.scratch");
	const profileRoot = declaredRoot(input.roots.profile, "roots.profile");
	const declaredRead = unique([repo, checkout, scratch, profileRoot]);
	const writeRoots = unique([checkout, scratch, profileRoot]);
	const toolchain = toolchainRoots(input);
	const readRoots = unique([...declaredRead, ...SYSTEM_READ_ROOTS, ...toolchain]);
	const execRoots = unique([...declaredRead, ...SYSTEM_EXEC_ROOTS, ...toolchain]);
	const deniedReads = DENIED_HOME_SUBPATHS.map(relative => join(home, relative));
	const lines = [
		"(version 1)",
		"(deny default)",
		`(allow process-exec ${execRoots.map(subpath).join(" ")})`,
		"(allow process-fork)",
		"(allow sysctl-read)",
		"(allow mach-lookup)",
		"(allow signal (target self))",
		"(allow network-outbound)",
		"(allow network-bind)",
		`(allow file-read* (literal "/") ${readRoots.map(subpath).join(" ")})`,
		`(allow file-write* ${writeRoots.map(subpath).join(" ")} (literal "/dev/null"))`,
		`(deny file-read* file-write* ${deniedReads.map(subpath).join(" ")})`,
		"",
	];
	const profile = lines.join("\n");
	return {
		seat,
		profile,
		sha256: createHash("sha256").update(profile).digest("hex"),
		readRoots,
		writeRoots,
		deniedReads,
	};
}

/** Write the generated profile into the seat's declared profile root and return its path. */
export function writeSeatSandboxProfile(input: SeatSandboxProfileInput): SeatSandboxProfile & { readonly profilePath: string } {
	const rendered = renderSeatSandboxProfile(input);
	const profileRoot = declaredRoot(input.roots.profile, "roots.profile");
	const profilePath = join(profileRoot, `seat-${rendered.seat}.sb`);
	mkdirSync(profileRoot, { recursive: true, mode: 0o700 });
	writeFileSync(profilePath, rendered.profile, { encoding: "utf8", mode: 0o600 });
	chmodSync(profilePath, 0o600);
	return { ...rendered, profilePath };
}

/**
 * Plan one opt-in Seatbelt launch. Returns disabled without writing anything unless the seat opted in
 * (OMP_KIT_SEAT_SANDBOX=1), the host is macOS and sandbox-exec exists.
 */
export function planSeatSandbox(input: SeatSandboxLaunchInput): SeatSandboxPlan {
	const env = input.env ?? process.env;
	if (!seatSandboxOptedIn(env)) return { enabled: false, reason: "opt-in-required" };
	if ((input.platform ?? process.platform) !== "darwin") return { enabled: false, reason: "platform-not-darwin" };
	const executable = input.executable ?? SEAT_SANDBOX_EXECUTABLE;
	if (!existsSync(executable)) return { enabled: false, reason: "sandbox-exec-unavailable" };
	const written = writeSeatSandboxProfile(input);
	return { enabled: true, ...written, executable, argv: [executable, "-f", written.profilePath] };
}
