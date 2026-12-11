import { createHash } from "node:crypto";
import { afterAll, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cachedOmpPackage, ensureOmpSource } from "../../src/omp-source-cache.ts";
import { resolveOmpIdentity, verifyTernOmpSource } from "../../src/paths.ts";
import { resolveOmpSource } from "../../scripts/rule-class.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { applyScratch, defaultLiveness, defaultRunner } from "../../src/scratch.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";
afterAll(cleanupAllOwnedTmp);

// Real paths: macOS tmpdir() sits under the /var -> /private/var symlink.
const base = realpathSync(ownedTmp("omp-source-cache").path);
afterAll(() => rmSync(base, { recursive: true, force: true }));
let n = 0;
const fresh = () => join(base, `cache-${++n}`);
const PKG = ["node_modules", "@oh-my-pi", "pi-coding-agent"];
const OTEL_RUNTIME_ENTRY = "node_modules/@opentelemetry/api/dist/index.mjs";

test("BUNEXTRACTOWNER1 contains the real cold install and retires failed and completed extraction", async () => {
	const zone = fresh();
	const home = join(zone, "home");
	const ambient = join(zone, "ambient");
	const tools = join(zone, "bin");
	const cache = join(zone, "cache");
	for (const dir of [home, ambient, tools]) mkdirSync(dir, { recursive: true });
	const foreign = join(ambient, "foreign.keep");
	writeFileSync(foreign, "not an extraction");
	const version = "9.9.9";
	const name = "@oh-my-pi/pi-coding-agent";
	const otel = "@opentelemetry/api";
	const pkg = { name, version, dependencies: { [otel]: "1.9.0" } };
	const support = { name: otel, version: "1.9.0" };
	const tar = async (files: Record<string, string>) => new Bun.Archive(files, { compress: "gzip" }).blob();
	const archives = await Promise.all([
		tar({ "package/package.json": JSON.stringify(pkg), "package/src/export/ttsr.ts": "export {};",
			"package/src/capability/rule.ts": "export {};", "package/src/discovery/helpers.ts": "export {};" }),
		tar({ "package/package.json": JSON.stringify(support), "package/dist/index.mjs": "export const context = {};" }),
	]);
	const integrity = await Promise.all(archives.map(async archive =>
		"sha512-" + createHash("sha512").update(new Uint8Array(await archive.arrayBuffer())).digest("base64")));
	const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request, self) {
		const path = decodeURIComponent(new URL(request.url).pathname);
		for (const [i, manifest] of [pkg, support].entries()) {
			if (path === "/" + i + ".tgz") return new Response(archives[i]);
			if (path === "/" + manifest.name) return Response.json({ name: manifest.name, "dist-tags": { latest: manifest.version },
				versions: { [manifest.version]: { ...manifest, dist: { tarball: new URL(i + ".tgz", self.url).href, integrity: integrity[i] } } } });
		}
		return new Response("fixture route not found", { status: 404 });
	} });
	try {
		writeFileSync(join(home, ".npmrc"), "registry=" + server.url.href + "\n");
		const trace = join(home, "installs.jsonl");
		const ownerPrefix = "omp-source-extract.";
		// Plant Bun's orphan shape in the actual child TMPDIR, then let stock Bun install the real local tarballs.
		// A fixture-only failed install stops just after creating that same residue.
		writeFileSync(join(tools, "bun"), [
			"#!" + process.execPath,
			'import { appendFileSync, existsSync, fstatSync, mkdirSync, readFileSync, statSync } from "node:fs";',
			' import { join } from "node:path";',
			"import { run } from " + JSON.stringify(join(import.meta.dir, "../../src/kitlib/run.ts")) + ";",
			"const tmp = process.env.TMPDIR; const marker = join(tmp, '.owner');",
			"const owned = existsSync(marker); const pin = owned ? fstatSync(3) : null; const dir = statSync(tmp);",
			"const pinned = pin !== null && pin.dev === dir.dev && pin.ino === dir.ino;",
			"const args = process.argv.slice(2);",
			"appendFileSync(" + JSON.stringify(trace) + ", JSON.stringify({ tmp, cache: args.find(a => a.startsWith('--cache-dir=')), pinned, marker: owned ? readFileSync(marker, 'utf8') : null }) + '\\n');",
			"mkdirSync(join(tmp, '.0123456789abcdef-00000000.pi-coding-agent'), { recursive: true });",
			"if (args[1].endsWith('@9.9.8')) process.exit(27);",
			"if (args[1].endsWith('@9.9.7')) { const owner = readFileSync(marker, 'utf8'); if (!owner.startsWith('pid=' + process.ppid + '\\n')) process.exit(28); process.kill(process.ppid, 'SIGKILL'); process.exit(29); }",
			"const child = await run([" + JSON.stringify(process.execPath) + ", ...args], { deadline_s: " + fixtureDeadlineS(10) + " });",
			"process.stdout.write(child.stdout); process.stderr.write(child.stderr); process.exit(child.rc ?? 1);",
		].join("\n"), { mode: 0o700 });
		const driver = "import { ensureOmpSource } from " + JSON.stringify(join(import.meta.dir, "../../src/omp-source-cache.ts")) +
			"; console.log(ensureOmpSource(process.argv[1], process.env));";
		const execute = (wanted: string) => runFixtureAsync([process.execPath, "-e", driver, wanted], { cwd: zone, env: { HOME: home, PATH: tools + ":/usr/bin:/bin", TMPDIR: ambient, OMP_KIT_OMP_SRC_CACHE: cache }, floor_s: 15 });
		const readTrace = () => readFileSync(trace, "utf8").trim().split("\n").map(line => JSON.parse(line));
		const cold = await execute(version);
		expect({ rc: cold.rc, stderr: new TextDecoder().decode(cold.stderr) }).toEqual({ rc: 0, stderr: "" });
		const [completed] = readTrace();
		expect(completed.tmp).toStartWith(join(ambient, ownerPrefix));
		expect(completed.marker).toContain("label=omp-source-extract\n");
		expect(completed.pinned).toBe(true);
		expect(completed.cache).toBe("--cache-dir=" + join(completed.tmp, "cache"));
		expect(existsSync(completed.tmp)).toBe(false);
		expect(readdirSync(ambient)).toEqual(["foreign.keep"]);
		const receipt = JSON.parse(readFileSync(join(cache, version, ".verified.json"), "utf8"));
		expect(receipt.integrity).toBe(integrity[0]);
		const warm = await execute(version);
		expect(warm.rc).toBe(0);
		expect(warm.stdout).toEqual(cold.stdout);
		expect(readTrace()).toHaveLength(1);
		const failed = await execute("9.9.8");
		expect(failed.rc).toBe(1);
		expect(new TextDecoder().decode(failed.stderr)).toContain("failed (exit 27)");
		const [, aborted] = readTrace();
		expect(aborted.tmp).toStartWith(join(ambient, ownerPrefix));
		expect(aborted.marker).toContain("label=omp-source-extract\n");
		expect(aborted.pinned).toBe(true);
		expect(existsSync(aborted.tmp)).toBe(false);
		expect(readdirSync(ambient)).toEqual(["foreign.keep"]);
		expect(readdirSync(cache)).toEqual([version]);

		const killed = await execute("9.9.7");
		expect(killed.rc).toBe(-9);
		const crashed = readTrace().at(-1);
		expect(crashed.tmp).toStartWith(join(ambient, ownerPrefix));
		expect(existsSync(crashed.tmp)).toBe(true);
		const emptyRoot = join(zone, "no-other-scratch");
		mkdirSync(emptyRoot);
		const oldRoots = process.env.OMP_KIT_SCRATCH_ROOTS;
		process.env.OMP_KIT_SCRATCH_ROOTS = emptyRoot;
		try {
			const result = applyScratch(home, { home, runtimeRepo: zone, systemTempBases: [ambient],
				checkoutProbe: () => null, cursorStore: null, liveness: defaultLiveness(),
				run: (argv, options) => defaultRunner(argv[0] === "lsof"
					? ["lsof", "-a", "-p", String(process.pid), ...argv.slice(1)] : argv, options),
			});
			expect(result.applied.find(row => row.dir === crashed.tmp)?.action).toBe("REAP");
			expect(existsSync(crashed.tmp)).toBe(false);
			expect(readFileSync(foreign, "utf8")).toBe("not an extraction");
			expect(cachedOmpPackage("9.9.7", { OMP_KIT_OMP_SRC_CACHE: cache })).toBeNull();
		} finally {
			if (oldRoots === undefined) Reflect.deleteProperty(process.env, "OMP_KIT_SCRATCH_ROOTS");
			else process.env.OMP_KIT_SCRATCH_ROOTS = oldRoots;
		}
	} finally { server.stop(true); }
}, fixtureDeadlineS(45) * 1000);
function addOtelRuntime(versionDir: string): void {
	const entry = join(versionDir, OTEL_RUNTIME_ENTRY);
	mkdirSync(join(entry, ".."), { recursive: true });
	writeFileSync(entry, "export const context = {};\n");
}

