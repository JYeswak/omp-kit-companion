/** REUSEMEASURE1 (PLAN D D1/D2): a land gate names its own producer in the ledger and prices its own run. */
import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { exactParentCandidateGate } from "../../src/land.ts";
import { gateVerdictDir } from "../../src/land-gate-verdict.ts";
import { runSync } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

const root = resolve(import.meta.dir, "..", "..");
const decoder = new TextDecoder();

function stringEnvironment(source: NodeJS.ProcessEnv): Record<string, string> {
	const environment: Record<string, string> = {};
	for (const [key, value] of Object.entries(source)) if (value !== undefined) environment[key] = value;
	return environment;
}

function git(repo: string, args: string[]): string {
	const run = runSync(["git", ...args], {
		cwd: repo, env: stringEnvironment(process.env), deadline_s: fixtureDeadlineS(20), max_output_bytes: 1 << 20,
	});
	if (run.rc !== 0) throw new Error(`git ${args.join(" ")}: ${decoder.decode(run.stderr)}`);
	return decoder.decode(run.stdout);
}

/** A parent that ships a gate and the judging closure the verdict key reads, plus one candidate on top. */
function gateFixture(): { work: string; base: string; candidate: string; dump: string } {
	const scratch = ownedTmp("land-gate-origin").path;
	const work = join(scratch, "work");
	mkdirSync(join(work, "scripts"), { recursive: true });
	const files: Record<string, string> = {
		"scripts/fresh-gate.sh": [
			"#!/bin/sh",
			"# $1=--commit $2=<candidate> $3=--base $4=<base>",
			`printf '%s' "\${OMP_KIT_LAND_GATE_ORIGIN}" > "\${OMP_KIT_TEST_GATE_ORIGIN_DUMP}"`,
			`printf 'FRESH-GATE: GREEN commit=%s\\n' "$2"`,
			`printf 'FRESH-GATE: COMPLETION complete\\n'`,
			"exit 0",
			"",
		].join("\n"),
		"scripts/affected-tests.ts": "export {};\n",
		"scripts/suite-metrics.py": "pass\n",
		"scripts/test-budget.ts": "export {};\n",
		"scripts/full-suite-verdict-store.py": "pass\n",
		"service.txt": "line one\n",
	};
	for (const [path, body] of Object.entries(files)) writeFileSync(join(work, path), body);
	git(work, ["init", "-q", "-b", "main"]);
	git(work, ["config", "user.email", "fixture@example.invalid"]);
	git(work, ["config", "user.name", "fixture"]);
	git(work, ["add", "-A"]);
	git(work, ["commit", "-q", "-m", "fixture: parent gate [test]"]);
	const base = git(work, ["rev-parse", "HEAD"]).trim();
	writeFileSync(join(work, "scripts/gate-ci-only.tsv"), "");
	writeFileSync(join(work, "service.txt"), "line one\nline two\n");
	git(work, ["add", "-A"]);
	git(work, ["commit", "-q", "-m", "fixture: reviewed candidate [test]"]);
	const candidate = git(work, ["rev-parse", "HEAD"]).trim();
	return { work, base, candidate, dump: join(scratch, "gate-origin.txt") };
}

test("a green land gate records its elapsed run and names itself in the gate environment", async () => {
	const fixture = gateFixture();
	process.env.OMP_KIT_LAND_GATE_VERDICT = "on";
	process.env.OMP_KIT_TEST_GATE_ORIGIN_DUMP = fixture.dump;
	try {
		expect(await exactParentCandidateGate(fixture.work, fixture.candidate, fixture.base)).toBeNull();
	} finally {
		delete process.env.OMP_KIT_LAND_GATE_VERDICT;
		delete process.env.OMP_KIT_TEST_GATE_ORIGIN_DUMP;
	}
	// D1: the gate child sees the producer label, so the ledger's origin key is the gate's own evidence.
	expect(readFileSync(fixture.dump, "utf8")).toBe("land");
	// D2: the record prices the run that produced it instead of carrying null.
	const store = gateVerdictDir(join(fixture.work, ".git"));
	expect(store).not.toBeNull();
	const records = readdirSync(store!).filter((name) => name.endsWith(".json"));
	expect(records).toHaveLength(1);
	const record = JSON.parse(readFileSync(join(store!, records[0]!), "utf8")) as { verdict: string; elapsedMs: number | null };
	expect(record.verdict).toBe("PASS");
	expect(record.elapsedMs).not.toBeNull();
	if (typeof record.elapsedMs !== "number") throw new Error(`elapsedMs is ${String(record.elapsedMs)}`);
	expect(record.elapsedMs).toBeGreaterThan(0);
}, fixtureDeadlineS(120) * 1000);

test("a green land records its verdict without the opt-in env, so the pre-push adapter can reuse it", async () => {
	const fixture = gateFixture();
	process.env.OMP_KIT_TEST_GATE_ORIGIN_DUMP = fixture.dump;
	try {
		// GATEREUSE1: the READ stays opt-in, but the WRITE must not: a land that judged GREEN leaves the
		// record the adapter reads to skip its duplicate gate run.
		delete process.env.OMP_KIT_LAND_GATE_VERDICT;
		expect(await exactParentCandidateGate(fixture.work, fixture.candidate, fixture.base)).toBeNull();
	} finally {
		delete process.env.OMP_KIT_TEST_GATE_ORIGIN_DUMP;
	}
	const store = gateVerdictDir(join(fixture.work, ".git"));
	expect(store).not.toBeNull();
	const records = readdirSync(store!).filter((name) => name.endsWith(".json"));
	expect(records).toHaveLength(1);
	const record = JSON.parse(readFileSync(join(store!, records[0]!), "utf8")) as { verdict: string; key: { candidate: string } };
	expect(record.verdict).toBe("PASS");
	expect(record.key.candidate).toBe(fixture.candidate);
}, fixtureDeadlineS(120) * 1000);

test("the ledger records the producer origin additively", () => {
	const work = ownedTmp("gate-ledger-origin").path;
	const judge = join(work, "judge.sh");
	writeFileSync(judge, "#!/bin/sh\nexit 0\n");
	const ledger = join(work, "runs.jsonl");
	const environment: Record<string, string> = {
		METRICS: "", DECLARED: "", GATE_PHASES: join(work, "absent.jsonl"), WORKDIR: work, START_MS: "0",
		RUN_COMMIT: "a".repeat(40), RUN_BASE: "b".repeat(40), RUN_CHANGED: "", RUN_FILES: "0", RUN_TESTS: "0",
		RUN_RC: "0", JUDGE_ID: "", JUDGE: judge, LOAD_START: "[0, 0, 0]", WORKER_COUNT: "1", LEDGER: ledger,
	};
	const runLedger = (extra: Record<string, string>) => {
		const run = runSync(["python3", "-B", "scripts/fresh-gate-ledger.py"], {
			cwd: root, env: { ...environment, ...extra }, deadline_s: fixtureDeadlineS(30), max_output_bytes: 1 << 20,
		});
		expect(run.rc).toBe(0);
	};
	runLedger({ OMP_KIT_LAND_GATE_ORIGIN: "land" });
	runLedger({});
	const rows = readFileSync(ledger, "utf8").trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
	expect(rows).toHaveLength(2);
	// Additive: the field is present either way, named when the caller names itself.
	expect(rows[0]!.origin).toBe("land");
	expect(rows[1]!.origin).toBe("");
	expect(rows[0]!.version).toBe(2);
	expect(rows[0]!.commit).toBe("a".repeat(40));
}, fixtureDeadlineS(60) * 1000);
