import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";

const root = resolve(import.meta.dir, "../..");
const README = join(root, "README.md");
const setup = readFileSync(join(root, "docs/setup.md"), "utf8");
const prerequisites = "- **For your first rule check:**";
const proofCommand = 'omp-kit test --rules "$PWD/rules" --cases "$PWD/cases.tsv" --json';
const bootstrapUrl = "https://raw.githubusercontent.com/JYeswak/omp-kit-companion/main/installer/get.sh";

function assertGuide(path: string) {
	const readme = readFileSync(path, "utf8");
	const installation = readme.split("## Installation\n")[1]?.split("### 2.")[0];
	if (!installation) throw new Error("Installation entry is missing");
	const installHead = installation.indexOf("### 1.");
	const proofHead = installation.indexOf("#### First rule check");
	const bits = installation.slice(0, installHead);
	const bun = bits.split(prerequisites)[1];
	if (!bun?.includes("`bun --version`") || !bun.includes("$HOME/.bun/bin") || !bun.includes("https://bun.sh/docs/installation"))
		throw new Error("README must explain Bun and PATH recovery before the first check");
	expect(bun).toContain("`omp --version`");
	for (const tool of ["curl", "python3", "git", "gh"]) expect(bits).toContain(`\`${tool} --version\``);
	expect(bits).toContain("installed, not logged in");
	expect(bits).toContain("[docs/setup.md](docs/setup.md)");
	const bootstraps = readme.split("```sh\n").slice(1).map(section => section.split("\n```")[0]).filter(block => block?.includes(bootstrapUrl));
	expect(bootstraps).toHaveLength(2);
	expect(bootstraps[0]).toBe(bootstraps[1]);
	expect(bootstraps[0]).toContain('&& test -n "$bootstrap" && printf');
	expect(installHead).toBeGreaterThan(0);
	expect(proofHead).toBeGreaterThan(installHead);
	const proof = installation.slice(proofHead);
	const fetch = proof.indexOf("https://raw.githubusercontent.com/JYeswak/omp-kit-companion/$tag/examples/first-check");
	expect(proof.indexOf("omp-kit --version")).toBeLessThan(fetch);
	expect(fetch).toBeGreaterThan(proof.indexOf('export PATH="$HOME/.local/opt/omp-kit/bin:$PATH"'));
	expect(proof).toContain("rules/kit-close-needs-evidence.md e13e350b04e5befc21635cc09695f9279ba1bd2d0fc25911ef3e02c4b2ee1fa0");
	expect(proof).toContain("cases.tsv b77f2105c967c732effd6bf78050dab2a3a3566e3dc999cc7a6a7e350c5db76f");
	expect(proof.indexOf(proofCommand)).toBeGreaterThan(proof.indexOf("invalid handout bytes"));
	expect(proof).toContain("`fire`");
	expect(proof).toContain("`quiet`");
	expect(proof).toContain("docs/omp-source-cache.md");
	expect(installation).not.toContain("gh auth login");
	expect(installation).not.toContain("GH_TOKEN");
	expect(setup).toContain("## Manual install");
	expect(setup).toContain("../README.md#first-rule-check");
}

test("HG-P1 README entry exposes prerequisites install and pinned proof", () => {
	assertGuide(README);
});

test("HG-N1 omitting Bun fails the README prerequisite contract", () => {
	const scratch = ownedTmp("outsider-guide");
	try {
		const path = join(scratch.path, "README.md");
		const readme = readFileSync(README, "utf8");
		const start = readme.indexOf(prerequisites);
		const end = readme.indexOf("\n\n", start);
		expect(start).toBeGreaterThan(0);
		expect(end).toBeGreaterThan(start);
		writeFileSync(path, readme.slice(0, start) + readme.slice(end));
		expect(() => assertGuide(path)).toThrow("README must explain Bun and PATH recovery before the first check");
		assertGuide(README);
	} finally { scratch.cleanup(); }
});
