import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const ROOT = join(import.meta.dir, "../../src");
const RETIRED: Record<string, true> = { send: true, "send-payload-guard": true, "tern-ref": true, "tern-window": true };
const IMPORT = /from\s+["']([^"']+)["']/g;

function sources(dir: string): string[] {
	const out: string[] = [];
	for (const name of readdirSync(dir)) {
		const path = join(dir, name);
		if (statSync(path).isDirectory()) out.push(...sources(path));
		else if (name.endsWith(".ts")) out.push(path);
	}
	return out;
}

test("RIPSEND1 planted negative: no src file imports the retired send surface", () => {
	const offenders: string[] = [];
	for (const file of sources(ROOT)) {
		const text = readFileSync(file, "utf8");
		for (const match of text.matchAll(IMPORT)) {
			const base = match[1]!.replace(/\.ts$/, "").split("/").at(-1);
			if (base !== undefined && RETIRED[base] === true) offenders.push(`${file}: ${match[1]}`);
		}
	}
	expect(offenders).toEqual([]);
});
