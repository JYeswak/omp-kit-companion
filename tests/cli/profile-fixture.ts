import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runFixtureAsync } from "./fixture-process.ts";

export function writeProfileConfig(home: string, name: string, content: string, mode: number): string {
	const directory = name === "default" ? join(home, ".omp", "agent") : join(home, ".omp", "profiles", name, "agent");
	mkdirSync(directory, { recursive: true, mode: 0o700 });
	const path = join(directory, "config.yml");
	writeFileSync(path, content, { mode });
	return path;
}

/** A test-only stand-in for the OMP config command, with real profile YAML as its input. */
export function yamlSkillConfigOmp(base: string, profile: string, plantMismatch = false): string {
	const path = join(base, "omp-skill-config-yaml-fixture");
	writeFileSync(path, `#!/usr/bin/env bun
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { YAML } from "bun";
const profile = ${JSON.stringify(profile)};
const args = process.argv.slice(2);
const key = "skills.manualSkills";
if (process.env.OMP_PROFILE !== profile || args.length !== 4 ||
	args[0] !== "config" || args[1] !== "get" || args[2] !== key || args[3] !== "--json") {
	console.error("skill config fixture received the wrong profile or argv");
	process.exit(64);
}
const path = join(process.env.HOME, ".omp", "profiles", profile, "agent", "config.yml");
const value = YAML.parse(readFileSync(path, "utf8"))?.skills?.manualSkills ?? [];
console.log(JSON.stringify({ key, value: ${plantMismatch} && value.length > 0 ? [] : value, type: "array", description: "" }));
`, { mode: 0o700 });
	return path;
}

const nativeSkillConfigProbes = new Map<string, Promise<boolean>>();

/** Never hide an unexpected native failure behind the test double. */
export async function skillConfigFixtureOmp(base: string, profile: string, env: Record<string, string | undefined>): Promise<string> {
	const native = Bun.which("omp");
	if (native === null) {
		console.log("skills.manualSkills readback: profile-YAML test double (omp is not on PATH)");
		return yamlSkillConfigOmp(base, profile);
	}
	let probe = nativeSkillConfigProbes.get(native);
	if (probe === undefined) {
		probe = (async () => {
			const result = await runFixtureAsync([native, "config", "get", "skills.manualSkills", "--json"], { cwd: base, env: { ...env, OMP_PROFILE: profile } });
			const stderr = Buffer.from(result.stderr).toString();
			if (result.rc === 0) {
				console.log(`skills.manualSkills readback: native omp (${native})`);
				return true;
			}
			if (result.rc === 1 && stderr.trimStart().split("\n", 1)[0]?.trimEnd() === "Unknown setting: skills.manualSkills") {
				console.log(`skills.manualSkills readback: profile-YAML test double (${native} does not know this setting)`);
				return false;
			}
			throw new Error(`unexpected native skills.manualSkills probe failure (exit ${result.rc}): ${stderr}`);
		})();
		nativeSkillConfigProbes.set(native, probe);
	}
	return await probe ? native : yamlSkillConfigOmp(base, profile);
}