/** What a successful `bun add` leaves behind; every field can be planted wrong. */
function fakeInstall(opts: { version?: string; integrity?: string | null; matcher?: boolean; status?: number } = {}) {
	const calls: string[] = [];
	const install = (cwd: string, spec: string) => {
		calls.push(spec);
		const requested = spec.slice(spec.lastIndexOf("@") + 1);
		const version = opts.version ?? requested;
		const pkg = join(cwd, ...PKG);
		mkdirSync(join(pkg, "src", "export"), { recursive: true });
		mkdirSync(join(pkg, "src", "capability"), { recursive: true });
		mkdirSync(join(pkg, "src", "discovery"), { recursive: true });
		mkdirSync(join(cwd, "node_modules", "@oh-my-pi", "pi-natives"), { recursive: true });
		writeFileSync(join(cwd, "node_modules", "@oh-my-pi", "pi-natives", "package.json"), JSON.stringify({ name: "@oh-my-pi/pi-natives", version }));
		writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "@oh-my-pi/pi-coding-agent", version }));
		addOtelRuntime(cwd);
		for (const file of opts.matcher === false ? ["export/ttsr.ts"] : ["export/ttsr.ts", "capability/rule.ts", "discovery/helpers.ts"]) {
			writeFileSync(join(pkg, "src", file), "export {};\n");
		}
		const integrity = opts.integrity === undefined ? "sha512-R7BaZ9wxsrQhxfYxt8bXczwmfDctUPklqSLAeDulbl716WxnVCSBe6MYIscyJ+oRq7bqsq+s+tDNEf1HWG/R6A==" : opts.integrity;
		writeFileSync(join(cwd, "bun.lock"), `{\n  "packages": {\n    "@oh-my-pi/pi-coding-agent": ["@oh-my-pi/pi-coding-agent@${version}", "", {}${integrity ? `, "${integrity}"` : ""}],\n  }\n}\n`);
		return { status: opts.status ?? 0, output: "installed" };
	};
	return { install, calls };
}

