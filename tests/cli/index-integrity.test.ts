import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { inspectIndexIntegrity } from "../../src/index-integrity.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

const root = ownedTmp("index-integrity-test");
afterAll(() => root.cleanup());
const cli = resolve(import.meta.dir, "../../src/cli.ts");
const MISSING_BLOB = "1234567890123456789012345678901234567890";
let sequence = 0;

function git(cwd: string, args: string[]): string {
	const result = runFixture(["git", "-c", "core.hooksPath=/dev/null", "-c", "user.name=Index Integrity", "-c", "user.email=index-integrity@example.invalid", ...args], {
		cwd, floor_s: 20, label: `git ${args[0] ?? ""}`,
	});
	const output = `${new TextDecoder().decode(result.stdout)}${new TextDecoder().decode(result.stderr)}`;
	if (result.rc !== 0) throw new Error(`git ${args.join(" ")} failed (${String(result.rc)}): ${output}`);
	return output;
}

function healthyRepo(): string {
	const repo = join(root.path, `repo-${sequence++}`);
	mkdirSync(repo, { recursive: true });
	git(repo, ["init", "-q", "-b", "main"]);
	writeFileSync(join(repo, "healthy.txt"), "healthy\n");
	git(repo, ["add", "--", "healthy.txt"]);
	git(repo, ["commit", "-q", "-m", "base [test]"]);
	return repo;
}

function doctorEnv(name: string): Record<string, string> {
	const home = join(root.path, `${name}-home`);
	const tmp = join(root.path, `${name}-tmp`);
	mkdirSync(home, { recursive: true });
	mkdirSync(tmp, { recursive: true });
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (value !== undefined && !key.startsWith("GIT_")) env[key] = value;
	return {
		...env,
		HOME: home,
		XDG_STATE_HOME: join(home, ".local", "state"),
		XDG_CONFIG_HOME: join(home, ".config"),
		TMPDIR: tmp,
	};
}

describe("index integrity", () => {
	test("a healthy index passes and a missing blob is reported with its path and blob id", async () => {
		const healthy = healthyRepo();
		const ok = await inspectIndexIntegrity(healthy);
		expect(ok.status).toBe("OK");
		expect(ok.component).toBe("index-integrity");
		expect(ok.evidence?.missing).toEqual([]);

		const broken = healthyRepo();
		git(broken, ["update-index", "--add", "--cacheinfo", `100644,${MISSING_BLOB},ghost.txt`]);
		const failed = await inspectIndexIntegrity(broken);
		expect(failed.status).toBe("FAIL");
		expect(failed.reason).toContain("ghost.txt");
		expect(failed.reason).toContain(MISSING_BLOB);
		expect(failed.evidence?.missing).toEqual([{ path: "ghost.txt", blob: MISSING_BLOB }]);
	}, fixtureDeadlineS(60) * 1000);

	test("doctor --scope repo-index reports the broken checkout", async () => {
		const broken = healthyRepo();
		git(broken, ["update-index", "--add", "--cacheinfo", `100644,${MISSING_BLOB},ghost.txt`]);
		const result = runFixture(["bun", cli, "doctor", "--scope", "repo-index", "--project", broken, "--json"], {
			cwd: broken, env: doctorEnv("cli"), floor_s: 60,
		});
		const output = new TextDecoder().decode(result.stdout);
		expect([0, 1]).toContain(result.rc);
		expect(output).toContain('"component":"index-integrity"');
		expect(output).toContain('"status":"FAIL"');
		expect(output).toContain("ghost.txt");
		expect(output).toContain(MISSING_BLOB);
	}, fixtureDeadlineS(120) * 1000);
});
