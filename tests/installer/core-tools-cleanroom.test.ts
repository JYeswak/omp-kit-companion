// CORETOOLS1 (ompkit-6wdr6.3): one verified pinned install provisions OMP, Bun, br, bv, ovnfs and dcg
// into the kit prefix, or records the manifest's documented absent-tool default for that tool/platform.
// The loopback server stands in for GitHub and the tool release hosts; fixture archives are doubles,
// not live tool downloads or signatures.
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { gzipSync } from "node:zlib";
import { ownedTmp } from "../../src/kitlib/tmp";
import type { RunResult } from "../../src/kitlib/run";
import { fixtureDeadlineS, runFixture, runFixtureAsync } from "../cli/fixture-process.ts";

const root = resolve(import.meta.dir, "../..");
const decoder = new TextDecoder();
const installerShell = readFileSync(join(root, "installer/install.sh"), "utf8");
const digest = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");
const version = "1.2.3";
const toolNames = ["omp", "bun", "br", "bv", "ovnfs", "dcg"] as const;
const toolVersions: Record<(typeof toolNames)[number], string> = {
	omp: "19.9.1", bun: "1.5.0", br: "0.7.6", bv: "0.30.0", ovnfs: "0.13.7", dcg: "0.18.1",
};
const absentDefaults: Record<(typeof toolNames)[number], string> = {
	omp: "OMP is not installed; omp-kit status and doctor report omp absent.",
	bun: "Bun is not installed; rule checks refuse until Bun is on PATH.",
	br: "br is absent; bead commands refuse until it is installed.",
	bv: "bv is absent; bead graph views are unavailable.",
	ovnfs: "ovnfs is absent; isolated checkouts refuse until it is installed.",
	dcg: "dcg is absent; destructive-command guard integration is inactive.",
};

function python3Probe(command: string): { major: string; executable: string; detail: string } {
	const result = runFixture([command, "-I", "-c", "import sys; print(sys.version_info[0]); print(sys.executable)"], {
		cwd: process.cwd(), deadline_s: fixtureDeadlineS(), floor_s: 5,
	});
	const [major = "", executable = ""] = decoder.decode(result.stdout).split("\n");
	return { major: result.rc === 0 ? major : "", executable, detail: `rc=${result.rc} timed_out=${result.timed_out} stderr=${JSON.stringify(decoder.decode(result.stderr).slice(-400))}` };
}
const python = (() => {
	const found = Bun.which("python3");
	if (!found) throw new Error("CORE_TOOLS_CLEANROOM_PYTHON3_UNRESOLVED: no python3 on PATH");
	const reported = python3Probe(found);
	if (reported.major !== "3" || !reported.executable.startsWith("/")) throw new Error(`CORE_TOOLS_CLEANROOM_PYTHON3_UNRESOLVED: ${found}`);
	const direct = python3Probe(reported.executable);
	if (direct.major !== "3") throw new Error(`CORE_TOOLS_CLEANROOM_PYTHON3_UNRESOLVED: ${reported.executable}`);
	return reported.executable;
})();
const ghVersion = /\bgh_version=([0-9.]+)/.exec(installerShell)?.[1];
if (!ghVersion) throw new Error("CORE_TOOLS_CLEANROOM_GH_VERSION_UNRESOLVED: installer/install.sh has no pinned gh_version");

function crc32(data: Uint8Array): number {
	let value = 0xffffffff;
	for (const byte of data) {
		value ^= byte;
		for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (0xedb88320 & -(value & 1));
	}
	return (value ^ 0xffffffff) >>> 0;
}

function storedZip(name: string, data: Uint8Array): Buffer {
	const nameBytes = Buffer.from(name, "utf8");
	const crc = crc32(data);
	const local = Buffer.alloc(30);
	local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0, 6);
	local.writeUInt16LE(0, 8); local.writeUInt16LE(0, 10); local.writeUInt16LE(0, 12);
	local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22);
	local.writeUInt16LE(nameBytes.length, 26); local.writeUInt16LE(0, 28);
	const central = Buffer.alloc(46);
	central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
	central.writeUInt16LE(0, 8); central.writeUInt16LE(0, 10); central.writeUInt16LE(0, 12); central.writeUInt16LE(0, 14);
	central.writeUInt32LE(crc, 16); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24);
	central.writeUInt16LE(nameBytes.length, 28);
	const centralOffset = local.length + nameBytes.length + data.length;
	const end = Buffer.alloc(22);
	end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(0, 4); end.writeUInt16LE(0, 6);
	end.writeUInt16LE(1, 8); end.writeUInt16LE(1, 10);
	end.writeUInt32LE(central.length + nameBytes.length, 12); end.writeUInt32LE(centralOffset, 16); end.writeUInt16LE(0, 20);
	return Buffer.concat([local, nameBytes, Buffer.from(data), central, nameBytes, end]);
}

