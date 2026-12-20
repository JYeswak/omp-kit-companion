/** The JSON object or array in command output: the whole text, else the first line-start `{`/`[` that parses through the end. */
export function jsonDocument(out: string): object | null {
	const parse = (candidate: string): object | null => {
		try {
			const value: unknown = JSON.parse(candidate);
			return value !== null && typeof value === "object" ? value : null;
		} catch { return null; }
	};
	const whole = parse(out.trim());
	if (whole !== null) return whole;
	const lines = out.split(/\r?\n/);
	for (let i = 0; i < lines.length; i++) {
		if (!/^\s*[{[]/.test(lines[i]!)) continue;
		const found = parse(lines.slice(i).join("\n"));
		if (found !== null) return found;
	}
	return null;
}
