/**
 * `omp-kit prior-art search <bead>` and `omp-kit prior-art blind <bead>`
 * (PRIORARTPROOF1, ompkit-p153u): run the bounded prior-art search battery
 * from the bead's title and WHAT/WHY (or a stripped brief for a blind second
 * search), then post the tamper-evident receipt comment on the bead.
 */
import { join, resolve } from "node:path";
import type { CliResult, ParsedCommand } from "./cli.ts";
import type { Command, DataSchema } from "./commands.ts";
import { defaultPriorArtExec, formatPriorArtReceiptComment, postPriorArtReceipt, runPriorArtSearch, type PriorArtMiss } from "./prior-art-proof.ts";

const receiptData: DataSchema = {
	type: "object",
	required: ["kind", "bead", "receipt_id", "sha256", "sources", "queries", "comment", "text"],
	properties: {
		kind: { enum: ["prior-art-receipt"] },
		bead: { type: "string" },
		receipt_id: { type: "string" },
		sha256: { type: "string" },
		actor: { type: "string" },
		mode: { enum: ["search", "blind"] },
		sources: { type: "array" },
		queries: { type: "array" },
		misses: { type: "array" },
		comment: { type: "string" },
		text: { type: "string" },
	},
};

const commonFlags = [
	{ name: "--actor", value: "NAME", description: "Seat that writes the receipt comment; defaults to AGENT_NAME" },
	{ name: "--project", value: "PATH", description: "Project root whose tracker is read and posted; defaults to the current directory" },
];

export const PRIOR_ART_SEARCH_SUBCOMMAND: Command = {
	name: "search",
	description: "Run the bounded prior-art search battery from the bead's title, WHAT/WHY and author terms, and post a sha256-sealed receipt comment (sources, queries, hit counts, top hits, time) on the bead",
	usage: "prior-art search BEAD [--term TERM]... [--actor NAME] [--project PATH] [--json]",
	argument: "BEAD",
	flags: [
		...commonFlags,
		{ name: "--term", value: "TERM", repeatable: true, description: "Author-added search term; repeat for more terms" },
	],
	example: "omp-kit prior-art search ompkit-abc --actor Builder --json",
	runnable: false,
	dataSchema: receiptData,
};

export const PRIOR_ART_BLIND_SUBCOMMAND: Command = {
	name: "blind",
	description: "Run a blind second search from the title and WHAT/WHY only by a non-author agent, then post a receipt listing the ADOPT/EXTEND candidates the author missed",
	usage: "prior-art blind BEAD [--miss DECISION:CANDIDATE]... [--actor NAME] [--project PATH] [--json]",
	argument: "BEAD",
	flags: [
		...commonFlags,
		{ name: "--miss", value: "DECISION:CANDIDATE", repeatable: true, description: "A candidate the author missed: ADOPT:candidate or EXTEND:candidate; repeat for each" },
	],
	example: "omp-kit prior-art blind ompkit-abc --actor Reviewer --miss 'ADOPT:ovnfs prune --idle' --json",
	runnable: false,
	dataSchema: receiptData,
};

export const PRIOR_ART_COMMAND: Command = {
	name: "prior-art",
	description: "Prior-art search receipts: run the bounded battery from a bead's title/WHAT/WHY, post a sha256-sealed receipt, and run a non-author blind second search before BUILD or large EXTEND claims",
	usage: "prior-art search|blind BEAD [FLAGS]",
	flags: [],
	example: "omp-kit prior-art search ompkit-abc --actor Builder --json",
	runnable: false,
	subcommands: [PRIOR_ART_SEARCH_SUBCOMMAND, PRIOR_ART_BLIND_SUBCOMMAND],
};

const refuse = (code: string, message: string, remediation: string, exit: CliResult["code"] = 2): CliResult =>
	({ code: exit, data: { overall: "NOT_RUN" }, errors: [{ code, message, remediation }], verification: "NOT_RUN" });

function splitFlagList(value: string | true | undefined): string[] {
	return typeof value === "string" ? value.split("\n").map(item => item.trim()).filter(Boolean) : [];
}

function parseMisses(raw: string[]): PriorArtMiss[] | string {
	const misses: PriorArtMiss[] = [];
	for (const item of raw) {
		const separator = item.indexOf(":");
		if (separator < 0) return `miss "${item}" must be DECISION:CANDIDATE`;
		const decision = item.slice(0, separator).trim().toUpperCase();
		const candidate = item.slice(separator + 1).trim();
		if ((decision !== "ADOPT" && decision !== "EXTEND") || !candidate) return `miss "${item}" must be ADOPT:candidate or EXTEND:candidate`;
		misses.push({ id: `miss-${misses.length + 1}`, decision: decision as "ADOPT" | "EXTEND", candidate });
	}
	return misses;
}

async function readBead(project: string, bead: string, env: Record<string, string | undefined>): Promise<{ title: string; description: string } | string> {
	const exec = defaultPriorArtExec(env);
	const result = await exec(["br", "--db", join(project, ".beads", "beads.db"), "show", bead, "--json"], { cwd: project, deadlineS: 15 });
	if (result.timed_out) return "br show timed out";
	if (result.rc !== 0) return (result.stderr || result.stdout || `br show exited ${String(result.rc)}`).trim().slice(0, 300);
	try {
		const parsed: unknown = JSON.parse(result.stdout);
		const row = Array.isArray(parsed) ? parsed[0] : parsed;
		if (!row || typeof row !== "object" || Array.isArray(row)) return "br show returned no bead object";
		const record = row as Record<string, unknown>;
		const title = typeof record.title === "string" ? record.title : "";
		const description = typeof record.description === "string" ? record.description : "";
		if (!title.trim()) return "bead has no title to search from";
		return { title, description };
	} catch {
		return "br show did not return JSON";
	}
}

