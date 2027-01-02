import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { inspectMemoryReadiness } from "../../src/memory-readiness.ts";
import { MEMORY_FIXTURE_VERSION as INSTALLED_OMP_VERSION, REVIEWED_MEMORY_SOURCE_FILES as OMP_SOURCE_FILES, writeReviewedMemorySources } from "./memory-source-fixture.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
afterAll(cleanupAllOwnedTmp);
// Keep per-test owned roots until this isolated file's afterAll; a shared afterEach list races under Bun parallelism.

function fixture(version: string = INSTALLED_OMP_VERSION) {
	const root = ownedTmp("omp-kit-memory").path;
	const home = join(root, "home"), project = join(root, "project"), agent = join(home, ".omp", "agent");
	const pkg = join(root, "omp");
	mkdirSync(agent, { recursive: true }); mkdirSync(project); mkdirSync(join(pkg, "dist"), { recursive: true });
	writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "@oh-my-pi/pi-coding-agent", version }));
	const ompPath = join(pkg, "dist", "cli.js"); writeFileSync(ompPath, "#!/bin/sh\nexit 91\n");
	writeReviewedMemorySources(pkg);
	const config = join(agent, "config.yml");
	const inspect = (installedPath = ompPath) => inspectMemoryReadiness({ home, project, ompPath: installedPath, cassPath: null });
	return { root, home, project, agent, config, ompPath, ompRoot: pkg, inspect };
}
function compiledLauncher(root: string) {
	const launcher = join(root, "Tern", "omp", "versions", INSTALLED_OMP_VERSION);
	mkdirSync(dirname(launcher), { recursive: true });
	writeFileSync(launcher, "#!/bin/sh\nprintf invoked > \"$0.invoked\"\nexit 91\n");
	chmodSync(launcher, 0o755);
	return launcher;
}
function snapshot(dir: string, prefix = ""): string[] {
	return readdirSync(dir).sort().flatMap(name => {
		const path = join(dir, name), rel = join(prefix, name), stat = lstatSync(path);
		if (stat.isDirectory()) return [`${rel}:dir:${stat.mode & 0o777}`, ...snapshot(path, rel)];
		if (stat.isSymbolicLink()) return [`${rel}:link:${readFileSync(path).toString("hex")}`];
		return [`${rel}:file:${stat.mode & 0o777}:${readFileSync(path).toString("hex")}`];
	});
}

test(`reviewed OMP ${INSTALLED_OMP_VERSION} source hashes report on-disk OFF and the redactor limitation`, async () => {
	const f = fixture(INSTALLED_OMP_VERSION);
	writeFileSync(f.config, "memory:\n  backend: off\n");
	const report = await f.inspect();
	expect(report.backend).toBe("off");
	expect(report.configured).toBe(false);
	expect(report.runtime).toBe("NOT_PROBED");
	expect(report.redactor).toMatchObject({ status: "MISSES", version: INSTALLED_OMP_VERSION, coverage: "SYNTHETIC_ONLY" });
	expect(report.redactor.missed).toContain("pem_private_key");
});

test("reviewed source hashes, not package version, govern memory inspection", async () => {
	const f = fixture("99.0.0");
	writeFileSync(f.config, "memory:\n  backend: off\n");
	const report = await f.inspect();
	expect(report.backend).toBe("off");
	expect(report.redactor.status).toBe("MISSES");
	expect(report.redactor.version).toBe("99.0.0");
});

test("compiled Tern launcher uses the resolved same-version package without executing or writing", async () => {
	const f = fixture();
	const ompPath = compiledLauncher(f.root);
	writeFileSync(f.config, "memory:\n  backend: off\n");
	const before = snapshot(f.root);
	const report = await inspectMemoryReadiness({ home: f.home, project: f.project, ompPath,
		packageRoot: f.ompRoot, ompVersion: INSTALLED_OMP_VERSION, cassPath: null });
	expect(report).toMatchObject({ backend: "off", status: "DEGRADED", runtime: "NOT_PROBED" });
	expect(report.source_refs.some(source => source.startsWith("src/config/settings.ts sha256="))).toBe(true);
	expect(report.redactor).toMatchObject({ status: "MISSES", version: INSTALLED_OMP_VERSION, coverage: "SYNTHETIC_ONLY" });
	expect(snapshot(f.root)).toEqual(before);
});

