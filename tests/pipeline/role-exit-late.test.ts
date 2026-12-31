/**
 * A role that wrote a valid result before its deadline but had not exited is accepted; a role that hangs without a
 * result still ends BLOCKED:ROLE_TIMEOUT.
 *
 * The module under test is loaded through PIPELINE_MODULE so the planted box
 * can point this same test at the parent commit's src/bead-pipeline.ts.
 */
import { expect, test } from "bun:test";
import { chmodSync, existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { lineCount, moduleSizeFinding } from "../../scripts/module-size-check.ts";
import { safePid } from "../../src/kitlib/proc.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixtureAsync } from "../cli/fixture-process.ts";
import type * as PipelineExports from "../../src/bead-pipeline.ts";
import { makeHarness } from "./harness.ts";
import type { Harness } from "./harness.ts";

type PipelineModule = typeof PipelineExports;
// Dynamic: the specifier is runtime-selected so a planted run can load the parent commit's module.
const moduleUrl = new URL(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts", import.meta.url);
const mod = (await import(moduleUrl.href)) as PipelineModule;
const mutations = {
	P_F03: ["Math.max(before.mtimeMs, before.ctimeMs) > deadlineMs", "false"],
	P_F12: ['join(owned.path, `${randomUUID()}.result.json`)', "target"],
	P_H27: ["candidate === null || !isExecutableFile(candidate)", "candidate === null"],
	P_U23: ['new PipelineRefusal("BLOCKED:spawn-failed",', 'new PipelineRefusal("ROLE_TIMEOUT",'],
	P_A11: ['acquireDriverLease({ resultDir: opts.resultDir, ledgerPath: path, bead: opts.bead })', 'acquireDriverLease({ resultDir: opts.resultDir, ledgerPath: path + randomUUID(), bead: opts.bead })'],
} as const;
type Mutation = keyof typeof mutations;

async function withMutant(id: Mutation, use: (url: URL, mutant: PipelineModule) => Promise<void>): Promise<void> {
	const tmp = ownedTmp("role-finality-mutant", { autoCleanup: false });
	try {
		const [from, to] = mutations[id];
		const selected = fileURLToPath(moduleUrl);
		let replaced = false;
		const built = await Bun.build({
			entrypoints: [selected], outdir: tmp.path, target: "bun",
			plugins: [{
				name: "role-finality-mutant",
				setup(build) {
					build.onLoad({ filter: /bead-pipeline\.ts$/ }, ({ path }) => {
						if (path !== selected) return;
						const parts = readFileSync(path, "utf8").split(from);
						expect(parts.length, `unique branch for ${id}`).toBe(2);
						replaced = true;
						return { contents: parts.join(to), loader: "ts" };
					});
				},
			}],
		});
		const entry = built.outputs.find(output => output.kind === "entry-point");
		if (!built.success || !replaced || entry === undefined) throw new Error(`could not compile ${id}`);
		const url = pathToFileURL(entry.path);
		// This bundle is generated per mutation in owned scratch.
		await use(url, (await import(url.href)) as PipelineModule);
	} finally {
		tmp.cleanup();
	}
}

/** FAKE_LINGER lists models whose role runs the harness's fake role (which writes its result) and then sleeps past the deadline; FAKE_HANG lists models that sleep without doing any work. Every other model runs the fake role normally. */
function installLingerShim(h: Harness): void {
	const omp = join(h.bin, "omp");
	renameSync(omp, join(h.bin, "omp.base"));
	writeFileSync(omp, `#!/bin/sh
if [ "$1" = "usage" ]; then exec "${h.bin}/omp.base" "$@"; fi
model=""; prev=""
for a in "$@"; do
if [ "$prev" = "--model" ]; then model="$a"; fi
prev="$a"
done
for m in \${FAKE_LINGER:-}; do
	if [ "$m" = "$model" ]; then
		"${h.bin}/omp.base" "$@"
		sleep 30
		exit 0
	fi
done
for m in \${FAKE_HANG:-}; do
	if [ "$m" = "$model" ]; then
		sleep 30
		exit 0
	fi
done
if [ "\${FINALITY_BLOCK_MODEL:-}" = "$model" ]; then
	printf '%s\\n' "$model" >> "${h.dir}/role-starts"
	exec sleep 30
fi
if [ "$model" = "test-prov/reviewer" ]; then
	if [ "$FAKE_FINALITY" = "after-deadline" ]; then
		trap '"${h.bin}/omp.base" "$@" && touch "${h.dir}/late-result"; exit 0' TERM
		sleep 30
		exit 2
	fi
	for a in "$@"; do case "$a" in @*) prompt=\${a#@};; esac; done
	"${h.bin}/omp.base" "$@" || exit $?
	python3 - "$prompt" "$FAKE_FINALITY" <<'PYEOF'
import json, os, sys
with open(sys.argv[1]) as prompt:
    packet, _ = json.JSONDecoder().raw_decode(prompt.read().split("Packet:\\n", 1)[1])
path = packet["output"]["resultFile"]
if sys.argv[2] == "stale":
    # An earlier child only knows the old stable destination.
    os.replace(path, os.path.join("${h.resultDir}", packet["bead"] + ".reviewer.result.json"))
elif sys.argv[2] == "missing":
    os.unlink(path)
else:
    os.replace(path, path + ".tmp")
    os.replace(path + ".tmp", path)
PYEOF
	exit $?
fi
exec "${h.bin}/omp.base" "$@"
`);
	chmodSync(omp, 0o755);
}

async function runPipeline(h: Harness, bead: string, flags: Record<string, string | true>, extraEnv: Record<string, string>, pipeline = mod) {
	const merged: Record<string, string> = { ...h.env, ...extraEnv };
	const saved = new Map<string, string | undefined>();
	for (const [key, value] of Object.entries(merged)) {
		saved.set(key, process.env[key]);
		process.env[key] = value;
	}
	try {
		const out = await pipeline.pipelineCommand(h.request("run", {
			"--bead": bead, "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, "--board-channel": "testchan", ...flags,
		}));
		return { code: out.code, data: out.data as Record<string, unknown>, errors: out.errors ?? [] };
	} finally {
		for (const [key, value] of saved) {
			if (value === undefined) delete process.env[key];
			else process.env[key] = value;
		}
	}
}

const reviewFlags = { "--builder-model": "test-prov/b", "--reviewer-model": "test-prov/reviewer" };
const shortReview = { PIPELINE_REVIEWER_TIMEOUT_S: String(fixtureDeadlineS(1)) };

async function review(mode: string, pipeline = mod) {
	const h = await makeHarness();
	installLingerShim(h);
	const bead = `kit-finality-${mode}`;
	h.mkBead(bead);
	const out = await runPipeline(h, bead, reviewFlags, {
		FAKE_FINALITY: mode, ...(mode === "after-deadline" ? shortReview : {}),
	}, pipeline);
	return { h, bead, state: out.data["state"], voted: ledgerOf(h, bead).roles.reviewer.outcome === "APPROVE" };
}

test("conveyor role_finality P_F03", async () => {
	const late = await review("after-deadline");
	expect(existsSync(join(late.h.dir, "late-result"))).toBe(true);
	expect(late.state).toBe("BLOCKED:ROLE_TIMEOUT");
	expect(late.voted).toBe(false);
	const before = ledgerOf(late.h, late.bead);
	expect(before).toMatchObject({ bead: late.bead, parent: late.h.parent, roles: { reviewer: { outcome: "PENDING", model: "test-prov/reviewer" } } });
	await withMutant("P_F03", async (_url, mutant) => {
		const admittedLate = await review("after-deadline", mutant);
		expect(admittedLate.state).toBe("CLOSED");
		expect(admittedLate.voted).toBe(true);
	});
}, fixtureDeadlineS(45) * 1000);

test("conveyor role_finality P_F12", async () => {
	const stale = await review("stale");
	if (stale.voted) throw new Error("not ok P_F12: an earlier launch's artifact voted after a clean exit");
	expect(stale.state).toBe("BLOCKED:ROLE_NO_RESULT");
	await withMutant("P_F12", async (_url, mutant) => {
		const replay = await review("stale", mutant);
		expect(replay.state).toBe("CLOSED");
		expect(replay.voted).toBe(true);
	});
}, fixtureDeadlineS(40) * 1000);

async function nonstart(pipeline: PipelineModule, missing: boolean) {
	const h = await makeHarness();
	const bead = "kit-role-not-started";
	h.mkBead(bead);
	const omp = join(h.bin, "unlaunchable-omp");
	// The executable passes the file precheck in the second case, then exec fails on its missing interpreter.
	if (!missing) writeFileSync(omp, `#!${join(h.dir, "absent-interpreter")}\n`, { mode: 0o755 });
	return { h, bead, out: await runPipeline(h, bead, reviewFlags, { PIPELINE_OMP: omp }, pipeline) };
}

test("conveyor role_finality P_H27", async () => {
	const { h, bead, out } = await nonstart(mod, true);
	expect(out.errors[0]?.code).toBe("OMP_NOT_FOUND");
	expect(h.calls("br")).toEqual([]);
	expect(h.calls("ovnfs")).toEqual([]);
	expect(existsSync(join(h.resultDir, `${bead}.json`))).toBe(false);
	await withMutant("P_H27", async (_url, mutant) => {
		const { h: touched, out: uncaught } = await nonstart(mutant, true);
		expect(uncaught.data["state"]).toBe("BLOCKED:spawn-failed");
		expect(touched.calls("br").some(line => line.includes("--claim"))).toBe(true);
	});
}, fixtureDeadlineS(35) * 1000);

test("conveyor role_finality P_U23", async () => {
	const { h, bead, out } = await nonstart(mod, false);
	expect(out.data["state"]).toBe("BLOCKED:spawn-failed");
	expect(ledgerOf(h, bead)).toMatchObject({ tokensTotal: null, roles: { builder: { tokens: null } }, reservation: { released: true } });
	expect(h.calls("omp")).toEqual([]);
	await withMutant("P_U23", async (_url, mutant) => {
		expect((await nonstart(mutant, false)).out.data["state"]).toBe("BLOCKED:ROLE_TIMEOUT");
	});
}, fixtureDeadlineS(35) * 1000);

async function raceStart(url: URL, pipeline: PipelineModule) {
	const h = await makeHarness();
	installLingerShim(h);
	const bead = "kit-role-race";
	h.mkBead(bead);
	const startsFile = join(h.dir, "role-starts");
	const pidFile = join(h.dir, "driver-pid");
	const code = `
import { writeFileSync } from "node:fs";
import { runBeadPipeline } from ${JSON.stringify(url.href)};
writeFileSync(${JSON.stringify(pidFile)}, String(process.pid));
await runBeadPipeline(${JSON.stringify({ bead, repo: h.repo, resultDir: h.resultDir, parent: h.parent, boardChannel: "testchan" })});
`;
	const env = { PIPELINE_MAX_AGENTS: "1", FINALITY_BLOCK_MODEL: h.env["PIPELINE_MODEL"] ?? "" };
	const first = runFixtureAsync([process.execPath, "-e", code], { cwd: h.repo, env: { ...h.env, ...env }, floor_s: 35 });
	try {
		const deadline = performance.now() + fixtureDeadlineS(15) * 1000;
		// A separate native process signals via its owned marker; fake timers cannot observe that barrier.
		while (!existsSync(startsFile) && performance.now() < deadline) await Bun.sleep(25);
		if (!existsSync(startsFile)) throw new Error("first driver never reached the held native spawn");
		const second = await runPipeline(h, bead, { "--timeout-s": String(fixtureDeadlineS(1)) }, env, pipeline);
		const starts = readFileSync(startsFile, "utf8").trim().split("\n");
		return { starts, state: second.data["state"] };
	} finally {
		const started = existsSync(startsFile);
		if (started) process.kill(safePid(Number(readFileSync(pidFile, "utf8"))), "SIGKILL");
		const exited = await first;
		if (started) expect(exited.rc).toBe(-9);
	}
}

test("conveyor role_finality P_A11", async () => {
	expect(await raceStart(moduleUrl, mod)).toMatchObject({ starts: ["test-prov/test-model"], state: "BLOCKED:ROLE_IN_FLIGHT" });
	// P_A11 breaks the conveyor-driver private lock, so the second driver reaches the builder
	// station instead of stopping at ROLE_IN_FLIGHT. The builder checkpoint intent journal
	// (pending from the live first driver) still holds it there: exactly one spawn, still
	// BLOCKED and never CLOSED. The lock is defense in depth; the journal is the backstop.
	await withMutant("P_A11", async (url, mutant) => {
		const raced = await raceStart(url, mutant);
		expect(raced).toMatchObject({ starts: ["test-prov/test-model"], state: "BLOCKED:INTENT_RESULT_UNPROVEN" });
	});
}, fixtureDeadlineS(50) * 1000);

test("conveyor role_finality CONTROL", async () => {
	const valid = await review("valid");
	expect(valid).toMatchObject({ state: "CLOSED", voted: true });
	expect(await review("missing")).toMatchObject({ state: "BLOCKED:ROLE_NO_RESULT", voted: false });
}, fixtureDeadlineS(30) * 1000);

test("module ceiling role_finality", () => {
	// Parent conductor blob measured before the edit; frozen for history-free staged exports.
	const parent = { lines: 7827, bytes: 455923, longestByteLine: 567 };
	const path = "src/bead-pipeline.ts";
	const source = readFileSync(new URL("../../src/bead-pipeline.ts", import.meta.url), "utf8");
	const candidate = {
		lines: lineCount(source),
		bytes: Buffer.byteLength(source),
		longestByteLine: source.split("\n").reduce((max, line) => Math.max(max, Buffer.byteLength(line)), 0),
	};
	expect(moduleSizeFinding(path, candidate.lines, parent.lines)).toBeNull();
	expect(moduleSizeFinding(path, parent.lines + 1, parent.lines)).toContain("grew");
	console.log(`role_finality module ceiling ${JSON.stringify({ parent, candidate })}`);
});

function ledgerOf(h: Harness, bead: string): PipelineExports.PipelineLedger {
	return JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineExports.PipelineLedger;
}

test("a reviewer that wrote a valid result and then lingered past its deadline is accepted and the run closes", async () => {
	const h = await makeHarness();
	installLingerShim(h);
	h.mkBead("kit-late1");
	const out = await runPipeline(h, "kit-late1", { "--builder-model": "test-prov/b", "--reviewer-model": "test-prov/slow" }, { FAKE_LINGER: "test-prov/slow", PIPELINE_REVIEWER_TIMEOUT_S: "5" });
	expect(out.data["state"]).toBe("CLOSED");
	const late = ledgerOf(h, "kit-late1").events.filter(line => line.includes("wrote its result but did not exit within 5s"));
	expect(late.length).toBe(1);
}, fixtureDeadlineS(120) * 1000);

test("the lingering reviewer's killed child exits non-zero and that is not a ROLE_FAILED", async () => {
	const h = await makeHarness();
	installLingerShim(h);
	h.mkBead("kit-late2");
	const out = await runPipeline(h, "kit-late2", { "--builder-model": "test-prov/b", "--reviewer-model": "test-prov/slow" }, { FAKE_LINGER: "test-prov/slow", PIPELINE_REVIEWER_TIMEOUT_S: "5" });
	// The shim is stopped by the deadline, so its exit status is the kill's, never 0; the run must not end ROLE_FAILED.
	expect(out.data["state"]).not.toBe("BLOCKED:ROLE_FAILED");
	expect(out.data["state"]).toBe("CLOSED");
	expect(ledgerOf(h, "kit-late2").events.some(line => line.includes("ROLE_FAILED") || line.includes("exited "))).toBe(false);
}, fixtureDeadlineS(120) * 1000);

test("a reviewer that hangs without writing a result still ends BLOCKED:ROLE_TIMEOUT", async () => {
	const h = await makeHarness();
	installLingerShim(h);
	h.mkBead("kit-late3");
	const out = await runPipeline(h, "kit-late3", { "--builder-model": "test-prov/b", "--reviewer-model": "test-prov/hang" }, { FAKE_HANG: "test-prov/hang", PIPELINE_REVIEWER_TIMEOUT_S: "5" });
	expect(out.data["state"]).toBe("BLOCKED:ROLE_TIMEOUT");
}, fixtureDeadlineS(120) * 1000);
