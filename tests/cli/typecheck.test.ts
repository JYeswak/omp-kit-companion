import { expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";

const checker = join(import.meta.dir, "../../scripts/check-typecheck.ts");

test("typecheck ratchets each file, even when another file fixes an error", async () => {
	const tmp = ownedTmp("typecheck");
	try {
		const dir = join(tmp.path, "scripts");
		mkdirSync(dir);
		writeFileSync(join(tmp.path, "tsconfig.json"), JSON.stringify({
			compilerOptions: { strict: true, types: [], target: "ES2020", skipLibCheck: true },
			include: ["scripts/*.ts"],
		}));
		writeFileSync(join(dir, "typecheck-baseline.json"), JSON.stringify({ "scripts/a.ts": 1, "scripts/b.ts": 1 }));
		const a = join(dir, "a.ts");
		const b = join(dir, "b.ts");
		const bad = 'export const value: number = "error";\n';
		writeFileSync(a, bad);
		writeFileSync(b, bad);
		const check = () => runFixtureAsync([process.execPath, "run", "--no-env-file", "--config=/dev/null", checker], { cwd: tmp.path });
		const decoder = new TextDecoder();

		const unchanged = await check();
		expect(decoder.decode(unchanged.stderr)).toBe("");
		expect(unchanged.rc).toBe(0);
		expect(decoder.decode(unchanged.stdout).trim()).toBe("typecheck: 2 errors (baseline 2), 0 files worse");

		writeFileSync(a, bad + 'export const another: number = "added error";\n');
		writeFileSync(b, "export const value: number = 42;\n");
		const regressed = await check();
		expect(decoder.decode(regressed.stderr)).toBe("");
		expect(regressed.rc).toBe(1);
		expect(decoder.decode(regressed.stdout).trim()).toBe("typecheck: 2 errors (baseline 2), 1 files worse\n  scripts/a.ts: 1 -> 2");

		writeFileSync(a, bad);
		const improved = await check();
		expect(decoder.decode(improved.stderr)).toBe("");
		expect(improved.rc).toBe(0);
		expect(decoder.decode(improved.stdout)).toContain("typecheck: 1 errors (baseline 2), 0 files worse");
		expect(decoder.decode(improved.stdout)).toContain("regenerate the baseline");
	} finally {
		tmp.cleanup();
	}
}, fixtureDeadlineS(30) * 1_000);
