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
describe("SCRATCHLEDGERRACE1: the budget ledger serializes concurrent writers", () => {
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

	test("two concurrent creates at cap admit one and refuse the other", async () => {
		const root = mkdtempSync(join(tmpdir(), "scratch-cap-race-"));
		try {
			const repo = join(root, "repo");
			const ownerRoot = join(repo, "var", "agent-tmp");
			const home = join(root, "home");
			mkdirSync(join(repo, ".git"), { recursive: true });
			mkdirSync(ownerRoot, { recursive: true });
			mkdirSync(home, { recursive: true });
			const ledger = join(home, "scratch-budgets.json");
			const scratchPath = join(process.cwd(), "src/scratch.ts");
			const script = `
import { createScratch } from ${JSON.stringify(scratchPath)};
const deps = {
	callerSeat: () => ({ agent: "amberheron", main: "session-1" }),
	run: () => ({ code: 0, stdout: "", stderr: "" }),
	now: 0,
	statfs: () => null,
	liveness: { processStart: () => "Mon Oct 20 06:00:00 2026", signalAlive: () => true, psVisible: () => true, probe: () => ({ state: "live", evidence: {} }) },
};
const r = createScratch("cap" + process.env.SLOT, ${JSON.stringify(repo)}, deps, { bin: "throwaway", budgetBytes: 1000 }, false, ${JSON.stringify(ledger)});
process.stdout.write(JSON.stringify(r));
`;
			const run = (slot: string) => {
				const { promise, resolve, reject } = Promise.withResolvers<string>();
				const child = spawn(process.execPath, ["-e", script], {
					env: { ...process.env, OMP_KIT_SCRATCH_ROOTS: ownerRoot, OMP_KIT_SCRATCH_SEAT_CAP_BYTES: "1500", SLOT: slot },
					stdio: ["ignore", "pipe", "inherit"],
				});
				let out = "";
				child.stdout?.setEncoding("utf8");
				child.stdout?.on("data", (chunk: string) => {
					out += chunk;
				});
				child.on("error", reject);
				child.on("exit", (code) => (code === 0 ? resolve(out) : reject(new Error(`create child exited ${String(code)}`))));
				return promise;
			};
			const [a, b] = await Promise.all([run("a"), run("b")]);
			const results = [JSON.parse(a), JSON.parse(b)] as Array<{ ok: boolean; reason: string }>;
			expect(results.filter((r) => r.ok)).toHaveLength(1);
			expect(
				results
					.filter((r) => !r.ok)
					.map((r) => r.reason)
					.sort(),
			).toEqual(["seat-budget-exceeded"]);
			const after = JSON.parse(readFileSync(ledger, "utf8")) as { dirs: Record<string, unknown> };
			expect(Object.keys(after.dirs)).toHaveLength(1);
		} finally {
			rmSync(root, { recursive: true, force: true });
		}
	});
});
