import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";

export interface AutocutServiceProgram { argv: string[]; cwd: string }
export type AutocutServiceCommand =
	| { status: "CONFIGURED"; program: AutocutServiceProgram; configPath: string }
	| { status: "INVALID"; reason: string; configPath: string };

const VERSION = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/;
const SHA = /^[a-f0-9]{64}$/;

function legacyArchive(argv: string[]): boolean {
	const text = argv.join(" ");
	return text.includes("refs/remotes/origin/main") && /\barchive\b/.test(text);
}

function sha256(bytes: Uint8Array): string {
	return createHash("sha256").update(bytes).digest("hex");
}

function verifiedInstalledRoot(root: string): string | null {
	try {
		const resolved = realpathSync(root);
		const version = basename(resolved);
		const releases = dirname(resolved);
		const prefix = dirname(releases);
		if (!VERSION.test(version) || basename(releases) !== "releases") return null;
		const scripts = join(resolved, "scripts");
		if (realpathSync(scripts) !== scripts) return null;
		const entry = join(scripts, "autocut-entry.sh");
		if (!statSync(entry).isFile() || (statSync(entry).mode & 0o111) === 0) return null;
		const proof = JSON.parse(readFileSync(join(prefix, "verified-releases", `${version}.json`), "utf8")) as Record<string, unknown>;
		if (proof.schema_version !== 1 || proof.version !== version
			|| typeof proof.manifest_sha256 !== "string" || !SHA.test(proof.manifest_sha256)) return null;
		const manifestBytes = readFileSync(join(resolved, "release-manifest.json"));
		if (sha256(manifestBytes) !== proof.manifest_sha256) return null;
		const manifest = JSON.parse(manifestBytes.toString("utf8")) as { version?: unknown; files?: unknown };
		if (manifest.version !== version || !Array.isArray(manifest.files)) return null;
		const hasEntry = manifest.files.some((row) => row !== null && typeof row === "object"
			&& (row as { path?: unknown }).path === "scripts/autocut-entry.sh");
		return hasEntry ? resolved : null;
	} catch {
		return null;
	}
}

function activeInstalledRoot(home: string): string | null {
	const configured = process.env.OMP_KIT_INSTALL_PREFIX;
	const prefix = configured !== undefined && isAbsolute(configured) ? configured : join(home, ".local", "opt", "omp-kit");
	try {
		const real = realpathSync(join(prefix, "bin", "omp-kit"));
		if (!real.startsWith(realpathSync(prefix) + sep) || basename(real) !== "omp-kit" || basename(dirname(real)) !== "bin") return null;
		return verifiedInstalledRoot(dirname(dirname(real)));
	} catch {
		return null;
	}
}

function installedEntryFor(home: string, installedRoot: string | null): string | null {
	if (installedRoot !== null && installedRoot !== "") {
		const verified = verifiedInstalledRoot(installedRoot);
		if (verified !== null) return join(verified, "scripts", "autocut-entry.sh");
	}
	const active = activeInstalledRoot(home);
	return active === null ? null : join(active, "scripts", "autocut-entry.sh");
}

function tokenOption(argv: string[], name: string): string | null {
	for (let index = 0; index < argv.length; index++) {
		const token = argv[index]!;
		if (token === name && index + 1 < argv.length) return argv[index + 1]!;
		if (token.startsWith(`${name}=`)) return token.slice(name.length + 1);
	}
	return null;
}

function shellOption(argv: string[], name: string, allowPath = false): string | null {
	const text = argv.join(" ");
	const pattern = new RegExp(`${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:=|\\s+)(?:"([^"]+)"|'([^']+)'|([^\\s"'\`]+))`);
	const match = pattern.exec(text);
	const value = match?.[1] ?? match?.[2] ?? match?.[3] ?? null;
	if (value === null || value.startsWith("$")) return null;
	if (allowPath && !isAbsolute(value)) return null;
	if (!allowPath && !/^[0-9]+$/.test(value) && !/^J-[0-9]{4}-[0-9]{2}-[0-9]{2}-[0-9]{2}$/.test(value)) return null;
	return value;
}

function repoSelection(argv: string[], cwd: string): string | null {
	const explicit = tokenOption(argv, "--repo") ?? shellOption(argv, "--repo", true);
	if (explicit !== null) return resolve(cwd, explicit);
	const assignment = /\b(?:repo|REPO)=(['"]?)(\/[^'"\s;]+)\1/.exec(argv.join(" "));
	if (assignment?.[2] !== undefined) return resolve(assignment[2]);
	for (const token of argv) {
		if (!isAbsolute(token) || !/(?:\/scripts\/autocut\.sh|\/scripts\/autocut-entry\.sh)$/.test(token)) continue;
		const candidate = dirname(dirname(token));
		if (existsSync(join(candidate, ".git"))) return resolve(candidate);
	}
	return isAbsolute(cwd) ? resolve(cwd) : null;
}

function preservedOptions(argv: string[]): string[] {
	const result: string[] = [];
	for (const name of ["--floor-hours", "--max-candidates", "--hotfix-decision"]) {
		const value = tokenOption(argv, name) ?? shellOption(argv, name);
		if (value !== null && !result.includes(name)) result.push(name, value);
	}
	return result;
}

export function migrateAutocutCommand(
	home: string,
	configPath: string,
	program: AutocutServiceProgram,
	installedRoot: string | null = null,
): AutocutServiceCommand {
	const entry = installedEntryFor(home, installedRoot);
	if (entry === null) {
		if (legacyArchive(program.argv)) {
			return { status: "INVALID", reason: "AUTOCUT_LEGACY_ARCHIVE_MAIN: the autocut command still fetches mutable refs/remotes/origin/main through git archive; point it at the installed scripts/autocut-entry.sh", configPath };
		}
		return { status: "INVALID", reason: "AUTOCUT_INSTALLED_UNAVAILABLE: no verified installed release with scripts/autocut-entry.sh is available; reinstall the kit and the service from an installed release", configPath };
	}
	const repo = repoSelection(program.argv, program.cwd);
	if (repo === null) {
		return { status: "INVALID", reason: "AUTOCUT_REPO_UNRESOLVED: the incumbent autocut config names no repository to preserve; add --repo /absolute/dir and reinstall the job", configPath };
	}
	return {
		status: "CONFIGURED",
		program: { argv: [entry, "run", "--repo", repo, ...preservedOptions(program.argv)], cwd: repo },
		configPath,
	};
}

export function isAutocutProgram(program: AutocutServiceProgram): boolean {
	return legacyArchive(program.argv) || program.argv.some((token) => token.includes("autocut"));
}

export function requireAutocutServiceProgram(program: AutocutServiceProgram): AutocutServiceProgram {
	if (legacyArchive(program.argv)) {
		throw new Error("AUTOCUT_LEGACY_ARCHIVE_MAIN: the autocut command still fetches mutable refs/remotes/origin/main through git archive; point it at the installed scripts/autocut-entry.sh");
	}
	const entry = program.argv.find((token) => isAbsolute(token) && /\/releases\/[^/]+\/scripts\/autocut-entry\.sh$/.test(token));
	if (entry === undefined) {
		throw new Error("AUTOCUT_NOT_INSTALLED: scheduled autocut must run the signed installed release scripts/autocut-entry.sh, never a direct checkout command");
	}
	return program;
}