test("installs exactly the requested version once, then serves it from the cache", () => {
	const env = { OMP_KIT_OMP_SRC_CACHE: fresh() };
	const fake = fakeInstall();
	const pkg = ensureOmpSource("9.9.9", env, { install: fake.install });
	expect(pkg).toBe(join(env.OMP_KIT_OMP_SRC_CACHE, "9.9.9", ...PKG));
	expect(existsSync(join(env.OMP_KIT_OMP_SRC_CACHE, "9.9.9", ".verified.json"))).toBe(true);
	expect(ensureOmpSource("9.9.9", env, { install: fake.install })).toBe(pkg);
	expect(fake.calls).toEqual(["@oh-my-pi/pi-coding-agent@9.9.9"]);
	expect(readdirSync(env.OMP_KIT_OMP_SRC_CACHE).filter(name => name.includes("staging"))).toEqual([]);
});

test("refuses an install that reports another version and caches nothing", () => {
	const env = { OMP_KIT_OMP_SRC_CACHE: fresh() };
	expect(() => ensureOmpSource("9.9.9", env, { install: fakeInstall({ version: "9.9.8" }).install }))
		.toThrow("reports version 9.9.8, not 9.9.9");
	expect(cachedOmpPackage("9.9.9", env)).toBeNull();
	expect(readdirSync(env.OMP_KIT_OMP_SRC_CACHE)).toEqual([]);
});

