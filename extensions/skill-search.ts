import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import { DEFAULT_LIMIT, MAX_LIMIT, SkillFindError, loadIndex, renderPlain } from "../src/skill-find.ts";
import { hybridSearch, vectorPath } from "../src/skill-embed.ts";
import { logSkillSearch } from "../src/skill-canary.ts";

/** The slice of the host's tool context this tool reads. */
type ToolContext = { sessionManager?: { getSessionId?: () => string } };

/**
 * skill_search: find an installed skill by task. A seat's `<skills>` catalog lists only a small core; every
 * other skill is still loaded and readable through skill://NAME, and this tool is how an agent finds one.
 * Registered `essential` so it is a top-level tool on every seat: a discoverable tool is only mounted as a
 * bash command when `tools.commands` is on, and the finder must not depend on that setting.
 */
export default function skillSearch(pi: ExtensionAPI): void {
	const z = pi.zod;
	let queryLogDropped = 0;
	pi.registerTool({
		name: "skill_search",
		label: "Find a skill",
		description: "Find an installed skill for a task. Returns skill:// URIs ranked by BM25 over every skill's name, description and trigger phrases, including skills not listed in <skills>.\n\n"
			+ "Use it when the task names a domain, tool or workflow and no listed skill clearly fits, and before deciding that no skill applies. Query with the task's own nouns and verbs, not a skill name. "
			+ "Then `read skill://NAME` for the best hit. `no strong match` means only a weak wording overlap: read a hit only if its description fits, otherwise proceed without a skill. Read-only; indexes user-level skills.",
		approval: "read",
		loadMode: "essential",
		readsSkillUris: true,
		parameters: z.object({
			query: z.string().min(2).max(600).describe("The task in a few words: domain, tool, workflow"),
			limit: z.number().int().min(1).max(MAX_LIMIT).optional().describe(`Maximum hits, 1-${MAX_LIMIT}; default ${DEFAULT_LIMIT}`),
		}),
		async execute(_id, { query, limit = DEFAULT_LIMIT }, _signal, _onUpdate, ctx?: ToolContext) {
			try {
				const { index, status } = await loadIndex();
				const { result, embed } = await hybridSearch(index, query, limit, vectorPath(status.cache_path));
				if (await logSkillSearch(query, result, embed.note, ctx?.sessionManager?.getSessionId?.()) === "dropped") queryLogDropped += 1;
				return {
					content: [{ type: "text" as const, text: renderPlain(result, status, embed) }],
					details: { strong: result.strong, hits: result.hits.length, mode: result.mode, embed_ms: embed.ms, source: status.source, reason: status.reason, stale: status.stale, skills: status.skills, query_log_dropped: queryLogDropped },
				};
			} catch (error) {
				throw new Error(error instanceof SkillFindError ? `${error.code}: ${error.message}` : `skill_search failed: ${error instanceof Error ? error.message : String(error)}`);
			}
		},
	});
}
