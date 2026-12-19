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
/** WIPLIMIT1 (ompkit-5kon1): a same-seat overlap naming a different bead is a conflict everywhere
* except the atomic land path, which keeps the legacy same-holder borrow. Either side unlabeled
* keeps the legacy skip, so holds written before bead labels never newly conflict. Pure helper
* (no imports); moved here from board-reservations.ts (MODULESIZE1) so the over-cap module shrinks. */
export function beadConflictsFor<H extends { holder: string; path: string; exclusive: boolean; bead?: string }>(holds: readonly H[], holder: string, path: string, bead: string, atomic: boolean, overlaps: (a: string, b: string) => boolean): H[] {
return holds.filter((h) => h.exclusive && overlaps(h.path, path) &&
(h.holder !== holder || (!atomic && bead !== "" && holdBead(h) !== "" && holdBead(h) !== bead)));
}
