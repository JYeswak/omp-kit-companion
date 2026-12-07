// ompkit-ysf2y SCRATCHTESTMOUNT1: the scratch tests' world base must be a place where scratch behaves natively: outside
// every git work tree (so no ovnfs checkout redirect, LANDCWD1) and on a filesystem that supports the exclusive
// rename `--now` retirement stages through (src/scratch.ts exclusiveRenameErrno). Pointed inside a checkout's own
// var/agent-tmp (SCRATCH_TEST_WORLD_BASE), the work-tree guard fails.
import { expect, test } from "bun:test";
import { dlopen, FFIType, read as ffiRead } from "bun:ffi";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runSync } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { worldBase } from "./scratch-world.ts";

/** The same kernel call retirement makes: renamex_np RENAME_EXCL on macOS, renameat2 RENAME_NOREPLACE on Linux. */
function exclusiveRenameErrno(from: string, to: string): number {
	const ptr = FFIType.ptr, int = FFIType.i32;
	const source = Buffer.from(`${from}\0`), dest = Buffer.from(`${to}\0`);
	if (process.platform === "darwin") {
		const { symbols } = dlopen("libSystem.B.dylib", { renamex_np: { args: [ptr, ptr, int], returns: int }, __error: { args: [], returns: ptr } });
		return symbols.renamex_np(source, dest, 0x4) === 0 ? 0 : ffiRead.i32(symbols.__error()!, 0);
	}
	if (process.platform === "linux") {
		const { symbols } = dlopen("libc.so.6", { renameat2: { args: [int, ptr, int, ptr, int], returns: int }, __errno_location: { args: [], returns: ptr } });
		return symbols.renameat2(-100, source, -100, dest, 1) === 0 ? 0 : ffiRead.i32(symbols.__errno_location()!, 0);
	}
	throw new Error(`no exclusive rename probe for ${process.platform}`);
}

test("SCRATCHWORLD1: the world base lies outside every git work tree", () => {
	const base = worldBase();
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (value !== undefined && !key.startsWith("GIT_")) env[key] = value;
	const probe = runSync(["git", "-C", base, "rev-parse", "--is-inside-work-tree"], { deadline_s: fixtureDeadlineS(30), env, max_output_bytes: 1 << 16 });
	const out = new TextDecoder().decode(probe.stdout).trim();
	expect({ base, insideWorkTree: probe.rc === 0 && out === "true" }).toEqual({ base, insideWorkTree: false });
});

test("SCRATCHWORLD1: an exclusive rename of a directory succeeds on the world base, and refuses an existing destination", () => {
	const dir = ownedTmp("world-probe", { root: worldBase() }).path;
	try {
		const from = join(dir, "from"), to = join(dir, "to");
		mkdirSync(from);
		writeFileSync(join(from, "marker"), "x");
		expect({ dir, errno: exclusiveRenameErrno(from, to) }).toEqual({ dir, errno: 0 });
		// Control: the probe is exclusive, so a second rename onto the now-existing destination is refused.
		mkdirSync(from);
		expect(exclusiveRenameErrno(from, to)).not.toBe(0);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
