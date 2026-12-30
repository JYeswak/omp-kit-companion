import { afterAll, expect, test } from "bun:test";
import { existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { ownedTmp, cleanupAllOwnedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";
import { startGithubApi, type GithubApiFixture } from "./github-api-fixture.ts";
import { hostPlatform, manifest, sha, tar } from "./kit-update-fixture.ts";

afterAll(cleanupAllOwnedTmp);

const repoRoot = resolve(import.meta.dir, "../..");
const scratch = process.env.TMPDIR ?? join(repoRoot, "var/agent-tmp");
const OMP_VERSION = "18.12.1";

type PublishedFixture = {
	root: string;
	prefix: string;
	home: string;
	stateRoot: string;
	source: string;
	installedVersion: string;
	publishedVersion: string;
	tag: string;
	launchBinary: string;
	archivePath: string;
	indexPath: string;
	env: Record<string, string>;
	api: GithubApiFixture;
};

function shellLiteral(value: string): string {
	return `'${value.replaceAll("'", "'\\''")}'`;
}

function candidateBinary(version: string, platform: typeof hostPlatform, store: string): Buffer {
	const info = JSON.stringify({ data: { version, platform: { os: platform.os, arch: platform.arch }, release: { source_tag: `v${version}` } } });
	const report = {
		status: "PASS", exitCode: 0, omp_version: OMP_VERSION,
		fast: { status: "PASS", proofs: { G1_registration: { status: "PASS" }, G2_payload: { status: "PASS" }, G3_quiet_prefix: { status: "PASS" } } },
		stages: { manifest: { status: "PASS", producer_rc: 0, duration_ms: 1 } },
		current_stage: null, cause: null,
		proofs: { G4_live: { status: "PASS", expected_scenarios: 0, observed_scenarios: 0, plant: "NOT_RUN" } },
		snapshots: { home: { changed_paths: [], complete: true }, project: { changed_paths: [], complete: true },
			release: { unchanged: true, complete: true } },
		failures: [],
	};
	const testEnvelope = JSON.stringify({ ok: true, data: { overall: "PASS", unprovable: [], test: report } });
	const pluginEnvelope = JSON.stringify({ ok: true, data: {
		action: "APPLIED", store, receipt_id: "fixture-plugin-receipt", package_hash: "fixture-package",
		rows: [{ profile: "default", status: "APPLIED", before: { link_kind: "SYMLINK", target: "fixture-old-target" },
			after: { link_kind: "SYMLINK", target: store } }],
		steps: [{ profile: "default" }], skipped: [],
	} });
	return Buffer.from(`#!/bin/sh
case "$1" in
 --info)
  printf '%s\\n' ${shellLiteral(info)}
  exit 0
  ;;
 test)
  printf '%s\\n' ${shellLiteral(testEnvelope)}
  exit 0
  ;;
 apply)
  printf '%s\\n' ${shellLiteral(pluginEnvelope)}
  exit 0
  ;;
 service)
  printf '%s\\n' '{"ok":false,"errors":[{"code":"SERVICE_UNCONFIGURED","message":"not configured"}]}'
  exit 1
  ;;
 *)
  exit 2
  ;;
esac
`);
}

function currentBinary(version: string, platform: typeof hostPlatform, releaseRoot: string): { script: Buffer; entry: Buffer } {
	const info = JSON.stringify({ data: { version, platform: { os: platform.os, arch: platform.arch }, release: { source_tag: `v${version}` } } });
	const script = `#!/bin/sh
if [ "$1" = "--info" ]; then
  printf '%s\\n' ${shellLiteral(info)}
  exit 0
fi
exec ${shellLiteral(process.execPath)} ${shellLiteral(join(releaseRoot, "bin", "omp-kit.ts"))} "$@"
`;
	const entry = `import { runCli } from ${JSON.stringify(join(repoRoot, "src", "cli.ts"))};
process.exitCode = await runCli(process.argv.slice(2));
`;
	return { script: Buffer.from(script), entry: Buffer.from(entry) };
}

async function buildFixture(installedVersion = "1.2.2", publishedVersion = "1.2.3"): Promise<PublishedFixture> {
	const owned = ownedTmp("update-published", { root: scratch });
	const root = realpathSync(owned.path);
	const prefix = join(root, "prefix");
	const home = join(root, "home");
	const stateRoot = join(root, "xdg-state", "omp-kit");
	const source = join(root, "published");
	const platform = hostPlatform;
	const platformKey = `${platform.os}-${platform.arch}-${platform.libc}`;
	const currentRoot = join(prefix, "releases", installedVersion);
	mkdirSync(join(currentRoot, "bin"), { recursive: true });
	mkdirSync(join(prefix, "bin"), { recursive: true });
	mkdirSync(home, { recursive: true });
	mkdirSync(source, { recursive: true });
	mkdirSync(join(root, "tmp"), { recursive: true });

	const current = currentBinary(installedVersion, platform, currentRoot);
	writeFileSync(join(currentRoot, "bin", "omp-kit"), current.script, { mode: 0o755 });
	writeFileSync(join(currentRoot, "bin", "omp-kit.ts"), current.entry);
	symlinkSync(`../releases/${installedVersion}/bin/omp-kit`, join(prefix, "bin", "omp-kit"));

	const ruleA = Buffer.from("# Rule A\n"), ruleB = Buffer.from("# Rule B\n");
	const releaseFiles = [
		{ name: "MANIFEST.tsv", bytes: Buffer.from(`name\tsha256\tclass\tpack\nrule-a\t${sha(ruleA)}\ttripwire\t766bc2b68e\n`) },
		{ name: "rules/rule-a.md", bytes: ruleA },
		{ name: "MANIFEST.fleet.tsv", bytes: Buffer.from(`name\tsha256\tclass\tpack\nrule-b\t${sha(ruleB)}\treminder\t766bc2b68e\n`) },
		{ name: "rules-fleet/rule-b.md", bytes: ruleB },
		{ name: "retired/.keep", bytes: Buffer.from("") },
		{ name: "policy/extensions.json", bytes: Buffer.from(`${JSON.stringify({ extensions: ["fixture-ext.ts"], skipProfiles: ["default"] })}\n`) },
		{ name: "extensions/fixture-ext.ts", bytes: Buffer.from("export {};\n") },
	];
	const candidate = candidateBinary(publishedVersion, platform, join(prefix, "releases", publishedVersion));
	const releaseManifest = manifest(publishedVersion, candidate, releaseFiles);
	const archive = tar([{ name: "bin/omp-kit", bytes: candidate }, ...releaseFiles, { name: "release-manifest.json", bytes: releaseManifest }]);
	const assetFilename = `omp-kit-v${publishedVersion}-${platformKey}.tar`;
	const archivePath = join(source, assetFilename);
	const indexPath = join(source, "release-index.json");
	writeFileSync(archivePath, archive);
	writeFileSync(indexPath, JSON.stringify({ schema_version: 1, version: publishedVersion, source_tag: `v${publishedVersion}`, assets: {
		[platformKey]: { ...platform, filename: assetFilename, sha256: sha(archive), manifest_sha256: sha(releaseManifest) },
	} }));

	const ompBin = join(root, "omp-bin");
	mkdirSync(ompBin, { recursive: true });
	writeFileSync(join(ompBin, "omp"), `#!/bin/sh
if [ "$1" = "--version" ]; then printf '%s\\n' ${shellLiteral(OMP_VERSION)}; exit 0; fi
exit 0
`, { mode: 0o755 });
	writeFileSync(join(ompBin, "package.json"), JSON.stringify({ name: "@oh-my-pi/pi-coding-agent", version: OMP_VERSION }));
	for (const relativePath of ["export/ttsr.ts", "capability/rule.ts", "discovery/helpers.ts"]) {
		const file = join(ompBin, "src", relativePath);
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, "export {};\n");
	}
	const nativePackage = join(ompBin, "node_modules", "@oh-my-pi", "pi-natives");
	mkdirSync(nativePackage, { recursive: true });
	writeFileSync(join(nativePackage, "package.json"), JSON.stringify({ name: "@oh-my-pi/pi-natives" }));

	const bin = join(root, "bin");
	mkdirSync(bin, { recursive: true });
	const ghLog = join(root, "gh-calls.log");
	writeFileSync(join(bin, "gh"), `#!/bin/sh
printf '%s\\n' "$*" >> ${shellLiteral(ghLog)}
if [ "$1 $2" = "attestation verify" ]; then
  exec python3 ${shellLiteral(join(repoRoot, "tests", "fixtures", "kit-release", "gh"))} "$@"
fi
if [ "$1 $2" = "release view" ]; then
  printf '%s\\n' ${shellLiteral(`v${publishedVersion}`)}
  exit 0
fi
if [ "$1 $2" = "release download" ]; then
  pattern=""; dir=""
  shift 3
  while [ $# -gt 0 ]; do
    case "$1" in
      --pattern) pattern=$2; shift 2 ;;
      --dir) dir=$2; shift 2 ;;
      *) shift ;;
    esac
  done
  if [ -n "$dir" ] && [ -n "$pattern" ] && [ -f ${shellLiteral(source)}/"$pattern" ]; then
    cp ${shellLiteral(source)}/"$pattern" "$dir/$pattern"
    exit $?
  fi
  exit 1
fi
exit 1
`, { mode: 0o755 });

	const pythonDir = dirname(Bun.which("python3") ?? "/usr/bin/python3");
	const api = startGithubApi({ version: publishedVersion });
	const env: Record<string, string> = {
		HOME: home,
		XDG_CONFIG_HOME: join(root, "xdg-config"),
		XDG_STATE_HOME: join(root, "xdg-state"),
		XDG_DATA_HOME: join(root, "xdg-data"),
		XDG_CACHE_HOME: join(root, "xdg-cache"),
		PATH: `${bin}:${ompBin}:${pythonDir}:/usr/bin:/bin`,
		TMPDIR: join(root, "tmp"),
		NO_COLOR: "1",
		OMP: "", OMP_BIN: "", OMP_PATH: "", OMP_SRC: "",
		OMP_KIT_GITHUB_API: api.url,
		OMP_KIT_UPDATE_REPO: "JYeswak/omp-kit-companion",
	};
	return { root, prefix, home, stateRoot, source, installedVersion, publishedVersion, tag: `v${publishedVersion}`,
		launchBinary: join(currentRoot, "bin", "omp-kit"), archivePath, indexPath, env, api };
}

async function runUpdate(fixture: PublishedFixture, args: readonly string[]) {
	const result = await runFixtureAsync([fixture.launchBinary, "update", ...args], {
		cwd: fixture.home, env: fixture.env, floor_s: 120, label: `omp-kit update ${args.join(" ")}`,
	});
	const stdout = Buffer.from(result.stdout).toString("utf8");
	const parsed = stdout.trim() === "" ? null : JSON.parse(stdout) as {
		ok?: boolean; data?: Record<string, unknown>;
		errors?: readonly { code: string; message: string }[];
	};
	return { result, parsed };
}

function reasonOf(parsed: { data?: Record<string, unknown>; errors?: readonly { code: string }[] } | null): string | undefined {
	return parsed?.errors?.[0]?.code ?? (typeof parsed?.data?.reason === "string" ? parsed.data.reason : undefined);
}

test("no-local-artifacts: bare update --plan resolves published release and consented apply postchecks", async () => {
	const fixture = await buildFixture();
	try {
		const planned = await runUpdate(fixture, ["--plan", "--json"]);
		expect(planned.result.rc).toBe(0);
		expect(planned.parsed?.ok).toBe(true);
		const planKit = planned.parsed?.data?.kit as Record<string, unknown> | undefined;
		expect(planned.parsed?.data?.action).toBe("PLAN");
		expect(planKit).toMatchObject({
			status: "UPDATE_AVAILABLE", start: "1.2.2", target: "1.2.3", source: "INTEGRITY_ONLY",
			asset_sha256: sha(readFileSync(fixture.archivePath)),
		});
		expect(existsSync(join(fixture.prefix, "releases", "1.2.3"))).toBe(false);
		expect(readlinkSync(join(fixture.prefix, "bin", "omp-kit"))).toBe("../releases/1.2.2/bin/omp-kit");

		const applied = await runUpdate(fixture, ["--apply", "--yes", "--json"]);
		expect(applied.result.rc).toBe(0);
		expect(applied.parsed?.ok).toBe(true);
		expect(applied.parsed?.data).toMatchObject({
			action: "UPDATED", active_version: "1.2.3", postcheck: "PASS", matcher: "PASS", live: "PASS",
		});
		expect(readlinkSync(join(fixture.prefix, "bin", "omp-kit"))).toBe("../releases/1.2.3/bin/omp-kit");
		expect(existsSync(join(fixture.prefix, "releases", "1.2.3", "bin", "omp-kit"))).toBe(true);

		const current = await runUpdate(fixture, ["--plan", "--json"]);
		expect(current.result.rc).toBe(0);
		expect(current.parsed?.ok).toBe(true);
		expect(current.parsed?.data?.action).toBe("PLAN");
		expect(current.parsed?.data?.kit).toMatchObject({
			status: "CURRENT", start: "1.2.3", target: "1.2.3",
		});
	} finally {
		fixture.api.stop();
	}
}, fixtureDeadlineS(120) * 1000);

test("integrity-and-consent: tampered or mismatched published artifacts refuse and apply without consent does not mutate", async () => {
	const tampered = await buildFixture();
	try {
		writeFileSync(tampered.archivePath, "tampered published archive bytes");
		const planned = await runUpdate(tampered, ["--plan", "--json"]);
		expect(planned.result.rc).toBe(2);
		expect(reasonOf(planned.parsed)).toBe("ARCHIVE_DIGEST_MISMATCH");
		expect(existsSync(join(tampered.prefix, "releases", "1.2.3"))).toBe(false);
		expect(readlinkSync(join(tampered.prefix, "bin", "omp-kit"))).toBe("../releases/1.2.2/bin/omp-kit");
	} finally {
		tampered.api.stop();
	}

	const mismatched = await buildFixture();
	try {
		writeFileSync(mismatched.indexPath, JSON.stringify({ schema_version: 1, version: "1.2.4", source_tag: "v1.2.4", assets: {
			[`${hostPlatform.os}-${hostPlatform.arch}-${hostPlatform.libc}`]: {
				...hostPlatform, filename: `omp-kit-v1.2.4-${hostPlatform.os}-${hostPlatform.arch}-${hostPlatform.libc}.tar`,
				sha256: sha(readFileSync(mismatched.archivePath)), manifest_sha256: "b".repeat(64),
			},
		} }));
		const planned = await runUpdate(mismatched, ["--plan", "--json"]);
		expect(planned.result.rc).toBe(2);
		expect(reasonOf(planned.parsed)).toBe("PUBLISHED_RELEASE_UNVERIFIED");
		expect(existsSync(join(mismatched.prefix, "releases", "1.2.3"))).toBe(false);
	} finally {
		mismatched.api.stop();
	}

	const unconsented = await buildFixture();
	try {
		const applied = await runUpdate(unconsented, ["--apply", "--json"]);
		expect(applied.result.rc).toBe(2);
		expect(reasonOf(applied.parsed)).toBe("CONSENT_REQUIRED");
		expect(readlinkSync(join(unconsented.prefix, "bin", "omp-kit"))).toBe("../releases/1.2.2/bin/omp-kit");
		expect(readdirSync(join(unconsented.prefix, "releases"))).toEqual(["1.2.2"]);
		expect(lstatSync(join(unconsented.prefix, "releases", "1.2.2", "bin", "omp-kit")).isFile()).toBe(true);
		expect(existsSync(unconsented.stateRoot)).toBe(false);
		const ghLog = join(unconsented.root, "gh-calls.log");
		expect(existsSync(ghLog) ? readFileSync(ghLog, "utf8") : "").toBe("");
	} finally {
		unconsented.api.stop();
	}
}, fixtureDeadlineS(120) * 1000);