test("refuses an install with no sha512 integrity in the lockfile, or without matcher source", () => {
	const env = { OMP_KIT_OMP_SRC_CACHE: fresh() };
	expect(() => ensureOmpSource("9.9.9", env, { install: fakeInstall({ integrity: null }).install })).toThrow("no sha512 integrity");
	expect(() => ensureOmpSource("9.9.9", env, { install: fakeInstall({ matcher: false }).install })).toThrow("lacks matcher source");
	expect(() => ensureOmpSource("9.9.9", env, { install: fakeInstall({ status: 1 }).install })).toThrow("failed (exit 1)");
	expect(readdirSync(env.OMP_KIT_OMP_SRC_CACHE)).toEqual([]);
});

test("a cached directory whose manifest names another version is not served", () => {
	const env = { OMP_KIT_OMP_SRC_CACHE: fresh() };
	ensureOmpSource("9.9.9", env, { install: fakeInstall().install });
	writeFileSync(join(env.OMP_KIT_OMP_SRC_CACHE, "9.9.9", ...PKG, "package.json"), JSON.stringify({ name: "@oh-my-pi/pi-coding-agent", version: "9.9.7" }));
	expect(cachedOmpPackage("9.9.9", env)).toBeNull();
	const fake = fakeInstall();
	ensureOmpSource("9.9.9", env, { install: fake.install });
	expect(fake.calls.length).toBe(1);
});

test("cached source refuses a forged or mismatched registry receipt", () => {
	const cache = fresh();
	const env = { OMP_KIT_OMP_SRC_CACHE: cache };
	ensureOmpSource("9.9.9", env, { install: fakeInstall().install });
	const receipt = join(cache, "9.9.9", ".verified.json");
	const original = JSON.parse(readFileSync(receipt, "utf8"));
	for (const patch of [{ version: "9.9.8" }, { package: "another-package" }, { integrity: "sha512-forged" }]) {
		writeFileSync(receipt, JSON.stringify({ ...original, ...patch }));
		expect(cachedOmpPackage("9.9.9", env)).toBeNull();
	}
});
test("a cached package missing a declared runtime entrypoint is rejected and repaired", () => {
	const cache = fresh();
	const env = { OMP_KIT_OMP_SRC_CACHE: cache };
	const pkg = ensureOmpSource("9.9.9", env, { install: fakeInstall().install });
	const entry = join(cache, "9.9.9", OTEL_RUNTIME_ENTRY);
	rmSync(entry);
	expect(cachedOmpPackage("9.9.9", env)).toBeNull();
	const repair = fakeInstall();
	expect(ensureOmpSource("9.9.9", env, { install: repair.install })).toBe(pkg);
	expect(repair.calls).toEqual(["@oh-my-pi/pi-coding-agent@9.9.9"]);
	expect(existsSync(entry)).toBe(true);
});

test("Tern observe identity binds launcher bytes and exact-version cached source", () => {
	const cache = fresh();
	const env = { OMP_KIT_OMP_SRC_CACHE: cache };
	const pkg = ensureOmpSource("9.9.9", env, { install: fakeInstall().install });
	const manager = join(base, `tern-proof-${++n}`);
	mkdirSync(join(manager, "versions"), { recursive: true });
	const launcher = join(manager, "versions", "9.9.9");
	const bytes = '#!/bin/sh\necho "9.9.9"\n';
	writeFileSync(launcher, bytes);
	const state = { managed: true, installed: { version: "9.9.9", sha256: createHash("sha256").update(bytes).digest("hex") } };
	writeFileSync(join(manager, "state.json"), JSON.stringify(state));
	expect(verifyTernOmpSource(launcher, join(pkg, "src"))).toBe(true);
	writeFileSync(launcher, '#!/bin/sh\necho "9.9.9"\n# foreign same-version bytes\n');
	expect(verifyTernOmpSource(launcher, join(pkg, "src"))).toBe(false);
	writeFileSync(launcher, bytes);
	writeFileSync(join(cache, "9.9.9", ".verified.json"), "{}");
	expect(verifyTernOmpSource(launcher, join(pkg, "src"))).toBe(false);
});