function ustarHeader(name: string, size: number, mode: number): Buffer {
	const header = Buffer.alloc(512);
	header.write(name);
	for (const [offset, width, value] of [[100, 8, mode], [108, 8, 0], [116, 8, 0], [124, 12, size], [136, 12, 0]] as const) {
		header.write(`${value.toString(8).padStart(width - 1, "0")}\0`, offset, width, "ascii");
	}
	header.fill(32, 148, 156); header[156] = 48; header.write("ustar\0", 257, 6, "ascii");
	header.write(`${header.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
	return header;
}

function tarGzFiles(entries: Record<string, { data: Uint8Array; mode?: number }>): Buffer {
	const blocks: Buffer[] = [];
	for (const name of Object.keys(entries).sort()) {
		const entry = entries[name]!;
		const data = Buffer.from(entry.data);
		blocks.push(ustarHeader(name, data.length, entry.mode ?? 0o644), data, Buffer.alloc((512 - data.length % 512) % 512));
	}
	blocks.push(Buffer.alloc(1024));
	return gzipSync(Buffer.concat(blocks));
}

function fakeGhScript(verifierLog: string): string {
	return `#!${python}
import hashlib, json, os, sys
from pathlib import Path
assert os.environ.get("HOME") == os.getcwd(), (os.environ.get("HOME"), os.getcwd())
assert "GH_TOKEN" not in os.environ and "GH_CONFIG_DIR" not in os.environ
args = sys.argv[1:]
assert args[:2] == ["attestation", "verify"], args
flags = dict(zip(args[3::2], args[4::2]))
signed = json.loads(Path(flags.pop("--bundle")).read_text())
source = flags.pop("--source-digest")
assert flags == {"--hostname":"github.com", "--repo":"JYeswak/omp-kit-companion",
    "--cert-oidc-issuer":"https://token.actions.githubusercontent.com",
    "--signer-workflow":"JYeswak/omp-kit-companion/.github/workflows/release.yml",
    "--predicate-type":"https://slsa.dev/provenance/v1"}, flags
subject = hashlib.sha256(Path(args[2]).read_bytes()).hexdigest()
with open(${JSON.stringify(verifierLog)}, "a") as log:
    log.write(json.dumps({"subject": subject, "source": source, "signed": signed, "args": args}) + "\\n")
if signed != {"subject": subject, "source": source}:
    sys.exit("signature subject or source differs")
`;
}

function toolScript(name: string, ver: string): Buffer {
	const label = name === "omp" ? `omp/${ver}` : name === "bv" ? `bv v${ver}` : name === "ovnfs" ? `ovnfs v${ver}` : name === "br" ? `br ${ver}` : `${name} ${ver}`;
	return Buffer.from(`#!/bin/sh\nset -eu\n[ "$1" = '--version' ]\nprintf '%s\\n' '${label}'\n`);
}

interface ToolFixture {
	manifest: Buffer;
	archives: Map<string, Buffer>;
	expectedToolSha: Record<string, string>;
}

function toolFixture(base: string, mode: "full" | "missing-tool" | "absent-default" | "bad-checksum"): ToolFixture {
	const archives = new Map<string, Buffer>();
	const expectedToolSha: Record<string, string> = {};
	const ompBundle = tarGzFiles({
		"bin/omp": { data: toolScript("omp", toolVersions.omp), mode: 0o755 },
		"package.json": { data: Buffer.from(JSON.stringify({ name: "@oh-my-pi/pi-coding-agent", version: toolVersions.omp })) },
		"src/export/ttsr.ts": { data: Buffer.from("export {};\n") },
		"src/capability/rule.ts": { data: Buffer.from("export {};\n") },
		"src/discovery/helpers.ts": { data: Buffer.from("export {};\n") },
		"node_modules/@oh-my-pi/pi-natives/package.json": { data: Buffer.from(JSON.stringify({ name: "@oh-my-pi/pi-natives", version: toolVersions.omp })) },
	});
	const bunZip = storedZip("bun-fixture/bun", toolScript("bun", toolVersions.bun));
	const brArchive = tarGzFiles({ "br-0.7.6/br": { data: toolScript("br", toolVersions.br), mode: 0o755 } });
	const bvArchive = tarGzFiles({ "bv_0.30.0/bv": { data: toolScript("bv", toolVersions.bv), mode: 0o755 } });
	const ovnfsArchive = tarGzFiles({ "ovnfs_0.13.7/ovnfs": { data: toolScript("ovnfs", toolVersions.ovnfs), mode: 0o755 } });
	const dcgArchive = tarGzFiles({ "dcg-0.18.1/dcg": { data: toolScript("dcg", toolVersions.dcg), mode: 0o755 } });
	const pins: Record<string, Record<string, unknown>> = {
		omp: { url: `${base}/fixtures/omp`, sha256: digest(ompBundle), format: "bundle.tar.gz", entrypoint: "bin/omp" },
		bun: { url: `${base}/fixtures/bun`, sha256: digest(bunZip), format: "zip", member: "bun" },
		br: { url: `${base}/fixtures/br`, sha256: digest(brArchive), format: "tar.gz", member: "br" },
		bv: { url: `${base}/fixtures/bv`, sha256: digest(bvArchive), format: "tar.gz", member: "bv" },
		ovnfs: { url: `${base}/fixtures/ovnfs`, sha256: digest(ovnfsArchive), format: "tar.gz", member: "ovnfs" },
		dcg: { url: `${base}/fixtures/dcg`, sha256: digest(dcgArchive), format: "tar.gz", member: "dcg" },
	};
	const archiveByName: Record<string, Buffer> = { omp: ompBundle, bun: bunZip, br: brArchive, bv: bvArchive, ovnfs: ovnfsArchive, dcg: dcgArchive };
	for (const name of toolNames) {
		archives.set(`/fixtures/${name}`, archiveByName[name]!);
		expectedToolSha[name] = pins[name]!.sha256 as string;
	}
	const tools: Record<string, unknown> = {};
	for (const name of toolNames) {
		if (mode === "missing-tool" && name === "dcg") continue;
		const platforms: Record<string, unknown> = { darwin_arm64: pins[name], linux_amd64: pins[name], linux_arm64: pins[name] };
		if (mode === "absent-default" && name === "dcg") {
			for (const key of Object.keys(platforms)) delete platforms[key];
		}
		if (mode === "bad-checksum" && name === "bun") {
			pins[name] = { ...pins[name]!, sha256: "0".repeat(64) };
			platforms.darwin_arm64 = pins[name]; platforms.linux_amd64 = pins[name]; platforms.linux_arm64 = pins[name];
		}
		tools[name] = { version: toolVersions[name], absent_default: absentDefaults[name], platforms };
	}
	return { manifest: Buffer.from(JSON.stringify({ schema_version: 1, tools })), archives, expectedToolSha };
}

interface Cleanroom {
	scratch: ReturnType<typeof ownedTmp>; work: string; prefix: string; home: string; bin: string;
	base: string; routes: Map<string, Buffer>; expectedToolSha: Record<string, string>; ghArchive: Buffer;
	kitRoot: string | null;
	close(): void;
}

function cleanroom(mode: "full" | "missing-tool" | "absent-default" | "bad-checksum"): Cleanroom {
	const scratch = ownedTmp("core-tools-cleanroom");
	const work = realpathSync(scratch.path);
	for (const directory of ["home", "bin", "bootstrap", "assets", "tmp"]) mkdirSync(join(work, directory), { mode: 0o700 });
	for (const file of ["install.py", "install.sh"]) copyFileSync(join(root, "installer", file), join(work, "bootstrap", file));
	const bin = join(work, "bin");
	symlinkSync(python, join(bin, "python3"));
	for (const name of ["curl", "dirname", "getconf", "mktemp", "chmod", "rm", "uname", "sysctl", "shasum", "sha256sum", "unzip", "tar", "mkdir"]) {
		const found = Bun.which(name);
		if (found) symlinkSync(found, join(bin, name));
	}
	const verifierLog = join(work, "verifier.jsonl");
	const ghScript = fakeGhScript(verifierLog);
	const ghMember = `gh_${ghVersion}/bin/gh`;
	const ghArchive = process.platform === "darwin" ? storedZip(ghMember, Buffer.from(ghScript)) : tarGzFiles({ [ghMember]: { data: Buffer.from(ghScript), mode: 0o755 } });
	const ref = `refs/tags/v${version}`;
	const tagFile = join(work, "tag");
	writeFileSync(tagFile, `${"b".repeat(40)}\t${ref}\n${"a".repeat(40)}\t${ref}^{}\n`);
	writeFileSync(join(bin, "git"), `#!${python}
import os, sys
from pathlib import Path
assert sys.argv[1:] == ${JSON.stringify(["-c", "credential.helper=", "-c", "http.followRedirects=false", "ls-remote", "--exit-code", "--tags", "https://github.com/JYeswak/omp-kit-companion.git", ref, `${ref}^{}`])}
assert "GIT_CONFIG_COUNT" not in os.environ and "GH_TOKEN" not in os.environ
assert os.environ["GIT_CONFIG_NOSYSTEM"] == "1" and os.environ["GIT_TERMINAL_PROMPT"] == "0"
assert os.environ["GIT_CONFIG_GLOBAL"] == os.devnull and os.environ["HOME"] == os.getcwd()
sys.stdout.write(Path(${JSON.stringify(tagFile)}).read_text())
`, { mode: 0o700 });
	const routes = new Map<string, Buffer>();
	const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
		const { pathname } = new URL(request.url);
		if (pathname.startsWith("/gh/")) return new Response(ghArchive);
		const body = routes.get(pathname);
		return body === undefined ? new Response(null, { status: 404 }) : new Response(body);
	} });
	const base = `http://127.0.0.1:${server.port}`;
	const fixture = toolFixture(base, mode);
	for (const [pathname, body] of fixture.archives) routes.set(pathname, body);
	const platform = `${process.platform}-${process.arch}-${process.platform === "darwin" ? "none" : "gnu"}`;
	const info = JSON.stringify({ data: { version, platform: { os: process.platform, arch: process.arch }, release: { source_tag: `v${version}` } } });
	const binary = `#!/bin/sh\nset -eu\n[ "$*" = '--info --json' ]\n[ "$HOME" = "$PWD" ]\n[ "$TMPDIR" = "$PWD" ]\nfor directory in "$XDG_CONFIG_HOME" "$XDG_CACHE_HOME" "$XDG_STATE_HOME" "$XDG_DATA_HOME"; do [ -d "$directory" ]; done\nprintf '%s\\n' '${info}'\n`;
	const files: Record<string, Buffer> = {
		"bin/omp-kit": Buffer.from(binary),
		"scripts/core-tools.json": fixture.manifest,
		"scripts/core_tools_installer.py": readFileSync(join(root, "scripts/core_tools_installer.py")),
		"scripts/pysafe.py": Buffer.from("raise RuntimeError('candidate pysafe must not be imported')\n"),
		"scripts/kitlib_run.py": Buffer.from("raise RuntimeError('candidate kitlib_run must not be imported')\n"),
	};
	const releaseManifest = Buffer.from(JSON.stringify({ schema_version: 1, version, source_tag: `v${version}`,
		files: Object.keys(files).sort().map(path => ({ path, sha256: digest(files[path]!) })) }));
	files["release-manifest.json"] = releaseManifest;
	const blocks: Buffer[] = [];
	for (const [name, data] of Object.entries(files)) {
		blocks.push(ustarHeader(name, data.length, 0o755), data, Buffer.alloc((512 - data.length % 512) % 512));
	}
	blocks.push(Buffer.alloc(1024));
	const archiveBytes = Buffer.concat(blocks);
	const filename = `omp-kit-v${version}-${platform}.tar`;
	const index = Buffer.from(JSON.stringify({ schema_version: 1, version, source_tag: `v${version}`, assets: { [platform]: {
		os: process.platform, arch: process.arch, libc: process.platform === "darwin" ? "none" : "gnu", filename,
		sha256: digest(archiveBytes), manifest_sha256: digest(releaseManifest),
	} } }));
	const prefixPath = `/releases/download/v${version}/`;
	routes.set(prefixPath + "release-index.json", index);
	routes.set(prefixPath + filename, archiveBytes);
	routes.set(prefixPath + filename + ".sigstore.json", Buffer.from(JSON.stringify({ subject: digest(archiveBytes), source: "a".repeat(40) })));
	return {
		scratch, work, prefix: join(work, "prefix"), home: join(work, "home"), bin, base, routes,
		expectedToolSha: fixture.expectedToolSha, ghArchive, kitRoot: null,
		close: () => { server.stop(true); scratch.cleanup(); },
	};
}

