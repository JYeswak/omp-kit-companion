/**
 * TESTPATH1: Bun treats a `bun test` argument without `./` or an absolute prefix as a
 * substring FILTER, not a path. `bun test tests/cli/x.test.ts` can replay a stale copy
 * elsewhere in the tree; acceptance lint refuses it and names the file to prefix with `./`.
 * The scanner walks full shell commands (quotes, operators, `sh -c` bodies and `--` wrapper
 * commands) so `-t` filter text mentioning `bun test ...` is prose, never a second command.
 */
const BUN_TEST_VALUE_FLAG = new Set([
	"-t", "--test-name-pattern", "--testNamePattern", "--grep", "--timeout", "--rerun-each", "--bail",
	"--preload", "--config", "--cwd", "--root", "--path-ignore-patterns", "--reporter", "--reporter-outfile",
	"--coverage-reporter", "--coverage-dir", "--junit", "--max-concurrency", "--seed",
]);
const SHELL_WRAPPERS = new Set(["env", "command", "exec", "time", "nohup", "nice"]);
const SHELL_INTERPRETERS = new Set(["sh", "bash", "zsh", "dash", "ksh"]);

interface LintShellWord { text: string; operator: boolean }

/** Quote-aware shell words for the acceptance lint; operators are their own words. */
function lintShellWords(command: string): LintShellWord[] {
	const words: LintShellWord[] = [];
	let text = "";
	let quoted = false;
	let single = false;
	let double = false;
	let escaped = false;
	const flush = (): void => {
		if (text !== "" || quoted) words.push({ text, operator: false });
		text = "";
		quoted = false;
	};
	for (let index = 0; index < command.length; index += 1) {
		const char = command[index]!;
		if (escaped) { text += char; escaped = false; continue; }
		if (single) {
			if (char === "'") single = false;
			else text += char;
			continue;
		}
		if (double) {
			if (char === '"') double = false;
			else if (char === "\\") escaped = true;
			else text += char;
			continue;
		}
		if (char === "#" && (index === 0 || /[\s;&|()<>]/.test(command[index - 1]!))) {
			const newline = command.indexOf("\n", index);
			if (newline < 0) break;
			index = newline - 1;
			continue;
		}
		if (char === "\\") { escaped = true; continue; }
		if (char === "'") { single = true; quoted = true; continue; }
		if (char === '"') { double = true; quoted = true; continue; }
		if (char === " " || char === "\t" || char === "\n") { flush(); continue; }
		if (";&|()<>".includes(char)) {
			if ((char === ">" || char === "<") && !quoted && /^\d+$/.test(text)) {
				text = "";
				quoted = false;
			} else {
				flush();
			}
			words.push({ text: char, operator: true });
			continue;
		}
		text += char;
	}
	flush();
	return words;
}

function scanBunTestArguments(words: readonly LintShellWord[], from: number, out: string[]): void {
	let skipValue = false;
	for (let index = from; index < words.length; index += 1) {
		const token = words[index]!;
		if (skipValue) { skipValue = false; continue; }
		if (token.text.startsWith("-")) {
			if (!token.text.includes("=") && BUN_TEST_VALUE_FLAG.has(token.text)) skipValue = true;
			continue;
		}
		if (token.text.startsWith("./") || token.text.startsWith("/")) continue;
		if (!out.includes(token.text)) out.push(token.text);
	}
}

function scanCommandWords(words: readonly LintShellWord[], out: string[], depth: number): void {
	if (depth > 4) return;
	let segment: LintShellWord[] = [];
	const flush = (): void => {
		if (segment.length > 0) scanSimpleCommand(segment, out, depth);
		segment = [];
	};
	for (const word of words) {
		if (word.operator) flush();
		else segment.push(word);
	}
	flush();
}

function scanSimpleCommand(words: readonly LintShellWord[], out: string[], depth: number): void {
	let index = 0;
	while (index < words.length) {
		const word = words[index]!.text;
		if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(word)) { index += 1; continue; }
		if (SHELL_WRAPPERS.has(word)) {
			index += 1;
			while (index < words.length && (words[index]!.text.startsWith("-") || /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[index]!.text))) {
				const flag = words[index]!.text;
				index += (flag === "-n" || flag === "-u") ? 2 : 1;
			}
			continue;
		}
		break;
	}
	if (index >= words.length) return;
	const command = words[index]!.text.replace(/^.*\//, "");
	if (command === "bun" && words[index + 1]?.text === "test") {
		scanBunTestArguments(words, index + 2, out);
		return;
	}
	if (SHELL_INTERPRETERS.has(command)) {
		const flag = words.findIndex((word, position) => position > index && /^-[A-Za-z]*c$/.test(word.text));
		if (flag >= 0 && words[flag + 1] !== undefined) {
			scanCommandWords(lintShellWords(words[flag + 1]!.text), out, depth + 1);
			return;
		}
	}
	if (command === "eval") {
		for (let position = index + 1; position < words.length; position += 1) {
			scanCommandWords(lintShellWords(words[position]!.text), out, depth + 1);
		}
		return;
	}
	const plantParent = command === "plant-parent.sh"
		|| words.some(word => word.text.replace(/^.*\//, "") === "plant-parent.sh");
	if (plantParent) {
		const separator = words.findIndex((word, position) => position > index && word.text === "--");
		if (separator >= 0 && words[separator + 1] !== undefined) {
			scanCommandWords(words.slice(separator + 1), out, depth + 1);
		}
	}
}

export function bareBunTestPaths(command: string): string[] {
	const found: string[] = [];
	scanCommandWords(lintShellWords(command), found, 0);
	return found;
}