test("planted: a Tern launcher resolves to the verified cache over a same-version bun-global, and verify agrees", () => {
	const cache = fresh();
	const pkg = ensureOmpSource("9.9.9", { OMP_KIT_OMP_SRC_CACHE: cache }, { install: fakeInstall().install });
	const manager = join(base, `tern-bun-${++n}`);
	mkdirSync(join(manager, "versions"), { recursive: true });
	mkdirSync(join(manager, "bin"), { recursive: true });
	const launcher = join(manager, "versions", "9.9.9");
	const bytes = '#!/bin/sh\necho "omp/9.9.9"\n';
	writeFileSync(launcher, bytes);
	chmodSync(launcher, 0o755);
	symlinkSync("../versions/9.9.9", join(manager, "bin", "omp"));
	writeFileSync(join(manager, "state.json"), JSON.stringify({ managed: true, installed: { version: "9.9.9", sha256: createHash("sha256").update(bytes).digest("hex") } }));
	const bun = join(base, `bun-${n}`);
	fakeInstall().install(join(bun, "install", "global"), "@oh-my-pi/pi-coding-agent@9.9.9");
	const identity = resolveOmpIdentity({ PATH: join(manager, "bin"), BUN_INSTALL: bun, OMP_KIT_OMP_SRC_CACHE: cache, OMP_KIT_OMP_SRC_FETCH: "0" });
	expect(identity.source).toBe(realpathSync(join(pkg, "src")));
	expect(verifyTernOmpSource(identity.launcher, identity.source)).toBe(true);
	// Control: without the Tern state the same layout is generic, and the bun-global wins as before.
	const plain = compiledLauncher("9.9.9");
	expect(resolveOmpIdentity({ PATH: plain, BUN_INSTALL: bun, OMP_KIT_OMP_SRC_CACHE: cache, OMP_KIT_OMP_SRC_FETCH: "0" }).source)
		.toBe(realpathSync(join(bun, "install", "global", ...PKG, "src")));
	// Control: a cached source whose launcher sha check fails still fails verify.
	writeFileSync(launcher, '#!/bin/sh\necho "omp/9.9.9"\n# foreign\n');
	expect(verifyTernOmpSource(identity.launcher, identity.source)).toBe(false);
}, fixtureDeadlineS(30) * 1000); // two `omp --version` probes, each under the product's 15 s spawn limit

test("off switch, missing cache root and non-release versions refuse before any install", () => {
	const fake = fakeInstall();
	expect(() => ensureOmpSource("9.9.9", { OMP_KIT_OMP_SRC_CACHE: fresh(), OMP_KIT_OMP_SRC_FETCH: "0" }, { install: fake.install })).toThrow("OMP_KIT_OMP_SRC_FETCH=0");
	expect(() => ensureOmpSource("9.9.9", {}, { install: fake.install })).toThrow("no HOME or OMP_KIT_OMP_SRC_CACHE");
	expect(() => ensureOmpSource("9.9.9-rc.1", { OMP_KIT_OMP_SRC_CACHE: fresh() }, { install: fake.install })).toThrow("non-release version");
	expect(fake.calls).toEqual([]);
});

test("keeps the two newest versions", () => {
	const env = { OMP_KIT_OMP_SRC_CACHE: fresh() };
	for (const v of ["9.9.1", "9.10.0", "9.9.12"]) ensureOmpSource(v, env, { install: fakeInstall().install });
	expect(readdirSync(env.OMP_KIT_OMP_SRC_CACHE).filter(name => !name.startsWith(".")).sort()).toEqual(["9.10.0", "9.9.12"]);
});

/** A compiled launcher outside any package, like Tern's omp: it only answers --version. */
function compiledLauncher(version: string): string {
	const dir = join(base, `compiled-${++n}`);
	mkdirSync(dir, { recursive: true });
	const launcher = join(dir, "omp");
	writeFileSync(launcher, `#!/bin/sh\necho "omp/${version}"\n`);
	chmodSync(launcher, 0o755);
	return dir;
}

test("product resolver: a compiled launcher with no same-version package resolves to the cache", () => {
	const cache = fresh();
	ensureOmpSource("9.9.9", { OMP_KIT_OMP_SRC_CACHE: cache }, { install: fakeInstall().install });
	const identity = resolveOmpIdentity({ PATH: compiledLauncher("9.9.9"), BUN_INSTALL: join(base, "no-bun"), OMP_KIT_OMP_SRC_CACHE: cache, OMP_KIT_OMP_SRC_FETCH: "0" });
	expect(identity.source).toBe(realpathSync(join(cache, "9.9.9", ...PKG, "src")));
	expect(identity.nativeRoot).toBe(realpathSync(join(cache, "9.9.9", "node_modules", "@oh-my-pi", "pi-natives")));
});

