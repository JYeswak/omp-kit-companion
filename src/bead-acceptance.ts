// ACCSHAPE1 (ompkit-glsgc): acceptance must be a checkbox list.
// `br create --acceptance` / `br update --acceptance` historically stored
// `- [a] [build] ...` rows that bead_lint.py then failed on CHECKBOX and the
// update guard could not maintain. Shape is checked before any write; the
// repair rewrites only the bullet prefix so obligations and commands stay
// byte-identical.

export type AcceptanceShapeOffense = {
	/** 1-based line number of the first offending bullet line. */
	lineNumber: number;
	/** The offending line, verbatim. */
	line: string;
	/** The same line with only the bullet prefix repaired. */
	fix: string;
};

/** Bullet lines that are already checkboxes: `- [ ]`, `- [x]`, `- [X]`. */
const CHECKBOX_PREFIX = /^([ \t]*-\s*)\[([ xX])\](.*)$/;
const BULLET_BRACKET = /^([ \t]*-\s*)\[([^\]]*)\](.*)$/;

/** Repair one line's bullet prefix only; non-bullet lines pass through. */
export function repairAcceptanceLine(line: string): string {
	if (CHECKBOX_PREFIX.test(line)) return line;
	const match = BULLET_BRACKET.exec(line);
	if (!match) return line;
	// Only a single bracketed tag like [a] is a misplaced box marker; a line
	// whose first bracket is not a single tag is not this defect.
	if (!/^\S+$/.test(match[2]!)) return line;
	return `${match[1]}[ ] [${match[2]}]${match[3]}`;
}

/** First bullet line that is not a `- [ ]`/`- [x]` checkbox, or null. */
export function acceptanceShapeOffense(acceptance: string): AcceptanceShapeOffense | null {
	const lines = acceptance.split("\n");
	for (let i = 0; i < lines.length; i += 1) {
		const line = lines[i]!;
		const trimmed = line.trimStart();
		if (!trimmed.startsWith("-")) continue;
		if (CHECKBOX_PREFIX.test(trimmed)) continue;
		const repaired = repairAcceptanceLine(trimmed);
		if (repaired === trimmed) continue;
		return { lineNumber: i + 1, line: trimmed, fix: repaired };
	}
	return null;
}

/** Refusal text naming the first offending line and the fix, or null when shaped. */
export function acceptanceShapeRefusal(acceptance: string): string | null {
	const offense = acceptanceShapeOffense(acceptance);
	if (!offense) return null;
	return `acceptance is not a checkbox list: line ${offense.lineNumber} is ${JSON.stringify(offense.line)}; rewrite it as ${JSON.stringify(offense.fix)} (bullet prefix must start "- [ ] ") before creating or updating the bead`;
}

/** Rewrite only bullet prefixes; every other byte is preserved. */
export function repairAcceptanceShape(acceptance: string): string {
	return acceptance.split("\n").map(repairAcceptanceLine).join("\n");
}

/**
 * One doctor finding for the existing malformed population, naming the
 * repair command. Returns null when no bead carries the defect.
 */
export function acceptanceShapePopulationFinding(
	beads: readonly { id: string; acceptance: string }[],
): { code: string; message: string; repair: string; beadIds: string[] } | null {
	const beadIds = beads.filter((bead) => acceptanceShapeOffense(bead.acceptance) !== null).map((bead) => bead.id);
	if (beadIds.length === 0) return null;
	return {
		code: "ACCSHAPE1",
		message: `${beadIds.length} bead(s) carry acceptance bullets that are not checkboxes: ${beadIds.join(", ")}`,
		repair: "omp-kit beads repair-acceptance-shape --apply (rewrites only the bullet prefix)",
		beadIds,
	};
}
