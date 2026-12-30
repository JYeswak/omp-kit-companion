import type { CliResult, ParsedCommand } from "./cli.ts";
import { moveScratch, type ScratchMoveDeps } from "./scratch-move.ts";

// DCGMVSCRATCH1 (ompkit-u92eb): subcommand spec and handler kept out of the over-cap cli/commands modules.
export const SCRATCH_MOVE_COMMAND = {
	name: "move",
	description: "Move owned scratch trees into one live owned scratch directory with an in-process same-device rename, verifying the destination .owner capability before and after; refuses git repository sources, sources outside kit scratch/known agent-tmp roots, Joshua-owned paths, symlinks, bad capabilities and cross-device moves",
	usage: "scratch move SRC... --into OWNED_DIR --capability TOKEN",
	argument: "SRC...",
	maxArguments: 64,
	flags: [
		{ name: "--into", value: "DIR", description: "Destination owned scratch directory (live .owner with capability_sha256)" },
		{ name: "--capability", value: "TOKEN", description: "Capability returned by scratch new for the destination directory; OMP_KIT_SCRATCH_CAPABILITY is read when the flag is absent" },
	],
	example: "omp-kit scratch move /repo/var/agent-tmp/exp/c68 --into /repo/var/agent-tmp/retire.123 --capability TOKEN --json",
	runnable: false,
	mutation: true,
	dataSchema: {
		type: "object", required: ["overall", "action", "into", "moved"], properties: {
			overall: { enum: ["CHANGED"] }, action: { enum: ["MOVED"] }, into: { type: "string" },
			moved: { type: "array", items: { type: "string" } }, ownerPid: { type: ["number", "null"] },
		},
	},
} as const;

function refusal(code: string, message: string, remediation: string): CliResult {
	return { code: 2, data: { overall: "NOT_RUN" }, errors: [{ code, message, remediation }], verification: "NOT_RUN" };
}

export function runScratchMoveCommand(request: ParsedCommand, home: string, deps: ScratchMoveDeps): CliResult {
	const intoFlag = request.flags.get("--into");
	if (typeof intoFlag !== "string" || intoFlag === "")
		return refusal("SCRATCH_MOVE_INTO_REQUIRED", "scratch move needs --into OWNED_DIR",
			"Pass the owned scratch directory that will receive the sources: omp-kit scratch move SRC... --into DIR --capability TOKEN; nothing was moved.");
	const sources = request.positionals ?? (typeof request.argument === "string" && request.argument !== "" ? [request.argument] : []);
	if (sources.length === 0)
		return refusal("SCRATCH_MOVE_SOURCE_REQUIRED", "scratch move needs at least one source path",
			"Pass each tree to move before the flags: omp-kit scratch move SRC... --into DIR --capability TOKEN; nothing was moved.");
	const capabilityFlag = request.flags.get("--capability");
	const capability = typeof capabilityFlag === "string" ? capabilityFlag : process.env.OMP_KIT_SCRATCH_CAPABILITY?.trim() || undefined;
	const moved = moveScratch(sources, intoFlag, home, deps, capability ? { capability } : {});
	if (!moved.ok) {
		const remediation = moved.reason === "move-capability-refused"
			? "Pass the capability `scratch new` returned for the destination: --capability TOKEN (or OMP_KIT_SCRATCH_CAPABILITY=TOKEN); nothing was moved."
			: moved.reason === "move-source-git-repo"
				? "Repositories and worktrees stay with Joshua; nothing was moved."
				: "Nothing was moved; pass sources inside a kit scratch or var/agent-tmp root and a live owned destination on the same filesystem.";
		return refusal("SCRATCH_MOVE_REFUSED",
			`scratch move refused: ${moved.reason}${moved.detail ? ` — ${moved.detail}` : ""}`, remediation);
	}
	return { code: 0, data: { overall: "CHANGED", action: "MOVED", into: moved.dir, moved: moved.moved, ownerPid: moved.ownerPid ?? null }, verification: "PERFORMED" };
}
