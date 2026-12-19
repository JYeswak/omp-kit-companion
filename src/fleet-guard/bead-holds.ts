// Bead labels for file reservations (WIPLIMIT1, ompkit-5kon1): one seat holds up
// to 5 in_progress beads, so a hold names the bead it belongs to and a second
// lane cannot release or borrow another lane's hold. Extracted from
// board-reservations.ts (MODULESIZE1) so the over-cap module shrinks instead of
// growing; this module is pure (no imports) and stays under the size ceiling.

/** A bead id is one token: letters, digits and `_-.:` — anything else (a sentence like
 * `auto: first write`, a land reason with spaces) is an unlabeled reason, never a bead. */
export function beadOfReason(reason: string): string {
	const trimmed = reason.trim();
	return /^[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(trimmed) ? trimmed : "";
}

/** The bead a hold belongs to; snapshots written before bead labels read as unlabeled. */
export function holdBead(hold: { bead?: string }): string {
	return typeof hold.bead === "string" ? hold.bead : "";
}
