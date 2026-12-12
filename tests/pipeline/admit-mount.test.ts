/**
 * MOUNTADMIT1 (ompkit-999ki): the conveyor probes the ovnfs checkout mount (the live daemon's `ovnfs status` mount equals the
 * checkout root and the root is a mount point) before it claims a bead, creates a checkout or starts a role. A dead mount is a
 * `DEFERRED:admit:mount` with the probe output: no claim, no checkout, no role, and the next tick or `pipeline resume` retries it
 * like `DEFERRED:admit:load`. A landed run whose mount drops before its verifier defers at the verifier the same way.
 *
 * The module under test is loaded by the harness through PIPELINE_MODULE, so a planted box points this same file at the parent
 * commit's src/bead-pipeline.ts, where the builder starts into the dead mount and the first assertion fails.
 */
import { expect, test } from "bun:test";
import { chmodSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { makeHarness } from "./harness.ts";
import type { Harness } from "./harness.ts";

function flags(h: Harness, bead: string): Record<string, string | true> {
	return { "--bead": bead, "--repo": h.repo, "--parent": h.parent, "--result-dir": h.resultDir, "--board-channel": "testchan" };
}

const ledgerOf = (h: Harness, bead: string): PipelineLedger => JSON.parse(readFileSync(join(h.resultDir, `${bead}.json`), "utf8")) as PipelineLedger;
const spawns = (h: Harness, bead: string, role: "builder" | "reviewer" | "verifier"): number =>
	h.calls("omp").filter((line) => line.includes(`--agent-name TestSeat-${role}-${bead}`)).length;
const checkoutsCreated = (h: Harness): number => h.calls("ovnfs").filter((line) => line.startsWith("ovnfs new")).length;
const claims = (h: Harness, bead: string): number => h.calls("br").filter((line) => line.includes(`update ${bead}`) && line.includes("--claim")).length;

type Mount = "up" | "daemon-dead" | "other-mount" | "plain-directory";

/**
 * Put a fake mount in front of the harness: `ovnfs status` and `df` on the checkout root answer from $dir/mount-state, so a test
 * flips the mount between calls. `up` is a daemon naming the root with the root a mount point; `daemon-dead` fails status;
 * `other-mount` names a different mount; `plain-directory` names the root but `df` puts it on the parent volume. While
 * $dir/drop-after-build exists, creating a builder checkout takes the mount down, so the verifier meets a dead mount.
 */
function fakeMount(h: Harness): { root: string; set: (state: Mount) => void; dropAfterBuild: () => void } {
	const root = join(h.dir, "ovnfs");
	const stateFile = join(h.dir, "mount-state");
	const dropFile = join(h.dir, "drop-after-build");
	const set = (state: Mount): void => writeFileSync(stateFile, state);
	set("up");
	renameSync(join(h.bin, "ovnfs"), join(h.bin, "ovnfs.base"));
	writeFileSync(join(h.bin, "ovnfs"), `#!/bin/sh
state=$(cat "${stateFile}")
if [ "$1" = "status" ]; then
	case "$state" in
		up|plain-directory) printf 'daemon      v0.13.0\\nmount       ${root}\\ncheckouts   3\\n';;
		other-mount) printf 'daemon      v0.13.0\\nmount       /elsewhere/checkouts\\n';;
		*) echo "ovnfs: cannot reach the daemon at admin.sock: no such file or directory" >&2; exit 1;;
	esac
	exit 0
fi
if [ "$1" = "new" ] && [ -f "${dropFile}" ]; then
	case "$*" in
		*-build-*) "${join(h.bin, "ovnfs.base")}" "$@"; rc=$?; echo daemon-dead > "${stateFile}"; exit $rc;;
	esac
fi
exec "${join(h.bin, "ovnfs.base")}" "$@"
`);
	writeFileSync(join(h.bin, "df"), `#!/bin/sh
if [ "$2" = "${root}" ]; then
	on="${root}"
	[ "$(cat "${stateFile}")" = "plain-directory" ] && on="/System/Volumes/Data"
	printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\\nlocalhost:/ 1000000 1000 999000 1%% %s\\n' "$on"
	exit 0
fi
exec /bin/df "$@"
`);
	chmodSync(join(h.bin, "ovnfs"), 0o755);
	chmodSync(join(h.bin, "df"), 0o755);
	return { root, set, dropAfterBuild: () => writeFileSync(dropFile, "1") };
}

test("a dead checkout mount defers the run with the probe output, creates nothing, and the next tick proceeds once it is back", async () => {
	const h = await makeHarness();
	const mount = fakeMount(h);
	const env = { PIPELINE_CHECKOUT_ROOT: mount.root };
	h.mkBead("kit-mt1");

	// Each way the mount can be wrong defers the same way, with its own reason in the ledger.
	const reasons: [Mount, string][] = [
		["daemon-dead", "cannot reach the daemon"],
		["other-mount", "/elsewhere/checkouts is not the checkout root"],
		["plain-directory", "is not a mount point (it sits on /System/Volumes/Data)"],
	];
	let tick = 0;
	for (const [state, reason] of reasons) {
		mount.set(state);
		tick += 1;
		const out = await h.run("run", flags(h, "kit-mt1"), env);
		expect(out.data["state"]).toBe("DEFERRED:admit:mount");
		const deferred = out.data["deferred"] as { code: string; reason: string; ticks: number };
		expect(deferred.code).toBe("admit:mount");
		expect(deferred.reason).toContain(reason);
		expect(deferred.ticks).toBe(tick);
		// No claim, no checkout, no role, and the bead stays open.
		expect(claims(h, "kit-mt1")).toBe(0);
		expect(checkoutsCreated(h)).toBe(0);
		expect(h.calls("omp")).toEqual([]);
		expect(ledgerOf(h, "kit-mt1").state).toBe("DEFERRED:admit:mount");
	}

	// `pipeline resume` retries the deferral while the mount is still down and records another tick.
	mount.set("daemon-dead");
	const resumed = await h.run("resume", { "--bead": "kit-mt1", "--result-dir": h.resultDir }, env);
	expect(resumed.data["state"]).toBe("DEFERRED:admit:mount");
	expect((resumed.data["deferred"] as { ticks: number }).ticks).toBe(4);
	expect(checkoutsCreated(h)).toBe(0);

	// The mount recovers: resume continues from the deferral and the same run closes with one builder and one reviewer.
	mount.set("up");
	const back = await h.run("resume", { "--bead": "kit-mt1", "--result-dir": h.resultDir }, env);
	expect(back.data["state"]).toBe("CLOSED");
	expect(spawns(h, "kit-mt1", "builder")).toBe(1);
	expect(spawns(h, "kit-mt1", "reviewer")).toBe(1);
	expect(spawns(h, "kit-mt1", "verifier")).toBe(1);
	expect(ledgerOf(h, "kit-mt1").deferredTicks).toBeUndefined();
}, fixtureDeadlineS(240) * 1000);

test("OVNFSSINGLE1 defers an ambiguous daemon before any bead claim, checkout or role spawn", async () => {
	const h = await makeHarness();
	const mount = fakeMount(h);
	const bead = "kit-mt-ambiguous";
	h.mkBead(bead);
	const result = await h.run("run", flags(h, bead), {
		PIPELINE_CHECKOUT_ROOT: mount.root,
		OVNFS_STATE: join(h.dir, "unverified-state"),
	});
	expect(result.data["state"]).toBe("DEFERRED:admit:mount");
	expect(result.data["deferred"]).toMatchObject({ reason: expect.stringContaining("OVNFS_DAEMON_AMBIGUOUS") });
	expect(ledgerOf(h, bead).state).toBe("DEFERRED:admit:mount");
	expect(claims(h, bead)).toBe(0);
	expect(checkoutsCreated(h)).toBe(0);
	expect(h.calls("omp")).toEqual([]);
}, fixtureDeadlineS(30) * 1000);

test("with the mount up the same run goes straight to the builder", async () => {
	const h = await makeHarness();
	const mount = fakeMount(h);
	h.mkBead("kit-mt2");
	const out = await h.run("run", flags(h, "kit-mt2"), { PIPELINE_CHECKOUT_ROOT: mount.root });
	expect(out.data["state"]).toBe("CLOSED");
	expect(spawns(h, "kit-mt2", "builder")).toBe(1);
	expect(checkoutsCreated(h)).toBeGreaterThan(0);
}, fixtureDeadlineS(120) * 1000);

test("a mount that drops after the build defers the verifier, which starts once the mount is back", async () => {
	const h = await makeHarness();
	const mount = fakeMount(h);
	const env = { PIPELINE_CHECKOUT_ROOT: mount.root };
	mount.dropAfterBuild();
	h.mkBead("kit-mt3");

	const first = await h.run("run", flags(h, "kit-mt3"), env);
	expect(first.data["state"]).toBe("DEFERRED:admit:mount");
	const parked = ledgerOf(h, "kit-mt3");
	expect(parked.deferredFrom).toBe("LANDING");
	expect(parked.shas.landed).not.toBeNull();
	expect(spawns(h, "kit-mt3", "builder")).toBe(1);
	expect(spawns(h, "kit-mt3", "verifier")).toBe(0);
	expect(h.calls("ovnfs").filter((line) => line.startsWith("ovnfs new") && line.includes("-verify-")).length).toBe(0);

	mount.set("up");
	const back = await h.run("resume", { "--bead": "kit-mt3", "--result-dir": h.resultDir }, env);
	expect(back.data["state"]).toBe("CLOSED");
	// The build and review are not repeated: the deferral resumed at the verifier.
	expect(spawns(h, "kit-mt3", "builder")).toBe(1);
	expect(spawns(h, "kit-mt3", "reviewer")).toBe(1);
	expect(spawns(h, "kit-mt3", "verifier")).toBe(1);
}, fixtureDeadlineS(240) * 1000);
