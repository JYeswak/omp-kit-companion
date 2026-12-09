import { mkdirSync, readlinkSync, rmSync, symlinkSync } from "node:fs";
import { resolve } from "node:path";
import { stripAmbientConveyorEnv } from "./cli/lib/ambient-env.ts";
import { fixturePycachePrefix } from "./cli/lib/fixture-pycache.ts";

mkdirSync(resolve(import.meta.dir, "../var/agent-tmp"), { recursive: true });
// Fixture Git processes must resolve repositories from their explicit cwd,
// not from the surrounding hook, private index, or agent environment.
for (const name of Object.keys(process.env)) {
	if (name.startsWith("GIT_") && name !== "GIT_TERMINAL_PROMPT"
		&& name !== "GIT_CEILING_DIRECTORIES" && name !== "GIT_CONFIG_GLOBAL") delete process.env[name];
}
// Fixture file modes must not depend on the runner's umask: scripts/full-suite-verdict.sh runs every suite
// at umask 077, and the audit, migrate, repair and operator-snapshot fixtures create files that expect the
// 022 default (measured 2026-10-30: 8 mode assertions fail at 077, pass at 022). A test that needs another
// umask sets its own.
process.umask(0o022);

// GATESHIFT1 (ompkit-f2e4): tests must behave identically inside and outside
// tmux. Strip the session pin so socket discovery never resolves to the
// runner's live session; suites that need tmux pass explicit env.
for (const name of ["TMUX", "TMUX_PANE", "TMUX_TMPDIR"]) delete process.env[name];
// HARNESSENV1 (ompkit-k9fz4): a conveyor role's shell exports PIPELINE_OMP and friends, which override a
// harness's PATH shims; strip them so a test sees only what its own harness sets.
stripAmbientConveyorEnv(process.env);
// PYCACHE1 (ompkit-fp72.120.16.249): every child that inherits this environment, whatever HOME a fixture
// gives it, reuses one per-checkout bytecode cache; an explicit caller PYTHONPYCACHEPREFIX is kept.
process.env.PYTHONPYCACHEPREFIX = fixturePycachePrefix();

// MOUNTSAFE1 (ompkit-ra24g): every test process resolves ovnfs to the kit shim, so a test with a private
// state can never take /Users/josh/checkouts. The shim (scripts/ovnfs-shim.sh) refuses an alternate-state
// autostart on the live mount; prepending its install directory here covers children spawned from
// process.env. A test that names OVNFS_MOUNT keeps its own mount and the real binary.
if (!process.env.OVNFS_MOUNT) {
	const kitRoot = resolve(import.meta.dir, "..");
	const shimBin = resolve(kitRoot, "var/agent-tmp/ovnfs-shim-bin");
	const shim = resolve(kitRoot, "scripts/ovnfs-shim.sh");
	mkdirSync(shimBin, { recursive: true });
	const link = resolve(shimBin, "ovnfs");
	let current: string | null = null;
	try {
		current = readlinkSync(link);
	} catch {
		current = null;
	}
	if (current !== shim) {
		rmSync(link, { force: true });
		symlinkSync(shim, link);
	}
	const parts = (process.env.PATH ?? "").split(":").filter(part => part !== "" && part !== shimBin);
	process.env.PATH = [shimBin, ...parts].join(":");
}
