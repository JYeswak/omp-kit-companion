import { run } from "./kitlib/run.ts";

/** The bead ids a commit message's `Bead:` trailer lines name. */
function trailerBeads(message: string): string[] {
	const ids: string[] = [];
	for (const line of message.split("\n")) {
		const m = /^Bead:[ \t]*(.+)$/i.exec(line);
		if (m) ids.push(...m[1]!.split(/[\s,]+/).filter(id => id !== ""));
	}
	return ids;
}

export type LandedBeadCommitLookup =
	| { ok: true; sha: string }
	| { ok: false; code: "NO_LANDED_BEAD_COMMIT"; detail: string };

/** Every bead named by a `Bead:` trailer on origin/main, mapped to its newest reachable commit. */
export async function landedBeadCommitMap(repo: string, env: Record<string, string> = process.env as Record<string, string>): Promise<Map<string, string>> {
	const map = new Map<string, string>();
	const logged = await run(["git", "log", "origin/main", "--format=%H%x1f%B%x1e"], { cwd: repo, deadline_s: 60, env, max_output_bytes: 32 * 1024 * 1024 });
	if (logged.rc !== 0) return map;
	const text = new TextDecoder().decode(logged.stdout);
	for (const record of text.split("\x1e")) {
		const sep = record.indexOf("\x1f");
		if (sep <= 0) continue;
		const sha = record.slice(0, sep).trim();
		if (!/^[0-9a-f]{40}$/i.test(sha)) continue;
		for (const bead of trailerBeads(record.slice(sep + 1))) if (!map.has(bead)) map.set(bead, sha);
	}
	return map;
}

/** AUTOVERIFY1: accepted landed commit for a bead is the newest origin/main commit whose `Bead:` trailer names it. */
export async function findLandedBeadCommit(repo: string, bead: string, env: Record<string, string> = process.env as Record<string, string>): Promise<LandedBeadCommitLookup> {
	const logged = await run(["git", "log", "origin/main", "--format=%H%x1f%B%x1e"], { cwd: repo, deadline_s: 60, env, max_output_bytes: 32 * 1024 * 1024 });
	if (logged.rc !== 0) return { ok: false, code: "NO_LANDED_BEAD_COMMIT", detail: `origin/main is unreadable for ${bead}` };
	const text = new TextDecoder().decode(logged.stdout);
	for (const record of text.split("\x1e")) {
		const sep = record.indexOf("\x1f");
		if (sep <= 0) continue;
		const sha = record.slice(0, sep).trim();
		if (!/^[0-9a-f]{40}$/i.test(sha)) continue;
		if (trailerBeads(record.slice(sep + 1)).includes(bead)) return { ok: true, sha };
	}
	return { ok: false, code: "NO_LANDED_BEAD_COMMIT", detail: `no commit reachable from origin/main carries \`Bead: ${bead}\`` };
}
