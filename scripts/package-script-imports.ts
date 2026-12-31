import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";

/** Runtime source modules a shipped script imports at module load, outside the judging-file closure. */
export const PACKAGED_RUNTIME_SOURCES = ["src/regex-budget-classifier.ts"] as const;

const SCRIPT_MODULE_IMPORT = /(?:from\s+|import\s*\(\s*|require\s*\(\s*)["'`](\.{1,2}\/[^"'`]+)["'`]/g;

/** PKGCLASSIFIER1: shipped scripts resolve every literal relative import inside the staged package, never a checkout. */
export function checkPackagedScriptModuleImports(stagedRoot: string): { file: string; error: string }[] {
	const failures: { file: string; error: string }[] = [];
	const visit = (file: string): void => {
		const source = readFileSync(file, "utf8");
		for (const match of source.matchAll(SCRIPT_MODULE_IMPORT)) {
			const target = resolve(dirname(file), match[1]!);
			const packaged = relative(stagedRoot, target);
			const stat = packaged.startsWith("..") || !existsSync(target) ? undefined : lstatSync(target);
			if (!stat?.isFile() || stat.isSymbolicLink())
				failures.push({ file: relative(stagedRoot, file), error: `MISSING_SCRIPT_MODULE ${packaged}` });
		}
	};
	const walk = (directory: string): void => {
		for (const entry of readdirSync(directory).sort()) {
			const path = join(directory, entry);
			const stat = lstatSync(path);
			if (stat.isDirectory()) walk(path);
			else if (stat.isFile() && !stat.isSymbolicLink() && /\.(?:[cm]?js|tsx?)$/.test(entry)) visit(path);
		}
	};
	walk(join(stagedRoot, "scripts"));
	return failures;
}
