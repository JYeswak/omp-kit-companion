/** CONVERGELOCK1 copy proof: a private checkout may take over its copied converge lock only with bound provenance. */
import * as fs from "node:fs";
import { resolve } from "node:path";
import { runSync } from "./kitlib/run.ts";

export type ConvergeCopyProof = {
	sourceRepo: string;
	sourceCommonDir: string;
	checkout: string;
	checkoutCommonDir: string;
	copiedLockOid: string;
};
type Identity = { dev: string; ino: string };
type Scope = Identity & { dir: string };
function gitOut(repo: string, args: string[]): string | null {
	const run = runSync(["git", "-C", repo, ...args], { cwd: repo, deadline_s: 10, max_output_bytes: 4 * 1024 * 1024 });
	return run.rc === 0 && !run.timed_out && !run.truncated ? new TextDecoder().decode(run.stdout).trim() : null;
}
function directoryIdentity(dir: string): Identity | null {
	try {
		const stat = fs.statSync(dir, { bigint: true });
		return stat.isDirectory() && stat.dev > 0n && stat.ino > 0n ? { dev: String(stat.dev), ino: String(stat.ino) } : null;
	} catch { return null; }
}
/** True only when the canonical token, both common dirs, and the recorded original identity all bind. */
export function copiedLockProofValid(repo: string, ref: string, token: string, local: Scope, record: Identity & { dir: string }, proof: ConvergeCopyProof | undefined): boolean {
	if (!proof || resolve(proof.checkout) !== resolve(repo) || proof.copiedLockOid !== token) return false;
	const sourceRepo = resolve(proof.sourceRepo);
	if (gitOut(sourceRepo, ["rev-parse", "-q", "--verify", ref]) !== token) return false;
	const sourceCommon = gitOut(sourceRepo, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
	const checkoutCommon = gitOut(repo, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
	if (sourceCommon === null || checkoutCommon === null) return false;
	if (resolve(sourceCommon) !== resolve(proof.sourceCommonDir) || resolve(checkoutCommon) !== resolve(proof.checkoutCommonDir)) return false;
	if (resolve(local.dir) !== resolve(checkoutCommon) || resolve(record.dir) !== resolve(sourceCommon)) return false;
	const original = directoryIdentity(sourceCommon), checkout = directoryIdentity(checkoutCommon);
	return original?.dev === record.dev && original.ino === record.ino
		&& checkout?.dev === local.dev && checkout.ino === local.ino;
}
/** Bind an exact-parent private checkout's copied converge lock to the canonical repo's token, or nothing. */
export function exactParentCopyProof(repo: string, checkout: string): ConvergeCopyProof | undefined {
	if (resolve(checkout) === resolve(repo)) return undefined;
	const ref = "refs/omp-kit/converge-lock";
	const sourceCommon = gitOut(repo, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
	const checkoutCommon = gitOut(checkout, ["rev-parse", "--path-format=absolute", "--git-common-dir"]);
	const canonical = gitOut(repo, ["rev-parse", "-q", "--verify", ref]);
	const copied = gitOut(checkout, ["rev-parse", "-q", "--verify", ref]);
	if (sourceCommon === null || checkoutCommon === null || canonical === null || copied === null) return undefined;
	if (!canonical || canonical !== copied) return undefined;
	return { sourceRepo: repo, sourceCommonDir: sourceCommon, checkout, checkoutCommonDir: checkoutCommon, copiedLockOid: copied };
}
