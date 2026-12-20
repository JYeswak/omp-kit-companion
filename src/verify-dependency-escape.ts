import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { run } from "./kitlib/run.ts";

export const DEPENDENCY_FIELDS = ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"] as const;
const MEMBER_TYPE_ERROR = /^TypeError: ([$\w]+)\.[$\w]+ is not a function\r?\n[ \t]+at (?:Object\.<anonymous> \()?((?:file:\/\/|\/)[^\r\n]+):\d+:\d+\)?\r?\n/m;
const MODULE_INIT_FRAME = /^[ \t]+at (?:(?:#[\w]+ \(node:internal\/modules\/esm\/module_job:[^\r\n]+\)\r?\n[ \t]+at )?ModuleJob(?:Sync)?\.run(?:Sync)?\b|Module\._compile\b)/;
const BARE_PACKAGE = /^((?:@[\w.-]+\/)?[\w][\w.-]*)(?:\/[\w./@-]+)?$/;
const MODULE_SOURCE_LIMIT = 1 << 20;

function pathEscapes(path: string, root: string): boolean {
	const rel = relative(root, path);
	return rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel);
}

function errorImport(source: string, local: string): { specifier: string; esm: boolean } | null {
	for (const line of source.split("\n")) {
		if (!/^import[ \t]/.test(line)) continue;
		const from = /[ \t]from[ \t]/.exec(line);
		if (from === null) continue;
		const specifier = /^(['"])([^'"\r\n]+)\1/.exec(line.slice(from.index + from[0].length).trimStart())?.[2];
		if (specifier === undefined) continue;
		const bindings = line.slice("import".length, from.index).trim();
		const named = /\{([^}]*)\}/.exec(bindings)?.[1];
		const direct = bindings.split(",", 1)[0]?.trim();
		if (direct === local || direct?.replace(/^\*[ \t]+as[ \t]+/, "") === local ||
			named?.split(",").some(part => part.trim().split(/[ \t]+as[ \t]+/).at(-1) === local)) {
			return { specifier, esm: true };
		}
	}
	for (const match of source.matchAll(/^const[ \t]+([$\w]+)[ \t]*=[ \t]*require\((['"])([^'"\r\n]+)\2\)/gm)) {
		if (match[1] === local && match[3] !== undefined) return { specifier: match[3], esm: false };
	}
	return null;
}

/** Read only the importer's nearest manifest, never a parent outside the export. */
function declaringManifest(file: string, root: string, name: string): string | null {
	for (let dir = dirname(file); ; dir = dirname(dir)) {
		const path = join(dir, "package.json");
		if (existsSync(path)) {
			if (pathEscapes(realpathSync(path), root)) return null;
			const info = statSync(path);
			if (!info.isFile() || info.size > MODULE_SOURCE_LIMIT) return null;
			const manifest = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
			return DEPENDENCY_FIELDS.some(field => {
				const entries = manifest[field];
				return entries !== null && typeof entries === "object" && Object.hasOwn(entries, name);
			}) ? path : null;
		}
		if (dir === root) return null;
	}
}

/** Only a declared import tied to the failing binding is evidence: probing every declaration
 * in a stack frame's package would also excuse failures unrelated to escaped dependencies. */
export async function dependencyEscape(output: string, exportDir: string, env: Record<string, string>): Promise<string | null> {
	const failure = MEMBER_TYPE_ERROR.exec(output);
	const local = failure?.[1], reportedFile = failure?.[2];
	if (failure === null || local === undefined || reportedFile === undefined) return null;
	if (!MODULE_INIT_FRAME.test(output.slice(failure.index + failure[0].length))) return null;
	try {
		const root = realpathSync(exportDir);
		const file = realpathSync(reportedFile.startsWith("file:") ? fileURLToPath(reportedFile) : reportedFile);
		if (pathEscapes(file, root) || !/\.[cm]?[jt]sx?$/.test(file)) return null;
		const info = statSync(file);
		if (!info.isFile() || info.size > MODULE_SOURCE_LIMIT) return null;
		const imported = errorImport(readFileSync(file, "utf8"), local);
		if (imported === null) return null;
		const name = BARE_PACKAGE.exec(imported.specifier)?.[1];
		if (name === undefined || imported.specifier.split("/").some(part => part === "." || part === "..")) return null;
		const manifest = declaringManifest(file, root, name);
		if (manifest === null) return null;
		// Probe under the importer's resolution conditions without loading the dependency or replaying the box.
		const probe = imported.esm
			? ["node", "--input-type=module", "-e", "console.log(import.meta.resolve(process.argv[1]))", "--", imported.specifier]
			: ["node", "-e", "console.log(require.resolve(process.argv[1]))", "--", imported.specifier];
		const result = await run(probe, { cwd: dirname(file), env, deadline_s: 3, max_output_bytes: 16 * 1024 });
		if (result.rc !== 0 || result.timed_out || result.killed || result.truncated || result.total_truncated) return null;
		const resolved = new TextDecoder().decode(result.stdout).trim();
		const target = resolved.startsWith("file:") ? fileURLToPath(resolved) : resolved;
		if (!isAbsolute(target) || !pathEscapes(realpathSync(target), root)) return null;
		return `DEPENDENCY_ESCAPE: ${imported.specifier} (declared by ${relative(root, manifest)}) resolves outside the export to ${target}`;
	} catch { return null; } // An unreadable file or unresolvable specifier is not evidence of an escape.
}
