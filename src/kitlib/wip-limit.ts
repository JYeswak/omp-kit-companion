import { readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

/** WIPLIMIT1 (ompkit-5kon1): the kit's WIP limit, default 5 once this bead ships
 * (J-2026-12-18-54). One reader shared by the claim admission (src/preflight.ts)
 * and the flywheel guard's native claim check (extensions/kit-flywheel-guard.ts),
 * so the two paths can never disagree: project policy (`wip_limit:`) first,
 * then OMP_KIT_WIP_LIMIT, then the default. */
export const WIP_LIMIT_DEFAULT = 5;

type Env = Record<string, string | undefined>;

function parseWipLimit(text: string): number | undefined {
	const match = /^wip_limit:[ \t]*(\d+)[ \t]*$/m.exec(text);
	if (!match) return undefined;
	const value = Number(match[1]);
	return Number.isFinite(value) && value > 0 ? Math.floor(value) : undefined;
}

function override(env: Env): number | undefined {
	const value = Number(env["OMP_KIT_WIP_LIMIT"] ?? "");
	return Number.isFinite(value) && value > 0 ? Math.floor(value) : undefined;
}

/** WIPCLAIM1 (ompkit-md565): the seat's in-progress limit, from the project policy (`wip_limit:`) or OMP_KIT_WIP_LIMIT. */
export async function wipLimit(repo: string, env: Env): Promise<number> {
	return override(env) ?? readPolicyFile(join(repo, ".beads", "policy.yaml")) ?? WIP_LIMIT_DEFAULT;
}

/** WIPLIMIT1 (ompkit-5kon1): the same limit anchored at the tracker's location
 * instead of a repo root, for callers that only know where the tracker lives
 * (a beads.db file or a directory holding .beads). Falls back to an upward
 * search so a session cwd inside the project still finds the project policy. */
export async function wipLimitForTracker(trackerPath: string, env: Env): Promise<number> {
	return override(env) ?? readTrackerPolicy(trackerPath) ?? WIP_LIMIT_DEFAULT;
}

function readPolicyFile(file: string): number | undefined {
	try {
		return parseWipLimit(readFileSync(file, "utf8"));
	} catch { return undefined; }
}

function readTrackerPolicy(trackerPath: string): number | undefined {
	try {
		const dir = statSync(trackerPath).isDirectory()
			? join(trackerPath, ".beads")
			: dirname(trackerPath);
		const direct = readPolicyFile(join(dir, "policy.yaml"));
		if (direct !== undefined) return direct;
		// Upward fallback: at most 4 levels, so a session cwd inside the
		// project still resolves the project policy without escaping far.
		let current = dir;
		for (let depth = 0; depth < 4; depth++) {
			current = dirname(current);
			const found = readPolicyFile(join(current, ".beads", "policy.yaml"));
			if (found !== undefined) return found;
		}
	} catch { /* no readable policy: the documented default applies */ }
	return undefined;
}