test("a resolved package with a different launcher version is refused before source review or redaction", async () => {
	const f = fixture("99.0.0");
	const ompPath = compiledLauncher(f.root);
	writeFileSync(f.config, "memory:\n  backend: off\n");
	const report = await inspectMemoryReadiness({ home: f.home, project: f.project, ompPath,
		packageRoot: f.ompRoot, ompVersion: INSTALLED_OMP_VERSION, cassPath: null });
	expect(report).toMatchObject({ status: "UNVERIFIED", backend: "UNVERIFIED" });
	expect(report.reason).toContain("version mismatch");
	expect(report.reason).toContain(INSTALLED_OMP_VERSION);
	expect(report.reason).toContain("99.0.0");
	expect(report.source_refs.some(source => source.startsWith("src/"))).toBe(false);
	expect(report.redactor).toMatchObject({ status: "UNVERIFIED", version: null, coverage: "NOT_PROBED", missed: [] });
});

test("a resolved package without a verified launcher version cannot authorize source inspection", async () => {
	const f = fixture();
	const report = await inspectMemoryReadiness({ home: f.home, project: f.project, ompPath: f.ompPath,
		packageRoot: f.ompRoot, cassPath: null });
	expect(report.status).toBe("UNVERIFIED");
	expect(report.reason).toContain("launcher version");
	expect(report.redactor.coverage).toBe("NOT_PROBED");
});

test("one changed redactor source byte refuses the synthetic probe", async () => {
	const f = fixture(INSTALLED_OMP_VERSION);
	const accepted = await f.inspect();
	expect(accepted.redactor).toMatchObject({ status: "MISSES", version: INSTALLED_OMP_VERSION, coverage: "SYNTHETIC_ONLY" });
	const relativePath = "src/memory-backend/redact.ts";
	const path = join(f.ompRoot, relativePath);
	const bytes = Buffer.from(readFileSync(path));
	bytes[0] = (bytes[0] ?? 0) ^ 1;
	writeFileSync(path, bytes);
	const sha256 = createHash("sha256").update(bytes).digest("hex");
	const report = await f.inspect();
	expect(report.redactor).toMatchObject({ status: "UNVERIFIED", version: INSTALLED_OMP_VERSION, coverage: "NOT_PROBED", missed: [] });
	expect(report.redactor.reason).toContain(`${relativePath} sha256=${sha256}`);
});

test("one changed memory settings source byte names the exact path and hash", async () => {
	for (const source of OMP_SOURCE_FILES.filter(path => path !== "src/memory-backend/redact.ts")) {
		const f = fixture(INSTALLED_OMP_VERSION);
		writeFileSync(f.config, "memory:\n  backend: off\n");
		const accepted = await f.inspect();
		expect(accepted).toMatchObject({ backend: "off", configured: false, runtime: "NOT_PROBED" });
		const path = join(f.ompRoot, source);
		const bytes = Buffer.from(readFileSync(path));
		bytes[0] = (bytes[0] ?? 0) ^ 1;
		writeFileSync(path, bytes);
		const sha256 = createHash("sha256").update(bytes).digest("hex");
		const report = await f.inspect();
		expect(report.backend).toBe("UNVERIFIED");
		expect(report.status).toBe("UNVERIFIED");
		expect(report.reason).toContain(`${source} sha256=${sha256}`);
		expect(report.source_refs).toContain(`${source} sha256=${sha256}`);
		expect(report.cass).toMatchObject({ configured: false, observed: "UNAVAILABLE", retrieval_qualified: false });
		expect(report.scheduler).toMatchObject({ state: "UNAVAILABLE", scheduler: "UNKNOWN", owner: "UNKNOWN", actual_state: "NOT_PROBED" });
	}
});

