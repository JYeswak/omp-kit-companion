import { lstatSync, readdirSync, readlinkSync, realpathSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";

export type PrefixReleaseLink = { version: string; link: string; target: string; resolved: string };

export function retentionVersion(value: string): boolean {
	return value.length <= 64 && !value.includes("\n") && /^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$/.test(value) &&
		value.split(".").every(part => Number.isSafeInteger(Number(part)));
}

function isErrno(error: unknown, code: string): boolean {
	return error !== null && typeof error === "object" && "code" in error && String((error as { code?: unknown }).code ?? "") === code;
}

/** Every symlink directly under the prefix or its bin dir; unreadable inspection refuses the whole retention pass. */
function prefixSymlinks(prefix: string): string[] {
	const links: string[] = [];
	const scan = (dir: string, absentOk: boolean): void => {
		let entries;
		try { entries = readdirSync(dir, { withFileTypes: true }); }
		catch (error) {
			if (absentOk && isErrno(error, "ENOENT")) return;
			throw new Error(`KIT_RETENTION_LINK_SCAN_FAILED: ${dir}: ${error instanceof Error ? error.message : String(error)}`);
		}
		for (const entry of entries) {
			if (!entry.isSymbolicLink()) continue;
			links.push(join(dir, entry.name));
		}
	};
	scan(prefix, false);
	scan(join(prefix, "bin"), true);
	return links;
}

/** Resolve one prefix symlink without following it blindly; a dangling target is compared lexically, other errors fail closed. */
function prefixLinkTarget(link: string): { target: string; resolved: string } {
	let target: string;
	try { target = readlinkSync(link); }
	catch (error) { throw new Error(`KIT_RETENTION_LINK_SCAN_FAILED: ${link}: ${error instanceof Error ? error.message : String(error)}`); }
	try { return { target, resolved: realpathSync(link) }; }
	catch (error) {
		if (isErrno(error, "ENOENT")) return { target, resolved: resolve(dirname(link), target) };
		throw new Error(`KIT_RETENTION_LINK_SCAN_FAILED: ${link}: ${error instanceof Error ? error.message : String(error)}`);
	}
}

/** Releases reached by a live prefix symlink; any target inside releases/<version> protects that version. */
export function releaseLinksProtected(prefix: string, releases: string): PrefixReleaseLink[] {
	const protectedLinks: PrefixReleaseLink[] = [];
	for (const link of prefixSymlinks(prefix)) {
		const { target, resolved } = prefixLinkTarget(link);
		const rel = relative(releases, resolved);
		if (rel === "" || rel === ".." || rel.startsWith(`..${sep}`) || rel.startsWith(sep)) continue;
		const version = rel.split(sep)[0]!;
		if (!retentionVersion(version)) continue;
		let releaseStat;
		try { releaseStat = lstatSync(join(releases, version)); }
		catch (error) {
			if (isErrno(error, "ENOENT")) continue;
			throw new Error(`KIT_RETENTION_LINK_SCAN_FAILED: ${link}: ${error instanceof Error ? error.message : String(error)}`);
		}
		if (!releaseStat.isDirectory()) continue;
		protectedLinks.push({ version, link: relative(prefix, link), target, resolved });
	}
	return protectedLinks;
}
