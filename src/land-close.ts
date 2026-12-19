import { isAbsolute } from "node:path";
import { run, runSync } from "./kitlib/run.ts";
import { trailerBeads, verifyBead } from "./verify.ts";
import type { VerifyResult } from "./verify.ts";
import { landCommand, PIPELINE_LAND_ENV } from "./land.ts";
import type { LandServicePlatform } from "./land.ts";
import type { CliResult, ParsedCommand } from "./cli.ts";

/**
 * AUTHORVERIFY1 (ompkit-az30ri, J-2026-12-18-49) part (b): after a land publishes an exact commit, the kit itself
 * closes the bead that commit names.
 *
 * The published commit's message is the only input: exactly one `Bead: <id>` trailer line names the bead, and a
 * commit with no trailer (or with trailers naming more than one distinct bead) is not this module's business, so the
 * land result stays exactly as it is today. With a bead, the real `verify` runs against the published sha — it owns
 * acceptance replay, the review approval gate, the live readback, the tracker write and the close itself. This module
 * reads that verdict and reports it; it never re-derives acceptance, never runs a grader and never pushes.
 *
 * A close that verify refuses is reported, never swallowed: the caller can say "published but not closed: <code>", and
 * the bead keeps whatever status verify left it in (`in_review` for REWORK, the pre-close status for a gate refusal).
 * A `verify` that throws is not caught here: a crash must not read as an ordinary refusal.
 */
export interface CloseAfterLandInput {
	/** The canonical repository the commit was published from. */
	repo: string;
	/** The tracker's repository when it differs from `repo`; verify binds its tracker from this. */
	trackerRepo?: string;
	/** The exact commit land published (`data.pushed_sha`). */
	publishedSha: string;
	/** The seat that published; verify records it as the closing actor. */
	actor: string;
	env: Record<string, string | undefined>;
	/** Test seam: read the commit message. Receives the git arguments after `git -C <repo>`; null when unreadable. */
	runGit?: (args: string[]) => Promise<string | null>;
	/** Test seam: the verify entry point. Defaults to the real `verifyBead`. */
	verifyFn?: typeof verifyBead;
	/** When true, `detail` stays one line so it can sit inside a JSON result unchanged. */
	json?: boolean;
}

export interface CloseAfterLandResult {
	/** True when a bead trailer was found and verify was asked to close it. */
	attempted: boolean;
	/** True only when verify reported CLOSED. */
	closed: boolean;
	/** `CLOSED`, `NO_BEAD_TRAILER`, or verify's own result code. */
	code: string;
	/** The bead the published commit names; null when no single bead was named. */
	bead: string | null;
	/** One line the land result can carry verbatim, naming the code on any failure. */
	detail: string;
}

/** The git seam's default: `git -C <repo> log -1 --format=%B <sha>`, null when git cannot read the commit. */
async function defaultRunGit(repo: string, env: Record<string, string | undefined>): Promise<(args: string[]) => Promise<string | null>> {
	const gitEnv: Record<string, string> = {};
	for (const [key, value] of Object.entries(env)) if (typeof value === "string") gitEnv[key] = value;
	return async (args: string[]) => {
		const result = await run(["git", "-C", repo, ...args], { deadline_s: 60, env: gitEnv });
		if (result.rc !== 0) return null;
		return new TextDecoder().decode(result.stdout);
	};
}

/**
 * Map verify's verdict onto the close result land reports. CLOSED closes the loop; every other code is a refusal this
 * module reports as-is, with verify's own code and the tail of its log as the detail.
 */
function verdict(result: VerifyResult, bead: string, publishedSha: string, json: boolean): CloseAfterLandResult {
	if (result.code === "CLOSED") {
		return {
			attempted: true,
			closed: true,
			code: "CLOSED",
			bead,
			detail: `published ${publishedSha.slice(0, 12)} and closed ${bead}`,
		};
	}
	// The last few non-empty lines of verify's own log: enough to name the failing box without carrying the replay.
	const kept = (result.log ?? "").split("\n").map(line => line.trimEnd()).filter(line => line.trim() !== "");
	const tail = kept.slice(Math.max(0, kept.length - 6)).join("\n");
	const named = `published but not closed: ${result.code}${tail === "" ? "" : ` — ${tail}`}`;
	return {
		attempted: true,
		closed: false,
		code: result.code,
		bead,
		detail: json ? named.split("\n").map(line => line.trim()).filter(line => line !== "").join(" | ") : named,
	};
}

/**
 * Close the bead a just-published commit names. Returns `attempted: false` with `NO_BEAD_TRAILER` when the message
 * names no bead or more than one distinct bead: the land result then stays exactly as it was before this module existed.
 */
