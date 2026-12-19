import { basename, dirname, isAbsolute } from "node:path";

/**
 * SENDOMP1 (ompkit-fp72.135.3.85): Tern launches its bundled OMP as `<Tern app support>/omp/versions/<semver>`, so
 * the process is named for its version. Only that absolute layout counts; a version-named binary anywhere else is
 * not OMP. No home or app-support prefix is assumed.
 */
export function isTernBundledOmp(command: string): boolean {
	if (!isAbsolute(command)) return false;
	const versionDir = dirname(command);
	if (basename(versionDir) !== "versions" || basename(dirname(versionDir)) !== "omp") return false;
	const parts = basename(command).split(".");
	return parts.length === 3 && parts.every((part) => part.length > 0 && [...part].every((ch) => ch >= "0" && ch <= "9"));
}

/**
 * SENDFOREGROUND1 (ompkit-1zkh50): a Claude-profile seat runs under Tern's restore wrapper
 * `/bin/zsh -lc '<ENV=... omp --profile claude --restore <session>; exec zsh -l' --resume <session>`.
 * Only a shell script that actually invokes OMP with the selected profile `claude` counts; quoted text,
 * another program's arguments, and profiles after `--` never do. The wrapper's pid still goes through
 * the same seat-record, start-time, AGENT_NAME and cwd ownership checks before any send.
 */
export function isClaudeProfileSeatShell(argv: string[]): boolean {
	if (argv.length < 3 || typeof argv[1] !== "string" || typeof argv[2] !== "string") return false;
	const shell = argv.length > 0 && typeof argv[0] === "string" ? basename(argv[0]).toLowerCase() : "";
	if ((shell !== "zsh" && shell !== "bash") || argv[1] !== "-lc") return false;
	return shellSegments(argv[2]).some((words) => {
		let index = 0;
		while (index < words.length) {
			const word = words[index]!;
			if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(word) || word === "env" || word === "exec" || word === "command") index++;
			else break;
		}
		const executable = words[index];
		if (executable === undefined) return false;
		if (basename(executable).toLowerCase() !== "omp" && !isTernBundledOmp(executable)) return false;
		let selectedProfile: string | null = null;
		for (let at = index + 1; at < words.length; at++) {
			const arg = words[at]!;
			if (arg === "--") break;
			if (arg === "--profile") {
				const value = words[at + 1];
				if (value === undefined || value === "--") return false;
				selectedProfile = value;
				at++;
			} else if (arg.startsWith("--profile=")) {
				selectedProfile = arg.slice("--profile=".length);
			}
		}
		return selectedProfile === "claude";
	});
}

/** Split a shell script on unquoted command separators; unterminated quoting is refused, not guessed. */
function shellSegments(script: string): string[][] {
	const segments: string[][] = [];
	let words: string[] = [];
	let word = "";
	let quote: "'" | '"' | null = null;
	let escaped = false;
	let inWord = false;
	const pushWord = () => { if (inWord) { words.push(word); word = ""; inWord = false; } };
	const pushSegment = () => { pushWord(); if (words.length > 0) segments.push(words); words = []; };
	for (let at = 0; at < script.length; at++) {
		const ch = script[at]!;
		if (escaped) { word += ch; inWord = true; escaped = false; continue; }
		if (quote === "'") { if (ch === "'") quote = null; else { word += ch; inWord = true; } continue; }
		if (quote === '"') {
			if (ch === '"') quote = null;
			else if (ch === "\\") { escaped = true; inWord = true; }
			else { word += ch; inWord = true; }
			continue;
		}
		if (ch === "'" || ch === '"') { quote = ch; inWord = true; continue; }
		if (ch === "\\") { escaped = true; inWord = true; continue; }
		if (ch === " " || ch === "\t") { pushWord(); continue; }
		if (ch === ";" || ch === "\n") { pushSegment(); continue; }
		if (ch === "&" || ch === "|") { pushSegment(); if (script[at + 1] === ch) at++; continue; }
		if (ch === "(" || ch === ")") { pushSegment(); continue; }
		word += ch; inWord = true;
	}
	if (quote !== null || escaped) return [];
	pushSegment();
	return segments;
}
