/** DOCTORINVENTORY1 (ompkit-6wdr6.6): doctor tool inventory reports real executables,
 * absent required tools, optional tools, Board detection, and excludes shell builtins.
 */
import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { STACK_SOURCE, inspectDicklesworthstone } from "../../src/diagnostics.ts";
import { DOCTOR_TOOL_REQUIREMENTS, inspectToolInventory, resolveExecutable } from "../../src/doctor-tool-inventory.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import type { OwnedTmp } from "../../src/kitlib/tmp.ts";

const owned: OwnedTmp[] = [];
afterAll(() => {
	for (const temp of owned) temp.cleanup();
});

function freshDir(label: string): string {
	const temp = ownedTmp(`doctor-tool-inventory-${label}`);
	owned.push(temp);
	return temp.path;
}

function executable(path: string, body = "#!/bin/sh\nexit 0\n"): void {
	writeFileSync(path, body);
	chmodSync(path, 0o755);
}

test("present-and-absent-tools: a real executable on PATH reports present with its resolved path, while an absent required executable reports absent", () => {
	const bin = freshDir("present-absent-bin");
	mkdirSync(bin, { recursive: true });
	executable(join(bin, "gh"), "#!/bin/sh\necho 'gh 2.0.0'\n");
	// A non-executable file named like a required tool is not an executable on PATH.
	writeFileSync(join(bin, "git"), "#!/bin/sh\necho 'git 2.0.0'\n");
	chmodSync(join(bin, "git"), 0o644);
	const report = inspectToolInventory({}, { PATH: bin, HOME: freshDir("home"), OMP_KIT_BOARD_CLI: "" });
	const byBin = Object.fromEntries(report.evidence.tools.map((row) => [row.bin, row]));
	expect(byBin.gh).toMatchObject({
		bin: "gh", requirement: "required", optional: false, installed: true, state: "installed", path: join(bin, "gh"),
	});
	expect(byBin.git).toMatchObject({
		bin: "git", requirement: "required", optional: false, installed: false, state: "absent", path: null,
	});
	expect(report.evidence.missing_required).toContain("git");
	expect(report.evidence.missing_required).not.toContain("gh");
	expect(byBin.node).toMatchObject({ bin: "node", requirement: "optional", optional: true, installed: false, state: "absent", path: null });
});

test("builtin-is-not-executable: a shell fg builtin alone does not report an installed fg tool", async () => {
	const bin = freshDir("builtin-bin");
	mkdirSync(bin, { recursive: true });
	// macOS /usr/bin/fg is an executable script that invokes the shell's fg builtin; it is not the fg tool.
	executable(join(bin, "fg"), "#!/bin/sh\nbuiltin fg \"$@\"\n");
	expect(resolveExecutable("fg", { pathEnv: bin })).toBeNull();
	const report = inspectToolInventory({ fg: { tier: "optional" } }, { PATH: bin, HOME: freshDir("builtin-home"), OMP_KIT_BOARD_CLI: "" });
	const fg = report.evidence.tools.find((row) => row.bin === "fg");
	expect(fg).toMatchObject({ bin: "fg", installed: false, state: "absent", path: null, shell_builtin: true, optional: true });
	expect(report.evidence.missing_optional).toContain("fg");
	const previousPath = process.env.PATH;
	process.env.PATH = bin;
	try {
		const stack = await inspectDicklesworthstone();
		const stackFg = (stack.evidence?.tools as { bin: string; installed: boolean; install_path: string | null; state: string }[]).find((row) => row.bin === "fg");
		expect(stackFg).toMatchObject({ bin: "fg", installed: false, install_path: null, state: "absent" });
	} finally {
		if (previousPath === undefined) delete process.env.PATH;
		else process.env.PATH = previousPath;
	}
});

test("doctor tools inventory reports required, optional, Board and stack tools with resolved provenance", () => {
	const bin = freshDir("full-bin");
	mkdirSync(bin, { recursive: true });
	const required = DOCTOR_TOOL_REQUIREMENTS.filter((tool) => tool.requirement === "required").map((tool) => tool.bin);
	for (const name of [...required, "ntm"]) executable(join(bin, name), `#!/bin/sh\necho '${name} 1.0.0'\n`);
	const boardCli = join(bin, "board-vb");
	executable(boardCli, "#!/bin/sh\necho 'vb 1.0.0'\n");
	const env = { PATH: bin, HOME: freshDir("full-home"), OMP_KIT_BOARD_CLI: boardCli };
	const report = inspectToolInventory(STACK_SOURCE, env);
	const byBin = Object.fromEntries(report.evidence.tools.map((row) => [row.bin, row]));
	for (const tool of DOCTOR_TOOL_REQUIREMENTS) expect(byBin[tool.bin]).toBeDefined();
	for (const stackBin of Object.keys(STACK_SOURCE)) expect(byBin[stackBin]).toBeDefined();
	expect(byBin.gh).toMatchObject({ installed: true, state: "installed", path: join(bin, "gh"), requirement: "required" });
	expect(byBin.git).toMatchObject({ installed: true, state: "installed", path: join(bin, "git"), requirement: "required" });
	expect(byBin.python3).toMatchObject({ installed: true, state: "installed", path: join(bin, "python3"), requirement: "required" });
	expect(byBin.node).toMatchObject({ installed: false, state: "absent", path: null, optional: true });
	expect(byBin.tsc).toMatchObject({ installed: false, state: "absent", path: null, optional: true });
	expect(byBin["vb"]).toMatchObject({
		bin: "vb", label: "vb/Board", installed: true, state: "installed", path: boardCli, env: "OMP_KIT_BOARD_CLI",
	});
	expect(report.evidence.board).toMatchObject({ cli: "vb", label: "vb/Board", installed: true, state: "installed", path: boardCli });
	expect(byBin.fg).toMatchObject({ installed: false, state: "absent", path: null, optional: true });
	expect(byBin.ntm).toMatchObject({ installed: true, state: "installed", path: join(bin, "ntm"), stack_tier: "core" });
	expect(byBin.ovnfs).toMatchObject({ installed: false, state: "absent", path: null, requirement: "required", stack_tier: "core" });
	expect(report.evidence.missing_required).toContain("ovnfs");
	expect(report.evidence.missing_optional).toContain("fg");
});
