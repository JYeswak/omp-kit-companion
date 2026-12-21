import { existsSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { acceptanceShapeOffense, repairAcceptanceShape } from "./bead-acceptance.ts";
import { run } from "./kitlib/run.ts";
import type { CliResult, ParsedCommand } from "./cli.ts";

const MAX_OUTPUT = 16 << 20;

interface RepairBead {
	id: string; acceptance_criteria: string; updated_at: string;
}

function repairBead(value: unknown): RepairBead | null {
	if (value === null || typeof value !== "object" || Array.isArray(value)
		|| typeof value.id !== "string" || typeof value.updated_at !== "string") return null;
	const acceptance = "acceptance_criteria" in value ? value.acceptance_criteria ?? "" : "";
	if (typeof acceptance !== "string") return null;
	return { id: value.id, acceptance_criteria: acceptance, updated_at: value.updated_at };
}

export async function repairAcceptanceShapeBeads(options: {
	project: string; actor: string; apply: boolean; ids?: readonly string[];
}): Promise<{ overall: string; apply: boolean; repairs: Record<string, unknown>[] }> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (typeof value === "string") env[key] = value;
	for (const key of ["BEADS_DB", "BD_DB", "BD_DATABASE", "BEADS_JSONL", "BEADS_CACHE_DIR"]) delete env[key];
	const db = join(options.project, ".beads/beads.db");
	if (!existsSync(db)) throw new Error("ACCSHAPE1_TRACKER_UNAVAILABLE");
	env.BEADS_DB = db;
	const callBr = (args: string[], readOnly: boolean) => run(["br", "--db", join(options.project, ".beads/beads.db"), "--no-auto-import", ...(readOnly ? ["--no-auto-flush"] : []), ...args], {
		cwd: options.project, env, deadline_s: 30, max_output_bytes: MAX_OUTPUT,
	});
	const listed = await callBr(["list", "--all", "--limit", "0", "--json"], true);
	if (listed.rc !== 0 || listed.timed_out || listed.truncated) throw new Error(`ACCSHAPE1_READ_UNAVAILABLE rc=${listed.rc}`);
	let parsed: unknown;
	try { parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(listed.stdout)); }
	catch { throw new Error("ACCSHAPE1_READ_UNAVAILABLE unparsable list"); }
	const raw = Array.isArray(parsed) ? parsed : parsed !== null && typeof parsed === "object" && "issues" in parsed && Array.isArray(parsed.issues) ? parsed.issues : null;
	if (raw === null) throw new Error("ACCSHAPE1_READ_UNAVAILABLE invalid records");
	const beads: RepairBead[] = [];
	for (const row of raw) {
		const bead = repairBead(row);
		if (bead === null) throw new Error("ACCSHAPE1_READ_UNAVAILABLE invalid record");
		beads.push(bead);
	}
	const selected = options.ids === undefined ? beads : beads.filter(bead => options.ids?.includes(bead.id));
	if (options.ids?.some(id => !selected.some(bead => bead.id === id))) throw new Error("ACCSHAPE1_BEAD_UNKNOWN");
	const repairs: Record<string, unknown>[] = [];
	for (const bead of selected) {
		const offense = acceptanceShapeOffense(bead.acceptance_criteria);
		if (offense === null) { repairs.push({ id: bead.id, status: "UNCHANGED", reason: "already-checkbox" }); continue; }
		const repaired = repairAcceptanceShape(bead.acceptance_criteria);
		if (!options.apply) { repairs.push({ id: bead.id, status: "PLANNED", before: bead.acceptance_criteria, after: repaired }); continue; }
		const applied = await callBr(["update", bead.id, "--if-unchanged", bead.updated_at, "--acceptance-criteria", repaired, "--actor", options.actor], false);
		if (applied.rc !== 0 || applied.timed_out || applied.truncated) { repairs.push({ id: bead.id, status: "REFUSED", reason: "conditional-update-refused", rc: applied.rc }); continue; }
		const readback = await callBr(["show", bead.id, "--json"], true);
		let current: unknown = null;
		try { current = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(readback.stdout)); } catch { /* UNVERIFIED */ }
		const decoded = Array.isArray(current) ? current[0] : current;
		const after = decoded !== null && typeof decoded === "object" && "acceptance_criteria" in decoded ? decoded.acceptance_criteria : null;
		repairs.push({ id: bead.id, status: after === repaired ? "APPLIED" : "UNVERIFIED", reason: after === repaired ? "readback-matched" : "readback-mismatch" });
	}
	const outstanding = repairs.some(row => row.status !== "APPLIED" && row.status !== "PLANNED" && row.status !== "UNCHANGED");
	return { overall: options.apply && outstanding ? "FINDINGS" : "OK", apply: options.apply, repairs };
}

export async function beadsRepairAcceptanceShapeCommand(request: ParsedCommand): Promise<CliResult> {
	const projectFlag = request.flags.get("--project"), actorFlag = request.flags.get("--actor"), idsFlag = request.flags.get("--bead");
	const actor = typeof actorFlag === "string" ? actorFlag : process.env.AGENT_NAME ?? "";
	if (!actor.trim()) return { code: 2, data: { overall: "NOT_RUN" }, errors: [{ code: "ACCSHAPE1_ACTOR_REQUIRED", message: "Repair requires an identified non-author actor", remediation: "Pass --actor; no tracker was changed." }], verification: "NOT_RUN" };
	try {
		const result = await repairAcceptanceShapeBeads({ project: realpathSync(typeof projectFlag === "string" ? projectFlag : process.cwd()), actor,
			apply: request.flags.has("--apply"), ...(typeof idsFlag === "string" ? { ids: idsFlag.split("\n") } : {}) });
		return { code: result.overall === "OK" ? 0 : 1, data: result, verification: "UNVERIFIED" };
	} catch (error) {
		return { code: 1, data: { overall: "UNAVAILABLE" }, errors: [{ code: "ACCSHAPE1_REPAIR_UNAVAILABLE", message: error instanceof Error ? error.message : String(error), remediation: "No tracker was changed; retry with a readable tracker." }], verification: "UNVERIFIED" };
	}
}
