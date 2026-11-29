import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { ExternalPackReport } from "../../src/external-pack.ts";
import { resolveOmpIdentity } from "../../src/paths.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";
import { nativeCacheEnv, writeBundledHarness, writeReleaseManifest } from "./release-manifest-fixture.ts";

const root = resolve(import.meta.dir, "../..");
const name = "kit-close-needs-evidence";
const rule = `rules/${name}.md`;
const cases = "cases.tsv";
const paths = [rule, cases] as const;
const inputs = join(root, "examples/first-check");
const pins = ["e13e350b04e5befc21635cc09695f9279ba1bd2d0fc25911ef3e02c4b2ee1fa0",
	"b77f2105c967c732effd6bf78050dab2a3a3566e3dc999cc7a6a7e350c5db76f"];

interface Receipt { ok: boolean; data: { overall: string; test: ExternalPackReport } }
function requireTwoCaseProof(rc: number | null, receipt: Receipt) {
	expect(rc).toBe(0);
	expect(receipt.ok).toBe(true);
	expect(receipt.data.overall).toBe("PASS");
	const report = receipt.data.test;
	expect(report).toMatchObject({ scope: "EXTERNAL_G1_G3", status: "PASS", exitCode: 0,
		counts: { rules: 1, cases: 2, quiet_cases: 1 }, failures: [],
		proofs: { G1_registration: { status: "PASS", observed_rules: 1 }, G2_payload: { status: "PASS", observed_cases: 2 },
			G3_quiet_prefix: { status: "PASS", observed_quiet_cases: 1, quiet_prefix_fires: 0 } } });
	expect(report.observations).toHaveLength(2);
	const [fire, quiet] = report.observations;
	expect(fire).toMatchObject({ rule: name, case_line: 2, expected: "fire", whole: "fire" });
	expect(quiet).toEqual({ rule: name, case_line: 3, expected: "quiet", whole: "quiet", prefix: null });
	const prefix = fire?.prefix;
	if (!prefix) throw new Error("fire must be caught on a bounded prefix");
	expect(prefix.phase).toBe("stream");
	expect(Number.isSafeInteger(prefix.position) && Number.isSafeInteger(prefix.wire_length)).toBe(true);
	expect(prefix.position).toBeGreaterThan(0);
	expect(prefix.position).toBeLessThanOrEqual(prefix.wire_length);
}

const guide = readFileSync(join(root, "README.md"), "utf8").split("#### First rule check\n")[1]?.split("```sh\n")[1]?.split("\n```")[0];
if (!guide) throw new Error("the shipped README must have a runnable first rule check");

