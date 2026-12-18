import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";
import type { PresentationResult } from "./output.ts";

export const PROMPT_NAMES = ["blend", "refine", "polish"] as const;
export type PromptName = (typeof PROMPT_NAMES)[number];

/** Where the kit ships the pinned prompts, relative to the kit root. */
export const PROMPTS_RELATIVE_PATH = join("skills", "jeff-planning-enhanced", "references", "prompts.md");
export const PLAN_PLACEHOLDER = "<PASTE YOUR EXISTING COMPLETE PLAN HERE>";

export type PinnedPrompt = { recorded: string; text: string; addendum?: string };

export function sha256Hex(text: string): string {
	return createHash("sha256").update(text, "utf8").digest("hex");
}

/** PLANNING_PROMPTS_FILE selects another prompts file; the pin still has to hold, so it never loosens the prompt. */
export function promptsPath(kitRoot: string, env: NodeJS.ProcessEnv = process.env): string {
	const override = env.PLANNING_PROMPTS_FILE;
	return override ? resolve(override) : join(kitRoot, PROMPTS_RELATIVE_PATH);
}

/**
 * One `## name` section per prompt: a `sha256:` line, then the pinned prompt alone in the first `text` fence,
 * then an optional addendum in a second fence. The hashed bytes are exactly those between the fence lines.
 */
