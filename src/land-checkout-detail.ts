import type { GitResult } from "./land.ts";

/** LANDCHECKOUTSILENT1 (ompkit-4id49): the private exact-parent checkout refusal names its cause. */

/** A git run killed at its deadline reads "git <subcommand> timed out after <deadline> s". */
export function formatSwitchTimeout(result: Pick<GitResult, "subcommand" | "deadlineMs">): string {
	const what = result.subcommand === undefined || result.subcommand === "" ? "git" : `git ${result.subcommand}`;
	const after = result.deadlineMs === undefined ? "" : ` after ${String(result.deadlineMs / 1000)} s`;
	return `${what} timed out${after}`;
}

/** The refusal remediation matches the cause: only an inherited ref lock may mention a lock. */
export function checkoutSwitchRemediation(inheritedOk: boolean, switched: Pick<GitResult, "timedOut"> | null): string {
	if (!inheritedOk) return "Nothing was published. Inspect the refused lock without deleting a canonical Git lock.";
	if (switched !== null && switched.timedOut)
		return "Nothing was published; the private checkout switch exceeded its deadline with hooks already disabled, so retry the land once load settles. Nothing was changed and no cleanup is needed.";
	return "Nothing was published; git's own message is above. Repair the repository and retry; nothing was changed and no cleanup is needed.";
}
