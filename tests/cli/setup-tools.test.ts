/** TOOLSETUP1 (ompkit-fp72.135.1.16): the setup table stays pinned to the doctor's probe list.
 *
 * - Pin: every bin the dicklesworthstone scope probes (STACK_SOURCE, read through
 *   the same registry the doctor uses) appears as a first-column row in
 *   docs/setup.md; planted negative: removing a row fails naming that tool.
 * - When-absent: on a clean HOME without the tool, the doctor reports it absent
 *   (never throws); planted: a graceful-absence claim that errored would fail
 *   instead. Tern (no probe bin) is covered by its graceful send refusal.
 */
import { expect, test } from "bun:test";
import { afterAll } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type * as Diagnostics from "../../src/diagnostics.ts";
import { deliverToTernSeat } from "../../src/tern-native.ts";
import type { TernObserverIo } from "../../src/plane-tern.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import type { OwnedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
// The module path is runtime-selected: DIAG_MODULE lets the planted box point this file at the parent commit's diagnostics module.
const { inspectDicklesworthstone, STACK_SOURCE } = (await import(process.env.DIAG_MODULE ?? "../../src/diagnostics.ts")) as typeof Diagnostics;

const repoRoot = resolve(import.meta.dir, "../..");
const scratchRoot = join(repoRoot, "var", "agent-tmp");
mkdirSync(scratchRoot, { recursive: true });

const owned: OwnedTmp[] = [];
afterAll(() => {
	for (const t of owned) t.cleanup();
});

function freshDir(label: string): string {
	const t = ownedTmp(`setup-tools-test-${label}`, { root: scratchRoot });
	owned.push(t);
	return t.path;
}

const SETUP_MD = readFileSync(join(repoRoot, "docs/setup.md"), "utf8");

/** First-column `bin` entries of the markdown table. */
export function tableTools(markdown: string): string[] {
	const out: string[] = [];
	for (const line of markdown.split("\n")) {
		const m = /^\| `([^`]+)` \|/.exec(line.trim());
		if (m) out.push(m[1]!);
	}
	return out;
}

/** Probed bins with no table row. */
export function missingTools(markdown: string, bins: readonly string[]): string[] {
	const have = new Set(tableTools(markdown));
	return bins.filter(b => !have.has(b));
}

/** Table bins with no live doctor row: catches a registry entry the table documents but the doctor no longer probes. */
export function extraTools(markdown: string, probed: readonly string[]): string[] {
	const live = new Set(probed);
	return tableTools(markdown).filter(b => !live.has(b));
}

const PROBED = Object.keys(STACK_SOURCE).sort();

test("every probed tool has a setup-table row", () => {
	expect(missingTools(SETUP_MD, PROBED)).toEqual([]);
});

/** Tools documented but not probed: required toolchain, docker, Tern. */
const NON_PROBED = ["bun", "curl", "docker", "gh", "git", "omp", "python3", "tern"].sort();
test("every table tool is probed live or explicitly non-probed", () => {
	expect(extraTools(SETUP_MD, PROBED).sort()).toEqual(NON_PROBED);
});
test("planted: a dropped registry entry fails naming it", () => {
	expect(extraTools(SETUP_MD, PROBED.filter(b => b !== "ntm"))).toContain("ntm");
});

test("planted: removing one row fails naming that tool", () => {
	const withoutBr = SETUP_MD.split("\n").filter(line => !line.startsWith("| `br` |")).join("\n");
	expect(missingTools(withoutBr, PROBED)).toEqual(["br"]);
});

test("every table row fills all seven columns", () => {
	for (const line of SETUP_MD.split("\n")) {
		if (!line.startsWith("| `")) continue;
		const cells = line.split(/(?<!\\)\|/).slice(1, -1).map(c => c.trim());
		expect(cells.length).toBe(7);
		for (const cell of cells) expect(cell.length).toBeGreaterThan(0);
	}
});

test("the README Installation section links the setup table", () => {
	const readme = readFileSync(join(repoRoot, "README.md"), "utf8");
	expect(readme).toContain("docs/setup.md");
});

/** Run with a scrubbed environment; PATH/HOME are restored afterwards. */
async function withCleanHome<T>(run: () => Promise<T>): Promise<T> {
	const emptyBin = freshDir("empty-bin");
	mkdirSync(emptyBin, { recursive: true });
	const emptyHome = freshDir("empty-home");
	mkdirSync(emptyHome, { recursive: true });
	const savedPath = process.env.PATH;
	const savedHome = process.env.HOME;
	process.env.PATH = emptyBin;
	process.env.HOME = emptyHome;
	try {
		return await run();
	} finally {
		if (savedPath === undefined) delete process.env.PATH; else process.env.PATH = savedPath;
		if (savedHome === undefined) delete process.env.HOME; else process.env.HOME = savedHome;
	}
}

