import { expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { configure, fixture, heavyEnv, invoke, seedJob } from "./heavy-fixtures.ts";

test("HEAVYLOGBOUND1: matching job owner ids are allowlisted UUID or generic kit-job", async () => {
	const runJobOwner = async (id: string) => {
		const root = fixture();
		configure(root, { slots: 1 });
		const jobs = await seedJob(root, { id: "seed-template" });
		const file = join(jobs, "seed-template.json");
		const base = JSON.parse(readFileSync(file, "utf8"));
		writeFileSync(file, JSON.stringify({ ...base, id }), { mode: 0o600 });
		const marker = "private-job-marker";
		const bin = join(root, "ps-bin");
		mkdirSync(bin);
		const snapshot = `${process.pid} 1 1.0 1024 ${base.process_start} Z /bin/cron ${marker}\n`;
		writeFileSync(join(bin, "ps"), `#!/bin/sh
case "$1:$2" in
  '-axo:pid=,ppid=,%cpu=,rss=,lstart=,stat=,command=') cat <<'SYNTHETIC_PS'
${snapshot}SYNTHETIC_PS
    ;;
  *) PATH=/usr/bin:/bin exec ps "$@" ;;
esac
`, { mode: 0o755 });
		const startMarker = join(root, "should-not-start");
		const result = await invoke(root, ["heavy", "--no-wait", "--label", "summary", "--", "sh", "-c", `printf ran > '${startMarker}'`],
			{ OMP_KIT_HEAVY_FAKE_LOAD1: "9999", PATH: `${bin}:${heavyEnv(root).PATH}` });
		expect(result.code, result.stderr).toBe(75);
		expect(existsSync(startMarker)).toBe(false);
		const consumers = result.stderr.split("\n").filter(line => line.startsWith("LOAD_CONSUMER "));
		expect(consumers.length).toBeGreaterThan(0);
		const rendered = consumers.map(line => JSON.parse(line.slice("LOAD_CONSUMER ".length)));
		const census = JSON.parse(readFileSync(join(root, "state", "omp-kit", "load", "census.json"), "utf8"));
		return { result, rendered, census, marker };
	};
	const validId = "11111111-1111-4111-8111-111111111111";
	const valid = await runJobOwner(validId);
	expect(valid.rendered[0].owner).toBe(`kit-job:${validId}`);
	expect(valid.result.stderr).not.toContain(valid.marker);
	expect(valid.census.processes[0].job_id).toBe(validId);
	const malformedId = "local note/record";
	const malformed = await runJobOwner(malformedId);
	expect(malformed.rendered[0].owner).toBe("kit-job");
	expect(malformed.result.stderr).not.toContain(malformedId);
	expect(malformed.result.stderr).not.toContain(malformed.marker);
	expect(malformed.census.processes[0].job_id).toBe(malformedId);
}, fixtureDeadlineS(30) * 1000);
