// INSTALLGH1: a clean-PATH install verifies and installs the pinned release without a pre-installed gh.
// The loopback server stands in for github.com; the pinned GitHub CLI archive is a fixture double, not live Sigstore proof.
import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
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

function python3Probe(command: string): { major: string; executable: string; detail: string } {
	const result = runFixture([command, "-I", "-c", "import sys; print(sys.version_info[0]); print(sys.executable)"], {
		cwd: process.cwd(), deadline_s: fixtureDeadlineS(), floor_s: 5,
	});
	const [major = "", executable = ""] = decoder.decode(result.stdout).split("\n");
	return { major: result.rc === 0 ? major : "", executable, detail: `rc=${result.rc} timed_out=${result.timed_out} stderr=${JSON.stringify(decoder.decode(result.stderr).slice(-400))}` };
}
const python = (() => {
	const found = Bun.which("python3");
	if (!found) throw new Error("OUTSIDER_CLEANROOM_PYTHON3_UNRESOLVED: no python3 on PATH");
	const reported = python3Probe(found);
	if (reported.major !== "3" || !reported.executable.startsWith("/"))
		throw new Error(`OUTSIDER_CLEANROOM_PYTHON3_UNRESOLVED: ${found} is not Python 3 (${reported.detail})`);
	const direct = python3Probe(reported.executable);
	if (direct.major !== "3")
		throw new Error(`OUTSIDER_CLEANROOM_PYTHON3_UNRESOLVED: ${reported.executable} does not run as Python 3 (${direct.detail})`);
	return reported.executable;
})();
const ghVersion = /\bgh_version=([0-9.]+)/.exec(installerShell)?.[1];
if (!ghVersion) throw new Error("OUTSIDER_CLEANROOM_GH_VERSION_UNRESOLVED: installer/install.sh has no pinned gh_version");

