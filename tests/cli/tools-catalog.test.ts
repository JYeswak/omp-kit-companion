import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { PACKAGE_FILES } from "../../scripts/package-release.ts";
import { catalogReport, loadToolCatalog, parseToolCatalog, ToolCatalogError } from "../../src/tool-catalog.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

test("the released package carries the catalog data the CLI and its Python mirror read", () => {
	expect(PACKAGE_FILES).toContain("scripts/kitlib-tools.tsv");
	expect(PACKAGE_FILES).toContain("scripts/kitlib_tools.py");
});

const root = resolve(import.meta.dir, "../..");
const work = ownedTmp("tool-catalog");
const bin = join(work.path, "bin");
const catalog = join(work.path, "tools.tsv");
afterAll(() => work.cleanup());

function writeFixture(): void {
	mkdirSync(bin, { recursive: true });
	for (const [name, body] of [
		["available-tool", "#!/bin/sh\necho v1\n"],
		["unknown-tool", "#!/bin/sh\nexit 1\n"],
		["extra-tool", "#!/bin/sh\necho extra\n"],
	] as const) {
		const path = join(bin, name);
		writeFileSync(path, body);
		chmodSync(path, 0o755);
	}
	writeFileSync(catalog, [
		"name\tprofiles\tkind\tjob\tskill\tprobe\tinstall",
		"available-tool\ttest\tcli\tavailable fixture\tskill\t--version\tbrew install available-tool",
		"missing-tool\ttest\tcli\tmissing fixture\t-\t--version\tbrew install missing-tool",
		"unknown-tool\ttest\tcli\tunknown fixture\t-\t--version\tbrew install unknown-tool",
		"manual-tool\ttest\tmcp\tmanual fixture\tskill\tmanual\tsee skill",
		"builtin-tool\ttest\tbuiltin\tbuiltin fixture\t-\tnone\t-",
		"omp-tool\ttest\tomp\tOMP fixture\t-\tnone\tOMP builtin",
		"",
	].join("\n"));
}
writeFixture();

test("catalog reports available, missing and unknown tools with versions and install hints", async () => {
	const report = await catalogReport("test", { catalog, env: { PATH: bin }, discover: true });
	expect(report.total).toBe(6);
	expect(report.available).toBe(2);
	expect(report.missing).toBe(2);
	expect(report.unknown).toBe(2);
	expect(report.overall).toBe("FINDINGS");
	expect(report.tools.find(tool => tool.name === "available-tool")).toMatchObject({ status: "available", version: "v1" });
	expect(report.tools.find(tool => tool.name === "missing-tool")).toMatchObject({ status: "missing" });
	expect(report.tools.find(tool => tool.name === "unknown-tool")).toMatchObject({ status: "unknown" });
	expect(report.tools.find(tool => tool.name === "manual-tool")).toMatchObject({ status: "unknown" });
	expect(report.tools.find(tool => tool.name === "builtin-tool")).toMatchObject({ status: "missing" });
	expect(report.tools.find(tool => tool.name === "omp-tool")).toMatchObject({ status: "available" });
	expect(report.install_plan).toEqual(["brew install missing-tool"]);
	expect(report.discovery?.scanned).toBe(3);
	expect(report.discovery?.uncatalogued.map(tool => tool.name)).toContain("extra-tool");
	expect(report.discovery?.uncatalogued.map(tool => tool.name)).not.toContain("available-tool");
	expect(report.text).toContain("available-tool");
	const filtered = await catalogReport("test", { catalog, env: { PATH: bin }, query: "available fixture" });
	expect(filtered.total).toBe(1);
	expect(filtered.tools[0]?.name).toBe("available-tool");
	const noMatch = await catalogReport("test", { catalog, env: { PATH: bin }, query: "no-such-tool" });
	expect(noMatch).toMatchObject({ overall: "FINDINGS", total: 0 });
	await expect(catalogReport("no-such-profile", { catalog, env: { PATH: bin } })).rejects.toMatchObject({ code: "UNKNOWN_PROFILE" });
});