test("a clean HOME without am, br, dcg or ntm reports every tool absent, never throws", async () => {
	const finding = await withCleanHome(() => inspectDicklesworthstone());
	const tools = (finding.evidence as { tools?: { bin: string; state: string; source: string }[] } | undefined)?.tools ?? [];
	expect(tools.length).toBeGreaterThan(0);
	for (const tool of tools) {
		expect(tool.state).toBe("absent");
		expect(tool.source.length).toBeGreaterThan(0);
	}
	expect(tools.map(t => t.bin).sort()).toEqual(Object.keys(STACK_SOURCE).sort());
}, 120_000);
test("without a Tern host, a tern: send refuses gracefully with zero sends", async () => {
	const dropDir = freshDir("drop");
	mkdirSync(dropDir, { recursive: true });
	const io: TernObserverIo = {
		run: () => { throw new Error("ENOENT: tern not found"); },
		readSessionFile: () => null,
		wait: async () => {},
	};
	// RIPSEND1: the native surface needs a bound session ("" is discovery-only), so the
	// no-host scenario binds one; the refusal under test is the throwing Tern binary.
	// A host that cannot be resolved at all is PLANE_SEAT_UNBOUND (no live seat is bound),
	// not a maybe-existing seat gone unreadable; refusal with zero sends is preserved.
	const result = await deliverToTernSeat({
		seat: { session: "test", pane: "tern:999001", windowKey: "", cwd: "/fixture/project" },
		text: "hello", dropDir, io, env: {}, wait: async () => {},
	});
	expect(result.status).toBe("REFUSED");
	expect(result.code).toBe("PLANE_SEAT_UNBOUND");
	expect(result.sends).toBe(0);
}, 120_000);

test("planted: a present-but-erroring tool is not reported absent", async () => {
	const shimDir = freshDir("error-bin");
	mkdirSync(shimDir, { recursive: true });
	const shim = join(shimDir, "br");
	writeFileSync(shim, "#!/bin/sh\nexit 1\n");
	chmodSync(shim, 0o755);
	const savedPath = process.env.PATH;
	process.env.PATH = shimDir;
	try {
		const finding = await inspectDicklesworthstone();
		const tools = (finding.evidence as { tools?: { bin: string; state: string; source: string; installed: boolean; install_path: string | null }[] } | undefined)?.tools ?? [];
		const br = tools.find((tool) => tool.bin === "br");
		expect(br).toBeDefined();
		expect(br!.installed).toBe(true);
		expect(br!.install_path).toBe(shim);
		expect(br!.state).toBe("unknown");
		expect(finding.status).toBe("UNVERIFIED");
	} finally {
		if (savedPath === undefined) delete process.env.PATH; else process.env.PATH = savedPath;
	}
}, 120_000);

test("casr and ovnfs are probed stack tools with a setup row", () => {
	expect(PROBED).toContain("casr");
	expect(PROBED).toContain("ovnfs");
	expect(tableTools(SETUP_MD)).toContain("casr");
	expect(tableTools(SETUP_MD)).toContain("ovnfs");
});

/** STACKPROBECUT1: Agent Mail is retired (J-2026-11-24-09) and caut is superseded by `omp usage`.
 *  The doctor must not spawn either even when present on PATH; br is the positive control.
 *  Planted: run this file with DIAG_MODULE pointed at the parent commit's diagnostics module and
 *  the am/caut assertions fail, because that module still declares and launches both. */
test("STACKPROBECUT1: retired am and caut are neither launched nor reported, while br is launched", async () => {
	const dir = freshDir("retired-bin");
	mkdirSync(dir, { recursive: true });
	const marker = (bin: string): string => join(dir, `launched-${bin}`);
	for (const [bin, line] of [["am", "am 0.1.0"], ["caut", "caut 0.2.0"], ["br", "br 0.6.0"]] as const) {
		const path = join(dir, bin);
		// `: > file` is a shell builtin: the shim must not depend on any utility being on the shimmed PATH.
		writeFileSync(path, `#!/bin/sh\n: > '${marker(bin)}'\necho '${line}'\n`);
		chmodSync(path, 0o755);
	}
	// The release lookup must not reach the network: an empty data object leaves every latest unknown.
	writeFileSync(join(dir, "gh"), "#!/bin/sh\necho '{\"data\":{}}'\n");
	chmodSync(join(dir, "gh"), 0o755);
	const savedPath = process.env.PATH;
	process.env.PATH = dir;
	try {
		const finding = await inspectDicklesworthstone();
		const tools = (finding.evidence as { tools?: { bin: string; installed: boolean; installed_version: string | null }[] } | undefined)?.tools ?? [];
		const bins = tools.map(tool => tool.bin);
		// Positive control: br is launched and its version is read.
		expect(existsSync(marker("br"))).toBe(true);
		const br = tools.find(tool => tool.bin === "br");
		expect(br?.installed).toBe(true);
		expect(br?.installed_version).toBe("br 0.6.0");
		// The retired tools are neither launched nor reported, even though they are on PATH.
		expect(existsSync(marker("am"))).toBe(false);
		expect(existsSync(marker("caut"))).toBe(false);
		expect(bins).not.toContain("am");
		expect(bins).not.toContain("caut");
		// And the registry no longer declares them, so no later probe can reintroduce them silently.
		expect(Object.keys(STACK_SOURCE)).not.toContain("am");
		expect(Object.keys(STACK_SOURCE)).not.toContain("caut");
	} finally {
		if (savedPath === undefined) delete process.env.PATH; else process.env.PATH = savedPath;
	}
}, fixtureDeadlineS(120) * 1000);

