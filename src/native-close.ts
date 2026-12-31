import { nativeIdentity, type NativeContext, type NativeExec } from "../extensions/native-identity.ts";
import { changeAuthorsFromMessage, messageNamesBeadTrailer } from "./preflight.ts";

/** Native callers use their own host identity, not an inherited seat actor. */
export async function checkNativeClose(ctx: NativeContext, bead: { id: string; assignee: string | null; acceptance: string | null; comments: readonly { author: string; text: string }[] }, repo: string, _reason: string | null, exec: NativeExec): Promise<void> {
	const identity = nativeIdentity(ctx);
	if (!identity) throw new Error("NATIVE_IDENTITY_UNBOUND");
	const authors = [bead.assignee, ...bead.comments.filter(comment => comment.text.trimStart().startsWith("DONE ")).map(comment => comment.author)];
	const sessions = new Set<string>();
	try {
		const log = await exec("git", ["-C", repo, "log", "--all", "--fixed-strings", `--grep=${bead.id}`, "--max-count=500", "--format=%H%x1f%an%x1f%B%x1e"], { cwd: repo, timeout: 30 });
		if (log.code === 0) for (const record of log.stdout.split("\x1e")) {
			const [sha, author, ...rest] = record.replace(/^\n+/, "").split("\x1f");
			const message = rest.join("\x1f");
			if (sha === undefined || !messageNamesBeadTrailer(message, bead.id)) continue;
			if (author) authors.push(author);
			const found = changeAuthorsFromMessage(message);
			authors.push(...found.names);
			for (const session of found.sessions) sessions.add(session.toLowerCase());
		}
	} catch { /* unreadable git history leaves the bead-record checks */ }
	const id = identity.id.trim().toLowerCase(), parentId = identity.parentId.trim().toLowerCase();
	if (authors.some(author => author?.trim().toLowerCase() === id)) throw new Error("NATIVE_SELF_REFUSED: caller is the bead assignee, filer or change author");
	if (authors.some(author => author?.trim().toLowerCase() === parentId)) throw new Error("NATIVE_SELF_REFUSED: caller parent is the bead assignee, filer or change author");
	if (sessions.has(identity.session.trim().toLowerCase())) throw new Error("NATIVE_SELF_REFUSED: caller session authored the change");
}