function installEnv(f: Cleanroom): Record<string, string> {
	return {
		HOME: f.home, PATH: f.bin, TMPDIR: join(f.work, "tmp"), TMP: join(f.work, "tmp"), TEMP: join(f.work, "tmp"),
		OMP_KIT_GITHUB_API: f.base,
		OMP_KIT_GH_RELEASES_URL: `${f.base}/gh`,
		OMP_KIT_GH_FIXTURE_SHA256: digest(f.ghArchive),
	};
}

async function install(f: Cleanroom, extra: Record<string, string> = {}): Promise<RunResult> {
	return runFixtureAsync(["/bin/sh", join(f.work, "bootstrap/install.sh"), "--version", version,
		"--index", `${f.base}/releases/download/v${version}/release-index.json`, "--prefix", f.prefix],
		{ cwd: f.work, env: { ...installEnv(f), ...extra }, floor_s: 15 });
}

function kitEnv(f: Cleanroom): Record<string, string> {
	const bin = join(f.prefix, "bin");
	return {
		HOME: f.home, PATH: `${bin}:/usr/bin:/bin`, TMPDIR: join(f.work, "tmp"), TMP: join(f.work, "tmp"), TEMP: join(f.work, "tmp"),
		XDG_CONFIG_HOME: join(f.home, ".config"), XDG_CACHE_HOME: join(f.home, ".cache"),
		XDG_STATE_HOME: join(f.home, ".local", "state"), XDG_DATA_HOME: join(f.home, ".local", "share"),
	};
}