export function parsePinnedPrompts(markdown: string): Map<string, PinnedPrompt> {
	const sections = new Map<string, PinnedPrompt>();
	const heads = [...markdown.matchAll(/^## (\S+)[ \t]*$/gm)];
	for (const [index, head] of heads.entries()) {
		const body = markdown.slice(head.index! + head[0].length, heads[index + 1]?.index ?? markdown.length);
		const recorded = /^sha256: ([0-9a-f]{64})$/m.exec(body)?.[1];
		const fences = [...body.matchAll(/^```text\n([\s\S]*?)\n```$/gm)].map(match => match[1]!);
		if (recorded === undefined || fences.length === 0) continue;
		sections.set(head[1]!, { recorded, text: fences[0]!, ...(fences[1] !== undefined ? { addendum: fences[1] } : {}) });
	}
	return sections;
}

export type PlanningPromptOptions = {
	kitRoot: string;
	name: string;
	plan?: string;
	competing: readonly string[];
	fleet: boolean;
	out?: string;
	cwd: string;
	env?: NodeJS.ProcessEnv;
};

function refuse(code: string, message: string, remediation: string, exit: 1 | 2 | 3 = 2): PresentationResult {
	return { code: exit, data: { kind: "planning-prompt", overall: "REFUSED", text: message }, errors: [{ code, message, remediation }], verification: "UNVERIFIED" };
}

function readText(path: string, cwd: string): { path: string; text: string } | { error: string } {
	const absolute = resolve(cwd, path);
	try {
		const text = readFileSync(absolute, "utf8");
		return text.trim() === "" ? { error: `${path} is empty` } : { path: absolute, text };
	} catch (error) {
		return { error: `${path} is not readable (${error instanceof Error ? error.message.split(":")[0] : "error"})` };
	}
}

export function runPlanningPrompt(options: PlanningPromptOptions): PresentationResult {
	const { name, cwd } = options;
	if (!PROMPT_NAMES.includes(name as PromptName))
		return refuse("INVALID_VALUE", `Unknown planning prompt: ${name}`, `Use omp-kit planning prompt ${PROMPT_NAMES.join("|")}.`);
	const prompt = name as PromptName;
	if (prompt !== "blend" && options.competing.length)
		return refuse("INVALID_FLAG", "--competing is valid only with the blend prompt", "Use planning prompt blend --competing FILE for each competing plan.");
	if (prompt === "blend" && options.plan !== undefined)
		return refuse("INVALID_FLAG", "--plan is not used by the blend prompt", "The blend prompt goes to the plan's own author; pass the other models' plans with --competing FILE.");
	if (options.fleet && prompt !== "polish")
		return refuse("INVALID_FLAG", `--fleet is valid only with the polish prompt; ${prompt} has no fleet addendum`, "Run planning prompt polish --fleet, or drop --fleet.");
	if (prompt === "refine" && options.plan === undefined)
		return refuse("PLAN_REQUIRED", "The refine prompt embeds the plan; none was given", "Run omp-kit planning prompt refine --plan PLAN.md.");
	if (prompt === "blend" && options.competing.length === 0)
		return refuse("COMPETING_PLANS_REQUIRED", "The blend prompt needs the competing plans; none was given", "Run omp-kit planning prompt blend --competing A.md --competing B.md, one --competing per other model's plan.");

	const file = promptsPath(options.kitRoot, options.env);
	let markdown: string;
	try { markdown = readFileSync(file, "utf8"); }
	catch { return refuse("PROMPTS_UNAVAILABLE", `The pinned prompts file is missing from the kit: ${PROMPTS_RELATIVE_PATH}`, "Reinstall the kit release; the prompts ship in its skills/ tree.", 3); }
	const pinned = parsePinnedPrompts(markdown).get(prompt);
	if (!pinned) return refuse("PROMPTS_UNAVAILABLE", `The pinned prompts file has no ${prompt} prompt`, "Reinstall the kit release.", 3);
	const actual = sha256Hex(pinned.text);
	if (actual !== pinned.recorded)
		return refuse("PROMPT_PIN_MISMATCH", `The ${prompt} prompt no longer matches its recorded sha256 (recorded ${pinned.recorded}, found ${actual})`,
			"Do not use this copy. Reinstall the kit release, or restore the prompt and its sha256 line together.", 1);

	let body = pinned.text;
	let plan: { path: string; sha256: string; bytes: number } | undefined;
	let competing: { path: string; sha256: string; bytes: number }[] = [];
	if (options.plan !== undefined) {
		const read = readText(options.plan, cwd);
		if ("error" in read) return refuse("PLAN_UNREADABLE", read.error, "Pass --plan the markdown plan file to review.");
		plan = { path: read.path, sha256: sha256Hex(read.text), bytes: Buffer.byteLength(read.text) };
		if (prompt === "refine") {
			if (body.split(PLAN_PLACEHOLDER).length !== 2) return refuse("PROMPTS_UNAVAILABLE", "The refine prompt does not hold its plan placeholder exactly once", "Reinstall the kit release.", 3);
			body = body.replace(PLAN_PLACEHOLDER, () => read.text.replace(/\s+$/, ""));
		}
	}
	if (prompt === "blend") {
		const sections: string[] = [];
		for (const [index, path] of options.competing.entries()) {
			const read = readText(path, cwd);
			if ("error" in read) return refuse("PLAN_UNREADABLE", read.error, "Pass each --competing the markdown plan file of one other model.");
			competing.push({ path: read.path, sha256: sha256Hex(read.text), bytes: Buffer.byteLength(read.text) });
			sections.push(`=== Competing plan ${index + 1}: ${basename(read.path)} ===\n${read.text.replace(/\s+$/, "")}`);
		}
		body = `${body}\n\n${sections.join("\n\n")}`;
	}
	if (options.fleet) {
		if (pinned.addendum === undefined) return refuse("PROMPTS_UNAVAILABLE", "The pinned prompts file has no polish fleet addendum", "Reinstall the kit release.", 3);
		body = `${body}\n\n${pinned.addendum}`;
	}

	let out: string | undefined;
	if (options.out !== undefined) {
		out = resolve(cwd, options.out);
		if (!existsSync(dirname(out))) return refuse("OUT_UNWRITABLE", `${options.out} has no parent directory`, "Create the directory, or pick another --out FILE.");
		try { writeFileSync(out, `${body}\n`, { flag: "wx" }); }
		catch (error) {
			const exists = (error as NodeJS.ErrnoException).code === "EEXIST";
			return refuse(exists ? "OUT_EXISTS" : "OUT_UNWRITABLE", exists ? `${options.out} already exists; the prompt command never overwrites` : `${options.out} cannot be written`,
				"Pick a --out path that does not exist yet.");
		}
	}
	return {
		code: 0,
		data: { kind: "planning-prompt", name: prompt, prompt: body, sha256: pinned.recorded, prompt_sha256: sha256Hex(body),
			source: options.env?.PLANNING_PROMPTS_FILE ? "PLANNING_PROMPTS_FILE" : PROMPTS_RELATIVE_PATH,
			fleet_addendum: options.fleet, ...(plan ? { plan } : {}), ...(competing.length ? { competing } : {}), ...(out ? { out } : {}),
			text: out ? `Wrote the ${prompt} prompt to ${out}` : body },
		commands: [`omp-kit planning prompt ${prompt}`], verification: "PERFORMED",
	};
}