test("product resolver: a cache of another version is never used", () => {
	const cache = fresh();
	ensureOmpSource("9.9.8", { OMP_KIT_OMP_SRC_CACHE: cache }, { install: fakeInstall().install });
	expect(() => resolveOmpIdentity({ PATH: compiledLauncher("9.9.9"), BUN_INSTALL: join(base, "no-bun"), OMP_KIT_OMP_SRC_CACHE: cache, OMP_KIT_OMP_SRC_FETCH: "0" }))
		.toThrow("cannot locate @oh-my-pi/pi-coding-agent 9.9.9 for OMP launcher");
});

test("gate resolver: a compiled launcher alone takes the cache's src; without a cache it still refuses", () => {
	const PATH = compiledLauncher("9.9.9");
	const pkg = join(base, "gate-pkg");
	expect(resolveOmpSource({ env: { PATH, BUN_INSTALL: join(base, "no-bun") }, launcherVersion: () => "9.9.9", sourceCache: version => (version === "9.9.9" ? pkg : null) }))
		.toBe(join(pkg, "src"));
	expect(() => resolveOmpSource({ env: { PATH, BUN_INSTALL: join(base, "no-bun") }, launcherVersion: () => "9.9.9", sourceCache: () => null }))
		.toThrow("cannot locate the omp 9.9.9 package source");
});

/** A Tern-managed omp: versions/9.9.9 binary beside state.json, plus an unverified omp-src package. */
function ternManaged(stated: string | null, pkgVersion: string | null, matcher = true): { path: string; cache: string } {
	const app = join(base, `tern-${++n}`);
	mkdirSync(join(app, "bin"), { recursive: true });
	mkdirSync(join(app, "versions"), { recursive: true });
	writeFileSync(join(app, "versions", "9.9.9"), `#!/bin/sh\necho "omp/9.9.9"\n`);
	chmodSync(join(app, "versions", "9.9.9"), 0o755);
	symlinkSync("../versions/9.9.9", join(app, "bin", "omp"));
	if (stated !== null) writeFileSync(join(app, "state.json"), JSON.stringify({ installed: { version: stated } }));
	const cache = join(base, `tern-cache-${n}`);
	if (pkgVersion !== null) {
		const pkg = join(cache, "9.9.9", ...PKG);
		for (const dir of ["export", "capability", "discovery"]) mkdirSync(join(pkg, "src", dir), { recursive: true });
		mkdirSync(join(cache, "9.9.9", "node_modules", "@oh-my-pi", "pi-natives"), { recursive: true });
		writeFileSync(join(cache, "9.9.9", "node_modules", "@oh-my-pi", "pi-natives", "package.json"), JSON.stringify({ name: "@oh-my-pi/pi-natives", version: pkgVersion }));
		writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "@oh-my-pi/pi-coding-agent", version: pkgVersion }));
		addOtelRuntime(join(cache, "9.9.9"));
		for (const file of matcher ? ["export/ttsr.ts", "capability/rule.ts", "discovery/helpers.ts"] : ["export/ttsr.ts", "capability/rule.ts"]) {
			writeFileSync(join(pkg, "src", file), "export {};\n");
		}
	}
	return { path: join(app, "bin"), cache };
}

test("product resolver: a Tern-managed launcher resolves its corroborated package without the npm receipt", () => {
	const { path, cache } = ternManaged("9.9.9", "9.9.9");
	const identity = resolveOmpIdentity({ PATH: path, BUN_INSTALL: join(base, "no-bun"), OMP_KIT_OMP_SRC_CACHE: cache, OMP_KIT_OMP_SRC_FETCH: "0" });
	expect(identity.source).toBe(realpathSync(join(cache, "9.9.9", ...PKG, "src")));
});
test("Tern-managed source refuses a package missing a required runtime dependency", () => {
	const { path, cache } = ternManaged("9.9.9", "9.9.9");
	rmSync(join(cache, "9.9.9", OTEL_RUNTIME_ENTRY));
	expect(() => resolveOmpIdentity({
		PATH: path, BUN_INSTALL: join(base, "no-bun"), OMP_KIT_OMP_SRC_CACHE: cache, OMP_KIT_OMP_SRC_FETCH: "0",
	})).toThrow("OMP_KIT_OMP_SRC_FETCH=0");
});

