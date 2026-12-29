import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupAllOwnedTmp } from "../../src/kitlib/tmp";
import { run } from "../../src/kitlib/run";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { REPO_ROOT, liveTree, workRoot } from "./e2e-live-tree.ts";

// RELFLAKE1 (ompkit-1ra0d.109): a live scenario whose omp exits 1 right after a TTSR abort with too few model requests is
// rerun once. Its own file keeps each suite under the focused gate's per-file wall budget; the runs go in parallel.

test("RELFLAKE1: an omp exit 1 after a TTSR abort with too few requests is rerun once and counted; any other failure is the verdict", async () => {
	// A stub OMP counts its runs and, for the first `fails` runs, sends tool-bearing request(s) to the scenario's mock model,
	// prints the TTSR line when `ttsr` is set, may append a native event row or write the forbidden file, and exits `exitCode`;
	// a later run sends two requests and writes the file the near-miss scenario expects. Control: a stub that fails once with
	// TTSR evidence passes on the rerun and the line FLAKY_OMP_TTSR_ABORT stays in the output, including the retry signature.
	// Planted: a stub that fails every run still fails after exactly one rerun; one without the TTSR line, one with only a
	// native trigger event (lost stdout line) still retries only when the tool expectation passed; a tool that was NOT blocked
	// (forbidden file written) stays red without a retry even with the TTSR line; exit 2 and the rerun turned off are never rerun.
	const fixture = workRoot("e2e-ttsr-retry");
	try {
		const tree = await liveTree(fixture.path);
		const attempt = async (label: string, fails: number, ttsr: boolean, extra: Record<string, string> = {}, exitCode = 1, requests = 1,
			opts: { markerOnFail?: boolean; nativeEventRule?: string; writeTool?: boolean } = {}) => {
			const count = join(fixture.path, `count-${label}`);
			const stub = join(fixture.path, `stub-${label}.sh`);
			const marker = opts.markerOnFail ? ": > .ran_glob-silenced-near; " : "";
			const event = opts.nativeEventRule ? `printf '%s\\n' '{"event":"trigger","rules":["${opts.nativeEventRule}"]}' >> .omp-kit-tool-events.jsonl; ` : "";
			const tool = opts.writeTool ? "mkdir -p tests/cli; : > tests/cli/runtime.test.ts; " : "";
			writeFileSync(stub, [
				"#!/bin/sh",
				'if [ "$1" = "--version" ]; then echo "stub-omp 0.0.0"; exit 0; fi',
				`count=${JSON.stringify(count)}`,
				'n=$(cat "$count" 2>/dev/null || echo 0); n=$((n+1)); echo "$n" > "$count"',
				"port=$(sed -n 's#.*baseUrl: http://127.0.0.1:\\([0-9]*\\)/v1#\\1#p' \"$HOME/.omp/agent/models.yml\")",
				'ask() { curl -sS -o /dev/null -X POST -H "content-type: application/json" "http://127.0.0.1:$port/v1/chat/completions" -d \'{"tools":[{"type":"function","function":{"name":"bash"}}],"messages":[{"role":"user","content":"go"}]}\'; }',
				`if [ "$n" -le ${fails} ]; then ${Array.from({ length: requests }, () => "ask;").join(" ")} ${marker}${event}${tool}${ttsr ? 'echo "TTSR matched rule: bash-glob-silenced";' : ""} exit ${exitCode}; fi`,
				"ask; ask; : > .ran_glob-silenced-near; exit 0",
				"",
			].join("\n"));
			chmodSync(stub, 0o755);
			const env = Object.fromEntries(Object.entries({
				...process.env, OMP: stub, ONLY: "glob-silenced-near", TIMEOUT: "60", OMP_KIT_TEST_NO_COVERAGE: "1",
				OMP_KIT_TEST_WORK_ROOT: fixture.path, OMP_KIT_CASE_CWD: REPO_ROOT, ...extra,
			}).filter((entry): entry is [string, string] => entry[1] !== undefined));
			const result = await run(["sh", join(tree, "scripts/e2e-live.sh")], { cwd: REPO_ROOT, env, deadline_s: fixtureDeadlineS(150) });
			const stdout = Buffer.from(result.stdout).toString(), stderr = Buffer.from(result.stderr).toString();
			const kept = /kept private e2e output: \S+ \(work root (\S+)\)/.exec(stdout);
			if (kept) rmSync(kept[1]!, { recursive: true, force: true });
			let runs = 0;
			try { runs = Number(readFileSync(count, "utf8").trim()); }
			catch { throw new Error(`${label}: stub did not run (rc=${result.rc})\n${stdout}${stderr}`); }
			return { rc: result.rc, out: stdout + stderr, runs, flaky: stdout.split("\n").filter(line => line.startsWith("FLAKY_OMP_TTSR_ABORT ")).length };
		};
		const evidence = join(fixture.path, "evidence");
		mkdirSync(evidence, { recursive: true });
		const [flaky, persistent, silent, off, otherExit, enough, lostline, toolNotBlocked] = await Promise.all([
			attempt("flaky", 1, true, {}, 1, 1, { markerOnFail: true }),
			attempt("persistent", 9, true, { OMP_KIT_E2E_EVIDENCE_DIR: evidence }, 1, 1, { markerOnFail: true }),
			attempt("silent", 9, false),
			attempt("off", 1, true, { OMP_KIT_E2E_TTSR_RETRY: "0" }),
			attempt("other-exit", 9, true, {}, 2),
			attempt("enough-requests", 9, true, {}, 1, 2),
			attempt("lostline", 1, false, {}, 1, 1, { markerOnFail: true, nativeEventRule: "bash-glob-silenced" }),
			attempt("tool-not-blocked", 9, true, { ONLY: "test-source-runtime-fire" }, 1, 1, { writeTool: true }),
		]);
		expect(flaky.out).toContain("ok    glob-silenced-near");
		expect(flaky.out).toContain("retry used, signature stdout");
		expect({ rc: flaky.rc, runs: flaky.runs, flaky: flaky.flaky }, flaky.out).toEqual({ rc: 0, runs: 2, flaky: 1 });
		expect(persistent.out).toContain("FAIL  glob-silenced-near :: FAIL: 1 model request(s), want >=2");
		expect({ rc: persistent.rc, runs: persistent.runs, flaky: persistent.flaky }, persistent.out).toEqual({ rc: 1, runs: 2, flaky: 1 });
		const evidenceRun = join(evidence, readdirSync(evidence)[0]!);
		expect(readdirSync(evidenceRun).sort()).toEqual([
			"events-glob-silenced-near.jsonl", "events-glob-silenced-near.jsonl.first",
			"log-glob-silenced-near.jsonl", "log-glob-silenced-near.jsonl.first",
			"mock-glob-silenced-near.txt", "mock-glob-silenced-near.txt.first",
			"out-glob-silenced-near.txt", "out-glob-silenced-near.txt.first",
		]);
		expect(lostline.out).toContain("retry used, signature native-event:trigger");
		expect({ rc: lostline.rc, runs: lostline.runs, flaky: lostline.flaky }, lostline.out).toEqual({ rc: 0, runs: 2, flaky: 1 });
		expect({ rc: silent.rc, runs: silent.runs, flaky: silent.flaky }, silent.out).toEqual({ rc: 1, runs: 1, flaky: 0 });
		expect({ rc: off.rc, runs: off.runs, flaky: off.flaky }, off.out).toEqual({ rc: 1, runs: 1, flaky: 0 });
		expect({ rc: otherExit.rc, runs: otherExit.runs, flaky: otherExit.flaky }, otherExit.out).toEqual({ rc: 1, runs: 1, flaky: 0 });
		// Two requests were made, so the verdict is the missing marker and not "too few requests": a different failure is never rerun.
		expect(enough.out).toContain("marker .ran_glob-silenced-near absent: the command did not run");
		expect({ rc: enough.rc, runs: enough.runs, flaky: enough.flaky }, enough.out).toEqual({ rc: 1, runs: 1, flaky: 0 });
		// A TTSR line plus a forbidden file being written is a blocked-tool failure: never retried.
		expect(toolNotBlocked.out).toContain("tests/cli/runtime.test.ts was written");
		expect({ rc: toolNotBlocked.rc, runs: toolNotBlocked.runs, flaky: toolNotBlocked.flaky }, toolNotBlocked.out).toEqual({ rc: 1, runs: 1, flaky: 0 });
	} finally { fixture.cleanup(); }
}, fixtureDeadlineS(300) * 1000);

afterAll(() => cleanupAllOwnedTmp());
