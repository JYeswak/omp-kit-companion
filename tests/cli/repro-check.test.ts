import { describe, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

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

	test.each([false, true])("REPROXM1 builds the pinned Git tree without .git (corrupt transfer: %s)", async (corrupt) => {
		const fixture = ownedTmp("repro-rch");
		try {
			const repo = join(fixture.path, "repo");
			const worker = join(fixture.path, "worker");
			const stub = join(fixture.path, "rch");
			mkdirSync(repo);
			mkdirSync(worker);
			const git = (...args: string[]) => {
				const result = runFixture(["git", "-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", ...args], {
					cwd: repo, env: { ...process.env, GIT_CEILING_DIRECTORIES: fixture.path, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" },
				});
				expect(result.rc, new TextDecoder().decode(result.stderr)).toBe(0);
				return new TextDecoder().decode(result.stdout).trim();
			};
			git("init", "--quiet", "--template=");
			writeFileSync(join(repo, "input.txt"), "pinned\n");
			symlinkSync("input.txt", join(repo, "input-link"));
			git("add", "input.txt", "input-link");
			git("commit", "--quiet", "-m", "pinned");
			const commit = git("rev-parse", "HEAD");
			writeFileSync(join(repo, "input.txt"), "new HEAD\n");
			git("commit", "--quiet", "-am", "advance HEAD");
			writeFileSync(join(repo, "input.txt"), "dirty working tree\n");

			// Model rch's transport, not the build: run the real job in a separate cwd without .git,
			// then collect its result directory back to the dispatch cwd.
			writeFileSync(stub, `#!/bin/sh
set -eu
export GIT_CEILING_DIRECTORIES="$(dirname "$0")"
worker="$GIT_CEILING_DIRECTORIES/worker"
while [ "$1" != -- ]; do
	case "$1" in --result-dir) dir=$2; shift ;; esac
	shift
done
shift
for f in *; do
	if [ -f "$f" ]; then cp "$f" "$worker/"; fi
done
cd "$worker"
${corrupt ? 'for f in *.tar.gz; do if [ -f "$f" ]; then printf corrupt >>"$f"; fi; done' : ""}
"$@"
# RCH's result recovery rejects symlinks instead of returning the regular files.
if [ -n "$(find "$dir" -type l -print)" ]; then
	echo "symlink in recovery output" >&2
	exit 1
fi
mv "$dir" "$OLDPWD/$dir"
`);
			chmodSync(stub, 0o755);
			const checkPinned = runReproCheck({
				artifact: 'test "$(cat input-link)" = pinned && cp -L input-link out.txt && ln -s out.txt output-link',
				hosts: HOSTS, commit, repo,
				sourceDateEpoch: EPOCH, deadlineS: fixtureDeadlineS(),
				runner: defaultHostRunner({ localHost: HOSTS[0], repo, rch: stub }),
			});
			if (corrupt) {
				await expect(checkPinned).rejects.toMatchObject({
					code: "REPRO_BUILD_FAILED",
					exit: 77,
					message: expect.stringContaining("source archive checksum mismatch"),
				});
			} else {
				const report = await checkPinned;
				expect(report.ok).toBe(true);
				if (!report.ok) throw new Error(`pinned snapshots differ at ${report.file}`);
				expect(report.files.map((file) => file.path)).toEqual(["input.txt", "out.txt"]);
			}
			expect(existsSync(join(repo, "tree"))).toBe(false);
		} finally {
			fixture.cleanup();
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
