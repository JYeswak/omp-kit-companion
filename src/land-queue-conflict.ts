import type { CliResult } from "./cli.ts";

/** RESERVELITE1: a merge-queue conflict ends as LAND_QUEUE_REBASE_CONFLICT naming the files; plain exact-parent keeps its code. */
export function queueRebaseRefusal(refusal: CliResult): CliResult {
	const first = refusal.errors?.[0];
	if (first?.code !== "LAND_EXACT_PARENT_REBASE_CONFLICT") return refusal;
	return { ...refusal, errors: [{ ...first, code: "LAND_QUEUE_REBASE_CONFLICT" }, ...(refusal.errors ?? []).slice(1)] };
}
