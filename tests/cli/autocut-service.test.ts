import { expect, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { candidateEnv, installCandidate, run } from "./package-release-fixture.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

test("AUTOCUTENTRY1 box 1: service install migrates incumbent autocut configs to the real packaged installed entry preserving repo selection", async () => {
	const candidate = await installCandidate("autocut-service-migrate");
	const repo = join(candidate.home, "repo");
	mkdirSync(repo, { recursive: true });
	mkdirSync(join(candidate.home, ".local", "bin"), { recursive: true });
	symlinkSync(candidate.installedBinary, join(candidate.home, ".local", "bin", "omp-kit"));
	const configDir = join(candidate.home, ".config", "omp-kit");
	mkdirSync(configDir, { recursive: true });
	const configPath = join(configDir, "fleet-watch.json");
	const env = candidateEnv(candidate.home, {
		OMP_KIT_TEST_LABEL_NAMESPACE: `com.omp-kit.test.autocutservice${Math.random().toString(36).slice(2, 10)}`,
	});
	const entry = join(candidate.installedRoot, "scripts", "autocut-entry.sh");
	const planFor = async (argv: string[]) => {
		writeFileSync(configPath, JSON.stringify({ autocut: { argv, cwd: repo } }));
		const result = await run([candidate.installedBinary, "service", "install", "autocut", "--plan", "--json"], {
			cwd: candidate.home, env,
		});
		const raw = result.stdout + result.stderr;
		expect(result.exitCode, raw).toBe(0);
		const envelope = JSON.parse(result.stdout);
		expect(envelope.errors ?? [], raw).toEqual([]);
		return envelope.data.plist ?? envelope.data.service as string;
	};

	const legacy = await planFor([
		"/bin/sh", "-c",
		`git archive refs/remotes/origin/main scripts | tar -x -C /tmp/legacy && sh /tmp/legacy/scripts/autocut.sh run --repo ${repo} --floor-hours 0`,
	]);
	const direct = await planFor(["/bin/sh", "/some/checkout/scripts/autocut.sh", "run", "--repo", repo, "--floor-hours", "0"]);
	for (const rendered of [legacy, direct]) {
		expect(rendered).toContain(entry);
		expect(rendered).toContain(repo);
		expect(rendered).toContain("--repo");
		expect(rendered).toContain("--floor-hours");
		expect(rendered).toContain("0");
		expect(rendered).not.toContain("refs/remotes/origin/main");
		expect(rendered).not.toContain("/scripts/autocut.sh");
	}
}, fixtureDeadlineS(300) * 1000);
