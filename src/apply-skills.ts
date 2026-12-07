import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, type Stats } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { applyMutation, inspectPendingMutations, planMutation, type ApplyOptions, type Image, type MutationPlan } from "./mutations.ts";

/** The one kit-owned skill that has a local copy under ~/.agents/skills. */
export const KIT_SKILL = "jeff-planning-enhanced";
export type SkillStep = { path: string; beforeSha256: string | null; afterSha256: string; beforeMode: number | null; afterMode: number; backupRoot: string };
export type SkillPlan = {
	readonly stateRoot: string;
	readonly steps: readonly SkillStep[];
	readonly mutation: MutationPlan | null;
};
export type SkillApplyResult = { receiptId: string | null; files: number };

const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
const stop = (code: string): never => { throw new Error(code); };

/** Regular file only, never through a link; absent is null; anything else is unsafe, never overwritten. */
function readRegular(path: string): { bytes: Buffer; image: Image } | null {
	let info: Stats;
	try { info = lstatSync(path); }
	catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
		return stop("UNSAFE_PATH");
	}
	if (!info.isFile() || info.isSymbolicLink()) return stop("UNSAFE_PATH");
	const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
	try {
		const first = fstatSync(fd);
		if (first.ino !== info.ino || first.dev !== info.dev || !first.isFile()) return stop("FRESH_PLAN");
		const bytes = readFileSync(fd);
		return { bytes, image: { sha256: hash(bytes), size: bytes.length, mode: first.mode & 0o7777, uid: first.uid, gid: first.gid } };
	} finally { closeSync(fd); }
}

/**
 * Plan the repair of the local planning-skill copy. The local file's current bytes become the mutation
 * engine's `before` image, so applying saves them under <stateRoot>/backups/<receipt id>/ and
 * `omp-kit undo` restores them. A matching copy plans nothing.
 */
export function planSkills(input: { root: string; home: string; stateRoot: string }): SkillPlan {
	if (![input.root, input.home, input.stateRoot].every(path => isAbsolute(path) && resolve(path) === path)) stop("UNSAFE_PATH");
	const source = readRegular(join(input.root, "skills", KIT_SKILL, "SKILL.md")) ?? stop("MISSING_SKILL_SOURCE");
	const skillsRoot = join(input.home, ".agents", "skills");
	const relativePath = join(KIT_SKILL, "SKILL.md");
	const local = readRegular(join(skillsRoot, relativePath));
	if (local && local.bytes.equals(source.bytes)) return { stateRoot: input.stateRoot, steps: [], mutation: null };
	const afterMode = local?.image.mode ?? 0o644;
	const mutation = planMutation({ stateRoot: input.stateRoot, roots: [{ id: "skills", path: skillsRoot }],
		files: [{ root: "skills", relativePath, expectedBefore: local?.image ?? null,
			after: { bytes: source.bytes, mode: afterMode, ...(local ? { uid: local.image.uid, gid: local.image.gid } : {}) } }] });
	return { stateRoot: input.stateRoot, mutation, steps: [{ path: join(".agents", "skills", relativePath),
		beforeSha256: local?.image.sha256 ?? null, afterSha256: source.image.sha256,
		beforeMode: local?.image.mode ?? null, afterMode, backupRoot: join(input.stateRoot, "backups") }] };
}

export function applySkills(plan: SkillPlan, options?: ApplyOptions): SkillApplyResult {
	if (!plan.mutation) {
		if (inspectPendingMutations(plan.stateRoot).length) stop("PENDING_RECOVERY");
		return { receiptId: null, files: 0 };
	}
	const receipt = applyMutation(plan.mutation, options);
	return { receiptId: receipt.id, files: receipt.files };
}
