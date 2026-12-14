import { expect, test } from "bun:test";
import { chmodSync, lstatSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { tryPrivateLock } from "../../src/kitlib/lock.ts";

/**
 * STATEROOTMODE1 (ompkit-4vn15).
 *
 * A state dir that already exists with a group or other bit makes every lock refuse with
 * users-lock-refused:PERMISSIVE_MODE, reported by scratch release as "a `scratch use` holds the
 * dir's users lock" with `--now` - the command that had just failed - as the remedy.
 *
 * The refusal itself is deliberate and it must not "repair" the caller's directory behind their
 * back, so this file pins that contract: it is the part a fix must not weaken while it makes the
 * message tell the truth. The release wording is fixed in src/scratch.ts and is reproducible by
 * hand: point XDG_STATE_HOME at a 0755 directory and run
 * `omp-kit scratch release <dir> --capability <cap> --bin throwaway --now`.
 */
const root = ownedTmp("state-root-mode", { autoCleanup: false }).path;

test("permissive-state-root-still-refuses: the production check is untouched and the dir is not repaired", () => {
	const state = join(root, "permissive");
	mkdirSync(state, { recursive: true });
	chmodSync(state, 0o755);
	const before = lstatSync(state).mode & 0o777;

	let code: string | undefined;
	try {
		tryPrivateLock({ namespace: "state-root-mode", path: join(root, "resource") }, { state_dir: state });
	} catch (error) {
		code = (error as { code?: string }).code;
	}

	// The check stays: a permissive root is refused, loudly and with its own code.
	expect(code).toBe("PERMISSIVE_MODE");
	// And a refusal must not chmod the caller's directory to make itself right.
	expect(lstatSync(state).mode & 0o777).toBe(before);
});

test("private-state-root-admits: the lock works the moment the state dir is private", () => {
	const state = join(root, "private");
	mkdirSync(state, { recursive: true, mode: 0o700 });
	const lock = tryPrivateLock({ namespace: "state-root-mode", path: join(root, "resource-2") }, { state_dir: state });
	expect(lock).not.toBeNull();
	lock?.release();
});
