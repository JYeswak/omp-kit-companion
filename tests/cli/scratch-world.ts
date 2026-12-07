// ompkit-ysf2y SCRATCHTESTMOUNT1: where scratch test worlds live. A world derived from the enclosing repo sits on the
// ovnfs mount inside a conveyor checkout, where the checkout-to-source redirect (LANDCWD1) relocates explicit roots
// and the exclusive staging rename that --now retirement needs is unsupported. Worlds go on the fleet test temp
// base instead: outside every git tree, on a local filesystem. SCRATCH_TEST_WORLD_BASE overrides it (read at call
// time) so scratch-world.test.ts can point the guard at a bad base.
import { mkdirSync, realpathSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fleetTestTmpBase } from "../../src/scratch.ts";

export function worldBase(): string {
	const override = process.env.SCRATCH_TEST_WORLD_BASE;
	const base = override !== undefined && override !== "" ? resolve(override) : fleetTestTmpBase();
	mkdirSync(base, { recursive: true });
	return realpathSync(base);
}

/**
 * An isolated world repo under the world base: `<world>/var/agent-tmp` is the scratch root an owner record's `repo`
 * must name for ownerMatchesScratchRoot. The directory is removed on process exit; tests that want it gone sooner
 * call `remove()`.
 */
export function makeWorldRepo(label: string): { repo: string; agentTmp: string; remove: () => void } {
	const owned = ownedTmp(label, { root: worldBase() });
	const agentTmp = join(owned.path, "var", "agent-tmp");
	mkdirSync(agentTmp, { recursive: true });
	return { repo: realpathSync(owned.path), agentTmp: join(realpathSync(owned.path), "var", "agent-tmp"), remove: () => owned.cleanup() };
}
