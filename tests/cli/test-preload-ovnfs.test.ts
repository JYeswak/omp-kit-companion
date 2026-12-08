// MOUNTSAFE1 (ompkit-ra24g): the bun preload resolves ovnfs to the kit shim for every
// test process, so a child with a private XDG_STATE_HOME is refused before it can take the
// live /Users/josh/checkouts mount, while a child that names OVNFS_MOUNT passes through.
//
// The preload under test arrives via TEST_PRELOAD (plant-parent.sh points it at the parent
// commit's copy, which has no shim wiring); a static import cannot serve. Each probe runs as
// `bun --preload <preload> probe.ts` (run mode, from a scratch cwd, so the repo bunfig's own
// [test] preload cannot leak back in) with a PATH scrubbed of the ambient suite's shim dir:
// only the probe's --preload may put the shim back.
import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { run } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
const REPO = resolve(import.meta.dir, "../..");
const SHIM_BIN = join(REPO, "var/agent-tmp/ovnfs-shim-bin");
const DEFAULT_PRELOAD = join(REPO, "tests/test-preload.ts");
const PRELOAD = resolve(process.env.TEST_PRELOAD ?? DEFAULT_PRELOAD);


const PROBE_SOURCE = `import { existsSync, readFileSync } from "node:fs";
// Shell truth, not Bun.which: which(1) resolution is what children exec through, and it reads
// the preload-mutated PATH. Bun.which answers from a stale startup snapshot instead (measured
// 2026-12-08: PATH starts with the shim dir, yet Bun.which names an entry further down it).
const lookup = Bun.spawnSync(['/bin/sh', '-c', 'echo LOOKUP-PATH=$PATH; ls -l "$SHIMDIR"; command -v ovnfs'], { stdout: 'pipe', stderr: 'pipe', env: { ...process.env, SHIMDIR: process.env.SHIMDIR ?? '' } });
const lookupText = new TextDecoder().decode(lookup.stdout).trim();
const which = lookupText.split("\\n").at(-1) || null;
const mode = process.env.PROBE_MODE ?? "a";
const log = process.env.STUB_LOG ?? "";
const args = mode === "b" ? ["status"] : ["ls"];
// Mirrors how fixtures spawn children: an explicit {...process.env} env. Bun resolves a bare
// command name against the env handed to that spawn (not the JS process.env object mutated later),
// so the handoff must be explicit — measured 2026-12-08: without env the probe's own startup PATH
// (stub first) wins and the shim never runs, while the shell in the same process sees the shim.
const proc = Bun.spawnSync(["ovnfs", ...args], { stdout: "pipe", stderr: "pipe", env: { ...process.env } });
const out = {
	which,
	lookupText,
	childPath: process.env.PATH ?? null,
	argv: args.join(" "),
	rc: proc.exitCode,
	stdout: new TextDecoder().decode(proc.stdout),
	stderr: new TextDecoder().decode(proc.stderr),
	stub: existsSync(log) ? readFileSync(log, "utf8") : null,
};
console.log("PROBE_RESULT " + JSON.stringify(out));
`;

type Probe = { which: string | null; lookupText: string; childPath: string | null; argv: string; rc: number; stdout: string; stderr: string; stub: string | null };

function cleanPath(stubBin: string): string {
	const parts = (process.env.PATH ?? "").split(":").filter(part => part !== "" && part !== SHIM_BIN);
	return [stubBin, ...parts].join(":");
}

async function runProbe(tmp: string, probe: string, opts: { home: string; xdg: string; log: string; mode: string; mount?: string }): Promise<Probe> {
	const stubBin = join(tmp, "stubbin");
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
	env.PATH = cleanPath(stubBin);
	env.HOME = opts.home;
	env.XDG_STATE_HOME = opts.xdg;
	env.STUB_LOG = opts.log;
	env.PROBE_MODE = opts.mode;
	env.SHIMDIR = SHIM_BIN;
	delete env.OVNFS_STATE;
	delete env.OVNFS_REAL;
	if (opts.mount === undefined) delete env.OVNFS_MOUNT;
	else env.OVNFS_MOUNT = opts.mount;
	try {
		rmSync(opts.log, { force: true });
	} catch {
		// ignore: a stale log is removed below by the missing-file assertion instead
	}
	const proc = await run([process.execPath, "--no-env-file", "--preload", PRELOAD, probe], {
		cwd: tmp,
		env,
		deadline_s: fixtureDeadlineS(),
	});
	const text = new TextDecoder().decode(proc.stdout) + "\n" + new TextDecoder().decode(proc.stderr);
	const line = text.split("\n").find(entry => entry.startsWith("PROBE_RESULT "));
	expect(proc.rc, text).toBe(0);
	expect(line, text).toBeDefined();
	return JSON.parse(line!.slice("PROBE_RESULT ".length)) as Probe;
}

afterEach(cleanupAllOwnedTmp);

test("MOUNTSAFE1 preload puts ovnfs on the kit shim and honors an explicit OVNFS_MOUNT", async () => {
	const tmp = ownedTmp("preload-ovnfs", { root: join(REPO, "var/agent-tmp"), bead: "ompkit-ra24g" }).path;
	const home = join(tmp, "home");
	const xdg = join(tmp, "xdg");
	const privateMount = join(tmp, "private-mount");
	mkdirSync(join(home, ".local", "state", "ovnfs"), { recursive: true });
	mkdirSync(join(home, "checkouts"), { recursive: true });
	mkdirSync(privateMount, { recursive: true });
	const stubBin = join(tmp, "stubbin");
	mkdirSync(stubBin, { recursive: true });
	writeFileSync(join(stubBin, "ovnfs"), "#!/bin/sh\n{\nprintf 'xdg=%s\\n' \"${XDG_STATE_HOME:-}\"\nprintf 'mount=%s\\n' \"${OVNFS_MOUNT:-}\"\nprintf 'argv=%s\\n' \"$*\"\n} >\"$STUB_LOG\"\nexit 0\n");
	chmodSync(join(stubBin, "ovnfs"), 0o755);
	const probe = join(tmp, "probe.ts");
	writeFileSync(probe, PROBE_SOURCE);

	const refused = await runProbe(tmp, probe, { home, xdg, log: join(tmp, "call-a.log"), mode: "a" });
	expect(refused.which ?? "", `lookupText=${refused.lookupText}\nchildPath=${refused.childPath}\n${refused.stderr}`).toContain("ovnfs-shim-bin");
	expect(refused.rc, `lookupText=${refused.lookupText}\nchildPath=${refused.childPath}\nstub=${refused.stub}\nstdout=${refused.stdout}\nstderr=${refused.stderr}`).toBe(2);
	expect(refused.stderr).toContain("ovnfs-shim: refused");
	expect(refused.stub).toBeNull();

	const passthrough = await runProbe(tmp, probe, { home, xdg, log: join(tmp, "call-b.log"), mode: "b", mount: privateMount });
	expect(passthrough.which).toBe(join(stubBin, "ovnfs"));
	expect(passthrough.rc).toBe(0);
	expect(passthrough.stub ?? "").toContain("argv=status");
});
