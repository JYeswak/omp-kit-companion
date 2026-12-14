export type PublishedCommitStatus = "PUBLISHED" | "NOT_PUBLISHED" | "UNKNOWN";
export interface PublishedCommitCheck {
	status: PublishedCommitStatus;
	sha: string;
	detail: string;
}
type PublicationGitFailure = "deadline exceeded" | "process interrupted" | "output exceeded capture limit" |
	"origin/main tracking ref could not be locked" | "Git could not be started";
export type PublicationGit = (repo: string, args: string[]) => Promise<{
	rc: number | null; out: string; failed: boolean; failure?: PublicationGitFailure;
}>;

/** A commit citation; repo-qualified `@SHA` entries retain their source repository. */
export interface CitedCommitReference {
	sha: string;
	repo?: string;
	invalidQualifier?: string;
}

/** Extract transition commit citations; an explicit absolute-path `@SHA` qualifies its source repo. */
export function extractCitedCommitReferences(value: string): CitedCommitReference[] {
	if (value.length > 1024 * 1024) return [];
	const patterns: { pattern: RegExp; qualified: boolean }[] = [
		{ pattern: /\bDONE[ \t]+\S+[ \t]+([0-9a-f]{7,40})(?![0-9a-f])/gi, qualified: false },
		{ pattern: /(?<![\w@])([^@\s]+)?@([0-9a-f]{7,40})(?![0-9a-f@])/gi, qualified: true },
		{ pattern: /\bexport[ \t]+([0-9a-f]{7,40})(?![0-9a-f])/gi, qualified: false },
		{ pattern: /\bcommit[ \t]+([0-9a-f]{7,40})(?![0-9a-f])/gi, qualified: false },
	];
	const found = new Map<string, CitedCommitReference>();
	for (const { pattern, qualified } of patterns) {
		for (const match of value.matchAll(pattern)) {
			const qualifier = qualified ? match[1] : undefined;
			const sha = (qualified ? match[2] : match[1])!.toLowerCase();
			const repo = qualifier?.startsWith("/") ? qualifier : undefined;
			const invalidQualifier = qualifier !== undefined && repo === undefined ? qualifier : undefined;
			const key = `${repo ?? invalidQualifier ?? ""}\0${sha}`;
			found.set(key, repo === undefined
				? (invalidQualifier === undefined ? { sha } : { sha, invalidQualifier })
				: { repo, sha });
		}
	}
	return [...found.values()];
}

/** Verify each cited commit against a newly fetched origin/main; all errors fail closed as UNKNOWN. */
export async function checkPublishedCommits(
	repo: string,
	shas: readonly string[],
	execute: PublicationGit,
): Promise<PublishedCommitCheck[]> {
	if (shas.length === 0) return [{ status: "UNKNOWN", sha: "", detail: "no cited commit SHA" }];
	const unique = [...new Set(shas.map(sha => sha.toLowerCase()))];
	const valid = unique.filter(sha => /^[0-9a-f]{7,40}$/.test(sha));
	const invalid = unique.filter(sha => !/^[0-9a-f]{7,40}$/.test(sha));
	const results: PublishedCommitCheck[] = invalid.map(sha => ({ status: "UNKNOWN", sha, detail: "invalid cited commit SHA" }));
	if (valid.length === 0) return results;

	const runPublicationGit = async (args: string[]) => {
		try { return await execute(repo, args); }
		catch { return { rc: null, out: "", failed: true, failure: "Git could not be started" as const }; }
	};

	const fetched = await runPublicationGit(["fetch", "--no-tags", "origin", "+refs/heads/main:refs/remotes/origin/main"]);
	if (fetched.failed || fetched.rc !== 0) {
		const cause = fetched.failure ?? (fetched.failed || fetched.rc === null ? "process result unavailable" : `Git exited ${fetched.rc}`);
		return [...results, ...valid.map(sha => ({ status: "UNKNOWN" as const, sha, detail: `fresh origin/main fetch failed: ${cause}` }))];
	}
	const tip = await runPublicationGit(["rev-parse", "--verify", "refs/remotes/origin/main^{commit}"]);
	if (tip.failed || tip.rc !== 0 || tip.out === "") {
		return [...results, ...valid.map(sha => ({ status: "UNKNOWN" as const, sha, detail: "fresh origin/main commit is unreadable" }))];
	}
	// PUBANYREF1: a commit is published when any freshly fetched remote branch reaches it. The gate's purpose is
	// that the bytes are fetchable by someone other than the author, and a wip branch the push guard requires
	// satisfies exactly that; main-only ancestry refused every candidate the fleet is allowed to push.
	let otherRefs: { status: "PUBLISHED"; detail: string } | { status: "UNKNOWN"; detail: string } | null = null;
	const fetchOtherRefs = async () => {
		if (otherRefs !== null) return otherRefs;
		// --prune: without it a branch deleted on the remote leaves its tracking ref behind, and a
		// commit that is no longer reachable anywhere would still read as PUBLISHED from local state.
		const fetched = await runPublicationGit(["fetch", "--no-tags", "--prune", "origin", "+refs/heads/*:refs/remotes/origin/*"]);
		if (fetched.failed || fetched.rc !== 0) {
			const cause = fetched.failure ?? (fetched.failed || fetched.rc === null ? "process result unavailable" : `Git exited ${fetched.rc}`);
			otherRefs = { status: "UNKNOWN", detail: `fresh remote branch fetch failed: ${cause}` };
		} else otherRefs = { status: "PUBLISHED", detail: "fresh remote branches fetched" };
		return otherRefs;
	};
	for (const sha of valid) {
		const commit = await runPublicationGit(["rev-parse", "--verify", `${sha}^{commit}`]);
		if (commit.failed || commit.rc !== 0 || commit.out === "") {
			results.push({ status: "UNKNOWN", sha, detail: "cited SHA does not resolve to a commit" });
			continue;
		}
		const ancestor = await runPublicationGit(["merge-base", "--is-ancestor", commit.out, tip.out]);
		if (ancestor.failed) { results.push({ status: "UNKNOWN", sha, detail: "ancestry check failed" }); continue; }
		if (ancestor.rc === 0) { results.push({ status: "PUBLISHED", sha, detail: "reachable from freshly fetched origin/main" }); continue; }
		if (ancestor.rc !== 1) { results.push({ status: "UNKNOWN", sha, detail: "ancestry check failed" }); continue; }
		const widened = await fetchOtherRefs();
		if (widened.status === "UNKNOWN") { results.push({ status: "UNKNOWN", sha, detail: widened.detail }); continue; }
		const containing = await runPublicationGit(["branch", "--remotes", "--contains", commit.out, "--format=%(refname:short)"]);
		if (containing.failed) { results.push({ status: "UNKNOWN", sha, detail: "remote branch containment check failed" }); continue; }
		const ref = containing.out.split("\n").map(line => line.trim()).find(line => line.startsWith("origin/")) ?? "";
		if (ref === "") results.push({ status: "NOT_PUBLISHED", sha, detail: "not reachable from any freshly fetched remote branch" });
		else results.push({ status: "PUBLISHED", sha, detail: `reachable from freshly fetched ${ref}` });
	}
	return results;
}
