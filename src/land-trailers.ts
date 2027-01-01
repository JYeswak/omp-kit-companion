// LANDSTATUS1b: one Git trailer grammar for land --review messages: parse and insert both pin
// trailer.separators to ":=" so a message carrying Bead= or Bead: is judged the same way, whichever
// separator the repository or user config prefers. The command strips inherited GIT_* env so a
// hook-spawned land still reads and writes the canonical repository.
import { run as kitlibRun } from "./kitlib/run.ts";

/** One trailer grammar for land's parse, insert and readback: colon canonical, equals accepted. */
export const LAND_TRAILER_SEPARATORS = "trailer.separators=:=";

function trailerGitEnvironment(): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (key.startsWith("GIT_") && key !== "GIT_TERMINAL_PROMPT") continue;
		if (value !== undefined) env[key] = value;
	}
	env.GIT_TERMINAL_PROMPT = "0";
	return env;
}

/** Let Git retain the final trailer block, inserting before Bead rather than
 * starting a new paragraph that would hide the caller's existing trailers. A
 * message with no trailer block gets its own final paragraph here: Git versions
 * differ on whether a subject-only message gains the separating blank line. */
export async function insertLandTrailers(repo: string, message: string, trailers: string[], where: "start" | "end" = "start"): Promise<string | null> {
	const runGit = (args: string[]) => kitlibRun(["git", "-c", LAND_TRAILER_SEPARATORS, "interpret-trailers", "--no-divider", ...args], {
		cwd: repo, env: trailerGitEnvironment(), stdin: Buffer.from(message, "utf8"),
		deadline_s: 30, max_output_bytes: 1024 * 1024,
	});
	try {
		const parsed = await runGit(["--parse"]);
		if (parsed.rc !== 0 || parsed.timed_out || parsed.killed || parsed.truncated) return null;
		if (new TextDecoder().decode(parsed.stdout).trim() === "") return `${message.trimEnd()}\n\n${trailers.join("\n")}`;
		const result = await runGit(["--where", where, ...trailers.flatMap((trailer) => ["--trailer", trailer])]);
		if (result.rc !== 0 || result.timed_out || result.killed || result.truncated) return null;
		return new TextDecoder().decode(result.stdout).trimEnd();
	} catch { return null; }
}

/** The parsed trailer block (key, value) of a land --message, or null when Git cannot parse it. */
export async function parseLandMessageTrailers(repo: string, message: string): Promise<{ key: string; value: string }[] | null> {
	try {
		const run = await kitlibRun(["git", "-c", LAND_TRAILER_SEPARATORS, "interpret-trailers", "--no-divider", "--parse"], {
			cwd: repo, env: trailerGitEnvironment(), stdin: Buffer.from(message, "utf8"),
			deadline_s: 30, max_output_bytes: 1024 * 1024,
		});
		if (run.rc !== 0 || run.timed_out || run.killed || run.truncated) return null;
		const trailers: { key: string; value: string }[] = [];
		for (const line of new TextDecoder().decode(run.stdout).split("\n")) {
			const match = /^([A-Za-z0-9-]+)[:=][ \t]*(.*)$/.exec(line);
			if (match !== null) trailers.push({ key: match[1]!.toLowerCase(), value: match[2]!.trim() });
		}
		return trailers;
	} catch { return null; }
}