interface ArchiveFixture { bytes: Buffer; binary: Buffer; filename: string; index: Buffer }
function releaseArchive(work: string): ArchiveFixture {
	const platform = `${process.platform}-${process.arch}-${process.platform === "darwin" ? "none" : "gnu"}`;
	const info = JSON.stringify({ data: { version, platform: { os: process.platform, arch: process.arch }, release: { source_tag: `v${version}` } } });
	const binary = `#!/bin/sh\nset -eu\n[ "$*" = '--info --json' ]\n[ "$HOME" = "$PWD" ]\n[ "$TMPDIR" = "$PWD" ]\nfor directory in "$XDG_CONFIG_HOME" "$XDG_CACHE_HOME" "$XDG_STATE_HOME" "$XDG_DATA_HOME"; do [ -d "$directory" ]; done\nprintf '%s\\n' '${info}'\n`;
	const files: Record<string, Buffer> = {
		"bin/omp-kit": Buffer.from(binary),
		"scripts/pysafe.py": Buffer.from("raise RuntimeError('candidate pysafe must not be imported')\n"),
		"scripts/kitlib_run.py": Buffer.from("raise RuntimeError('candidate kitlib_run must not be imported')\n"),
	};
	const manifest = Buffer.from(JSON.stringify({ schema_version: 1, version, source_tag: `v${version}`,
		files: Object.keys(files).sort().map(path => ({ path, sha256: digest(files[path]!) })) }));
	files["release-manifest.json"] = manifest;
	const blocks: Buffer[] = [];
	for (const [name, data] of Object.entries(files)) {
		const header = Buffer.alloc(512);
		header.write(name);
		for (const [offset, width, value] of [[100, 8, 0o755], [108, 8, 0], [116, 8, 0], [124, 12, data.length], [136, 12, 0]] as const) {
			header.write(`${value.toString(8).padStart(width - 1, "0")}\0`, offset, width, "ascii");
		}
		header.fill(32, 148, 156); header[156] = 48; header.write("ustar\0", 257, 6, "ascii");
		header.write(`${header.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
		blocks.push(header, data, Buffer.alloc((512 - data.length % 512) % 512));
	}
	blocks.push(Buffer.alloc(1024));
	const bytes = Buffer.concat(blocks);
	const filename = `omp-kit-v${version}-${platform}.tar`;
	const index = Buffer.from(JSON.stringify({ schema_version: 1, version, source_tag: `v${version}`, assets: { [platform]: {
		os: process.platform, arch: process.arch, libc: process.platform === "darwin" ? "none" : "gnu", filename,
		sha256: digest(bytes), manifest_sha256: digest(manifest),
	} } }));
	return { bytes, binary: Buffer.from(binary), filename, index };
}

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

function tarGz(name: string, data: Uint8Array): Buffer {
	const header = Buffer.alloc(512);
	header.write(name);
	for (const [offset, width, value] of [[100, 8, 0o755], [108, 8, 0], [116, 8, 0], [124, 12, data.length], [136, 12, 0]] as const) {
		header.write(`${value.toString(8).padStart(width - 1, "0")}\0`, offset, width, "ascii");
	}
	header.fill(32, 148, 156); header[156] = 48; header.write("ustar\0", 257, 6, "ascii");
	header.write(`${header.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
	const body = Buffer.from(data);
	return gzipSync(Buffer.concat([header, body, Buffer.alloc((512 - body.length % 512) % 512), Buffer.alloc(1024)]));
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

interface Cleanroom {
	scratch: ReturnType<typeof ownedTmp>; work: string; prefix: string; home: string; bin: string;
	base: string; requests: string[]; verifierLog: string; tagFile: string;
	artifacts: ArchiveFixture; bundle: string; ghArchive: Buffer;
	setBundle(value: string | null): void; setTag(value: string): void; close(): void;
}

function cleanroom(withGh: boolean): Cleanroom {
	const scratch = ownedTmp("outsider-cleanroom");
	const work = realpathSync(scratch.path);
	for (const directory of ["home", "bin", "bootstrap", "assets", "tmp"]) mkdirSync(join(work, directory), { mode: 0o700 });
	for (const file of ["install.py", "install.sh"]) copyFileSync(join(root, "installer", file), join(work, "bootstrap", file));
	const bin = join(work, "bin");
	symlinkSync(python, join(bin, "python3"));
	for (const name of ["curl", "dirname", "getconf", "mktemp", "chmod", "rm", "uname", "sysctl", "shasum", "sha256sum", "unzip", "tar", "mkdir"]) {
		const found = Bun.which(name);
		if (found) symlinkSync(found, join(bin, name));
	}
	const artifacts = releaseArchive(work);
	const index = join(work, "assets/release-index.json");
	const archivePath = join(work, "assets", artifacts.filename);
	writeFileSync(index, artifacts.index);
	writeFileSync(archivePath, artifacts.bytes);
	const bundle = JSON.stringify({ subject: digest(artifacts.bytes), source: "a".repeat(40) });
	let liveBundle: string | null = bundle;
	const verifierLog = join(work, "verifier.jsonl");
	const ghScript = fakeGhScript(verifierLog);
	const ghMember = `gh_${ghVersion}/bin/gh`;
	const ghArchive = process.platform === "darwin"
		? storedZip(ghMember, Buffer.from(ghScript))
		: tarGz(ghMember, Buffer.from(ghScript));
	if (withGh) writeFileSync(join(bin, "gh"), ghScript, { mode: 0o700 });
	const ref = `refs/tags/v${version}`;
	const tagFile = join(work, "tag");
	const setTag = (value: string) => writeFileSync(tagFile, value);
	setTag(`${"b".repeat(40)}\t${ref}\n${"a".repeat(40)}\t${ref}^{}\n`);
	writeFileSync(join(bin, "git"), `#!${python}
import os, sys
from pathlib import Path
assert sys.argv[1:] == ${JSON.stringify(["-c", "credential.helper=", "-c", "http.followRedirects=false", "ls-remote", "--exit-code", "--tags", "https://github.com/JYeswak/omp-kit-companion.git", ref, `${ref}^{}`])}
assert "GIT_CONFIG_COUNT" not in os.environ and "GH_TOKEN" not in os.environ
assert os.environ["GIT_CONFIG_NOSYSTEM"] == "1" and os.environ["GIT_TERMINAL_PROMPT"] == "0"
assert os.environ["GIT_CONFIG_GLOBAL"] == os.devnull and os.environ["HOME"] == os.getcwd()
sys.stdout.write(Path(${JSON.stringify(tagFile)}).read_text())
`, { mode: 0o700 });
	const requests: string[] = [];
	const prefix = `/releases/download/v${version}/`;
	const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch(request) {
		const { pathname } = new URL(request.url);
		expect(request.headers.get("authorization")).toBeNull();
		requests.push(pathname);
		if (pathname.startsWith("/repos/")) return new Response("rate limited", { status: 403, headers: { "x-ratelimit-remaining": "0" } });
		if (pathname === prefix + "release-index.json") return new Response(readFileSync(index));
		if (pathname === prefix + artifacts.filename) return new Response(artifacts.bytes);
		if (pathname === prefix + artifacts.filename + ".sigstore.json" && liveBundle !== null) return new Response(liveBundle);
		if (pathname === `/gh/v${ghVersion}/gh_${ghVersion}_macOS_arm64.zip`) return new Response(ghArchive);
		if (pathname === `/gh/v${ghVersion}/gh_${ghVersion}_macOS_amd64.zip`) return new Response(ghArchive);
		if (pathname === `/gh/v${ghVersion}/gh_${ghVersion}_linux_amd64.tar.gz`) return new Response(ghArchive);
		if (pathname === `/gh/v${ghVersion}/gh_${ghVersion}_linux_arm64.tar.gz`) return new Response(ghArchive);
		return new Response(null, { status: 404 });
	} });
	return {
		scratch, work, prefix: join(work, "prefix"), home: join(work, "home"), bin,
		base: `http://127.0.0.1:${server.port}`, requests, verifierLog, tagFile, artifacts, bundle, ghArchive,
		setBundle: (value: string | null) => { liveBundle = value; }, setTag,
		close: () => { server.stop(true); scratch.cleanup(); },
	};
}

function cleanPathEnv(f: Cleanroom): Record<string, string> {
	return {
		HOME: f.home, PATH: f.bin, TMPDIR: join(f.work, "tmp"), TMP: join(f.work, "tmp"), TEMP: join(f.work, "tmp"),
		OMP_KIT_GITHUB_API: f.base,
	};
}

async function install(f: Cleanroom, extra: Record<string, string> = {}): Promise<RunResult> {
	return runFixtureAsync(["/bin/sh", join(f.work, "bootstrap/install.sh"), "--version", version,
		"--index", `${f.base}/releases/download/v${version}/release-index.json`, "--prefix", f.prefix],
		{ cwd: f.work, env: { ...cleanPathEnv(f), ...extra }, floor_s: 15 });
}

test("without-gh: clean-PATH install verifies and installs the pinned release without gh", async () => {
	const f = cleanroom(false);
	try {
		const result = await install(f, {
			OMP_KIT_GH_RELEASES_URL: `${f.base}/gh`,
			OMP_KIT_GH_FIXTURE_SHA256: digest(f.ghArchive),
		});
		expect(result.timed_out, decoder.decode(result.stderr)).toBe(false);
		expect(result.rc, decoder.decode(result.stderr)).toBe(0);
		expect(readlinkSync(join(f.prefix, "bin/omp-kit"))).toBe(`../releases/${version}/bin/omp-kit`);
		expect(readFileSync(join(f.prefix, `releases/${version}/bin/omp-kit`))).toEqual(f.artifacts.binary);
		const subject = digest(f.artifacts.bytes);
		const source = "a".repeat(40);
		expect(decoder.decode(result.stdout)).toContain(`verified release: archive_sha256=${subject}`);
		expect(decoder.decode(result.stdout)).toContain(`source_sha=${source}`);
		expect(f.requests).toContain(`/gh/v${ghVersion}/gh_${ghVersion}_${process.platform === "darwin" ? `macOS_${process.arch === "arm64" ? "arm64" : "amd64"}.zip` : `linux_${process.arch === "x64" ? "amd64" : "arm64"}.tar.gz`}`);
		const calls = readFileSync(f.verifierLog, "utf8").trim().split("\n").map(line => JSON.parse(line));
		expect(calls).toHaveLength(1);
		expect(calls[0].subject).toBe(subject);
		expect(calls[0].source).toBe(source);
		expect(calls[0].signed).toEqual({ subject, source });
		expect(readdirSync(f.home)).toEqual([]);
	} finally {
		f.close();
	}
}, fixtureDeadlineS(60) * 1000);

test("valid-pinned-release: valid pinned release still verifies attestation and installs with empty fake-HOME credentials", async () => {
	const f = cleanroom(true);
	try {
		f.setBundle(JSON.stringify({ subject: "9".repeat(64), source: "a".repeat(40) }));
		const refused = await install(f, { GH_CONFIG_DIR: join(f.work, "must-not-be-read"), GIT_CONFIG_COUNT: "999" });
		expect(refused.timed_out, decoder.decode(refused.stderr)).toBe(false);
		expect(refused.rc, decoder.decode(refused.stderr)).toBe(2);
		expect(decoder.decode(refused.stderr)).toContain("KIT_ATTESTATION_UNVERIFIED");
		expect(existsSync(join(f.prefix, "bin/omp-kit"))).toBe(false);

		f.setBundle(f.bundle);
		const result = await install(f, { GH_CONFIG_DIR: join(f.work, "must-not-be-read"), GIT_CONFIG_COUNT: "999" });
		expect(result.timed_out, decoder.decode(result.stderr)).toBe(false);
		expect(result.rc, decoder.decode(result.stderr)).toBe(0);
		expect(readlinkSync(join(f.prefix, "bin/omp-kit"))).toBe(`../releases/${version}/bin/omp-kit`);
		expect(readFileSync(join(f.prefix, `releases/${version}/bin/omp-kit`))).toEqual(f.artifacts.binary);
		const subject = digest(f.artifacts.bytes);
		const source = "a".repeat(40);
		expect(decoder.decode(result.stdout)).toContain(`verified release: archive_sha256=${subject}`);
		const calls = readFileSync(f.verifierLog, "utf8").trim().split("\n").map(line => JSON.parse(line));
		expect(calls).toHaveLength(2);
		expect(calls[1].signed).toEqual({ subject, source });
		expect(f.requests.some(path => path.startsWith("/gh/"))).toBe(false);
	} finally {
		f.close();
	}
}, fixtureDeadlineS(60) * 1000);

test("README one-liner pins an explicit release version", () => {
	const readme = readFileSync(join(root, "README.md"), "utf8");
	const bootstrapUrl = "https://raw.githubusercontent.com/JYeswak/omp-kit-companion/main/installer/get.sh";
	const blocks = readme.split("```sh\n").slice(1).map(section => section.split("\n```")[0]).filter(block => block?.includes(bootstrapUrl));
	expect(blocks).toHaveLength(2);
	expect(blocks[0]).toBe(blocks[1]);
	expect(blocks[0]).toContain('tag=$(curl -fsSI -o /dev/null -w "%{redirect_url}" https://github.com/JYeswak/omp-kit-companion/releases/latest)');
	expect(blocks[0]).toMatch(/printf "%s\\n" "\$bootstrap" \| sh -s -- "\$\{tag##\*\/\}"'$/);
	expect(readFileSync(join(root, "installer/get.sh"), "utf8")).toContain("pinned=${1:-}");
});
