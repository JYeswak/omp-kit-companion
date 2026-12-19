/** Split shell commands without evaluation, retaining substitutions as words and inspecting their command bodies. */
export function shellCommands(command: string): string[][] {
	return splitShellCommands(command);
}

export function shellCommandsWithExpansions(command: string): { commands: string[][]; expansionFlags: boolean[][] } {
	const expansionFlags: boolean[][] = [];
	return { commands: splitShellCommands(command, expansionFlags), expansionFlags };
}

function splitShellCommands(command: string, expansionFlags?: boolean[][]): string[][] {
	const commands: string[][] = [];
	let words: string[] = [];
	let word = "";
	let wordExpands = false;
	let wordFlags: boolean[] | undefined = expansionFlags === undefined ? undefined : [];
	let inWord = false;
	let quote: "'" | "\"" | null = null;
	type SubstitutionFrame = {
		start: number;
		backtick: boolean;
		parentheses: number;
		words: string[];
		wordFlags: boolean[] | undefined;
		word: string;
		quote: "'" | "\"" | null;
	};
	let substitutions: SubstitutionFrame[] | undefined;
	const resumeSubstitution = (frame: SubstitutionFrame, end: number): void => {
		words = frame.words;
		wordFlags = frame.wordFlags;
		word = frame.word + command.slice(frame.start, end);
		wordExpands = true;
		inWord = true;
		quote = frame.quote;
	};
	const endWord = (): void => {
		if (inWord) {
			words.push(word);
			wordFlags?.push(wordExpands);
		}
		word = "";
		inWord = false;
		wordExpands = false;
	};
	const endCommand = (): void => {
		endWord();
		if (words.length > 0) {
			commands.push(words);
			if (expansionFlags !== undefined) expansionFlags.push(wordFlags ?? []);
		}
		words = [];
		wordFlags = expansionFlags === undefined ? undefined : [];
	};
	for (let index = 0; index < command.length; index += 1) {
		const ch = command[index]!;
		if (quote === "'") {
			if (ch === "'") quote = null;
			else word += ch;
			continue;
		}
		// A substitution is one outer argument, not a command separator.
		// Its body still passes through this lexer so nested br/bd acts remain visible.
		const frame = substitutions?.at(-1);
		if (quote === null && frame !== undefined) {
			if ((frame.backtick && ch === "`") || (!frame.backtick && ch === ")" && --frame.parentheses === 0)) {
				endCommand();
				substitutions?.pop();
				resumeSubstitution(frame, index + 1);
				continue;
			}
			if (!frame.backtick && ch === "(") frame.parentheses += 1;
		}
		if (ch === "`" || (ch === "$" && command[index + 1] === "(")) {
			(substitutions ??= []).push({ start: index, backtick: ch === "`", parentheses: 1, words, wordFlags, word, quote });
			words = [];
			wordFlags = expansionFlags === undefined ? undefined : [];
			word = "";
			wordExpands = false;
			inWord = false;
			quote = null;
			if (ch === "$") index += 1;
			continue;
		}
		if (quote === "\"") {
			if (ch === "\"") quote = null;
			else if (ch === "\\" && index + 1 < command.length) word += command[++index]!;
			else {
				if (expansionFlags !== undefined && shellExpansionStarts(command, index)) wordExpands = true;
				word += ch;
			}
			continue;
		}
		if (ch === "'" || ch === "\"") {
			quote = ch;
			inWord = true;
		} else if (ch === "\\" && index + 1 < command.length) {
			const next = command[++index]!;
			if (next !== "\n") {
				word += next;
				inWord = true;
			}
		} else if (ch === "#" && !inWord) {
			while (index + 1 < command.length && command[index + 1] !== "\n") index += 1;
		} else if ((ch === ">" || ch === "<" || (ch === "&" && command[index + 1] === ">")) && quote === null) {
			// ompkit-xa5s.8: source-aware redirections. Quoted operators never
			// reach here (quote branches above own them). A leading all-digit
			// word is the fd prefix; anything else ends first. N>&M / N>&-
			// dups are self-contained; other forms consume one target word
			// (quote-aware). >( and <( are process substitution, not
			// redirections; a lone & still separates commands.
			let fd = "";
			if (/^\d+$/.test(word)) { fd = word; word = ""; inWord = false; }
			else endWord();
			let op = ch;
			let cursor = index + 1;
			const peek = () => (cursor < command.length ? command[cursor]! : "");
			if ((ch === ">" || ch === "<") && peek() === ch && command[cursor + 1] !== "(") { op += peek(); cursor += 1; }
			if ((op === ">" || op === ">>" || op === "<" || op === "<<" || op === "&>") && peek() === "(") {
				word = fd + op; inWord = true; index = cursor - 1;
			} else {
				if ((op === ">" || op === ">>" || op === "<" || op === "<<") && peek() === "&") {
					op += "&";
					cursor += 1;
					if (/[0-9-]/.test(peek())) { while (/[0-9-]/.test(peek())) { op += peek(); cursor += 1; } }
				}
				const selfContained = /&[0-9-]+$/.test(op);
				index = cursor - 1;
				if (!selfContained) {
					let scan = cursor;
					while (scan < command.length && (command[scan] === " " || command[scan] === "\t" || command[scan] === "\r")) scan += 1;
					if (scan < command.length) {
						const t = command[scan]!;
						if (t === "'" || t === '"') {
							const q = t; scan += 1;
							while (scan < command.length && command[scan] !== q) {
								if (q === '"' && command[scan] === "\\" && scan + 1 < command.length) scan += 1;
								scan += 1;
							}
							if (scan < command.length) scan += 1;
						} else if (t === "\\" && scan + 1 < command.length) scan += 2;
						else if (!";|&()\n`#".includes(t) && t !== " " && t !== "\t" && t !== "\r") {
							while (scan < command.length && !";|&()\n `#\t\r".includes(command[scan]!)) {
								if (command[scan] === "\\" && scan + 1 < command.length) scan += 1;
								scan += 1;
							}
						}
						index = scan - 1;
					}
				}
		}		} else if (ch === ";" || ch === "&" || ch === "|" || ch === "\n" || ch === "(" || ch === ")") {
			endCommand();
		} else if (ch === " " || ch === "\t" || ch === "\r") {
			endWord();
		} else {
			if (expansionFlags !== undefined && shellExpansionStarts(command, index)) wordExpands = true;
			word += ch;
			inWord = true;
		}
	}
	// Retain an unfinished substitution too: a close must not lose its unknown id.
	let unfinished: SubstitutionFrame | undefined;
	while ((unfinished = substitutions?.pop()) !== undefined) {
		endCommand();
		resumeSubstitution(unfinished, command.length);
	}
	endCommand();
	return commands;
}

export function shellExpansionStarts(text: string, at: number): boolean {
	const ch = text[at]!;
	if (ch === "`") return true;
	if (ch !== "$") return false;
	const next = text.charCodeAt(at + 1);
	const letter = (next >= 65 && next <= 90) || (next >= 97 && next <= 122) || next === 95;
	return letter || next === 123 || next === 40 || next === 39 || next === 34;
}