test("the shipped catalog names the installed FrankenSuite tools and not the retired cass tool", () => {
	const names = loadToolCatalog(resolve(root, "scripts/kitlib-tools.tsv")).map(tool => tool.name);
	expect(names).not.toContain("cass");
	for (const name of ["fw", "ft", "fmd", "focr", "ftts", "fsqlite", "frankenmermaid"]) expect(names).toContain(name);
	for (const name of ["git", "gh", "bun", "uv", "cargo", "rustc", "tmux", "fzf"]) expect(names).toContain(name);
});

function assertMcpProfile(tools: { name: string; kind: string; profiles: readonly string[] }[]): void {
	for (const tool of tools) if (tool.kind === "mcp" && !tool.profiles.includes("mcp")) throw new Error(`mcp row ${tool.name} lacks the mcp profile`);
}

test("every kind mcp row carries the mcp profile", () => {
	const tools = loadToolCatalog(resolve(root, "scripts/kitlib-tools.tsv"));
	expect(tools.filter(tool => tool.kind === "mcp").length).toBeGreaterThan(0);
	expect(() => assertMcpProfile(tools)).not.toThrow();
});

test("planted: an mcp row without the mcp profile is rejected", () => {
	expect(() => assertMcpProfile([{ name: "mcp-without-profile", kind: "mcp", profiles: ["research"] }])).toThrow(/lacks the mcp profile/);
});

test("catalog refuses duplicate and malformed rows instead of dropping them", () => {
	expect(() => parseToolCatalog("name\tprofiles\tkind\tjob\tskill\tprobe\tinstall\nx\ttest\tcli\tjob\t-\tnone\tinstall\nx\ttest\tcli\tjob\t-\tnone\tinstall\n"))
		.toThrow(ToolCatalogError);
	expect(() => parseToolCatalog("name\tprofiles\tkind\tjob\tskill\tprobe\tinstall\nx\ttest\tcli\tjob\n")).toThrow(ToolCatalogError);
	expect(() => parseToolCatalog("name\tprofiles\tkind\tjob\tskill\tprobe\tinstall\nx\ttest\tbogus\tjob\t-\tnone\tinstall\n")).toThrow(ToolCatalogError);
	expect(() => parseToolCatalog("name\tprofiles\tkind\tjob\tskill\tprobe\tinstall\nFOO\ttest\tcli\tjob\t-\tnone\tinstall\n")).toThrow(ToolCatalogError);
	expect(() => parseToolCatalog("name\tprofiles\tkind\tjob\tskill\tprobe\tinstall\na/b\ttest\tcli\tjob\t-\tnone\tinstall\n")).toThrow(ToolCatalogError);
	expect(() => parseToolCatalog("name\tprofiles\tkind\tjob\tskill\tprobe\tinstall\ncass\ttest\tcli\tjob\t-\tnone\tinstall\n")).toThrow(ToolCatalogError);
});

test("the CLI exposes the same catalog and profile filter", () => {
	const result = runFixture([process.execPath, "src/cli.ts", "tools", "catalog", "--catalog", catalog,
		"--profile", "test", "--discover", "--json"], {
		cwd: root, floor_s: 30,
		env: { ...process.env, PATH: `${bin}:${process.env["PATH"] ?? ""}`, HOME: work.path, TMPDIR: work.path,
			XDG_CONFIG_HOME: join(work.path, "config"), XDG_STATE_HOME: join(work.path, "state"), XDG_CACHE_HOME: join(work.path, "cache") },
	});
	const stdout = new TextDecoder().decode(result.stdout);
	expect(new TextDecoder().decode(result.stderr)).toBe("");
	expect(result.rc).toBe(0);
	const envelope = JSON.parse(stdout) as { data: { overall: string; available: number; missing: number; unknown: number; discovery: { uncatalogued: { name: string }[] } } };
	expect(envelope.data).toMatchObject({ overall: "FINDINGS", available: 2, missing: 2, unknown: 2 });
	expect(envelope.data.discovery.uncatalogued.map(tool => tool.name)).toContain("extra-tool");
}, fixtureDeadlineS(60) * 1000);
