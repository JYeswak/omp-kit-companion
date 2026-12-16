import { describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/**
 * SCRATCHLEDGERRACE1 (ompkit-zyvcs): with no lock around the ledger read-modify-write, concurrent
 * `releaseBudgetEntry` calls each read the same ledger and the last writer drops the other's mark.
 * Eight processes releasing eight different dirs must leave all eight released.
 */
describe("SCRATCHLEDGERRACE1: concurrent releaseBudgetEntry keeps every entry", () => {
	test("8 processes releasing 8 dirs lose no entry", async () => {
		const root = mkdtempSync(join(tmpdir(), "scratch-ledger-race-"));
		try {
			const ledger = join(root, "scratch-budgets.json");
			const dirs = Array.from({ length: 8 }, (_, i) => join(root, `dir-${i}`));
			for (const d of dirs) mkdirSync(d);
			const initial = {
				version: 1,
				dirs: Object.fromEntries(dirs.map((d) => [d, { budget: 1024, agent: "pid:1", bead: null, released: false }])),
			};
			writeFileSync(ledger, JSON.stringify(initial));
			const scratchPath = join(process.cwd(), "src/scratch.ts");
			await Promise.all(
				dirs.map((d) => {
					const { promise, resolve, reject } = Promise.withResolvers<void>();
					const script = `import { releaseBudgetEntry } from ${JSON.stringify(scratchPath)}; releaseBudgetEntry(${JSON.stringify(ledger)}, ${JSON.stringify(d)});`;
					const child = spawn(process.execPath, ["-e", script], { stdio: "inherit", env: process.env });
					child.on("error", reject);
					child.on("exit", (code) => (code === 0 ? resolve() : reject(new Error(`release child exited ${String(code)}`))));
					return promise;
				}),
			);
			const after = JSON.parse(readFileSync(ledger, "utf8")) as { dirs: Record<string, { released: boolean }> };
			const lost = dirs.filter((d) => after.dirs[d]?.released !== true);
			expect(lost).toEqual([]);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});
