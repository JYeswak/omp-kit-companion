/**
 * `omp-kit planning skills --plan PLAN.md --json` (PLANSKILLS1, ompkit-ilz0d2): split a plan into
 * sections, rank installed skills per section with the same index `skills find` uses, add the
 * always-on families by rule, and write `skills.json` beside the plan. File output and document
 * output are mutually exclusive: the default writes the file and prints only a short report, while
 * `--stdout` prints the document and never touches the file.
 */
import { isAbsolute, resolve } from "node:path";
import type { CliResult, ParsedCommand } from "./cli.ts";
import type { Command, DataSchema } from "./commands.ts";
import { loadIndex, SkillFindError } from "./skill-find.ts";
import { corpusFromIndexEntries, runPlanningSkills, type SkillsRanker } from "./planning-skills.ts";

const planningSkillsData: DataSchema = {
	type: "object", required: ["kind", "overall", "plan", "out", "sections", "findings", "text"], properties: {
		kind: { enum: ["planning-skills"] }, overall: { enum: ["CLEAN", "FINDINGS"] },
		plan: { type: "string" }, out: { type: "string" }, corpus_fingerprint: { type: "string" },
		sections: { type: "number" }, findings: { type: "array" }, text: { type: "string" },
	},
};

export const PLANNING_SKILLS_SUBCOMMAND: Command = {
	name: "skills",
	description: "Match every plan section to the installed skills that solve it, add always-on families by rule, and write skills.json beside the plan for planning score and convert. The default writes the file and prints only a short report; --stdout prints the document instead and never writes the file, so never redirect --json stdout over skills.json — capture with --stdout.",
	usage: "planning skills --plan PATH [--root DIR]... [--refresh] [--stdout] [--json]", flags: [
		{ name: "--plan", value: "PATH", description: "Plan Markdown to split and rank; never modified; skills.json is written beside it" },
		{ name: "--root", value: "DIR", repeatable: true, description: "Index <DIR>/<skill>/SKILL.md directories instead of the same discovery skills find uses" },
		{ name: "--refresh", description: "Rebuild the skill index before ranking" },
		{ name: "--stdout", description: "Print the full skills document to stdout and do not write or truncate skills.json; safe capture is --stdout [--json] > skills.json" },
	],
	example: "omp-kit planning skills --plan PLAN.md --json", runnable: false, dataSchema: planningSkillsData,
};

const refuse = (code: string, message: string, remediation: string, exit: CliResult["code"] = 2): CliResult =>
	({ code: exit, data: { overall: "NOT_RUN" }, errors: [{ code, message, remediation }], verification: "NOT_RUN" });

export async function planningSkillsCommand(request: ParsedCommand): Promise<CliResult> {
	const planFlag = request.flags.get("--plan");
	if (typeof planFlag !== "string" || !planFlag.trim())
		return refuse("INVALID_FLAG", "--plan requires a non-empty Markdown path", "Use omp-kit planning skills --plan PLAN.md --json.");
	const rootFlag = request.flags.get("--root");
	const roots = (typeof rootFlag === "string" ? rootFlag : "").split("\n").filter(Boolean);
	if (roots.some((root) => !isAbsolute(root)))
		return refuse("INVALID_FLAG", "--root must be an absolute directory", "Pass absolute --root directories.");
	try {
		const { index } = await loadIndex({ ...(roots.length ? { roots } : {}), refresh: request.flags.has("--refresh") });
		const corpus = corpusFromIndexEntries(index.entries, { metadata: true });
		const rank: SkillsRanker = (sectionText, heading) =>
			index.search(`${heading}\n${sectionText}`, 10).hits.map((hit) => ({ skill: hit.name, score: hit.score }));
		const planPath = resolve(process.cwd(), planFlag);
		const stdoutOnly = request.flags.has("--stdout");
		const { doc, outPath, findings } = runPlanningSkills({ planPath, corpus, rank, write: !stdoutOnly });
		if (stdoutOnly)
			return { code: 0, rawJson: true, data: doc as unknown as Record<string, unknown>, verification: "PERFORMED" };
		const text = [
			`Planning skills: ${doc.sections.length} section(s) -> ${outPath}`,
			"Corpus fingerprint: " + doc.corpus_fingerprint,
			...(findings.length === 0 ? ["All must-have items covered."]
				: findings.map((finding) => `- ${finding.code}${finding.section_id === null ? "" : " " + finding.section_id}: ${finding.detail}`)),
		].join("\n");
		return {
			code: 0,
			data: { kind: "planning-skills", overall: findings.length === 0 ? "CLEAN" : "FINDINGS", plan: planPath, out: outPath,
				corpus_fingerprint: doc.corpus_fingerprint, sections: doc.sections.length, findings, text },
			verification: "PERFORMED",
		};
	} catch (error) {
		if (error instanceof SkillFindError)
			return refuse(error.code, error.message, "Check omp is on PATH (omp skill list --json), or index a directory with --root.", 3);
		return refuse("PLANNING_SKILLS_FAILED", error instanceof Error ? error.message : String(error), "Check the plan path and skill index, then rerun.", 1);
	}
}