function copyTree(source: string, dest: string): void {
	mkdirSync(dest, { recursive: true });
	for (const entry of readdirSync(source, { withFileTypes: true })) {
		const from = join(source, entry.name);
		const to = join(dest, entry.name);
		if (entry.isDirectory()) copyTree(from, to);
		else if (entry.isFile()) copyFileSync(from, to);
		else if (entry.isSymbolicLink()) symlinkSync(readlinkSync(from), to);
	}
}

function ensureKitRoot(f: Cleanroom): string {
	if (f.kitRoot) return f.kitRoot;
	const kitRoot = join(f.work, "kit-root");
	mkdirSync(kitRoot, { mode: 0o700 });
	for (const entry of readdirSync(root)) {
		if (["MANIFEST.tsv", ".git", "node_modules", "var", "src", "rules"].includes(entry)) continue;
		symlinkSync(join(root, entry), join(kitRoot, entry));
	}
	copyTree(join(root, "src"), join(kitRoot, "src"));
	copyTree(join(root, "rules"), join(kitRoot, "rules"));
	const built = runFixture(["/bin/sh", join(root, "scripts/build-manifest.sh"), "--stdout"], { cwd: root, floor_s: 15 });
	if (built.rc !== 0) throw new Error(`cleanroom manifest generation failed: ${decoder.decode(built.stderr)}`);
	writeFileSync(join(kitRoot, "MANIFEST.tsv"), built.stdout);
	f.kitRoot = kitRoot;
	return kitRoot;
}

