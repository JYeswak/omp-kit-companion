import { randomUUID } from "node:crypto";
import { closeSync, constants, fsyncSync, lstatSync, openSync, readlinkSync, realpathSync, renameSync, symlinkSync, unlinkSync } from "node:fs";
import { join } from "node:path";

const VERSION = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/;
function syncDirectory(path: string): void {
	const fd = openSync(path, constants.O_RDONLY);
	try { fsyncSync(fd); } finally { closeSync(fd); }
}

/** KITPREFIXSCRIPT1: the stable prefix/scripts link follows the active release when it ships scripts/. */
export type KitScriptsLinkReport = { status: "CREATED" | "UPDATED" | "UNCHANGED" | "SKIPPED"; link: string; target?: string; reason?: string };

/** Atomically replace one symlink in dir, staging a sibling so a crash leaves the old link intact. */
export function replaceKitLink(link: string, target: string, dir: string, prefix: string): void {
	const staged = join(dir, `.${prefix}-${randomUUID()}`);
	symlinkSync(target, staged);
	try { renameSync(staged, link); syncDirectory(dir); }
	finally {
		try { unlinkSync(staged); }
		catch (error) {
			if (!error || typeof error !== "object" || !("code" in error) || error.code !== "ENOENT") throw error;
		}
	}
}

function assertSafePrefix(prefix: string): void {
	const stat = lstatSync(prefix);
	if (!stat.isDirectory() || realpathSync(prefix) !== prefix || stat.uid !== process.getuid?.()) throw new Error("UNSAFE_KIT_PREFIX");
}

/** Point prefix/scripts at releases/<version>/scripts when that release ships scripts/; never replace a real non-symlink directory. */
export function switchScriptsLink(prefix: string, version: string): KitScriptsLinkReport {
	if (!VERSION.test(version)) throw new Error("KIT_VERSION_UNVERIFIED");
	const link = join(prefix, "scripts");
	const target = `releases/${version}/scripts`;
	const scriptsRoot = join(prefix, "releases", version, "scripts");
	let scriptsDirectory = false;
	try { scriptsDirectory = lstatSync(scriptsRoot).isDirectory() && realpathSync(scriptsRoot) === scriptsRoot; }
	catch (error) {
		if (!error || typeof error !== "object" || !("code" in error) || error.code !== "ENOENT") throw new Error("KIT_SCRIPTS_LINK_UNSAFE");
	}
	if (!scriptsDirectory) return { status: "SKIPPED", link, target, reason: "RELEASE_HAS_NO_SCRIPTS" };
	assertSafePrefix(prefix);
	let current: string | null = null;
	try {
		const stat = lstatSync(link);
		if (!stat.isSymbolicLink()) return { status: "SKIPPED", link, target, reason: "NON_SYMLINK_SCRIPTS" };
		current = readlinkSync(link);
	} catch (error) {
		if (!error || typeof error !== "object" || !("code" in error) || error.code !== "ENOENT") throw new Error("KIT_SCRIPTS_LINK_UNSAFE");
	}
	if (current === target) return { status: "UNCHANGED", link, target };
	replaceKitLink(link, target, prefix, "scripts-switch");
	return { status: current === null ? "CREATED" : "UPDATED", link, target };
}
