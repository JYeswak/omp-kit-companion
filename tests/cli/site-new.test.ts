import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { runSync } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { renderSite } from "../../scripts/site/render.mjs";
import { runChecks } from "../../scripts/site/check.mjs";

const ARCHETYPES = ["hero", "opener", "claim", "instrument_section", "compare", "ledger", "gallery", "close"];

type Section = Record<string, unknown>;
type Content = { scaffold?: unknown; sections: Section[]; [key: string]: unknown };

function scaffold(archetype: string, dir: string): Content {
	const out = join(dir, `${archetype}.json`);
	const r = runSync([process.execPath, "scripts/site/new.mjs", archetype, out], { cwd: process.cwd(), deadline_s: fixtureDeadlineS(120) });
	expect(r.rc).toBe(0);
	return JSON.parse(readFileSync(out, "utf8")) as Content;
}

// Replace every __slot__ value with a plain value, the way an author fills a scaffold.
function fill(x: unknown): unknown {
	if (Array.isArray(x)) return x.map(fill);
	if (x && typeof x === "object") {
		return Object.fromEntries(
			Object.entries(x as Record<string, unknown>)
				.filter(([k]) => k !== "note")
				.map(([k, v]) => [k, fill(v)]),
		);
	}
	if (typeof x === "string") return x.replace(/__[^_]+(?:_[^_]+)*__/g, (m) => m.slice(2, -2).replace(/_/g, " "));
	return x;
}

describe("site new scaffold round trip", () => {
	test("every archetype scaffold fills and renders, and the assembled page passes all 29 static checks", () => {
		const dir = ownedTmp("site-new").path;
		const base = scaffold("hero", dir);
		delete base.scaffold;
		base.sections = ARCHETYPES.map((a) => scaffold(a, dir).sections[0]);
		const html = renderSite(fill(base)) as string;
		const res = runChecks(html) as { failed: { code: string }[]; passed: number };
		expect(res.failed.map((f) => f.code)).toEqual([]);
		expect(res.passed).toBe(29);
	});

	test("a scaffold cannot render until its slots are filled", () => {
		const dir = ownedTmp("site-new").path;
		const hero = scaffold("hero", dir);
		expect(() => renderSite(hero)).toThrow();
	});
});
