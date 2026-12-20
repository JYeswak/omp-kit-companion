import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { PAID_SERVICE_URL } from "../../skills/frontend-foundations/scripts/credits.mjs";

// CREDIT1 (ompkit-jh6fwx): the public README credits every third-party tool it tells readers to
// install, names Jeffrey Emanuel and his paid skill service, and every credits row carries an author
// and a source. The tool list a reader can act on is docs/setup.md; both files are grepped.

// Two scopes: the tools README itself tells a reader to install are credited in README's own
// Credits section, and the full tool list in docs/setup.md is credited in docs/credits.md.
const SCOPES = [
	{ commands: "README.md", credits: "README.md" },
	{ commands: "docs/setup.md", credits: "docs/credits.md" },
] as const;
const ALIASES: Record<string, string> = { python: "python3" };
const OURS = "JYeswak";

/** What the two documents tell a reader to install: tool names from package-manager commands, and
 *  the third-party repository URLs they say to build from. */
export function installReferences(text: string): { tools: string[]; repos: string[] } {
	const tools: string[] = [];
	const repos: string[] = [];
	for (const m of text.matchAll(/brew install (?:--cask )?([A-Za-z0-9@/_.-]+)/g)) {
		const formula = m[1];
		tools.push(formula.includes("/") ? formula.slice(formula.lastIndexOf("/") + 1) : formula);
	}
	for (const m of text.matchAll(/\b(?:npm i|npm install|bun add) ([A-Za-z0-9@/_.-]+)/g)) tools.push(m[1]);
	if (/bun install/.test(text)) tools.push("bun");
	for (const m of text.matchAll(/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)/g)) {
		const repo = m[2].replace(/\.git$/, "");
		if (m[1] !== OURS) repos.push(`https://github.com/${m[1]}/${repo}`);
	}
	return { tools: [...new Set(tools.map((t) => ALIASES[t] ?? t))].sort(), repos: [...new Set(repos)].sort() };
}

