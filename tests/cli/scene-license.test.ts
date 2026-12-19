import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
// Loaded at runtime so scripts/plant-parent.sh can substitute the parent manifest through SCENE_LICENSE_MANIFEST.
const { PACKAGE_FILES } = (await import(process.env.SCENE_LICENSE_MANIFEST ?? "../../scripts/package-release.ts")) as { PACKAGE_FILES: string[] };

function sceneLicenseProblems(manifestFiles: string[], read: (rel: string) => string): string[] {
	const problems: string[] = [];
	const licensePath = "scripts/site/scenes/LICENSE";
	if (!manifestFiles.includes(licensePath)) {
		problems.push(`${licensePath} is not listed in the release package manifest`);
	} else {
		const license = read(licensePath);
		for (const needle of ["OpenAI/Anthropic Rider", "Restricted Parties", "Copyright (c) 2026 Jeffrey Emanuel"]) {
			if (!license.includes(needle)) problems.push(`${licensePath} is missing ${JSON.stringify(needle)}`);
		}
	}
	for (const rel of manifestFiles) {
		if (!rel.startsWith("scripts/site/scenes/")) continue;
		if (rel.endsWith(".mjs") || rel === "scripts/site/scenes/client.js") {
			if (!read(rel).includes("./LICENSE in this directory")) problems.push(`${rel} lacks the ./LICENSE notice`);
		}
	}
	const bundle = read("scripts/site/scenes/client.iife.js");
	if (!bundle.startsWith("/*!")) problems.push("scripts/site/scenes/client.iife.js does not start with a legal comment");
	if (!bundle.includes("Restricted Parties")) problems.push("scripts/site/scenes/client.iife.js does not embed the license text");
	return problems;
}

const readShipped = (rel: string) => readFileSync(new URL(`../../${rel}`, import.meta.url), "utf8");

test("scene-license-ships: the release carries the scene source license and every derived file names it", () => {
	expect(sceneLicenseProblems(PACKAGE_FILES, readShipped)).toEqual([]);
});

test("scene-license-refuses: a manifest without the license or a port without its notice is refused by name", () => {
	const unnamed = sceneLicenseProblems(PACKAGE_FILES.filter((f) => f !== "scripts/site/scenes/LICENSE"), readShipped);
	expect(unnamed.some((p) => p.includes("scripts/site/scenes/LICENSE"))).toBe(true);
	const stripped = sceneLicenseProblems(PACKAGE_FILES, (rel) => {
		if (rel !== "scripts/site/scenes/hex.mjs") return readShipped(rel);
		return readShipped(rel).split("\n").filter((line) => !line.includes("./LICENSE in this directory")).join("\n");
	});
	expect(stripped.some((p) => p.includes("hex.mjs"))).toBe(true);
});
