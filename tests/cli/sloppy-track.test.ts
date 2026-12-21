import { afterAll, expect, test } from "bun:test";
import { basename, delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { realpathSync } from "node:fs";
import { ownedTmp, type OwnedTmp } from "../../src/kitlib/tmp.ts";
import { resolveOmpIdentity } from "../../src/paths.ts";
import { fixtureDeadlineS, runFixtureAsync, withoutMailEnv } from "./fixture-process.ts";

const cwd = resolve(import.meta.dir, "../..");
const packageName = "@oh-my-pi/pi-coding-agent";
const specimen = "./tests/cli/scratch-durability.test.ts";
const workflow = ".github/workflows/ci-long.yml";
const decode = new TextDecoder();
const installs = new Map<string, OwnedTmp>();
const setupS = 90;
const replayS = 30;

type Lane = "certified" | "capable";
interface Runtime { launcher: string; version: string }

afterAll(() => { for (const install of installs.values()) install.cleanup(); });

async function pins() {
	const certified: string = (await Bun.file(join(cwd, "scripts/omp-compat.json")).json()).certified;
	// plant-parent.sh supplies the older workflow; without the dedicated pin it used certified for both.
	const planted = process.env.OMP_VERSION;
	const source = planted?.endsWith(".yml") ? planted : join(cwd, workflow);
	const config = Bun.YAML.parse(await Bun.file(source).text()) as { env?: Record<string, string> };
	const capable = config.env?.SLOPPYTRACK1_CAPABLE_VERSION ?? certified;
	for (const version of [certified, capable]) expect(version).toMatch(/^\d+\.\d+\.\d+$/);
	if (process.env.SLOPPYTRACK1_CERTIFIED_VERSION !== undefined)
		expect(process.env.SLOPPYTRACK1_CERTIFIED_VERSION).toBe(certified);
	if (source === join(cwd, workflow) && process.env.SLOPPYTRACK1_CAPABLE_VERSION !== undefined)
		expect(process.env.SLOPPYTRACK1_CAPABLE_VERSION).toBe(capable);
	return { certified, capable };
}

async function launcherVersion(launcher: string): Promise<string> {
	const result = await runFixtureAsync([launcher, "--version"], { cwd, label: "sloppytrack-omp-version" });
	expect(result.rc, decode.decode(result.stderr)).toBe(0);
	const match = /^omp\/(\d+\.\d+\.\d+)$/.exec(decode.decode(result.stdout).trim());
	if (!match?.[1]) throw new Error(`invalid version from ${launcher}`);
	return match[1];
}

async function runtime(version: string, supplied: string | undefined): Promise<Runtime> {
	if (supplied !== undefined) {
		expect(isAbsolute(supplied) && basename(supplied) === "omp", "supply an absolute bin/omp path").toBe(true);
		expect(await launcherVersion(supplied), `explicit OMP runtime ${supplied}`).toBe(version);
		return { launcher: supplied, version };
	}
	const stock = Bun.which("omp");
	if (stock !== null && (await launcherVersion(stock)) === version) return { launcher: stock, version };
	let install = installs.get(version);
	if (!install) {
		install = ownedTmp("sloppytrack-omp");
		installs.set(version, install);
		await Bun.write(join(install.path, "package.json"), JSON.stringify({ private: true, dependencies: { [packageName]: version } }));
		const result = await runFixtureAsync([process.execPath, "install", "--ignore-scripts", "--no-save"], {
			cwd: install.path, floor_s: setupS, label: `sloppytrack-install-${version}`,
			env: { PATH: process.env.PATH, HOME: install.path, TMPDIR: install.path,
				BUN_INSTALL_CACHE_DIR: join(install.path, "cache"), XDG_CONFIG_HOME: install.path },
		});
		expect(result.rc, decode.decode(result.stderr)).toBe(0);
	}
	const launcher = join(install.path, "node_modules", ".bin", "omp");
	expect(await launcherVersion(launcher)).toBe(version);
	return { launcher, version };
}

async function replay({ launcher, version }: Runtime, lane: Lane) {
	const env = withoutMailEnv(process.env);
	for (const key of ["OMP_PATH", "OMP_BIN", "OMP", "OMP_SRC"]) delete env[key];
	Object.assign(env, {
		PATH: [dirname(launcher), env.PATH].filter(Boolean).join(delimiter),
		OMP_KIT_OMP_SRC_FETCH: "0", SLOPPYTRACK1_LANE: lane,
	});
	const selected = resolveOmpIdentity(env);
	expect(selected.launcher).toBe(realpathSync(launcher));
	const native: { version: string } = await Bun.file(join(selected.nativeRoot, "package.json")).json();
	expect(native.version, "resolved native module must match its OMP launcher").toBe(version);
	const filter = lane === "certified" ? "^SLOPPYTRACK1 certified inspector" : "^SLOPPYEDIT1: a sloppy edit";
	const result = await runFixtureAsync([process.execPath, "--no-env-file", "test", specimen, "-t", filter], {
		cwd, env, floor_s: replayS, label: `sloppytrack-${lane}-${version}`,
	});
	const text = decode.decode(result.stdout) + decode.decode(result.stderr);
	console.log(`SLOPPYTRACK1 ${lane}: omp/${version} native=${native.version} rc=${result.rc}\n${text.trimEnd()}`);
	return { rc: result.rc, text };
}

test("SLOPPYTRACK1 both versioned native lanes are judged", async () => {
	const pin = await pins();
	const old = await runtime(pin.certified, process.env.SLOPPYTRACK1_CERTIFIED_OMP);
	const unsupported = await replay(old, "certified");
	expect(unsupported.rc, unsupported.text).toBe(0);
	expect(unsupported.text).toMatch(/\b1 pass\b/);
	const capable = pin.capable === pin.certified ? old : await runtime(pin.capable, process.env.SLOPPYTRACK1_CAPABLE_OMP);
	const supported = await replay(capable, "capable");
	expect(supported.rc, supported.text).toBe(0);
	expect(supported.text).toMatch(/\b2 pass\b/);
}, fixtureDeadlineS(2 * (setupS + replayS)) * 1000);

test("SLOPPYTRACK1 planted old inspector cannot qualify the capable lane", async () => {
	const pin = await pins();
	const old = await runtime(pin.certified, process.env.SLOPPYTRACK1_CERTIFIED_OMP);
	const planted = await replay(old, "capable");
	expect(planted.rc, planted.text).toBe(1);
	expect(planted.text).toContain("SLOPPYTRACK1 capable inspector must report the owned scratch target");
	expect(planted.text).toContain("SLOPPYTRACK1 capable inspector must reach the content refusal");
	expect(planted.text).toMatch(/\b2 fail\b/);
}, fixtureDeadlineS(setupS + replayS) * 1000);
