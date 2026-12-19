import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";

// Dynamic import only for the plant-parent seam: scripts/plant-parent.sh sets this env var to the
// parent copy of the module so the planted-negative box exercises the before-change code.
const modPath = process.env.REPRO_CHECK_MODULE ?? "../../src/repro-check.ts";
const { buildEnvironment, defaultHostRunner, runArtifact, runReproCheck } = await import(modPath);

const HOSTS = ["studio", "contabo-3"];
const EPOCH = 1_700_000_000;

/** A deterministic, offline build: each "host" gets an empty owned root and runs the real artifact. */
const fixtureRunner = async (input: {
	host: string; artifact: string; sourceDateEpoch: number; deadlineS: number;
}): Promise<{ host: string; root: string; cleanup: () => void }> => {
	const owned = ownedTmp(`repro-test-${input.host.replace(/[^a-z0-9-]/gi, "-").toLowerCase()}`);
	const root = join(owned.path, "tree");
	mkdirSync(root, { recursive: true });
	await runArtifact(input.host, root, input.artifact, input.sourceDateEpoch, input.deadlineS, { REPRO_HOST: input.host });
	return { host: input.host, root, cleanup: () => owned.cleanup() };
};

const check = (artifact: string) => runReproCheck({
	artifact, hosts: HOSTS, commit: "0".repeat(40), repo: "/nonexistent-repo",
	sourceDateEpoch: EPOCH, deadlineS: 60, runner: fixtureRunner,
});

describe("REPROXM1 repro check compares two machines byte for byte", () => {
	test("REPROXM1-planted a build embedding the host name fails REPRO_MISMATCH naming the file and a differing byte", async () => {
		const report = await check('printf "built on %s\\n" "$REPRO_HOST" > dist.txt');
		expect(report.ok).toBe(false);
		if (report.ok) throw new Error("a host-embedding build must not pass");
		expect(report.class).toBe("REPRO_MISMATCH");
		expect(report.result).toBe("REPRO_MISMATCH");
		expect(report.file).toBe("dist.txt");
		expect(report.host).toBe("contabo-3");
		expect(report.offset).toBe("built on studio\n".indexOf("s"));
		expect(report.left).toMatch(/^0x[0-9a-f]{2}$/);
		expect(report.right).toMatch(/^0x[0-9a-f]{2}$/);
		expect(report.left).not.toBe(report.right);
	});

	test("REPROXM1-control two identical builds pass with file hashes", async () => {
		const artifact = 'mkdir -p nested .git && printf "stable artifact bytes\\n" > dist.txt'
			+ ' && printf "identical\\n" > nested/keep.bin && printf "ref: %s\\n" "$REPRO_HOST" > .git/HEAD';
		const report = await check(artifact);
		expect(report.ok).toBe(true);
		if (!report.ok) throw new Error(`identical builds must pass: ${report.file} ${report.left} vs ${report.right}`);
		expect(report.result).toBe("IDENTICAL");
		expect(report.hosts).toEqual(HOSTS);
		expect(report.files.map((file) => file.path)).toEqual(["dist.txt", "nested/keep.bin"]);
		for (const file of report.files) expect(file.sha256).toMatch(/^[0-9a-f]{64}$/);
		expect(report.host_sha256.studio).toBe(report.host_sha256["contabo-3"]);
		expect(report.host_sha256.studio).toMatch(/^[0-9a-f]{64}$/);
	});

	test("REPROXM1-missing a file built on only one host reports the missing side", async () => {
		const report = await check('printf "x\\n" > dist.txt; if [ "$REPRO_HOST" = studio ]; then printf "asym\\n" > only-local.txt; fi');
		expect(report.ok).toBe(false);
		if (report.ok) throw new Error("asymmetric output must not pass");
		expect(report.file).toBe("only-local.txt");
		expect(report.offset).toBeNull();
		expect(report.left).toMatch(/^[0-9a-f]{64}$/);
		expect(report.right).toBe("missing");
	});

	test("REPROXM1-remote a synced remote snapshot survives until it is compared", async () => {
		// The rch transport is stubbed as a PATH entry: it must put files in --result-dir and exit 0,
		// which is exactly what `rch exec --job` does after the worker finishes.
		const bin = ownedTmp("repro-rch-stub");
		const stub = join(bin.path, "rch");
		writeFileSync(stub, "#!/bin/sh\nset -eu\ndir=''\nwhile [ $# -gt 0 ]; do case \"$1\" in --result-dir) dir=$2; shift 2 ;; --) shift; break ;; *) shift ;; esac; done\nmkdir -p \"$dir\"\nprintf 'remote bytes\\n' > \"$dir/out.txt\"\n");
		chmodSync(stub, 0o755);
		const repo = ownedTmp("repro-remote-repo").path;
		try {
			const report = await runReproCheck({
				artifact: 'printf "remote bytes\\n" > out.txt',
				hosts: ["contabo-1", "contabo-3"], commit: "0".repeat(40), repo,
				sourceDateEpoch: EPOCH, deadlineS: 60,
				runner: defaultHostRunner({ localHost: "studio", repo, rch: stub }),
			});
			expect(report.ok).toBe(true);
			if (!report.ok) throw new Error(`identical remote snapshots must pass: ${report.file} ${report.left} vs ${report.right}`);
			expect(report.files.map((file) => file.path)).toEqual(["out.txt"]);
			expect(report.host_sha256["contabo-1"]).toBe(report.host_sha256["contabo-3"]);
			// Both synced directories are gone once every snapshot has been hashed.
			expect(existsSync(join(repo, ".repro-check-out-contabo-1"))).toBe(false);
			expect(existsSync(join(repo, ".repro-check-out-contabo-3"))).toBe(false);
		} finally {
			bin.cleanup();
		}
	});

	test("REPROXM1-env builds never inherit host identity from the caller", () => {
		const saved = { HOSTNAME: process.env.HOSTNAME, TZ: process.env.TZ, LC_ALL: process.env.LC_ALL };
		process.env.HOSTNAME = "caller-seat";
		process.env.TZ = "Pacific/Auckland";
		process.env.LC_ALL = "de_DE.UTF-8";
		try {
			const env = buildEnvironment(1234);
			expect(env.SOURCE_DATE_EPOCH).toBe("1234");
			expect(env.TZ).toBe("UTC");
			expect(env.LC_ALL).toBe("C");
			expect(env.HOSTNAME).toBeUndefined();
		} finally {
			for (const [name, value] of Object.entries(saved)) {
				if (value === undefined) delete process.env[name];
				else process.env[name] = value;
			}
		}
	});
});
