// SKILLMINEPAGE1 (ompkit-8pv4a): the cass session page must stay inside the 30 s call deadline.
// Measured 2026-12-17: `cass sessions --json --limit N` answers in 3-5 s at N<=1000 and does not answer
// inside 60 s at N=5000, which made the whole daily run DEGRADED and the service exit 1.
// Planted: the parent constant (5000) is what the cass argv carries and this test fails
// (sh scripts/plant-parent.sh src/skill-mine.ts SKILLMINEPAGE_MODULE -- bun test tests/cli/skill-mine-page.test.ts).
import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, dirname, join, resolve } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import type { SkillMineOptions, SkillMineReport } from "../../src/skill-mine.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

// Runtime-selected module: the planted-negative box points SKILLMINEPAGE_MODULE at the parent's copy.
const { runSkillMine } = await import(process.env.SKILLMINEPAGE_MODULE ?? "../../src/skill-mine.ts") as {
	runSkillMine: (options: SkillMineOptions) => Promise<SkillMineReport>;
};

afterAll(cleanupAllOwnedTmp);

const repo = resolve(import.meta.dir, "../..");
const scratchParent = join(repo, "var", "agent-tmp");
mkdirSync(scratchParent, { recursive: true });

function put(path: string, content: string, mode = 0o644): void {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, content, { mode });
	if (mode === 0o755) chmodSync(path, 0o755);
}

// Records every cass invocation and answers an empty session list, so only the argv is under test.
const CASS_SH = `#!/bin/sh
here="$(dirname "$0")"
printf '%s\\n' "$*" >> "$here/../cass-argv.log"
if [ "$1" = "sessions" ]; then echo '[]'; exit 0; fi
exit 2
`;

test("SKILLMINEPAGE1: the cass session list asks for a page no larger than 1000", async () => {
	const root = ownedTmp("skill-mine-page", { root: scratchParent }).path;
	const home = join(root, "home");
	const bin = join(root, "bin");
	const proj = join(root, "proj");
	for (const dir of [home, proj]) mkdirSync(dir, { recursive: true });
	put(join(bin, "cass"), CASS_SH, 0o755);
	const skills = join(root, "skills");
	mkdirSync(skills, { recursive: true });
	const mail = join(root, "mail");
	mkdirSync(mail, { recursive: true });
	const pathValue = [bin, ...(process.env.PATH ?? "").split(delimiter)].join(delimiter);
	const options: SkillMineOptions = {
		since: "21d", mailArchive: mail, skillsDirs: [skills], sink: join(root, "sink.jsonl"),
		home, pathValue, cwd: proj, stateDir: join(home, ".local", "state", "omp-kit"),
		now: Date.parse("2026-11-10T00:00:00Z"), sources: ["cass"],
	};
	await runSkillMine(options);
	const lines = readFileSync(join(root, "cass-argv.log"), "utf8").trim().split("\n");
	const sessions = lines.find(line => line.startsWith("sessions "));
	expect(sessions, `no sessions call recorded in ${JSON.stringify(lines)}`).toBeDefined();
	const argv = sessions!.split(" ");
	const at = argv.indexOf("--limit");
	expect(at, `--limit missing from ${sessions}`).toBeGreaterThan(-1);
	const limit = Number(argv[at + 1]);
	expect(limit).toBeGreaterThan(0);
	expect(limit).toBeLessThanOrEqual(1000);
}, fixtureDeadlineS(60) * 1_000);
