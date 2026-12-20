import { expect, test } from "bun:test";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";

const cli = resolve(import.meta.dir, "../../src/cli.ts");

test("default discovery ranks only the result of omp skill list --json; --root still scans", async () => {
	const tmp = ownedTmp("skill-discover-default");
	try {
		const home = realpathSync(tmp.path);
		const root = join(home, ".agents", "skills");
		const description = "Calibrate a levitation chamber.";
		const writeSkill = (filePath: string, name: string) => {
			mkdirSync(dirname(filePath), { recursive: true });
			writeFileSync(filePath, `---\nname: ${name}\ndescription: ${description}\n---\n`);
		};
		writeSkill(join(root, "directory-decoy", "SKILL.md"), "directory-decoy");
		const baseDir = join(home, "native-provider", "chamber-calibration");
		const filePath = join(baseDir, "SKILL.md");
		writeSkill(filePath, "chamber-calibration");
		writeFileSync(join(home, "catalog.json"), JSON.stringify({
			skills: [{ name: "chamber-calibration", description, filePath, baseDir, source: "omp-plugins:user", hide: false }],
			warnings: [],
		}));
		const omp = join(home, "omp-fixture");
		writeFileSync(omp, '#!/bin/sh\n[ "$#" = 3 ] && [ "$1" = skill ] && [ "$2" = list ] && [ "$3" = --json ] || exit 64\nexec /bin/cat "$HOME/catalog.json"\n', { mode: 0o700 });
		const argv = [process.execPath, cli, "skills", "find", "levitation chamber", "--bm25", "--json", "--cache", join(home, "index.json")];
		const env = { HOME: home, PATH: process.env.PATH, TMPDIR: home };
		const native = await runFixtureAsync(argv, { cwd: home, env: { ...env, OMP_KIT_OMP: omp } });
		expect(native.rc).toBe(0);
		expect(JSON.parse(new TextDecoder().decode(native.stdout)).data.hits).toMatchObject([{ name: "chamber-calibration" }]);
		const fixture = await runFixtureAsync([...argv, "--root", root], { cwd: home, env: { ...env, OMP_KIT_OMP: join(home, "missing-omp") } });
		expect(fixture.rc).toBe(0);
		expect(JSON.parse(new TextDecoder().decode(fixture.stdout)).data.hits).toMatchObject([{ name: "directory-decoy" }]);
	} finally {
		tmp.cleanup();
	}
}, fixtureDeadlineS(20) * 1000);
