/** `omp-kit state hold|landed|tip` — answer a state question by running the probe and printing it.
 *
 * The failure this exists for (2026-12-09): three seats stood still for about an hour on "blocked by a
 * hold" that had already expired, and a commit was reported unlanded because its subject was not in the
 * third line of `git log`. Both were claims about state answered from memory while the probe existed —
 * `readBoardHoldsSync` for holds, `git merge-base --is-ancestor` for ancestry. A claim copied from this
 * output is evidence; a claim that is not copied from it is visibly a memory.
 */
import { cpus, loadavg } from "node:os";
import { readBoardHoldsSync } from "./fleet-guard/board-read.ts";
import { run } from "./kitlib/run.ts";
import type { ParsedCommand } from "./cli.ts";

interface StateError {
	code: string;
	message: string;
	remediation: string;
}

interface StateResult {
	code: number;
	data: { overall: string; [key: string]: unknown };
	errors?: StateError[];
	verification: "PERFORMED" | "NOT_RUN";
}

/** A probe answer is only as good as its bound, and the bound must fit the machine it runs on rather than
 * one developer's box: omp-kit is public and installs on hardware from a small VPS to a 32-core Studio.
 * Basis: 30 s at or below one core of load, scaled by the load-per-core ratio, capped at 300 s so a wedged
 * host still answers UNKNOWN instead of hanging. `OMP_KIT_STATE_DEADLINE_S` overrides it outright. */
function probeDeadlineSeconds(): number {
	const override = Number(process.env["OMP_KIT_STATE_DEADLINE_S"] ?? "");
	if (Number.isFinite(override) && override > 0) return Math.ceil(override);
	const cores = Math.max(1, cpus().length);
	const load = loadavg()[0] ?? 0;
	return Math.min(300, Math.max(30, Math.ceil(30 * (load / cores))));
}

function flag(request: ParsedCommand, name: string): string | undefined {
	const value = request.flags.get(name);
	if (value === undefined || value === true) return undefined;
	const trimmed = value.trim();
	return trimmed === "" ? undefined : trimmed;
}

async function gitProbe(repo: string, argv: readonly string[]): Promise<{ rc: number | null; out: string; probe: string }> {
	const full = ["git", "-C", repo, ...argv];
	const result = await run(full, { deadline_s: probeDeadlineSeconds() });
	const out = new TextDecoder().decode(result.stdout).trim();
	return { rc: result.rc, out, probe: full.join(" ") };
}

async function stateTip(repo: string): Promise<StateResult> {
	const fetch = await gitProbe(repo, ["fetch", "origin", "refs/heads/main"]);
	const tip = await gitProbe(repo, ["rev-parse", "origin/main"]);
	if (fetch.rc !== 0 || tip.rc !== 0) {
		return {
			code: 3,
			data: { overall: "UNKNOWN", probe: `${fetch.probe}; ${tip.probe}`, fetch_rc: fetch.rc, tip_rc: tip.rc, text: `state tip: the remote tip is unknown (fetch rc=${fetch.rc ?? "null"}, rev-parse rc=${tip.rc ?? "null"}); this is not the same as unchanged` },
			errors: [{ code: "TIP_UNKNOWN", message: "origin/main could not be fetched and read", remediation: "Restore origin reachability and retry; an unknown tip is never reported as unchanged." }],
			verification: "PERFORMED",
		};
	}
	return {
		code: 0,
		data: { overall: "OK", tip: tip.out, probe: `${fetch.probe} (rc 0); ${tip.probe}`, text: `state tip: ${tip.out}\nprobe: ${tip.probe}` },
		verification: "PERFORMED",
	};
}

async function stateLanded(repo: string, sha: string): Promise<StateResult> {
	if (!/^[0-9a-f]{7,40}$/i.test(sha)) {
		return {
			code: 2,
			data: { overall: "INVALID", text: "state landed needs a commit sha" },
			errors: [{ code: "SHA_INVALID", message: `Not a commit sha: ${sha}`, remediation: "Pass the full or abbreviated commit sha; nothing was probed." }],
			verification: "NOT_RUN",
		};
	}
	// Fetch first. Answering ancestry from a local origin/main ref is the same defect this verb exists to
	// remove: the ref can be stale, and a stale ref reports UNLANDED for a commit that is on the remote.
	const fetch = await gitProbe(repo, ["fetch", "origin", "refs/heads/main"]);
	if (fetch.rc !== 0) {
		return {
			code: 3,
			data: { overall: "UNKNOWN", probe: fetch.probe, text: `state landed ${sha}: the remote could not be fetched (${fetch.probe} -> rc ${fetch.rc ?? "null"}); an unfetched ref is not evidence of absence` },
			errors: [{ code: "REMOTE_UNREACHABLE", message: "origin/main could not be fetched", remediation: "Restore origin reachability and retry; a stale local ref never proves unlanded." }],
			verification: "PERFORMED",
		};
	}
	const tip = await gitProbe(repo, ["rev-parse", "origin/main"]);
	if (tip.rc !== 0) {
		return {
			code: 3,
			data: { overall: "UNKNOWN", probe: tip.probe, text: `state landed: origin/main is unreadable (${tip.probe})` },
			errors: [{ code: "TIP_UNREADABLE", message: "origin/main could not be resolved", remediation: "Fetch origin/main and retry; an unreadable tip never proves landed or unlanded." }],
			verification: "PERFORMED",
		};
	}
	// Ancestry, never the subject: a rebase, squash or reword keeps the change and changes the text.
	const ancestor = await gitProbe(repo, ["merge-base", "--is-ancestor", sha, tip.out]);
	const landed = ancestor.rc === 0;
	const verdict = landed ? "LANDED" : ancestor.rc === 1 ? "UNLANDED" : "UNKNOWN";
	return {
		code: landed ? 0 : 3,
		data: {
			overall: verdict,
			sha,
			tip: tip.out,
			probe: `${ancestor.probe} (rc ${ancestor.rc ?? "null"})`,
			text: `state landed ${sha}: ${verdict} (tip ${tip.out})\nprobe: ${ancestor.probe} -> rc ${ancestor.rc ?? "null"}`,
		},
		verification: "PERFORMED",
	};
}

