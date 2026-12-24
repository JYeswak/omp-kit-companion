/** Bun's native library revisions, not its Node/V8/OpenSSL compatibility version aliases. */
export const BUN_LIBRARIES = ["boringssl", "llhttp", "libarchive", "mimalloc", "picohttpparser",
	"uwebsockets", "webkit", "zlib", "tinycc", "lolhtml", "ares", "libdeflate",
	"usockets", "lshpack", "zstd", "icu", "sqlite"];

/** Component revisions embedded in each target's Bun runtime, measured from the
 * native build. A cross-target build must describe the target binary, not the
 * compiler's host libraries (Bun 1.4.5 on linux embeds icu 78.3/sqlite 3.54.1).
 * On darwin both are supplied by macOS (/usr/lib/libicucore.A.dylib, libsqlite3),
 * so they have no bundled version and are omitted from the component inventory. */
const TARGET_VERSIONS: Record<string, Record<string, Record<string, string>>> = {
	"1.4.5": {
		linux: { icu: "78.3", sqlite: "3.54.1" },
	},
};

/** The revision reported for a target compiled by this host, or the pinned
 * target revision for a cross-target build. Darwin never reports ICU or SQLite:
 * macOS supplies both, so their version is the reader's system, not our build. */
export function bunComponentVersion(name: string, target?: string): string | undefined {
	const targetOS = target === undefined ? process.platform : target.split("-")[0]!;
	if ((name === "sqlite" || name === "icu") && targetOS === "darwin") return undefined;
	const host = process.versions[name];
	if (target === undefined || targetOS === process.platform) return host;
	return TARGET_VERSIONS[Bun.version]?.[targetOS]?.[name] ?? host;
}

/** Bun zlib output with the gzip OS byte normalized: host gzip set 0x13 on
 * darwin and 0x03 on linux, which changed only byte 9 of the archive. */
export function gzipRelease(bytes: Uint8Array): Uint8Array {
	const gzip = Bun.gzipSync(bytes, { level: 6 });
	gzip[9] = 0;
	return gzip;
}
