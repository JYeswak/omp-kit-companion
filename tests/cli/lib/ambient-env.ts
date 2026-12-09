/**
 * HARNESSENV1 (ompkit-k9fz4): a test never inherits the conveyor configuration of the shell that runs it.
 * A conveyor role's shell carries PIPELINE_OMP and friends (the lane runner exports them), and the pipeline's
 * bin() prefers those over a harness's PATH shims, so an ambient value silently replaces the fakes a test
 * installed (measured 2026-12-09: admit-defer 8/8 clean, 2-8 failures with an ambient PIPELINE_OMP).
 * PIPELINE_MODULE is kept: plant-parent.sh sets it on purpose to point a test at the parent's module.
 */
export function stripAmbientConveyorEnv(env: Record<string, string | undefined>): string[] {
	const removed: string[] = [];
	for (const name of Object.keys(env)) {
		if ((name.startsWith("PIPELINE_") && name !== "PIPELINE_MODULE") || name === "OMP_KIT_BOARD_CLI") {
			delete env[name];
			removed.push(name);
		}
	}
	return removed;
}
