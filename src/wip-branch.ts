/** PRBRANCH1 (ompkit-y6j5k.2, J-2026-12-11-34): the one place that names a seat's publishable branch.
 * The fleet guard permits exactly this refspec and `omp-kit pr open` pushes exactly it, so both import
 * this module rather than one importing the other (that cycle made the CLI fail to load). */
export const WIP_BRANCH_PREFIX = "refs/heads/wip/";
const WIP_SEGMENT = /^[a-z0-9][a-z0-9._-]*$/;

/** `refs/heads/wip/<agent>/<slug>` for the caller's own identity, or undefined when either part cannot
 * reduce to one safe segment: an empty seat, a name starting with ".", a ".." sequence, a ".lock"
 * suffix, or a segment longer than 64 characters — each of which git itself would reject later with a
 * worse message. */
export function wipBranchFor(agent: string | undefined, bead: string): string | undefined {
	const segment = (value: string): string =>
		value.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "");
	const own = segment(agent ?? "");
	const slug = segment(bead);
	for (const part of [own, slug]) {
		if (!WIP_SEGMENT.test(part) || part.length > 64) return undefined;
		if (part.includes("..") || part.endsWith(".lock")) return undefined;
	}
	return `${WIP_BRANCH_PREFIX}${own}/${slug}`;
}