interface StackToolView { bin: string; tier: string; state: string; installed_version: string | null; latest_release: string | null }

/** Run the doctor over shims: `installed` maps bin to its `--version` line, `latest` maps bin to the release tag the gh shim returns. */
async function stackFinding(installed: Record<string, string>, latest: Record<string, string>) {
	const dir = freshDir("stack-bin");
	mkdirSync(dir, { recursive: true });
	for (const [bin, line] of Object.entries(installed)) {
		writeFileSync(join(dir, bin), `#!/bin/sh\necho '${line}'\n`);
		chmodSync(join(dir, bin), 0o755);
	}
	// The release lookup aliases each repo by its declaration index in STACK_SOURCE.
	const declared = Object.keys(STACK_SOURCE);
	const data = Object.fromEntries(Object.entries(latest).map(([bin, tag]) => [`r${declared.indexOf(bin)}`, { latestRelease: { tagName: tag } }]));
	writeFileSync(join(dir, "gh"), `#!/bin/sh\necho '${JSON.stringify({ data })}'\n`);
	chmodSync(join(dir, "gh"), 0o755);
	const savedPath = process.env.PATH;
	process.env.PATH = dir;
	try {
		const finding = await inspectDicklesworthstone();
		const evidence = finding.evidence as { tools: StackToolView[]; behind: string[]; behind_core?: string[]; behind_optional?: string[]; unknown: string[] };
		return { finding, evidence, byBin: Object.fromEntries(evidence.tools.map(tool => [tool.bin, tool])) as Record<string, StackToolView> };
	} finally {
		if (savedPath === undefined) delete process.env.PATH; else process.env.PATH = savedPath;
	}
}

test("a parenthetical build note is not a prerelease: giil 3.3.0 (Hybrid Edition) is current at v3.3.0", async () => {
	const { byBin } = await stackFinding({ giil: "giil 3.3.0 (Hybrid Edition)" }, { giil: "v3.3.0" });
	expect(byBin.giil!.state).toBe("current");
}, fixtureDeadlineS(120) * 1000);

test("a real prerelease is still behind its release; a newer install is ahead", async () => {
	const { byBin } = await stackFinding(
		{ xf: "xf 5.5.0-rc1", csctf: "csctf 2.1.0 (build 7)", ms: "ms 9.9.9" },
		{ xf: "v5.5.0", csctf: "v2.0.0", ms: "v9.9.9-rc2" },
	);
	expect(byBin.xf!.state).toBe("behind");
	expect(byBin.csctf!.state).toBe("ahead");
	expect(byBin.ms!.state).toBe("current");
}, fixtureDeadlineS(120) * 1000);

test("only an optional tool behind is informational: status OK, listed in behind_optional", async () => {
	const { finding, evidence } = await stackFinding({ xf: "xf 1.0.0" }, { xf: "v2.0.0" });
	expect(evidence.behind).toEqual(["xf"]);
	expect(evidence.behind_core).toEqual([]);
	expect(evidence.behind_optional).toEqual(["xf"]);
	expect(finding.status).toBe("OK");
}, fixtureDeadlineS(120) * 1000);

test("a core tool behind makes the scope DEGRADED and optional lag is reported beside it", async () => {
	const { finding, evidence } = await stackFinding({ br: "br 0.6.0", xf: "xf 1.0.0" }, { br: "v0.7.4", xf: "v2.0.0" });
	expect(finding.status).toBe("DEGRADED");
	expect(evidence.behind.slice().sort()).toEqual(["br", "xf"]);
	expect(evidence.behind_core).toEqual(["br"]);
	expect(evidence.behind_optional).toEqual(["xf"]);
}, fixtureDeadlineS(120) * 1000);

test("ovnfs is a core tool with no release feed: installed it is never behind and never unverified", async () => {
	expect(STACK_SOURCE.ovnfs!.tier).toBe("core");
	const { finding, byBin, evidence } = await stackFinding({ ovnfs: "ovnfs v0.13.0 go1.27.3 darwin/arm64" }, {});
	expect(byBin.ovnfs!.tier).toBe("core");
	expect(byBin.ovnfs!.state).not.toBe("behind");
	expect(evidence.unknown).not.toContain("ovnfs");
	expect(finding.status).toBe("OK");
}, fixtureDeadlineS(120) * 1000);
