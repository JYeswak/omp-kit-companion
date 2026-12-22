import { readFileSync } from "node:fs";
import type { CliResult, ParsedCommand } from "./cli.ts";
import { goalSwap } from "./goal-swap.ts";
import { routeSendTarget, ternSendSeat } from "./send.ts";
import { fleetWatchConfigPath, serviceHome } from "./service.ts";

/** GOALSWAP1 (ompkit-u9dmoa): the chief's one native goal swap. */
export async function goalSwapCommand(request: ParsedCommand): Promise<CliResult> {
	try {
		serviceHome();
	} catch {
		return { code: 3, data: { overall: "UNAVAILABLE" },
			errors: [{ code: "HOME_UNAVAILABLE", message: "goal-swap needs an absolute HOME", remediation: "Run with an absolute HOME; nothing was sent." }], verification: "UNVERIFIED" };
	}
	const [session, pane, ...objectiveParts] = (request.argument ?? "").split(" ").filter(part => part !== "");
	if (!session || !pane || objectiveParts.length === 0)
		return { code: 2, data: { overall: "NOT_RUN" }, errors: [{ code: "MISSING_ARGUMENT", message: "goal-swap needs SESSION PANE OBJECTIVE", remediation: "Run omp-kit goal-swap SESSION PANE OBJECTIVE; nothing was sent." }], verification: "NOT_RUN" };
	const route = routeSendTarget(pane);
	if (route.route === "refused")
		return { code: 2, data: { overall: "NOT_RUN" }, errors: [{ code: route.code, message: route.detail, remediation: "Address a Tern seat as tern:<decimal block id> from `tern inspect --json`; nothing was sent." }], verification: "NOT_RUN" };
	if (route.route !== "tern")
		return { code: 2, data: { overall: "NOT_RUN" }, errors: [{ code: "TERN_ROUTE_MISMATCH", message: `${pane} is not a Tern pane; zero sends`, remediation: "Address a Tern seat as tern:<decimal block id>; nothing was sent." }], verification: "NOT_RUN" };
	const flag = (name: string): string | undefined => { const value = request.flags.get(name); return typeof value === "string" ? value : undefined; };
	let config: unknown = null;
	try { config = JSON.parse(readFileSync(fleetWatchConfigPath(serviceHome()), "utf8")); } catch { config = null; }
	const seat = ternSendSeat(config, session, pane, { cwd: flag("--cwd"), ternSession: flag("--tern-session"), windowKey: flag("--window-key") });
	const result = await goalSwap({ seat, objective: objectiveParts.join(" ") });
	if (!result.ok)
		return { code: 1, data: { overall: "REFUSED", session, pane, goal_id: null, objective: null, previous_goal_id: null, session_file: null, code: result.code, detail: result.detail },
			errors: [{ code: result.code, message: result.detail, remediation: result.remediation }], verification: "UNVERIFIED" };
	return { code: 0, data: { overall: "OK", session, pane, goal_id: result.goalId, objective: result.objective, previous_goal_id: result.previousGoalId, session_file: result.sessionFile },
		verification: "PERFORMED" };
}