async function kit(f: Cleanroom, command: string): Promise<{ result: RunResult; envelope: { data?: any; errors?: { code: string }[] } }> {
	const result = await runFixtureAsync([process.execPath, join(ensureKitRoot(f), "src/cli.ts"), command, "--json"],
		{ cwd: f.work, env: kitEnv(f), floor_s: 15 });
	let envelope: { data?: any; errors?: { code: string }[] } = {};
	try { envelope = JSON.parse(decoder.decode(result.stdout)); } catch { /* asserted by the caller on stderr/rc */ }
	return { result, envelope };
}

test("missing-core-tools (missing core tools): clean-HOME specimen with core tools absent is refused unless install provisions every required tool or documented default", async () => {
	const full = cleanroom("full");
	try {
		const result = await install(full);
		expect(result.timed_out, decoder.decode(result.stderr)).toBe(false);
		expect(result.rc, decoder.decode(result.stderr)).toBe(0);
		for (const name of toolNames) expect(existsSync(join(full.prefix, "bin", name)), name).toBe(true);
		expect(readFileSync(join(full.prefix, "core-tools-receipt.json")).length).toBeGreaterThan(0);
	} finally {
		full.close();
	}
	const missing = cleanroom("missing-tool");
	try {
		const refused = await install(missing);
		expect(refused.timed_out, decoder.decode(refused.stderr)).toBe(false);
		expect(refused.rc, decoder.decode(refused.stderr)).toBe(2);
		expect(decoder.decode(refused.stderr)).toContain("CORE_TOOLS_MANIFEST");
		expect(existsSync(join(missing.prefix, "bin/dcg"))).toBe(false);
		expect(existsSync(join(missing.prefix, "core-tools-receipt.json"))).toBe(false);
	} finally {
		missing.close();
	}
	const absent = cleanroom("absent-default");
	try {
		const result = await install(absent);
		expect(result.timed_out, decoder.decode(result.stderr)).toBe(false);
		expect(result.rc, decoder.decode(result.stderr)).toBe(0);
		expect(decoder.decode(result.stdout)).toContain("core tool dcg: absent default:");
		const receipt = JSON.parse(readFileSync(join(absent.prefix, "core-tools-receipt.json"), "utf8"));
		const dcg = receipt.tools.find((tool: { name: string }) => tool.name === "dcg");
		expect(dcg.status).toBe("absent_default");
		expect(dcg.absent_default).toContain("dcg");
		expect(existsSync(join(absent.prefix, "bin/dcg"))).toBe(false);
	} finally {
		absent.close();
	}
}, fixtureDeadlineS(120) * 1000);

