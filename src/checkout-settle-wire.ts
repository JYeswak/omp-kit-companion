import { productionSettleDeps } from "./checkout-settle-broker.ts";
import { settleStampedName, type OwnWorkEntry, type SettleDeps, type SettleOutcome } from "./checkout-settle.ts";

type CheckoutEntry = { name: string; role?: string };

function depsFor(repo: string, env: Record<string, string | undefined> | undefined, injected: SettleDeps | undefined): SettleDeps {
	if (injected !== undefined) return injected;
	return productionSettleDeps({ cwd: repo, home: env?.HOME ?? process.env.HOME ?? "", xdgStateHome: env?.XDG_STATE_HOME });
}

/**
 * EXITCLEAN1 pipeline disposal: settle every replay checkout through owner stamps and verified
 * custody. An unstamped/legacy checkout is retained, never removed by a name-only raw call.
 */
export function settlePipelineReplayCheckouts(input: {
	checkouts: readonly CheckoutEntry[];
	repo: string;
	env?: Record<string, string | undefined>;
	deps?: SettleDeps;
	onEvent?: (message: string) => void;
}): { kept: CheckoutEntry[]; remaining: number; ownWorkList: OwnWorkEntry[] } {
	const deps = depsFor(input.repo, input.env, input.deps);
	const kept: CheckoutEntry[] = [];
	let remaining = 0;
	const ownWorkList: OwnWorkEntry[] = [];
	for (const entry of input.checkouts) {
		if (entry.role !== "replay") { kept.push(entry); continue; }
		const settled = settleStampedName({ name: entry.name, result: "abandoned", deps });
		if (settled === null) {
			kept.push(entry);
			remaining += 1;
			input.onEvent?.(`replay checkout ${entry.name} retained for custody: no owner stamp; raw removal refused`);
			continue;
		}
		if (!settled.ok || !settled.removed) {
			kept.push(entry);
			remaining += 1;
			ownWorkList.push(...settled.own_work_list);
			input.onEvent?.(`replay checkout ${entry.name} retained for custody (${settled.code}): ${settled.own_work_list.length} own-work-list entry(ies)`);
			continue;
		}
		input.onEvent?.(`settled replay checkout ${entry.name} of the old candidate (${settled.code})`);
	}
	return { kept, remaining, ownWorkList };
}

/** Settle one named pipeline checkout; null means no owner stamp, so the caller retains it. */
export async function settlePipelineCheckout(input: { name: string; repo: string; env?: Record<string, string | undefined>; deps?: SettleDeps }): Promise<SettleOutcome | null> {
	const deps = depsFor(input.repo, input.env, input.deps);
	return settleStampedName({ name: input.name, result: "abandoned", deps });
}

/** A `ChildRun`-shaped result for a pipeline removal line: only a verified settlement reports rc 0. */
export async function settlePipelineRemoval(input: { name: string; repo: string; env?: Record<string, string | undefined>; deps?: SettleDeps }): Promise<{ rc: number; stderr: string }> {
	const settled = await settlePipelineCheckout(input);
	if (settled === null) return { rc: 1, stderr: "no owner stamp; checkout retained" };
	if (settled.ok && settled.removed) return { rc: 0, stderr: "" };
	return { rc: 1, stderr: settled.ok ? settled.code : settled.message };
}

/** Same-turn land settlement by exact stamped instance. */
export function settleLandCheckout(input: { repo: string; name: string; env?: Record<string, string | undefined>; deps?: SettleDeps }): SettleOutcome | null {
	const deps = depsFor(input.repo, input.env, input.deps);
	return settleStampedName({ name: input.name, result: "landed", deps });
}
