import { expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const skills = join(resolve(import.meta.dir, "../.."), "skills");
const names = readdirSync(skills, { withFileTypes: true }).filter(entry => entry.isDirectory()).map(entry => entry.name).filter(name => existsSync(join(skills, name, "SKILL.md")));

// A skill's SKILL.md is copied alone to some machines, so a reference it names must ship in its own
// directory, and it must not name another skill's files or tools the kit does not carry.
test("every skills/*/SKILL.md names only references that exist in its own skill directory", () => {
	expect(names.length).toBeGreaterThan(0);
	const missing: string[] = [];
	for (const name of names) {
		const text = readFileSync(join(skills, name, "SKILL.md"), "utf8");
		for (const match of text.matchAll(/references\/[A-Za-z0-9_-][A-Za-z0-9._-]*(?:\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*/g)) {
			const path = match[0].replace(/\.+$/, "");
			if (!existsSync(join(skills, name, path))) missing.push(`${name}: ${path}`);
		}
	}
	expect(missing).toEqual([]);
});

test("no SKILL.md names planning-workflow/, plan_check or plan_gen", () => {
	const hits: string[] = [];
	for (const name of names) {
		const text = readFileSync(join(skills, name, "SKILL.md"), "utf8");
		for (const token of ["planning-workflow/", "plan_check", "plan_gen"]) if (text.includes(token)) hits.push(`${name}: ${token}`);
	}
	expect(hits).toEqual([]);
});