test("pinned-verified-tools (pinned verified tools): installed tool versions and checksums match the pinned manifest and doctor reports their actual paths and states", async () => {
	const f = cleanroom("full");
	try {
		const result = await install(f);
		expect(result.timed_out, decoder.decode(result.stderr)).toBe(false);
		expect(result.rc, decoder.decode(result.stderr)).toBe(0);
		const receipt = JSON.parse(readFileSync(join(f.prefix, "core-tools-receipt.json"), "utf8"));
		expect(receipt.schema_version).toBe(1);
		for (const name of toolNames) {
			const row = receipt.tools.find((tool: { name: string }) => tool.name === name);
			expect(row?.status, name).toBe("installed");
			expect(row.version, name).toBe(toolVersions[name]);
			expect(row.pinned_sha256, name).toBe(f.expectedToolSha[name]);
			expect(row.installed_sha256, name).toBe(digest(readFileSync(row.path)));
			const versionResult = await runFixtureAsync([join(f.prefix, "bin", name), "--version"], {
				cwd: f.work, env: kitEnv(f), floor_s: 10,
			});
			expect(versionResult.rc, `${name}: ${decoder.decode(versionResult.stderr)}`).toBe(0);
			expect(decoder.decode(versionResult.stdout)).toContain(toolVersions[name]);
		}
		const status = await kit(f, "status");
		const statusFailure = JSON.stringify({ errors: status.envelope.errors, findings: status.envelope.data?.findings?.filter((item: { status: string }) => item.status !== "OK") });
		expect(status.result.rc, statusFailure).toBe(0);
		expect(status.envelope.errors ?? []).toEqual([]);
		const doctor = await kit(f, "doctor");
		const doctorFailure = JSON.stringify({ errors: doctor.envelope.errors, findings: doctor.envelope.data?.findings?.filter((item: { status: string }) => item.status !== "OK") });
		expect(doctor.result.rc, doctorFailure).toBe(0);
		expect(doctor.envelope.errors ?? []).toEqual([]);
		expect(doctor.envelope.data?.omp?.status).toBe("PRESENT");
		const tools = doctor.envelope.data?.findings?.find((finding: { component: string }) => finding.component === "tools");
		expect((tools?.evidence?.missing_required ?? []).filter((bin: string) => (toolNames as readonly string[]).includes(bin))).toEqual([]);
		for (const name of toolNames) {
			const row = tools?.evidence?.tools?.find((item: { bin: string }) => item.bin === name);
			expect(row?.state, name).toBe("installed");
			expect(row?.path, name).toBe(join(f.prefix, "bin", name));
		}
	} finally {
		f.close();
	}
	const tampered = cleanroom("bad-checksum");
	try {
		const refused = await install(tampered);
		expect(refused.timed_out, decoder.decode(refused.stderr)).toBe(false);
		expect(refused.rc, decoder.decode(refused.stderr)).toBe(2);
		expect(decoder.decode(refused.stderr)).toContain("CORE_TOOL_CHECKSUM_MISMATCH");
		expect(existsSync(join(tampered.prefix, "bin/bun"))).toBe(false);
		expect(existsSync(join(tampered.prefix, "core-tools-receipt.json"))).toBe(false);
	} finally {
		tampered.close();
	}
}, fixtureDeadlineS(120) * 1000);