test("OFF and configured Mnemopi do not turn into runtime OK", async () => {
	const f = fixture();
	writeFileSync(f.config, "memory:\n  backend: off\n");
	const off = await f.inspect();
	expect(off.backend).toBe("off"); expect(off.status).toBe("DEGRADED"); expect(off.runtime).toBe("NOT_PROBED");
	writeFileSync(f.config, "memory:\n  backend: mnemopi\nmnemopi:\n  autoRetain: false\n  autoRecall: true\n  scoping: per-project-tagged\n  noEmbeddings: true\n  llmMode: none\n");
	const on = await f.inspect();
	expect(on.backend).toBe("mnemopi"); expect(on.configured).toBe(true);
	expect(on.auto_retain).toBe(false); expect(on.auto_recall).toBe(true);
	expect(on.scoping).toBe("per-project-tagged"); expect(on.embedding).toBe("DISABLED_FTS_ONLY");
	expect(on.store).toBe("NOT_CREATED"); expect(on.status).not.toBe("OK");
	expect(on.retrieval_qualified).toBe(false);
	expect(on.cass).toMatchObject({ configured: false, observed: "UNAVAILABLE", retrieval_qualified: false });
	expect(on.scheduler).toMatchObject({ state: "UNAVAILABLE", scheduler: "UNKNOWN", owner: "UNKNOWN", actual_state: "NOT_PROBED" });
	expect(on.source_refs).toContain("~/Library/LaunchAgents");
	expect(on.source_refs).toContain("profile config: .omp/agent/config.yml");
});

test("empty-not-created store and observed local SQLite store remain distinct without reading rows", async () => {
	const f = fixture();
	writeFileSync(f.config, "memory:\n  backend: mnemopi\nmnemopi:\n  noEmbeddings: true\n  llmMode: none\n");
	const absent = await f.inspect(); expect(absent.store).toBe("NOT_CREATED");
	const db = join(f.agent, "memories", "mnemopi", "mnemopi.db");
	mkdirSync(join(f.agent, "memories", "mnemopi"), { recursive: true });
	writeFileSync(db, Buffer.concat([Buffer.from("SQLite format 3\0"), Buffer.alloc(100)]));
	const before = snapshot(f.home);
	const observed = await f.inspect();
	expect(observed.store).toBe("OBSERVED_SCHEMA_UNVERIFIED");
	expect(observed.status).toBe("DEGRADED");
	expect(observed.redactor.missed).toContain("pem_private_key");
	expect(snapshot(f.home)).toEqual(before);
	writeFileSync(db, "not a SQLite database");
	expect((await f.inspect()).store).toBe("UNKNOWN_SCHEMA");
});

test("an explicit XDG state root is inspected without creating or reading its memory rows", async () => {
	const f = fixture();
	const xdg = join(f.root, "xdg-state"), store = join(xdg, "omp", "memories", "mnemopi");
	mkdirSync(store, { recursive: true });
	writeFileSync(join(store, "mnemopi.db"), Buffer.concat([Buffer.from("SQLite format 3\0"), Buffer.alloc(100)]));
	writeFileSync(f.config, "memory:\n  backend: mnemopi\nmnemopi:\n  noEmbeddings: true\n  llmMode: none\n");
	const before = snapshot(xdg);
	const report = await inspectMemoryReadiness({ home: f.home, project: f.project, ompPath: f.ompPath, xdgStateHome: xdg });
	expect(report.store).toBe("OBSERVED_SCHEMA_UNVERIFIED");
	expect(snapshot(xdg)).toEqual(before);
});

test("parked model role cannot count as model availability and remains separate from missing role", async () => {
	const f = fixture();
	writeFileSync(f.config, "memory:\n  backend: mnemopi\nmodelRoles:\n  memory: ollama/qwen3.8:27b-mlx\nmnemopi:\n  noEmbeddings: true\n");
	const parked = await f.inspect();
	expect(parked.model).toBe("UNVERIFIED_LOCAL");
	expect(parked.status).toBe("DEGRADED");
	expect(parked.redactor.missed).toContain("pem_private_key");
	expect(parked.recommended_action).toContain("local model");
	writeFileSync(f.config, "memory:\n  backend: mnemopi\nmodelRoles:\n  smol: ollama/qwen3.8:27b-mlx\nmnemopi:\n  noEmbeddings: true\n");
	expect((await f.inspect()).model).toBe("UNVERIFIED_LOCAL");
	writeFileSync(f.config, "memory:\n  backend: mnemopi\nmnemopi:\n  noEmbeddings: true\n");
	expect((await f.inspect()).model).toBe("UNRESOLVED_ROLE");
});

