import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { beginVerifyAttempt, resolveVerifyStateRoot } from "../../../src/verify-ledger.ts";
import { observeAuthorClaim, observeWorkingModel } from "../../../src/model-ledger.ts";

/**
 * Fixture twin of the permit `omp-kit verify` writes before its close act (CLOSEGUARDRECEIPT1, ompkit-8c3k6): scripts/close-guard.sh
 * consumes it once, so call this immediately before each close the test expects to be admitted. It opens a real verify-ledger
 * attempt for the readback (export "installed", no export commit) and writes the live-readback permit naming that attempt,
 * exactly as the verify flow does; a hand-written permit file alone admits nothing.
 */
export async function issueClosePermit(env: Readonly<Record<string, string | undefined>>, bead: string, tracker: string, verifier: string): Promise<void> {
	const stateRoot = resolveVerifyStateRoot(env);
	if (stateRoot === null) throw new Error("issueClosePermit: neither XDG_STATE_HOME nor HOME names a usable kit state dir");
	const xdg = env.XDG_STATE_HOME;
	const home = xdg ? undefined : env.HOME;
	if (!xdg && !home) throw new Error("issueClosePermit: neither XDG_STATE_HOME nor HOME is set");
	const begun = await beginVerifyAttempt(stateRoot, {
		tracker: realpathLoose(tracker),
		bead,
		export_requested: "installed",
		export_commit: null,
		bead_created_at: null,
		author: observeAuthorClaim(stateRoot, realpathLoose(tracker), bead),
		verifier: { actor: verifier, attribution: observeWorkingModel(env) },
	});
	if (begun.status !== "RECORDED") throw new Error(`issueClosePermit: verify attempt unavailable: ${begun.reason}`);
	const directory = join(xdg ?? join(home as string, ".local", "state"), "omp-kit", "close-permit");
	mkdirSync(directory, { recursive: true, mode: 0o700 });
	const now = Date.now();
	writeFileSync(join(directory, `${bead}.json`), JSON.stringify({
		schema: 1, kind: "live-readback", export: "installed", attempt_id: begun.attempt.id, verifier, bead,
		tracker: realpathLoose(tracker), issued_at_ms: now, expires_at_ms: now + 600_000,
	}, null, 2) + "\n", { mode: 0o600 });
}

/** Python's non-strict realpath: resolve the deepest existing ancestor, keep the missing tail. */
function realpathLoose(path: string): string {
	const absolute = resolve(path);
	let existing = absolute;
	while (!existsSync(existing)) existing = dirname(existing);
	return join(realpathSync(existing), relative(existing, absolute));
}