function stateHold(repo: string, path: string): StateResult {
	const read = readBoardHoldsSync(repo, probeDeadlineSeconds());
	const probe = `readBoardHoldsSync(${repo}) -> reservations (deadline ${probeDeadlineSeconds()}s)`;
	if (!read.ok) {
		return {
			code: 3,
			data: { overall: "UNKNOWN", probe, why: read.why, text: `state hold ${path}: the Board did not answer (${read.why}); an unanswered Board is not the same as a free path` },
			errors: [{ code: read.code, message: read.why, remediation: "Restore the Board (BOARD_URL) and retry; no hold is reported absent from an unanswered Board." }],
			verification: "PERFORMED",
		};
	}
	const nowMs = Date.now();
	const rows = read.holds.map((hold) => ({ holder: hold.holder, path: hold.path, exclusive: hold.exclusive, until: hold.until, remaining_seconds: Math.floor((hold.until - nowMs) / 1000) }));
	const live = rows.filter((row) => row.remaining_seconds > 0);
	// Exact path first; overlapping globs are reported as candidates rather than resolved by guesswork.
	const exact = live.filter((row) => row.path === path);
	const candidates = live.filter((row) => row.path !== path && (row.path.includes("*") || path.startsWith(row.path.split("*")[0] ?? "\u0000")));
	const held = exact.length > 0;
	const text = held
		? `state hold ${path}: HELD by ${exact.map((row) => `${row.holder} (${row.remaining_seconds}s left)`).join(", ")}\nprobe: ${probe}`
		: `state hold ${path}: FREE (exact match; ${candidates.length} overlapping glob(s) listed as candidates)\nprobe: ${probe}`;
	return {
		code: held ? 3 : 0,
		data: { overall: held ? "HELD" : "FREE", path, holders: exact, candidates, live_holds: rows.length, probe, text },
		verification: "PERFORMED",
	};
}

/** CLI entry for `omp-kit state`. Every answer carries the probe that produced it. */
export async function stateCommand(request: ParsedCommand): Promise<StateResult> {
	const parent = request.command.name === "state";
	const sub = parent ? (request.argument ?? "").split(" ")[0] ?? "" : request.command.name;
	const rest = parent ? (request.argument ?? "").split(" ").slice(1).filter((part) => part.length > 0) : [(request.argument ?? "").trim()].filter((part) => part.length > 0);
	const repo = flag(request, "--repo") ?? process.env["OMP_KIT_REPO"] ?? process.cwd();
	if (sub === "tip") return stateTip(repo);
	if (sub === "landed") {
		if (rest.length !== 1) {
			return { code: 2, data: { overall: "INVALID", text: "state landed needs exactly one sha" }, errors: [{ code: "ARGUMENT_INVALID", message: "state landed takes one sha", remediation: "Run omp-kit state landed <sha>; nothing was probed." }], verification: "NOT_RUN" };
		}
		return stateLanded(repo, rest[0] ?? "");
	}
	if (sub === "hold") {
		if (rest.length !== 1) {
			return { code: 2, data: { overall: "INVALID", text: "state hold needs exactly one repository-relative path" }, errors: [{ code: "ARGUMENT_INVALID", message: "state hold takes one path", remediation: "Run omp-kit state hold <path>; nothing was probed." }], verification: "NOT_RUN" };
		}
		return stateHold(repo, rest[0] ?? "");
	}
	return {
		code: 2,
		data: { overall: "UNKNOWN_QUERY", text: "state takes hold|landed|tip" },
		errors: [{ code: "UNKNOWN_QUERY", message: `Unknown state query: ${sub || "(none)"}`, remediation: "Use omp-kit state hold <path>, omp-kit state landed <sha>, or omp-kit state tip; nothing was probed." }],
		verification: "NOT_RUN",
	};
}
