/**
 * PIPESTALETEST1 (ompkit-y011g): the builder may only edit the bead's declared paths, so a change that makes an
 * EXISTING test outside those paths stale cannot be fixed by it. Before the reviewer spawns, select the tests the
 * candidate's changed paths affect (scripts/affected-tests.ts selectAffected) and run the selected tests outside
 * the owned paths in a fresh checkout at the candidate. A failing one is a stale test pinned to the old behaviour:
 * the run returns it as rework, and its path joins the owned paths and the reservation so the rework builder can
 * update it in the same commit (a foreign hold on it refuses BLOCKED:reservation when the reservation moves under
 * the new builder label).
 */
import { existsSync } from "node:fs";
import { selectAffected } from "../scripts/affected-tests.ts";
import { declaredCovers } from "./admit-derive.ts";
import type { Env, PipelineLedger } from "./bead-pipeline.ts";

type Run = { rc: number | null; stdout: string; stderr: string };
type Ran = Run & { timedOut: boolean };

export interface StaleTestDeps {
	runGit: (env: Env, cwd: string, args: string[], timeoutS: number) => Promise<Run>;
	bringCandidateIntoRepo: (ledger: PipelineLedger, env: Env, candidate: string, timeoutS: number) => Promise<void>;
	checkoutName: (bead: string, role: "build" | "replay" | "verify" | "parent" | "pr" | "stale", attempt: number, serial?: number) => string;
	bin: (env: Env, key: string, fallback: string) => string;
	awaitCheckoutVisible: (ledger: PipelineLedger, env: Env, checkoutPath: string) => Promise<void>;
	shSpawn: (argv: string[], opts: { cwd: string; env: Env; timeoutS: number }, what: string) => Promise<Ran>;
	sh: (argv: string[], opts: { cwd: string; env: Env; timeoutS: number }) => Promise<Run>;
	refuse: (code: string, message: string) => Error;
}

/** The serial suffix of the transient checkout the pre-review stale-test check runs in (never a replay's own). */
const STALE_CHECKOUT_SERIAL = 90;

export async function staleTestRework(ledger: PipelineLedger, env: Env, timeoutS: number, event: (message: string) => void, deps: StaleTestDeps): Promise<string | null> {
	const builder = ledger.checkouts.find((entry) => entry.role === "builder");
	const candidate = ledger.shas.candidate ?? "";
	if (builder === undefined || candidate === "" || !existsSync(builder.path)) return null;
	const names = await deps.runGit(env, builder.path, ["diff", "--name-only", "--no-renames", "--diff-filter=ACMRT", ledger.parent, candidate, "--"], timeoutS);
	if (names.rc !== 0) throw deps.refuse("BLOCKED:stale-test-selection", `the candidate's changed paths could not be listed (rc ${String(names.rc)}): ${names.stderr.slice(0, 160)}`);
	const changed = names.stdout.split("\n").map((line) => line.trim()).filter(Boolean);
	if (changed.length === 0) return null;
	await deps.bringCandidateIntoRepo(ledger, env, candidate, timeoutS);
	const ovnfs = deps.bin(env, "PIPELINE_OVNFS", "ovnfs");
	const name = deps.checkoutName(ledger.bead, "stale", ledger.attempt, STALE_CHECKOUT_SERIAL);
	const created = await deps.sh([ovnfs, "new", "--name", name, "--rev", candidate], { cwd: ledger.repo, env, timeoutS });
	const replayPath = created.stdout.trim().split("\n").pop() ?? "";
	if (created.rc !== 0 || replayPath === "" || !replayPath.startsWith("/"))
		throw deps.refuse("BLOCKED:stale-test-checkout", `stale-test checkout at candidate ${candidate.slice(0, 12)} failed (rc ${String(created.rc)}): ${created.stderr.slice(0, 200)}`);
	try {
		await deps.awaitCheckoutVisible(ledger, env, replayPath);
		let selected: string[];
		try {
			selected = selectAffected(replayPath, changed).tests;
		} catch (error) {
			throw deps.refuse("BLOCKED:stale-test-selection", `affected-test selection failed for ${candidate.slice(0, 12)}: ${error instanceof Error ? error.message : String(error)}`);
		}
		// Owned paths are the run's own (the bead's declared paths, plus any stale test added by an earlier round); a
		// selected test inside them is the builder's to change. Only the unowned ones can be stale by this change.
		const outside = selected.filter((test) => !ledger.paths.some((declared) => declaredCovers(declared, test)));
		if (outside.length === 0) return null;
		const bun = deps.bin(env, "PIPELINE_BUN", "bun");
		const python = deps.bin(env, "PIPELINE_PYTHON", "python3");
		const failures: { test: string; detail: string }[] = [];
		for (const test of outside) {
			const argv = test.endsWith(".test.sh") ? ["/bin/sh", test]
				: test.endsWith(".py") ? [python, test]
				: [bun, "test", `./${test}`];
			const ran = await deps.shSpawn(argv, { cwd: replayPath, env, timeoutS }, `stale-test check of ${test} at candidate ${candidate.slice(0, 12)}`);
			if (ran.timedOut) failures.push({ test, detail: `timed out after ${String(timeoutS)}s` });
			else if (ran.rc !== 0) failures.push({ test, detail: `rc ${String(ran.rc)}: ${`${ran.stdout}\n${ran.stderr}`.trim().slice(-400)}` });
		}
		if (failures.length === 0) return null;
		const added = failures.map((entry) => entry.test).filter((test) => !ledger.paths.some((declared) => declaredCovers(declared, test)));
		if (added.length > 0) {
			for (const path of added) {
				if (!ledger.paths.includes(path)) ledger.paths.push(path);
				if (!ledger.reservation.paths.includes(path)) ledger.reservation.paths.push(path);
			}
			// reworkRound moves the run's hold onto the new builder label with these paths included; another holder on
			// the stale test refuses BLOCKED:reservation there, so one writer per file still holds.
			ledger.reservation.released = false;
			event(`stale test added to the owned paths and the rework builder's reservation: ${added.join(", ")}`);
		}
		return `STALE_TEST: the change makes existing ${failures.length === 1 ? "test" : "tests"} outside the owned paths fail: ${failures.map((entry) => `${entry.test} (${entry.detail})`).join("; ")}; update the stale test in the same commit, keeping its purpose`.slice(0, 1200);
	} finally {
		await deps.sh([ovnfs, "rm", name], { cwd: ledger.repo, env, timeoutS });
	}
}
