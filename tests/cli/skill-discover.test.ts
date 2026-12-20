import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { SkillIndex, entriesFrom, parseSkillList } from "../../src/skill-find.ts";

test("search indexes the winning provider, not OMP's qualified alias for the shadowed copy", () => {
	const tmp = ownedTmp("skill-discover");
	try {
		const skill = (root: string, name: string, source: string, description: string, extra = "") => {
			const baseDir = join(tmp.path, root, name);
			const filePath = join(baseDir, "SKILL.md");
			mkdirSync(baseDir, { recursive: true });
			writeFileSync(filePath, `---\nname: ${name}\ndescription: ${description}\n${extra}---\n# ${name}\n`);
			return { name, filePath, baseDir, source, description, hide: false };
		};
		const winner = skill(".omp/agent/plugins/review/skills", "invoice-review", "omp-plugins:user", "Reconcile duplicate invoices.");
		const shadowed = skill(".agents/skills", "invoice-review", "agents:user", "Classify zirconium spectra.", "triggers: [unclosed\n");
		const independent = skill(".agents/skills", "orchard-audit", "agents:user", "Count orchard seedlings.");
		// OMP keeps the losing path available by a provider-qualified name and reports the collision separately.
		const native = JSON.stringify({
			skills: [{ ...shadowed, name: `agents/${shadowed.name}`, description: "" }, independent, winner],
			warnings: [
				{ skillPath: shadowed.filePath, message: `name collision: "${winner.name}" from ${shadowed.filePath} differs from ${winner.filePath}; available as "agents/${shadowed.name}"` },
				{ skillPath: independent.filePath, message: "An unrelated skill warning" },
			],
		});
		const { entries } = entriesFrom(parseSkillList(native));
		const index = new SkillIndex(entries);
		expect(index.search("zirconium spectra").hits).toEqual([]);
		expect(index.search("reconcile duplicate invoices").hits.map(hit => hit.name)).toEqual([winner.name]);
		expect(index.search("orchard seedlings").hits.map(hit => hit.name)).toEqual([independent.name]);
	} finally {
		tmp.cleanup();
	}
});