/** The tools docs/setup.md's table lists (its first column), independent of how each is installed. */
export function setupTools(doc: string): string[] {
	return [...new Set([...doc.matchAll(/^\| `([^`]+)` \|/gm)].map((m) => m[1]))].sort();
}

function creditsSection(doc: string): string {
	const start = doc.search(/^## Credits$/m);
	if (start === -1) return "";
	const rest = doc.slice(start + "## Credits".length);
	const end = rest.search(/^## /m);
	return end === -1 ? rest : rest.slice(0, end);
}

/** Every problem with the credits list, checked against the install commands in the same tree. */
export function creditsProblems(read: (rel: string) => string): string[] {
	const problems: string[] = [];
	const readme = read("README.md");
	const readmeCredits = creditsSection(readme);
	if (!readmeCredits.trim()) return ["README.md has no ## Credits section"];
	for (const needle of ["Jeffrey Emanuel", "Dicklesworthstone", PAID_SERVICE_URL]) {
		if (!readmeCredits.includes(needle)) problems.push(`README.md Credits does not name ${JSON.stringify(needle)}`);
	}
	for (const scope of SCOPES) {
		const section = scope.credits === "README.md" ? readmeCredits : read(scope.credits);
		if (!section.trim()) { problems.push(`${scope.credits} has no ## Credits section`); continue; }
		const { tools, repos } = installReferences(read(scope.commands));
		for (const tool of tools) {
			if (!new RegExp("`" + tool.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "`").test(section)) {
				problems.push(`${scope.credits} does not credit ${tool}, which an install command in ${scope.commands} names`);
			}
		}
		for (const repo of repos) {
			if (!section.includes(repo)) problems.push(`${scope.credits} does not name ${repo}, which ${scope.commands} says to build from`);
		}
		const rows = section.split("\n").filter((line) => line.startsWith("| `") && line.endsWith("|"));
		const credited = new Set(rows.map((line) => line.slice(1, -1).split("|")[0].trim().replace(/`/g, "")));
		for (const row of rows) {
			const cells = row.slice(1, -1).split("|").map((c) => c.trim());
			const tool = cells[0].replace(/`/g, "");
			if (cells.length !== 4) { problems.push(`credits row ${tool} does not have tool/author/use/source cells`); continue; }
			// Every row — installed or not — names a real author and a real source URL; a description
			// in the author cell or a "no kit install" note in the source cell is not a credit.
			if (!cells[1] || /no kit install|bring your own|not shipped|its own install|own install|—/i.test(cells[1])) {
				problems.push(`credits row ${tool} names no author`);
			}
			if (!/^<?https?:\/\/[^\s>]+>?$/.test(cells[3])) problems.push(`credits row ${tool} names no source URL`);
		}
		// Every tool docs/setup.md lists is in the credits, whether or not an install command mentions it:
		// `omp` and Tern have their own installers, so only this row-by-row join catches them.
		for (const tool of scope.credits === "README.md" ? [] : setupTools(read("docs/setup.md"))) {
			if (!credited.has(tool)) problems.push(`${scope.credits} has no credits row for ${tool}, which docs/setup.md lists`);
		}
		if (scope.credits !== "README.md" && rows.length < tools.length) {
			problems.push(`${scope.credits} has ${rows.length} credited rows for ${tools.length} installed tools`);
		}
	}
	return problems;
}

const readShipped = (rel: string) => readFileSync(new URL(`../../${rel}`, import.meta.url), "utf8");

test("CREDIT1-readme-credits: every install command is credited, with an author and a source", () => {
	expect(creditsProblems(readShipped)).toEqual([]);
});

test("CREDIT1-readme-credits-refuses: a dropped row, a bare author cell and a missing paid service are refused by name", () => {
	const dropped = creditsProblems((rel) => (rel === "docs/credits.md" ? readShipped(rel).replace(/^\| `ntm` \|.*$/m, "") : readShipped(rel)));
	expect(dropped.some((p) => p.includes("does not credit ntm"))).toBe(true);
	const noAuthor = creditsProblems((rel) => (rel === "docs/credits.md" ? readShipped(rel).replace(/^\| `dcg` \| [^|]+ \|/m, "| `dcg` |  |") : readShipped(rel)));
	expect(noAuthor.some((p) => p.includes("credits row dcg names no author"))).toBe(true);
	const noService = creditsProblems((rel) => readShipped(rel).split(PAID_SERVICE_URL).join("our site"));
	expect(noService.some((p) => p.includes("jeffreys-skills.md"))).toBe(true);
	const noSection = creditsProblems((rel) => (rel === "README.md" ? "# x\n\n## License\n\nMIT" : readShipped(rel)));
	expect(noSection).toEqual(["README.md has no ## Credits section"]);
	const noRepo = creditsProblems((rel) => (rel === "docs/credits.md" ? readShipped(rel).replaceAll("https://github.com/Dicklesworthstone/frankenterm", "https://example.invalid/ft") : readShipped(rel)));
	expect(noRepo.some((p) => p.includes("frankenterm"))).toBe(true);
	// Missing author or source on a row that still exists must fail, not only a missing row.
	const noAuthor2 = creditsProblems((rel) => (rel === "docs/credits.md" ? readShipped(rel).replace(/^\| `slb` \| [^|]+ \|/m, "| `slb` |  |") : readShipped(rel)));
	expect(noAuthor2.some((p) => p.includes("credits row slb names no author"))).toBe(true);
	const descriptiveAuthor = creditsProblems((rel) => (rel === "docs/credits.md" ? readShipped(rel).replace(/^\| `ntm` \| [^|]+ \|/m, "| `ntm` | its own install, not shipped by this kit |") : readShipped(rel)));
	expect(descriptiveAuthor.some((p) => p.includes("credits row ntm names no author"))).toBe(true);
	const noSource2 = creditsProblems((rel) => (rel === "docs/credits.md" ? readShipped(rel).replace("| <https://github.com/Dicklesworthstone/ntm> |", "| no kit install; bring your own |") : readShipped(rel)));
	expect(noSource2.some((p) => p.includes("credits row ntm names no source URL"))).toBe(true);
	// omp and Tern are authored and sourced exactly (J-2026-12-18-43 names both).
	const host = (tool: string) => readShipped("docs/credits.md").split("\n").find((line) => line.startsWith(`| \`${tool}\` |`)) ?? "";
	expect(host("omp")).toContain("| can1357 / oh-my-pi |");
	expect(host("omp")).toContain("<https://github.com/can1357/oh-my-pi>");
	expect(host("tern")).toContain("| Stencil (stencil-hq) |");
	expect(host("tern")).toContain("<https://github.com/stencil-hq/tern-sdk>");
	// A host the kit never installs (omp, Tern) still needs its row: dropping one must fail by name.
	const noHost = creditsProblems((rel) => (rel === "docs/credits.md" ? readShipped(rel).replace(/^\| `omp` \|.*$/m, "") : readShipped(rel)));
	expect(noHost.some((p) => p.includes("no credits row for omp"))).toBe(true);
	const noTern = creditsProblems((rel) => (rel === "docs/credits.md" ? readShipped(rel).replace(/^\| `tern` \|.*$/m, "") : readShipped(rel)));
	expect(noTern.some((p) => p.includes("no credits row for tern"))).toBe(true);
	// The README scope too: a runtime the README tells you to install but does not credit.
	const noRuntime = creditsProblems((rel) => (rel === "README.md" ? readShipped(rel).replace("`bun` (Oven), `git` and\n`curl`", "its runtimes") : readShipped(rel)));
	expect(noRuntime.some((p) => p.includes("README.md does not credit bun"))).toBe(true);
});

test("CREDIT1-install-commands: the grep sees brew taps, repo URLs and runtimes, so an empty set is not a false pass", () => {
	expect(installReferences("brew install dicklesworthstone/tap/br\nbrew install python\nbun install\nbuilt from github.com/Dicklesworthstone/giil"))
		.toEqual({ tools: ["br", "bun", "python3"], repos: ["https://github.com/Dicklesworthstone/giil"] });
	// The row join sees a host the kit never installs, so an empty setupTools set cannot pass for coverage.
	expect(setupTools("| `omp` | required | x |\n| `br` | core | y |")).toEqual(["br", "omp"]);
});
