#!/usr/bin/env bun
// module-size-check.ts — MODULESIZE1 (ompkit-g3ex2n).
// Judges staged source modules against the 800-line cap:
//   - a new or under-cap module may not exceed 800 lines;
//   - a module already over 800 lines at HEAD may not grow past its parent line count.
// Candidate and parent copies come from the staged index and HEAD as prepared by
// check-staged-module-size.sh (the worktree is ignored). Exit 0 clean, 1 findings,
// 2 usage or unreadable input.
import { existsSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";

export const MODULE_SIZE_MAX_LINES = 800;

/** Physical source lines: newline-terminated lines match wc -l; a final unterminated line counts once. */
export function lineCount(text: string): number {
	if (text === "") return 0;
	const parts = text.split("\n");
	return parts.length - (text.endsWith("\n") ? 1 : 0);
}

export function moduleSizeFinding(path: string, lines: number, baseLines: number | null, max = MODULE_SIZE_MAX_LINES): string | null {
	const limit = baseLines !== null && baseLines > max ? baseLines : max;
	if (lines <= limit) return null;
	if (baseLines !== null && baseLines > max) {
		return `${path}: over the ${max}-line cap and grew from ${baseLines} to ${lines} lines (parent ${baseLines} is the ceiling)`;
	}
	return `${path}: ${lines} lines exceeds the ${max}-line cap`;
}

function usage(message: string): never {
	process.stderr.write(`module-size-check: ${message}\nusage: bun module-size-check.ts --candidate DIR --base DIR --paths FILE [--max N]\n`);
	process.exit(2);
}

function parseArgs(argv: string[]): { candidate: string; base: string; paths: string; max: number } {
	let candidate = "";
	let base = "";
	let paths = "";
	let max = MODULE_SIZE_MAX_LINES;
	for (let i = 0; i < argv.length; i += 2) {
		const flag = argv[i];
		const value = argv[i + 1];
		if (value === undefined) usage(`missing value for ${flag ?? "argument"}`);
		if (flag === "--candidate") candidate = value;
		else if (flag === "--base") base = value;
		else if (flag === "--paths") paths = value;
		else if (flag === "--max") {
			const parsed = Number(value);
			if (!Number.isSafeInteger(parsed) || parsed < 1) usage(`--max must be a positive whole number, got ${value}`);
			max = parsed;
		} else usage(`unknown argument ${flag}`);
	}
	if (!candidate || !base || !paths) usage("--candidate, --base and --paths are required");
	return { candidate: resolve(candidate), base: resolve(base), paths: resolve(paths), max };
}

function readCandidateFile(root: string, path: string): string {
	const full = join(root, path);
	if (!existsSync(full) || !statSync(full).isFile()) usage(`candidate file missing for ${path}`);
	return readFileSync(full, "utf8");
}

function readBaseFile(root: string, path: string): string | null {
	const full = join(root, path);
	if (!existsSync(full)) return null;
	if (!statSync(full).isFile()) usage(`parent path is not a file for ${path}`);
	return readFileSync(full, "utf8");
}

function main(argv: string[]): number {
	const args = parseArgs(argv);
	const paths = readFileSync(args.paths, "utf8").split("\n").filter(line => line.length > 0);
	const findings: string[] = [];
	for (const path of paths) {
		const lines = lineCount(readCandidateFile(args.candidate, path));
		const baseText = readBaseFile(args.base, path);
		const baseLines = baseText === null ? null : lineCount(baseText);
		const finding = moduleSizeFinding(path, lines, baseLines, args.max);
		if (finding) findings.push(finding);
	}
	if (findings.length > 0) {
		process.stdout.write(`${findings.join("\n")}\n`);
		return 1;
	}
	return 0;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