test("malformed, unsupported and unsafe profile layers refuse an effective backend claim", async () => {
	const f = fixture();
	writeFileSync(f.config, "memory: [oops\n");
	expect((await f.inspect()).backend).toBe("UNVERIFIED");
	writeFileSync(f.config, "memories:\n  enabled: true\n");
	expect((await f.inspect()).backend).toBe("UNVERIFIED");
	writeFileSync(f.config, "memory:\n  backend: mnemopi\n");
	writeFileSync(join(f.agent, "settings.json"), "{}");
	expect((await f.inspect()).backend).toBe("UNVERIFIED");
	rmSync(join(f.agent, "settings.json"));
	mkdirSync(join(f.project, ".omp")); writeFileSync(join(f.project, ".omp", "config.yml"), "memory:\n  backend: off\n");
	expect((await f.inspect()).backend).toBe("off");
	writeFileSync(join(f.project, ".omp", "config.yml"), "memory: [oops\n");
	expect((await f.inspect()).backend).toBe("UNVERIFIED");
});
test("legacy mnemosyne config refuses an effective Mnemopi claim before migration", async () => {
	const f = fixture();
	writeFileSync(f.config, "memory:\n  backend: mnemopi\nmnemosyne:\n  dbPath: /outside/private.db\n  llmMode: none\n  noEmbeddings: true\n");
	const report = await f.inspect();
	expect(report.backend).toBe("UNVERIFIED");
	expect(report.reason.toLowerCase()).toContain("legacy mnemosyne");
	expect(JSON.stringify(report)).not.toContain("/outside/private.db");
});

test("custom store symlink and inaccessible store do not get dereferenced or certified", async () => {
	const f = fixture();
	const elsewhere = join(f.root, "secret.db"); writeFileSync(elsewhere, "do not read this secret");
	const db = join(f.agent, "db.sqlite"); symlinkSync(elsewhere, db);
	writeFileSync(f.config, `memory:\n  backend: mnemopi\nmnemopi:\n  dbPath: ${db}\n  llmMode: none\n  noEmbeddings: true\n`);
	const before = snapshot(f.home);
	const report = await f.inspect();
	expect(report.store).toBe("INACCESSIBLE");
	expect(JSON.stringify(report)).not.toContain(f.root);
	expect(JSON.stringify(report)).not.toContain("do not read this secret");
	expect(snapshot(f.home)).toEqual(before);
	rmSync(db); writeFileSync(db, "SQLite format 3\0"); chmodSync(db, 0o000);
	expect((await f.inspect()).store).toBe("INACCESSIBLE");
});

// OMP19READY1 (ompkit-52vsdu): OMP 19 trims a configured dbPath and expands a leading ~ to HOME.
test("a configured dbPath is trimmed and a leading ~ expands to HOME, as OMP 19 resolves it", async () => {
	const f = fixture();
	mkdirSync(join(f.home, "mem"), { recursive: true });
	const db = join(f.home, "mem", "store.db"); writeFileSync(db, "SQLite format 3\0");
	const configure = (path: string) => writeFileSync(f.config, `memory:\n  backend: mnemopi\nmnemopi:\n  dbPath: "${path}"\n  llmMode: none\n  noEmbeddings: true\n`);
	configure(db); const present = (await f.inspect()).store;
	configure(join(f.home, "mem", "missing.db")); const missing = (await f.inspect()).store;
	expect(present).not.toBe(missing);
	configure("  ~/mem/store.db  "); expect((await f.inspect()).store).toBe(present);
	configure("~/mem/missing.db"); expect((await f.inspect()).store).toBe(missing);
});

