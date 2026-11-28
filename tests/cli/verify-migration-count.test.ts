import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { runtimeTempRoot } from "../../src/runtime.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";
import { nativeBr } from "./lib/native-br.ts";

const cli = join(import.meta.dir, "../../src/cli.ts");
const timeoutMs = fixtureDeadlineS(10) * 1_000;
const absence = "printf '%s\\n' present | grep -c absent";
const implicit = `- [ ] [a] [build] \`${absence}\` -> prints 0`;

async function withTracker(acceptance: string, use: (repo: string, bead: string) => Promise<void>, status = "open") {
	const scratch = ownedTmp("verify-migration-count", { root: runtimeTempRoot() });
	const cwd = scratch.path;
	const br = nativeBr();
	const database = join(cwd, ".beads", "beads.db");
	try {
		const call = async (...args: string[]) => {
			const result = await runFixtureAsync([br, "--db", database, "--no-auto-import", "--no-auto-flush", ...args], { cwd });
			if (result.rc !== 0) throw new Error(`fixture br ${args[0]} exited ${result.rc}: ${Buffer.from(result.stderr).toString()}`);
			return JSON.parse(Buffer.from(result.stdout).toString());
		};
		await call("init", "--prefix", "migration", "--json");
		const created = await call("create", "Migration count fixture", "--acceptance", acceptance, "--status", status, "--json");
		await use(cwd, created.id);
	} finally { scratch.cleanup(); }
}

async function count(cwd: string, ...trackersAndFlags: string[]) {
	const result = await runFixtureAsync([process.execPath, cli, "verify", "migration-count", ...trackersAndFlags], { cwd });
	return { rc: result.rc, stdout: Buffer.from(result.stdout).toString(), stderr: Buffer.from(result.stderr).toString() };
}

test("counts an implicit grep -c zero-match literal and reports the specific box across trackers", async () => {
	await withTracker(implicit, async (repo, bead) => {
		await withTracker("- [ ] [b] [build] `printf ready` -> prints ready", async (conditionalRepo) => {
			const result = await count(repo, "--tracker", conditionalRepo, "--tracker", repo, "--json");
			expect(result.rc).toBe(0);
			expect(JSON.parse(result.stdout)).toEqual({ count: 1, items: [{ bead, box: "[a]", repo, reason: "grep -c prints 0 and exits 1 when no lines match" }] });
		});
	});
}, timeoutMs);

test("excludes the same grep absence once rewritten to explicit rc 1 and prints 0", async () => {
	await withTracker(`- [ ] [a] [build] \`${absence}\` -> rc 1 and prints "0"`, async (repo) => {
		expect(await count(repo, "--tracker", repo)).toEqual({ rc: 0, stdout: "0\n", stderr: "" });
	});
}, timeoutMs);

test("excludes conditional literals on rc-0 producers, including normalized grep counts", async () => {
	await withTracker(["- [ ] [a] [build] `printf 0` -> prints 0", `- [ ] [b] [build] \`${absence} || true\` -> contains "0"`].join("\n"), async (repo) => {
		expect(await count(repo, "--tracker", repo)).toEqual({ rc: 0, stdout: "0\n", stderr: "" });
	});
}, timeoutMs);

test("counts checked after-install boxes from an active bead", async () => {
	await withTracker("- [x] [a] [after] `grep -c absent fixture` -> = 0", async (repo) => {
		expect(await count(repo, "--tracker", repo)).toEqual({ rc: 0, stdout: "1\n", stderr: "" });
	});
}, timeoutMs);

test("excludes a closed bead even when its acceptance still names implicit nonzero", async () => {
	await withTracker(implicit, async (repo) => {
		expect(await count(repo, "--tracker", repo)).toEqual({ rc: 0, stdout: "0\n", stderr: "" });
	}, "closed");
}, timeoutMs);

test("an unreadable tracker suppresses even a partial count and does not create a DB", async () => {
	await withTracker(implicit, async (repo) => {
		const missing = join(repo, "missing");
		const result = await count(repo, "--tracker", repo, "--tracker", missing);
		expect(result.rc).not.toBe(0);
		expect(result.stdout).toBe("");
		expect(result.stderr).toContain(join(missing, ".beads", "beads.db"));
		expect(existsSync(missing)).toBe(false);
	});
}, timeoutMs);
