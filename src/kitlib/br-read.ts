/**
 * br-read: the one shared read-only `br` argv helper (ompkit-xe0m7).
 *
 * A plain `br show`/`br list` can stall for seconds while the tracker runs its
 * automatic import (3.7–6.5 s measured under load, vs 0.16–0.6 s with the
 * switches below). Every read-only tracker lookup builds its argv through
 * `readOnlyBrArgs` so the switches cannot be forgotten on one more call site.
 * Writes never pass through here.
 */
export const BR_NO_AUTO_FLAGS = ["--no-auto-import", "--no-auto-flush"] as const;

/** Append the read-only switches once each; idempotent when already present. */
export function readOnlyBrArgs(args: readonly string[]): string[] {
	const out = [...args];
	for (const flag of BR_NO_AUTO_FLAGS) if (!out.includes(flag)) out.push(flag);
	return out;
}
