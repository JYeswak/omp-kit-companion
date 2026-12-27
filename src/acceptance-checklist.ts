/**
 * The acceptance checklist as br numbers it (observed on br 0.7.6, proved and compared in proofs/acceptance-checklist).
 * verify hands br item numbers, so a line only one side counts moves every later tick onto another box.
 * An item is a `-`, `*` or `+` bullet and `[ ]`, `[x]` or `[X]`, with any or no white space around them; a line in a
 * code fence is an example and no item. br trims Unicode White_Space, which is not what `\s` and `trim` match.
 */
const WHITE = "\\t-\\r \\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000";
// regex-engineering: every repeated class excludes the character that must follow it, so matching is linear.
const ITEM = new RegExp(`^[${WHITE}]*[-*+][${WHITE}]*\\[([${WHITE}xX])\\](.*)$`, "s");
const FENCE = new RegExp(`^[${WHITE}]*(\`{3,}|~{3,})(.*)$`, "s");
const BLANK = new RegExp(`^[${WHITE}]*$`);
const LEADING = new RegExp(`^[${WHITE}]+`);

export interface ChecklistItem { checked: boolean; text: string }

/** One entry per line of the acceptance: its item, or null for a line br does not number. */
export function checklistLines(acceptance: string): (ChecklistItem | null)[] {
	let open: string | null = null;
	return acceptance.split("\n").map(line => {
		const fence = FENCE.exec(line);
		if (open !== null) {
			if (fence !== null && fence[1]!.startsWith(open) && BLANK.test(fence[2]!)) open = null;
			return null;
		}
		if (fence !== null && !(fence[1]!.startsWith("`") && fence[2]!.includes("`"))) {
			open = fence[1]!;
			return null;
		}
		const item = ITEM.exec(line);
		return item === null ? null : { checked: item[1] === "x" || item[1] === "X", text: item[2]!.replace(LEADING, "").trimEnd() };
	});
}
