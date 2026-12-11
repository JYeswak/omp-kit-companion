import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { PacketRole } from "./bead-packet.ts";
import { releaseRoot } from "./paths.ts";

export const UNKNOWN_LAB = "UNKNOWN";
export type LabRules = Record<string, string[]>;
export interface ModelLabs {
	labs: LabRules;
	roles: Partial<Record<PacketRole, string>>;
}

function table(value: unknown): value is Record<string, unknown> {
	return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** config/ is shipped with each release. An explicit missing file has no policy or defaults. */
export function loadModelLabs(override?: string): ModelLabs | null {
	const path = override ?? join(
		import.meta.dir.startsWith("/$bunfs/") ? releaseRoot(process.execPath) : resolve(import.meta.dir, ".."),
		"config", "model-labs.toml",
	);
	let raw: string;
	try { raw = readFileSync(path, "utf8"); } catch (error) {
		if (table(error) && error["code"] === "ENOENT") return null;
		throw error;
	}
	const config: unknown = Bun.TOML.parse(raw);
	if (!table(config) || config["schema_version"] !== 1 || !table(config["labs"])) {
		throw new Error("expected schema_version = 1 and a [labs] table");
	}
	const labs: LabRules = {};
	for (const [lab, patterns] of Object.entries(config["labs"])) {
		if (!/^[a-z0-9][a-z0-9-]*$/.test(lab) || !Array.isArray(patterns) || patterns.length === 0
			|| !patterns.every((pattern): pattern is string => typeof pattern === "string" && pattern.includes("/"))) {
			throw new Error("expected a nonempty list of provider/model globs for each lab");
		}
		labs[lab] = patterns;
	}
	const roles: ModelLabs["roles"] = {};
	if (config["roles"] !== undefined) {
		if (!table(config["roles"])) throw new Error("expected a [roles] table");
		for (const [role, model] of Object.entries(config["roles"])) {
			if ((role !== "builder" && role !== "reviewer" && role !== "verifier") || typeof model !== "string" || !model.trim()) {
				throw new Error("expected builder, reviewer or verifier with a nonempty model list");
			}
			roles[role] = model;
		}
	}
	return { labs, roles };
}

/** Unknown or overlapping matches can never establish a distinct lab. */
export function labOf(model: string, rules: LabRules = loadModelLabs()?.labs ?? {}): string {
	let matched: string | undefined;
	for (const [lab, patterns] of Object.entries(rules)) {
		if (!patterns.some(pattern => new Bun.Glob(pattern).match(model))) continue;
		if (matched !== undefined) return UNKNOWN_LAB;
		matched = lab;
	}
	return matched ?? UNKNOWN_LAB;
}
