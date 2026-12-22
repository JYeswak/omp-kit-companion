/**
 * kitlib write-root (ompkit-hya3nm.4): agent write roots must resolve to the external working volume.
 *
 * An agent write root - TMPDIR, omp-kit scratch, the ovnfs store, build caches, omp data and logs -
 * that resolves to the internal volume (the volume that hosts the user's home directory) is refused
 * with the named code `WRITE_ROOT_INTERNAL_VOLUME`. The refusal names the path, its resolved volume
 * and the expected working volume. Two deliberate exceptions are admitted and recorded:
 * - internal-only state on `INTERNAL_ONLY_ALLOWLIST`, each entry carrying its written reason
 *   (tracker databases, launchd plists);
 * - an operator override for this run: `--override <reason>` or `OMP_KIT_WRITE_ROOT_OVERRIDE`, which
 *   must be a non-blank reason and is printed as OVERRIDE RECORDED for every path it admits.
 *
 * Volume identity is derived from the host (device ids and the directory where the volume starts),
 * never from a machine-specific path. Tests and other hosts simulate an internal and an external
 * volume through the `VolumeProbe` option; nothing here hard-codes a mount name.
 * Out of scope by contract: moving existing state, proving every writer is covered until each write
 * root is enumerated, and classifying paths on a volume whose device cannot be inspected.
 */
import { existsSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";

export const REFUSAL_CODE = "WRITE_ROOT_INTERNAL_VOLUME";
export const OVERRIDE_ENV = "OMP_KIT_WRITE_ROOT_OVERRIDE";

/** Volume identity for a resolved path; the default probe reads the host filesystem. */
export interface VolumeProbe {
	/** Device identity of the volume holding `path` or its nearest existing ancestor. */
	deviceOf(path: string): bigint | string;
	/** Directory at which that volume starts, for admission notes and refusals. */
	volumeOf(path: string): string;
}

/** Internal-only state that must live on the internal volume, with the reason it is admitted. */
export interface InternalAllowEntry {
	/** Home-relative glob (`*` within a segment, `**` across segments). */
	pattern: string;
	/** Written reason this state is legitimately internal-only. */
	reason: string;
}

export const INTERNAL_ONLY_ALLOWLIST: readonly InternalAllowEntry[] = [
	{ pattern: ".local/state/omp-kit/**", reason: "tracker databases and locks live in the user's omp-kit state directory" },
	{ pattern: "Library/LaunchAgents/*.plist", reason: "launchd plists load only from the user's LaunchAgents directory" },
];

export type AdmissionBasis = "external-volume" | "internal-allowlist" | "operator-override";

export interface WriteRootAdmission {
	path: string;
	resolved: string;
	admitted: true;
	basis: AdmissionBasis;
	resolvedVolume: string;
	expectedVolume: string;
	reason?: string;
}

export interface WriteRootOptions {
	/** Home directory whose volume is the expected working volume. */
	home?: string;
	/** Volume probe override (tests and hosts that simulate an internal and an external volume). */
	probe?: VolumeProbe;
	/** Replaces `INTERNAL_ONLY_ALLOWLIST`. */
	allowList?: readonly InternalAllowEntry[];
	/** Recorded operator override for this run; defaults to `OMP_KIT_WRITE_ROOT_OVERRIDE`. */
	override?: string | null;
	/** Expected working volume device override; defaults to the home directory's device. */
	internalDevice?: bigint | string;
	/** Expected working volume name override; defaults to the home directory's volume. */
	internalVolume?: string;
}

/** A write root refused because it resolves to the internal working volume. */
export class WriteRootRefusal extends Error {
	readonly code = REFUSAL_CODE;
	readonly path: string;
	readonly resolved: string;
	readonly resolvedVolume: string;
	readonly expectedVolume: string;

	constructor(path: string, resolved: string, resolvedVolume: string, expectedVolume: string) {
		super(`agent-write-root: REFUSED ${REFUSAL_CODE}: ${path} (resolved ${resolved}) resolves to volume ${resolvedVolume}; expected working volume ${expectedVolume}; set ${OVERRIDE_ENV}=<reason> or --override <reason> to record a one-run override, or allow-list internal-only state with a written reason`);
		this.name = "WriteRootRefusal";
		this.path = path;
		this.resolved = resolved;
		this.resolvedVolume = resolvedVolume;
		this.expectedVolume = expectedVolume;
	}
}

function existingEntry(path: string): string {
	let probe = path;
	for (;;) {
		if (existsSync(probe)) return probe;
		const parent = dirname(probe);
		if (parent === probe) return probe;
		probe = parent;
	}
}

function existingDirectory(path: string): string {
	let probe = existingEntry(path);
	for (;;) {
		const stat = statSync(probe);
		if (stat.isDirectory()) return probe;
		const parent = dirname(probe);
		if (parent === probe) return probe;
		probe = parent;
	}
}

/** Default volume probe: device id via stat, and the highest ancestor sharing that device. */
export const hostProbe: VolumeProbe = {
	deviceOf(path) {
		return statSync(existingEntry(path), { bigint: true }).dev;
	},
	volumeOf(path) {
		let probe = existingDirectory(path);
		const device = statSync(probe, { bigint: true }).dev;
		for (;;) {
			const parent = dirname(probe);
			if (parent === probe) return probe;
			let parentDevice;
			try {
				parentDevice = statSync(parent, { bigint: true }).dev;
			} catch {
				return probe;
			}
			if (parentDevice !== device) return probe;
			probe = parent;
		}
	},
};

/** Resolve a write root through the nearest existing ancestor, keeping missing trailing components. */
export function resolveWriteRoot(target: string): string {
	const absolute = resolve(target);
	let probe = absolute;
	for (;;) {
		try {
			const ancestor = realpathSync.native(probe);
			const offset = probe.endsWith(sep) ? probe.length : probe.length + 1;
			return probe === absolute ? ancestor : resolve(ancestor, absolute.slice(offset));
		} catch (error) {
			const parent = dirname(probe);
			if (parent === probe) throw error;
			probe = parent;
		}
	}
}

function homeRelativePattern(pattern: string): RegExp {
	const escaped = pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&")
		.replace(/\*\*/g, "\u0000")
		.replace(/\*/g, "[^/]*")
		.replace(/\u0000/g, ".*");
	return new RegExp(`^${escaped}$`);
}

function allowEntryFor(resolved: string, home: string, allowList: readonly InternalAllowEntry[]): InternalAllowEntry | undefined {
	const relativePath = relative(home, resolved);
	if (relativePath === "" || relativePath.startsWith("..") || isAbsolute(relativePath)) return undefined;
	const portable = relativePath.split(sep).join("/");
	return allowList.find(entry => homeRelativePattern(entry.pattern).test(portable));
}

/**
 * Decide whether `path` may be an agent write root. External roots are admitted; internal roots are
 * refused with `WriteRootRefusal` unless allow-listed with a written reason or covered by a recorded
 * operator override.
 */
export function checkWriteRoot(path: string, options: WriteRootOptions = {}): WriteRootAdmission {
	const probe = options.probe ?? hostProbe;
	const home = resolveWriteRoot(options.home ?? (homedir() || resolve("/")));
	const resolved = resolveWriteRoot(path);
	const internalDevice = options.internalDevice ?? probe.deviceOf(home);
	const expectedVolume = options.internalVolume ?? probe.volumeOf(home);
	const resolvedVolume = probe.volumeOf(resolved);
	if (probe.deviceOf(resolved) !== internalDevice) {
		return { path, resolved, admitted: true, basis: "external-volume", resolvedVolume, expectedVolume };
	}
	const allow = allowEntryFor(resolved, home, options.allowList ?? INTERNAL_ONLY_ALLOWLIST);
	if (allow !== undefined) {
		return { path, resolved, admitted: true, basis: "internal-allowlist", resolvedVolume, expectedVolume, reason: allow.reason };
	}
	const override = options.override === undefined ? process.env[OVERRIDE_ENV] : options.override;
	const reason = override?.trim();
	if (reason !== undefined && reason !== "") {
		return { path, resolved, admitted: true, basis: "operator-override", resolvedVolume, expectedVolume, reason };
	}
	throw new WriteRootRefusal(path, resolved, resolvedVolume, expectedVolume);
}

const USAGE = [
	"usage: agent-write-root-guard.sh [--override <reason>] <write-root>...",
	"",
	"Refuses an agent write root that resolves to the internal working volume",
	`with code ${REFUSAL_CODE} unless it is allow-listed internal-only state`,
	`or --override <reason> / ${OVERRIDE_ENV} records an operator override.`,
].join("\n");

/** CLI entry: exits 0 when every root is admitted, 1 when any root is refused, 2 on usage errors. */
export function main(argv: readonly string[]): number {
	const paths: string[] = [];
	let override: string | undefined;
	for (let index = 0; index < argv.length; index++) {
		const arg = argv[index] ?? "";
		if (arg === "--help" || arg === "-h") {
			console.log(USAGE);
			return 0;
		}
		if (arg === "--override") {
			const value = argv[++index];
			if (value === undefined || value.trim() === "") {
				console.error("agent-write-root-guard: --override needs a non-blank reason");
				return 2;
			}
			override = value.trim();
			continue;
		}
		if (arg.startsWith("-")) {
			console.error(`agent-write-root-guard: unknown option ${arg}\n${USAGE}`);
			return 2;
		}
		paths.push(arg);
	}
	if (paths.length === 0) {
		console.error(USAGE);
		return 2;
	}
	let status = 0;
	for (const path of paths) {
		try {
			const admission = checkWriteRoot(path, { override });
			if (admission.basis === "operator-override") {
				console.log(`agent-write-root: OVERRIDE RECORDED: ${path} resolves to internal volume ${admission.resolvedVolume}; admitted for this run by override: ${admission.reason}`);
			} else if (admission.basis === "internal-allowlist") {
				console.log(`agent-write-root: ADMITTED allow-listed internal-only state: ${path} resolves to internal volume ${admission.resolvedVolume}; reason: ${admission.reason}`);
			} else {
				console.log(`agent-write-root: ADMITTED: ${path} resolves to external volume ${admission.resolvedVolume}`);
			}
		} catch (error) {
			if (!(error instanceof WriteRootRefusal)) throw error;
			console.error(error.message);
			status = 1;
		}
	}
	return status;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
