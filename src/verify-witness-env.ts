import type { ShellTokenSpan } from "./fleet-guard/scratch.ts";
import { shellTokenSpans } from "./fleet-guard/scratch.ts";

/** ENVPLANTFORM1 (ompkit-lvx48z.72): the witness executable skips an optional `env` prefix. */
export function witnessInvocation(command: string): { words: ShellTokenSpan[]; at: number } {
	const words = shellTokenSpans(command);
	let at = words.findIndex((w) => !/^[A-Za-z_]\w*=/.test(command.slice(w.start, w.end)));
	if (at >= 0 && !words[at]?.quoted && words[at]?.text === "env") {
		let next = at + 1;
		while (next < words.length && /^[A-Za-z_]\w*=/.test(command.slice(words[next]!.start, words[next]!.end))) next += 1;
		at = next;
	}
	return { words, at };
}