export async function priorArtSearchCommand(request: ParsedCommand): Promise<CliResult> {
	const bead = (request.argument ?? "").trim();
	if (!bead) return refuse("MISSING_ARGUMENT", "prior-art search needs a bead id", "Use omp-kit prior-art search BEAD --json.");
	const projectFlag = request.flags.get("--project");
	const project = typeof projectFlag === "string" && projectFlag.trim() ? resolve(projectFlag.trim()) : process.cwd();
	const actorFlag = request.flags.get("--actor");
	const actor = typeof actorFlag === "string" && actorFlag.trim() ? actorFlag.trim() : (process.env.AGENT_NAME ?? "").trim();
	if (!actor) return refuse("MISSING_ACTOR", "prior-art search needs a receipt author", "Pass --actor NAME (or set AGENT_NAME) so the receipt names the seat that ran the search.");
	const terms = splitFlagList(request.flags.get("--term"));
	const env = process.env as Record<string, string | undefined>;
	const loaded = await readBead(project, bead, env);
	if (typeof loaded === "string") return refuse("BEAD_UNREADABLE", `cannot read ${bead}: ${loaded}`, `Check the tracker and bead id, then rerun omp-kit prior-art search ${bead}.`, 3);
	const receipt = await runPriorArtSearch({ bead, title: loaded.title, description: loaded.description, actor, cwd: project, terms, env });
	const posted = await postPriorArtReceipt({ cwd: project, bead, actor, receipt, env });
	if (!posted.ok) return refuse("RECEIPT_POST_FAILED", `could not post receipt comment on ${bead}: ${posted.error ?? "unknown"}`, "Restore the tracker write path and rerun the search; no receipt was recorded.", 1);
	const okCount = receipt.sources.filter(source => source.status === "ok").length;
	const emptyCount = receipt.sources.filter(source => source.status === "empty").length;
	const failedCount = receipt.sources.filter(source => source.status === "failed").length;
	const text = [
		`Prior-art receipt ${receipt.receipt_id} posted on ${bead} by ${actor}`,
		`sha256=${receipt.sha256}`,
		`queries=${receipt.queries.length} sources=${receipt.sources.length} ok=${okCount} empty=${emptyCount} failed=${failedCount}`,
		`comment=${formatPriorArtReceiptComment(receipt)}`,
	].join("\n");
	return {
		code: 0,
		data: {
			kind: "prior-art-receipt", bead, mode: "search", actor, receipt_id: receipt.receipt_id,
			sha256: receipt.sha256, queries: receipt.queries, sources: receipt.sources,
			comment: formatPriorArtReceiptComment(receipt), text,
		},
		verification: "PERFORMED",
	};
}

export async function priorArtBlindCommand(request: ParsedCommand): Promise<CliResult> {
	const bead = (request.argument ?? "").trim();
	if (!bead) return refuse("MISSING_ARGUMENT", "prior-art blind needs a bead id", "Use omp-kit prior-art blind BEAD --actor NAME --json.");
	const projectFlag = request.flags.get("--project");
	const project = typeof projectFlag === "string" && projectFlag.trim() ? resolve(projectFlag.trim()) : process.cwd();
	const actorFlag = request.flags.get("--actor");
	const actor = typeof actorFlag === "string" && actorFlag.trim() ? actorFlag.trim() : (process.env.AGENT_NAME ?? "").trim();
	if (!actor) return refuse("MISSING_ACTOR", "prior-art blind needs the non-author seat's name", "Pass --actor NAME (or set AGENT_NAME); a blind receipt is refused when written by the claimant.");
	const misses = parseMisses(splitFlagList(request.flags.get("--miss")));
	if (typeof misses === "string") return refuse("INVALID_FLAG", misses, "Use --miss ADOPT:candidate or --miss EXTEND:candidate.");
	const env = process.env as Record<string, string | undefined>;
	const loaded = await readBead(project, bead, env);
	if (typeof loaded === "string") return refuse("BEAD_UNREADABLE", `cannot read ${bead}: ${loaded}`, `Check the tracker and bead id, then rerun omp-kit prior-art blind ${bead}.`, 3);
	const receipt = await runPriorArtSearch({ bead, title: loaded.title, description: loaded.description, actor, cwd: project, kind: "blind", misses, env });
	const posted = await postPriorArtReceipt({ cwd: project, bead, actor, receipt, env });
	if (!posted.ok) return refuse("RECEIPT_POST_FAILED", `could not post blind receipt comment on ${bead}: ${posted.error ?? "unknown"}`, "Restore the tracker write path and rerun the blind search; no receipt was recorded.", 1);
	const okCount = receipt.sources.filter(source => source.status === "ok").length;
	const emptyCount = receipt.sources.filter(source => source.status === "empty").length;
	const failedCount = receipt.sources.filter(source => source.status === "failed").length;
	const text = [
		`Blind prior-art receipt ${receipt.receipt_id} posted on ${bead} by ${actor}`,
		`sha256=${receipt.sha256} misses=${receipt.misses.length}`,
		`queries=${receipt.queries.length} sources=${receipt.sources.length} ok=${okCount} empty=${emptyCount} failed=${failedCount}`,
		`comment=${formatPriorArtReceiptComment(receipt)}`,
	].join("\n");
	return {
		code: 0,
		data: {
			kind: "prior-art-receipt", bead, mode: "blind", actor, receipt_id: receipt.receipt_id,
			sha256: receipt.sha256, queries: receipt.queries, sources: receipt.sources,
			misses: receipt.misses ?? [], comment: formatPriorArtReceiptComment(receipt), text,
		},
		verification: "PERFORMED",
	};
}
