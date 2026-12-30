/** DOCTORINVENTORY1 (ompkit-6wdr6.6): the doctor's explicit tool dependency inventory.
 *
 * States come from executable resolution on PATH: a regular executable file with any
 * execute bit. Shell builtins are language commands, not PATH executables, so a shim
 * such as macOS `/usr/bin/fg` never counts as an installed `fg` tool. Each row keeps
 * its requirement (required/optional), resolved path, and stack tier where applicable.
 */
import { accessSync, constants, statSync } from "node:fs";
import { basename, delimiter, resolve } from "node:path";

/** POSIX and common shell builtins; never reported as installed executable tools. */
export const SHELL_BUILTINS: ReadonlySet<string> = new Set([
	":", ".", "[", "alias", "autoload", "bg", "bind", "bindkey", "break", "builtin", "cd", "chdir", "command",
	"compgen", "complete", "compctl", "continue", "declare", "dirs", "disable", "disown", "echo", "emulate",
	"enable", "eval", "exec", "exit", "export", "false", "fc", "fg", "float", "functions", "getopts", "hash",
	"help", "history", "integer", "jobs", "kill", "let", "limit", "local", "logout", "noglob", "popd", "print",
	"printf", "pushd", "pwd", "read", "readonly", "rehash", "return", "set", "setopt", "shift", "shopt",
	"source", "suspend", "test", "times", "trap", "true", "type", "typeset", "ulimit", "umask", "unalias",
	"unfunction", "unhash", "unset", "unsetopt", "vared", "wait", "where", "which", "zcompile", "zformat",
	"zle", "zmodload", "zparseopts", "zstyle",
]);

