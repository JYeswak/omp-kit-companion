/**
 * fleet-list.test.ts (bead ompkit-if8u4m SPAWNCAPOUT1): every extension a policy
 * list names must be a file the release ships. The fleet list kept naming
 * `zeststream-cast-spawn-cap.ts` after that gate was retired, so the next fleet
 * apply would have asked for a file that no longer exists. The same check judges
 * the real lists and a planted name, so a deleted extension can never stay listed.
 */
import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { SHIPPED_ROOTS } from "../scripts/check-flywheel-invariants.ts";

const ROOT = resolve(import.meta.dir, "..");
const POLICIES = ["policy/extensions.json", "policy/extensions-fleet.json"] as const;

export interface ListCoverage {
	ok: boolean;
	missing: string[];
}

/** Every extension entrypoint the release ships: `extensions/*.ts` minus the test files packaging skips. */
export function shippedExtensionFiles(root: string): Set<string> {
	return new Set(
		readdirSync(join(root, "extensions"))
			.filter((entry) => entry.endsWith(".ts") && !entry.endsWith(".test.ts"))
			.map((entry) => `extensions/${entry}`),
	);
}

/** Pure check: a listed name whose file is not shipped is missing. Real and planted lists both run through here. */
export function checkExtensionList(names: readonly string[], shipped: ReadonlySet<string>): ListCoverage {
	const missing = names.filter((name) => !shipped.has(`extensions/${name}`));
	return { ok: missing.length === 0, missing };
}

/** The `extensions` names a policy file lists. */
export function policyNames(root: string, policy: string): string[] {
	let raw: unknown;
	try {
		raw = JSON.parse(readFileSync(join(root, policy), "utf8"));
	} catch (error) {
		throw new Error(`${policy} is not readable JSON: ${String(error)}`);
	}
	if (!raw || typeof raw !== "object" || !("extensions" in raw))
		throw new Error(`${policy} has no extensions list`);
	const { extensions } = raw;
	if (!Array.isArray(extensions) || extensions.length === 0)
		throw new Error(`${policy} has no extensions string list`);
	const names: string[] = [];
	for (const name of extensions) {
		if (typeof name !== "string") throw new Error(`${policy} has a non-string extension name`);
		names.push(name);
	}
	return names;
}

test("control: every policy extension name is a file the release ships", () => {
	// Packaging truth: a name under extensions/ only ships because the root does.
	expect(SHIPPED_ROOTS).toContain("extensions/");
	const shipped = shippedExtensionFiles(ROOT);
	for (const policy of POLICIES) {
		const check = checkExtensionList(policyNames(ROOT, policy), shipped);
		expect({ policy, missing: check.missing }).toEqual({ policy, missing: [] });
		expect(check.ok).toBe(true);
	}
});

test("control: the retired spawn-cap gate is in no policy list", () => {
	for (const policy of POLICIES) expect(policyNames(ROOT, policy)).not.toContain("zeststream-cast-spawn-cap.ts");
});

test("planted: a listed name with no shipped file is refused by the same check", () => {
	const shipped = shippedExtensionFiles(ROOT);
	const planted = [...policyNames(ROOT, "policy/extensions-fleet.json"), "retired-nowhere-gate.ts"];
	const check = checkExtensionList(planted, shipped);
	expect(check.ok).toBe(false);
	expect(check.missing).toEqual(["retired-nowhere-gate.ts"]);
});