export async function closeAfterLand(input: CloseAfterLandInput): Promise<CloseAfterLandResult> {
	const json = input.json === true;
	const sha = input.publishedSha.trim();
	if (sha === "") {
		return { attempted: false, closed: false, code: "NO_BEAD_TRAILER", bead: null, detail: "no published sha was named, so no bead can be read from the commit" };
	}
	const runGit = input.runGit ?? (await defaultRunGit(input.repo, input.env));
	const message = await runGit(["log", "-1", "--format=%B", sha]);
	if (message === null) {
		return { attempted: false, closed: false, code: "NO_BEAD_TRAILER", bead: null, detail: `the message of ${sha.slice(0, 12)} could not be read, so no bead trailer was found` };
	}
	const beads = [...new Set(trailerBeads(message).map(id => id.trim()).filter(id => id !== ""))];
	if (beads.length === 0) {
		return { attempted: false, closed: false, code: "NO_BEAD_TRAILER", bead: null, detail: `${sha.slice(0, 12)} carries no \`Bead:\` trailer; land's result is unchanged` };
	}
	if (beads.length > 1) {
		return { attempted: false, closed: false, code: "NO_BEAD_TRAILER", bead: null, detail: `${sha.slice(0, 12)} names ${beads.length} distinct beads (${beads.join(", ")}); one commit closes one bead, so no close was attempted` };
	}
	const bead = beads[0]!;
	// The real verify owns everything after the trailer: acceptance replay, the approval gate, live readback and the
	// tracker write. Its env is the caller's, minus the unset variables.
	const verifyFn = input.verifyFn ?? verifyBead;
	const result = await verifyFn({
		bead,
		exportSha: sha,
		repo: input.repo,
		actor: input.actor,
		trackerRepo: input.trackerRepo ?? input.repo,
		// verify takes defined strings only: an unset variable is absent, never the string "undefined".
		env: Object.fromEntries(Object.entries(input.env).filter(([, value]) => typeof value === "string")) as Record<string, string>,
	});
	return verdict(result, bead, sha, json);
}

/**
 * The registered `land` handler: land publishes, then the kit closes the bead the published commit names.
 *
 * AUTHORVERIFY1 (ompkit-az30ri) part (b). This wrapper lives here rather than inside src/land.ts because that file is
 * held by the z6yym re-parent work the same night; it reads the same publish-success data and never changes the land
 * verdict. A pipeline land (PIPELINE_LAND_ENV) moves its own bead and is left alone, exactly as afterLand does.
 */
export interface LandCommandCloseDeps {
	/** Test seams: the publish step, the close step and the directory land runs in. */
	land?: typeof landCommand;
	close?: typeof closeAfterLand;
	cwd?: () => string;
}

export async function landCommandWithClose(invoked: ParsedCommand, native?: LandServicePlatform, deps: LandCommandCloseDeps = {}): Promise<CliResult> {
	const result = await (deps.land ?? landCommand)(invoked, native);
	const data = result.data as Record<string, unknown> | null;
	if (result.code !== 0 || data === null || typeof data !== "object" || data.overall !== "PUSHED") return result;
	if (process.env[PIPELINE_LAND_ENV] === "1") return result;
	const published = typeof data.pushed_sha === "string" && data.pushed_sha !== "" ? data.pushed_sha : typeof data.commit === "string" && data.commit !== "" ? data.commit : null;
	if (published === null) return result;
	const top = runSync(["git", "-C", (deps.cwd ?? process.cwd)(), "rev-parse", "--show-toplevel"], { deadline_s: 30, max_output_bytes: 1 << 16 });
	if (top.rc !== 0) return result;
	let repoRoot = new TextDecoder().decode(top.stdout).trim();
	// An ovnfs checkout names its canonical source; land commits and publishes there, so the close must read that repo
	// rather than the checkout's own (review finding 4: the published sha is not in the checkout's object store).
	const source = runSync(["git", "-C", repoRoot, "config", "--local", "--get", "ovnfs.source"], { deadline_s: 30, max_output_bytes: 1 << 16 });
	if (source.rc === 0) {
		const named = new TextDecoder().decode(source.stdout).trim();
		if (named !== "" && isAbsolute(named)) repoRoot = named;
	}
	const close = await (deps.close ?? closeAfterLand)({ repo: repoRoot, publishedSha: published, actor: process.env.AGENT_NAME ?? "unknown", env: process.env, json: invoked.json });
	const text = typeof data.text === "string" && close.attempted ? `${data.text} ${close.detail}` : undefined;
	return { ...result, data: { ...data, close, ...(text === undefined ? {} : { text }) } };
}