function executableFile(candidate: string): boolean {
	try {
		const stat = statSync(candidate);
		if (!stat.isFile() || (stat.mode & 0o111) === 0) return false;
		accessSync(candidate, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

export interface ResolveExecutableOptions {
	pathEnv?: string;
	shellBuiltins?: ReadonlySet<string>;
}

/** Resolve a command to an executable file on PATH, excluding shell builtins. */
export function resolveExecutable(command: string, options: ResolveExecutableOptions = {}): string | null {
	const trimmed = command.trim();
	if (!trimmed) return null;
	const builtins = options.shellBuiltins ?? SHELL_BUILTINS;
	if (builtins.has(basename(trimmed))) return null;
	if (trimmed.includes("/")) {
		const absolute = resolve(trimmed);
		return executableFile(absolute) ? absolute : null;
	}
	for (const directory of (options.pathEnv ?? process.env.PATH ?? "").split(delimiter)) {
		if (!directory) continue;
		const candidate = resolve(directory, trimmed);
		if (executableFile(candidate)) return candidate;
	}
	return null;
}

export type ToolRequirement = "required" | "optional";
export type ToolState = "installed" | "absent";

export interface DoctorToolRequirement {
	readonly bin: string;
	readonly label: string;
	readonly requirement: ToolRequirement;
	readonly role: string;
	readonly env: string | null;
}

/** Tools the kit calls or documents. The Board CLI (`vb`) honors OMP_KIT_BOARD_CLI. */
export const DOCTOR_TOOL_REQUIREMENTS: readonly DoctorToolRequirement[] = [
	{ bin: "gh", label: "gh", requirement: "required", role: "GitHub attestation verification and release metadata", env: null },
	{ bin: "git", label: "git", requirement: "required", role: "version control, release bundle lookup and archive exports", env: null },
	{ bin: "python3", label: "python3", requirement: "required", role: "installer and Python gate members", env: null },
	{ bin: "curl", label: "curl", requirement: "required", role: "installer downloads", env: null },
	{ bin: "bun", label: "bun", requirement: "required", role: "matcher runtime and contributor tests", env: null },
	{ bin: "omp", label: "omp", requirement: "required", role: "OMP-facing verbs and matcher", env: null },
	{ bin: "node", label: "node", requirement: "optional", role: "JavaScript runtime for contributor tooling", env: null },
	{ bin: "tsc", label: "tsc", requirement: "optional", role: "TypeScript type check", env: null },
	{ bin: "vb", label: "vb/Board", requirement: "optional", role: "Board tasks, messages and seat identity", env: "OMP_KIT_BOARD_CLI" },
	{ bin: "docker", label: "docker", requirement: "optional", role: "contributors' pinned shellcheck container", env: null },
	{ bin: "tern", label: "tern", requirement: "optional", role: "terminal host", env: null },
];

export interface ToolInventoryRow {
	readonly bin: string;
	readonly label: string;
	readonly requirement: ToolRequirement;
	readonly optional: boolean;
	readonly role: string;
	readonly command: string;
	readonly env: string | null;
	readonly installed: boolean;
	readonly state: ToolState;
	readonly path: string | null;
	readonly shell_builtin: boolean;
	readonly stack_tier?: string;
}

export interface BoardDetection {
	readonly cli: "vb";
	readonly label: "vb/Board";
	readonly env: "OMP_KIT_BOARD_CLI";
	readonly command: string;
	readonly installed: boolean;
	readonly state: ToolState;
	readonly path: string | null;
}

export interface ToolInventoryFinding {
	readonly component: "tools";
	readonly status: "OK" | "DEGRADED";
	readonly reason: string;
	readonly recommended_action: string;
	readonly evidence: {
		readonly tools: readonly ToolInventoryRow[];
		readonly missing_required: readonly string[];
		readonly missing_optional: readonly string[];
		readonly board: BoardDetection;
	};
}

export function inspectToolInventory(
	stack: Readonly<Record<string, { tier: string }>> = {},
	env: Readonly<Record<string, string | undefined>> = process.env,
): ToolInventoryFinding {
	const pathEnv = env["PATH"] ?? "";
	const rows: ToolInventoryRow[] = [];
	const rowFor = (bin: string, label: string, requirement: ToolRequirement, role: string, envName: string | null, stackTier?: string): ToolInventoryRow => {
		const override = envName === null ? undefined : env[envName];
		const command = typeof override === "string" && override.trim() ? override.trim() : bin;
		const shellBuiltin = SHELL_BUILTINS.has(basename(command));
		const resolved = resolveExecutable(command, { pathEnv });
		return {
			bin, label, requirement, optional: requirement === "optional", role, command, env: envName,
			installed: resolved !== null, state: resolved !== null ? "installed" : "absent", path: resolved,
			shell_builtin: shellBuiltin,
			...(stackTier === undefined ? {} : { stack_tier: stackTier }),
		};
	};
	for (const spec of DOCTOR_TOOL_REQUIREMENTS) rows.push(rowFor(spec.bin, spec.label, spec.requirement, spec.role, spec.env));
	for (const bin of Object.keys(stack).sort()) {
		const tier = stack[bin]!.tier === "core" ? "core" : "optional";
		const requirement: ToolRequirement = tier === "core" ? "required" : "optional";
		rows.push(rowFor(bin, bin, requirement, "Dicklesworthstone stack tool", null, tier));
	}
	rows.sort((left, right) => left.bin.localeCompare(right.bin));
	const missingRequired = rows.filter((row) => row.requirement === "required" && !row.installed).map((row) => row.label);
	const missingOptional = rows.filter((row) => row.requirement === "optional" && !row.installed).map((row) => row.label);
	const boardRow = rows.find((row) => row.bin === "vb" && row.label === "vb/Board")!;
	const board: BoardDetection = {
		cli: "vb", label: "vb/Board", env: "OMP_KIT_BOARD_CLI", command: boardRow.command,
		installed: boardRow.installed, state: boardRow.state, path: boardRow.path,
	};
	const optionalNote = missingOptional.length ? ` Optional tools absent: ${missingOptional.join(", ")}.` : "";
	return {
		component: "tools",
		status: missingRequired.length ? "DEGRADED" : "OK",
		reason: missingRequired.length
			? `${missingRequired.length} required tool(s) absent: ${missingRequired.join(", ")}.${optionalNote}`
			: `All required tools resolved as executables on PATH; ${rows.length} tool(s) inventoried.${optionalNote}`,
		recommended_action: missingRequired.length
			? "Install the missing required tools named in evidence.missing_required (see docs/setup.md)."
			: "None.",
		evidence: { tools: rows, missing_required: missingRequired, missing_optional: missingOptional, board },
	};
}