test("planted: a Tern state.json naming another version still refuses", () => {
	const { path, cache } = ternManaged("9.9.8", "9.9.9");
	expect(() => resolveOmpIdentity({ PATH: path, BUN_INSTALL: join(base, "no-bun"), OMP_KIT_OMP_SRC_CACHE: cache, OMP_KIT_OMP_SRC_FETCH: "0" }))
		.toThrow("cannot locate @oh-my-pi/pi-coding-agent 9.9.9 for OMP launcher");
});

test("planted: a Tern package manifest naming another version still refuses", () => {
	const { path, cache } = ternManaged("9.9.9", "9.9.8");
	expect(() => resolveOmpIdentity({ PATH: path, BUN_INSTALL: join(base, "no-bun"), OMP_KIT_OMP_SRC_CACHE: cache, OMP_KIT_OMP_SRC_FETCH: "0" }))
		.toThrow("cannot locate @oh-my-pi/pi-coding-agent 9.9.9 for OMP launcher");
});

test("planted: a Tern layout without state.json still refuses instead of trusting the binary name", () => {
	const { path, cache } = ternManaged(null, "9.9.9");
	expect(() => resolveOmpIdentity({ PATH: path, BUN_INSTALL: join(base, "no-bun"), OMP_KIT_OMP_SRC_CACHE: cache, OMP_KIT_OMP_SRC_FETCH: "0" }))
		.toThrow("cannot locate @oh-my-pi/pi-coding-agent 9.9.9 for OMP launcher");
});

test("planted: a Tern package missing matcher source still refuses", () => {
	const { path, cache } = ternManaged("9.9.9", "9.9.9", false);
	expect(() => resolveOmpIdentity({ PATH: path, BUN_INSTALL: join(base, "no-bun"), OMP_KIT_OMP_SRC_CACHE: cache, OMP_KIT_OMP_SRC_FETCH: "0" }))
		.toThrow("cannot locate @oh-my-pi/pi-coding-agent 9.9.9 for OMP launcher");
});

test("OMPSRCLAG1 a registry without the launcher version refuses naming the npm lag and newest published version", () => {
	const env = { OMP_KIT_OMP_SRC_CACHE: fresh() };
	const missing = { status: 1, output: 'error: No version matching "18.18.6" found for specifier "@oh-my-pi/pi-coding-agent" (but package exists)\nerror: @oh-my-pi/pi-coding-agent@18.18.6 failed to resolve\n' };
	expect(() => ensureOmpSource("18.18.6", env, { install: () => missing, latestPublished: () => "18.18.5" }))
		.toThrow("OMP_SOURCE_NPM_LAG: npm has no @oh-my-pi/pi-coding-agent@18.18.6 (newest published is @oh-my-pi/pi-coding-agent@18.18.5)");
	expect(readdirSync(env.OMP_KIT_OMP_SRC_CACHE).filter(name => name.includes("staging"))).toEqual([]);
	// Control: a registry that publishes the version keeps the plain bun error, and so does an unreadable registry.
	expect(() => ensureOmpSource("18.18.6", env, { install: () => missing, latestPublished: () => "18.18.6" }))
		.toThrow("bun add @oh-my-pi/pi-coding-agent@18.18.6 failed (exit 1)");
	expect(() => ensureOmpSource("18.18.7", env, { install: () => missing, latestPublished: () => null }))
		.toThrow("bun add @oh-my-pi/pi-coding-agent@18.18.7 failed (exit 1)");
	expect(() => ensureOmpSource("18.18.8", env, { install: () => missing, latestPublished: () => { throw new Error("registry down"); } }))
		.toThrow("bun add @oh-my-pi/pi-coding-agent@18.18.8 failed (exit 1)");
	expect(readdirSync(env.OMP_KIT_OMP_SRC_CACHE)).toEqual([]);
});