test("synthetic redactor canaries report source-pinned limits without exposing canary bytes", async () => {
	const f = fixture(INSTALLED_OMP_VERSION);
	writeFileSync(f.config, "memory:\n  backend: mnemopi\nmnemopi:\n  llmMode: none\n  noEmbeddings: true\n");
	const before = [snapshot(f.home), snapshot(f.project)];
	const report = await f.inspect();
	expect(report.redactor).toMatchObject({ status: "MISSES", version: INSTALLED_OMP_VERSION, coverage: "SYNTHETIC_ONLY" });
	expect(report.redactor.missed).toContain("pem_private_key");
	expect(report.backend).toBe("mnemopi");
	expect(report.runtime).toBe("NOT_PROBED");
	expect(JSON.stringify(report)).not.toContain("PRIVATE KEY-----");
	expect(JSON.stringify(report)).not.toContain("syntheticbearerletters");
	expect([snapshot(f.home), snapshot(f.project)]).toEqual(before);
});
test.serial("maintenance-required CASS status stays unqualified and reports its static scheduler source", async () => {
	const f = fixture();
	writeFileSync(f.config, "memory:\n  backend: mnemopi\nmnemopi:\n  noEmbeddings: true\n  llmMode: none\n");
	const cassPath = join(f.root, "tools", "cass");
	mkdirSync(dirname(cassPath), { recursive: true });
	writeFileSync(cassPath, [
		"#!/bin/sh",
		"printf '%s\\n' \"$*\" >> \"$0.calls\"",
		"if [ \"$*\" = \"status --json\" ]; then",
		"  printf '%s\\n' '{\"healthy\":true,\"database\":{\"exists\":true},\"index\":{\"stale\":false}}'",
		"  exit 5",
		"fi",
		"exit 99",
		"",
	].join("\n"));
	chmodSync(cassPath, 0o755);
	const schedulerRoot = join(f.home, "Library", "LaunchAgents");
	mkdirSync(schedulerRoot, { recursive: true });
	writeFileSync(join(schedulerRoot, "com.dicklesworthstone.cass.incremental.plist"), [
		"<?xml version=\"1.0\" encoding=\"UTF-8\"?>",
		"<plist version=\"1.0\"><dict>",
		"<key>Label</key><string>com.dicklesworthstone.cass.incremental</string>",
		"<key>ProgramArguments</key><array><string>/example/cass</string><string>schedule</string>",
		"<string>run</string><string>--job</string><string>incremental</string></array>",
		"<key>StartInterval</key><integer>900</integer>",
		"</dict></plist>",
	].join("\n"));
	const configBefore = readFileSync(f.config, "utf8");
	const projectNamesBefore = readdirSync(f.project).sort();
	const storePath = join(f.agent, "memories", "mnemopi", "mnemopi.db");
	const report = await inspectMemoryReadiness({ home: f.home, project: f.project, ompPath: f.ompPath, cassPath, cassStatusTimeoutMs: 15_000 });
	expect(report.cass).toMatchObject({ configured: true, observed: "MAINTENANCE_REQUIRED", retrieval_qualified: false, exit_code: 5 });
	expect(report.cass.first_required_command).toBe("cass status --json");
	expect(report.cass.authorization_boundary).toContain("No search, memory rows");
	expect(report.scheduler).toMatchObject({
		state: "OBSERVED", scheduler: "launchd", owner: "UNKNOWN",
		entries: [{ job: "incremental", source_ref: "~/Library/LaunchAgents/com.dicklesworthstone.cass.incremental.plist" }],
	});
	expect(report.scheduler.source_ref).toBe("~/Library/LaunchAgents");
	expect(report.retrieval_qualified).toBe(false);
	expect(report.source_refs).toContain("~/Library/LaunchAgents/com.dicklesworthstone.cass.incremental.plist");
	expect(report.source_refs.some(reference => reference.includes(cassPath))).toBe(true);
	expect(readFileSync(f.config, "utf8")).toBe(configBefore);
	expect(readdirSync(f.project).sort()).toEqual(projectNamesBefore);
	expect(() => lstatSync(storePath)).toThrow();
	expect(readFileSync(`${cassPath}.calls`, "utf8")).toBe("status --json\n");
}, 30_000);
test.serial("successful CASS status metadata never qualifies actual retrieval", async () => {
	const f = fixture();
	const cassPath = join(f.root, "tools", "cass");
	mkdirSync(dirname(cassPath), { recursive: true });
	writeFileSync(cassPath, [
		"#!/bin/sh",
		"printf '%s\\n' \"$*\" >> \"$0.calls\"",
		"if [ \"$*\" = \"status --json\" ]; then",
		"  printf '%s\\n' '{\"healthy\":true,\"database\":{\"exists\":true},\"index\":{\"stale\":false}}'",
		"  exit 0",
		"fi",
		"exit 99",
		"",
	].join("\n"));
	chmodSync(cassPath, 0o755);
	const report = await inspectMemoryReadiness({ home: f.home, project: f.project, ompPath: f.ompPath, cassPath, cassStatusTimeoutMs: 15_000 });
	expect(report.cass).toMatchObject({ configured: true, observed: "AVAILABLE", retrieval_qualified: false, database_exists: true, index_stale: false });
	expect(report.retrieval_qualified).toBe(false);
	expect(report.source_refs.some(reference => reference.includes(cassPath))).toBe(true);
	expect(report.status).not.toBe("OK");
	expect(readFileSync(`${cassPath}.calls`, "utf8")).toBe("status --json\n");
}, 30_000);
test.serial("malformed CASS and scheduler inputs remain unverified", async () => {
	const f = fixture();
	writeFileSync(f.config, "memory:\n  backend: mnemopi\nmnemopi:\n  noEmbeddings: true\n  llmMode: none\n");
	const cassPath = join(f.root, "tools", "cass");
	mkdirSync(dirname(cassPath), { recursive: true });
	writeFileSync(cassPath, [
		"#!/bin/sh",
		"printf '%s\\n' \"$*\" >> \"$0.calls\"",
		"printf '%s\\n' 'not-json'",
		"exit 0",
		"",
	].join("\n"));
	chmodSync(cassPath, 0o755);
	const schedulerRoot = join(f.home, "Library", "LaunchAgents");
	mkdirSync(schedulerRoot, { recursive: true });
	writeFileSync(join(schedulerRoot, "com.dicklesworthstone.cass.incremental.plist"), "not a property list");
	const oversizedPath = join(schedulerRoot, "com.dicklesworthstone.cass.oversized.plist");
	writeFileSync(oversizedPath, Buffer.alloc(64 * 1024 + 1, 0x20));
	const report = await inspectMemoryReadiness({ home: f.home, project: f.project, ompPath: f.ompPath, cassPath, cassStatusTimeoutMs: 15_000 });
	expect(report.cass).toMatchObject({ configured: true, observed: "UNVERIFIED", retrieval_qualified: false, database_exists: null, index_stale: null });
	expect(report.scheduler).toMatchObject({ state: "UNVERIFIED", scheduler: "UNKNOWN", owner: "UNKNOWN", actual_state: "NOT_PROBED", entries: [] });
	expect(report.source_refs).toContain("~/Library/LaunchAgents/com.dicklesworthstone.cass.incremental.plist");
	expect(report.scheduler.source_refs).toContain("~/Library/LaunchAgents/com.dicklesworthstone.cass.oversized.plist");
	expect(report.retrieval_qualified).toBe(false);
	expect(() => lstatSync(join(f.agent, "memories", "mnemopi", "mnemopi.db"))).toThrow();
	expect(readFileSync(`${cassPath}.calls`, "utf8")).toBe("status --json\n");
}, 30_000);
test.serial("CASS unhealthy metadata overrides a successful status exit", async () => {
	const f = fixture();
	const cassPath = join(f.root, "tools", "cass");
	mkdirSync(dirname(cassPath), { recursive: true });
	writeFileSync(cassPath, [
		"#!/bin/sh",
		"printf '%s\\n' \"$*\" >> \"$0.calls\"",
		"if [ \"$*\" = \"status --json\" ]; then",
		"  printf '%s\\n' '{\"healthy\":false,\"database\":{\"exists\":true},\"index\":{\"stale\":false}}'",
		"  exit 0",
		"fi",
		"exit 97",
		"",
	].join("\n"));
	chmodSync(cassPath, 0o755);
	const report = await inspectMemoryReadiness({ home: f.home, project: f.project, ompPath: f.ompPath, cassPath, cassStatusTimeoutMs: 15_000 });
	expect(report.cass).toMatchObject({ observed: "MAINTENANCE_REQUIRED", retrieval_qualified: false, database_exists: true, index_stale: false, exit_code: 0 });
	expect(report.retrieval_qualified).toBe(false);
	expect(readFileSync(`${cassPath}.calls`, "utf8")).toBe("status --json\n");
}, 30_000);

test.serial("CASS status past its configured deadline stays unverified", async () => {
	const f = fixture();
	const cassPath = join(f.root, "tools", "cass");
	mkdirSync(dirname(cassPath), { recursive: true });
	writeFileSync(cassPath, [
		"#!/bin/sh",
		"sleep 1",
		"printf '%s\\n' '{\"healthy\":true}'",
		"",
	].join("\n"));
	chmodSync(cassPath, 0o755);
	const report = await inspectMemoryReadiness({
		home: f.home, project: f.project, ompPath: f.ompPath, cassPath, cassStatusTimeoutMs: 50,
	});
	expect(report.cass).toMatchObject({
		configured: true, observed: "UNVERIFIED", retrieval_qualified: false,
		exit_code: null, reason: "CASS status command failed or timed out",
	});
	expect(report.retrieval_qualified).toBe(false);
}, 30_000);