async function handoutFixture(check: (run: (mode: "healthy" | "missing" | "reduced" | "no-bun") => Promise<Receipt | undefined>) => Promise<void>) {
	const scratch = ownedTmp("outsider-first-check");
	try {
		const home = join(scratch.path, "home");
		const prefix = join(home, ".local/opt/omp-kit");
		const release = join(prefix, "releases/1.0.0");
		const tools = join(scratch.path, "tools");
		const temp = join(scratch.path, "tmp");
		for (const directory of [join(release, "bin"), join(prefix, "bin"), tools, temp]) mkdirSync(directory, { recursive: true });
		const identity = resolveOmpIdentity(process.env);
		const launcher = join(release, "bin/omp-kit");
		const build = await runFixtureAsync([process.execPath, "build", "--compile", "--no-compile-autoload-dotenv",
			"--no-compile-autoload-bunfig", "--no-compile-autoload-tsconfig", join(root, "src/cli.ts"), `--outfile=${launcher}`],
			{ cwd: scratch.path, floor_s: 20 });
		expect(build.rc, build.stderr.toString()).toBe(0);
		symlinkSync("../releases/1.0.0/bin/omp-kit", join(prefix, "bin/omp-kit"));
		writeBundledHarness(release);
		mkdirSync(join(release, "policy"));
		for (const file of ["policy/ttsr.json", "scripts/rule-class.ts"]) copyFileSync(join(root, file), join(release, file));
		writeReleaseManifest(release);
		for (const name of ["python3", "mktemp", "mkdir", "git"]) {
			const tool = Bun.which(name);
			if (!tool) throw new Error(`first-check fixture requires ${name}`);
			symlinkSync(tool, join(tools, name));
		}
		symlinkSync(identity.launcher, join(tools, "omp"));
		const bunPath = join(scratch.path, "bun-path");
		mkdirSync(bunPath);
		symlinkSync(process.execPath, join(bunPath, "bun"));
		const python = Bun.which("python3");
		if (!python) throw new Error("first-check fixture requires python3");
		const installed = await runFixtureAsync([launcher, "--version"], { cwd: scratch.path, env: { HOME: home, TMPDIR: temp, PATH: tools } });
		expect(installed.rc, installed.stderr.toString()).toBe(0);
		const version = installed.stdout.toString().trim().replace(/^omp-kit /, "");
		expect(installed.stdout.toString().trim()).toBe("omp-kit 1.0.0");
		const url = `https://raw.githubusercontent.com/JYeswak/omp-kit-companion/v${version}/examples/first-check/`;
		for (const [i, file] of paths.entries()) {
			const digest = createHash("sha256").update(readFileSync(join(inputs, file))).digest("hex");
			expect(digest).toBe(pins[i]);
		}
		const requests = join(scratch.path, "requests");
		writeFileSync(join(tools, "curl"), `#!${python}
import os, pathlib, sys
args = sys.argv[1:]
base = ${JSON.stringify(url)}
assert args[-1].startswith(base)
name = args[-1][len(base):]
assert name in ${JSON.stringify(paths)} and args[-2] == name and args[-3] == "-o"
with open(${JSON.stringify(requests)}, "a") as log:
    log.write(name + "\\n")
mode = os.environ["HANDOUT_CASE"]
if mode == "missing" and name == "cases.tsv":
    sys.exit(22)
source = pathlib.Path(${JSON.stringify(inputs)}, name).read_bytes()
if mode == "reduced" and name == "cases.tsv":
    source = b"".join(source.splitlines(keepends=True)[:2])
pathlib.Path(name).write_bytes(source)
`, { mode: 0o700 });
		await check(async mode => {
			writeFileSync(requests, "");
			const rootForHarness = process.env.OMP_KIT_TEST_WORK_ROOT;
			const attempt = await runFixtureAsync(["/bin/sh", "-c", guide], { cwd: scratch.path, floor_s: 20,
				env: { ...nativeCacheEnv, HOME: home, TMPDIR: realpathSync(temp), HANDOUT_CASE: mode, OMP_SRC: identity.source,
					// A real package/verified source cache only; the fixture may not fetch or alter either.
					OMP_KIT_OMP_SRC_FETCH: "0",
					...(rootForHarness ? { OMP_KIT_TEST_WORK_ROOT: rootForHarness, OMP_KIT_CASE_CWD: process.env.OMP_KIT_CASE_CWD } : {}),
					PATH: mode === "no-bun" ? tools : `${bunPath}:${tools}` } });
			const [verified, json] = attempt.stdout.toString().trim().split("\n");
			const stderr = attempt.stderr.toString();
			console.log(`first check rc=${attempt.rc}\n${attempt.stdout.toString()}${stderr}`);
			expect(attempt.truncated).toBe(false);
			expect(readFileSync(requests, "utf8").trim().split("\n").filter(Boolean)).toEqual(mode === "no-bun" ? [] : paths);
			if (mode !== "healthy") {
				expect(attempt.rc).toBe(mode === "no-bun" ? 127 : mode === "missing" ? 2 : 1);
				expect(stderr).toContain({ "no-bun": "first check: install Bun and put bun on PATH",
					missing: "first check: cannot fetch cases.tsv", reduced: "first check: invalid handout bytes for cases.tsv" }[mode]);
				expect(verified).toBe("");
				return undefined;
			}
			expect(verified).toStartWith(`Verified v${version} handout in `);
			expect(json).toBeDefined();
			const receipt = JSON.parse(json!) as Receipt;
			requireTwoCaseProof(attempt.rc, receipt);
			return receipt;
		});
	} finally { scratch.cleanup(); }
}

test("HE-P1 shipped files run exactly two real matcher observations", async () => {
	await handoutFixture(async run => { await run("healthy"); });
}, fixtureDeadlineS(40) * 1000);

test("HE-N1 missing or wrong handout cannot look green", async () => {
	await handoutFixture(async run => {
		await run("missing");
		await run("reduced");
		await run("no-bun");
		const control = await run("healthy");
		if (!control) throw new Error("recovery did not produce a real matcher receipt");
		const { data: { test: report } } = control;
		const greenLookingReduction = { ...control, data: { ...control.data, test: { ...report,
			observations: report.observations.filter(observation => observation.expected !== "quiet") } } };
		expect(() => requireTwoCaseProof(0, greenLookingReduction)).toThrow();
	});
}, fixtureDeadlineS(45) * 1000);
