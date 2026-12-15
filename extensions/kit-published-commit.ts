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
	for (const sha of valid) {
		const commit = await runPublicationGit(["rev-parse", "--verify", `${sha}^{commit}`]);
		if (commit.failed || commit.rc !== 0 || commit.out === "") {
			results.push({ status: "UNKNOWN", sha, detail: "cited SHA does not resolve to a commit" });
			continue;
		}
		const ancestor = await runPublicationGit(["merge-base", "--is-ancestor", commit.out, tip.out]);
		if (ancestor.failed) results.push({ status: "UNKNOWN", sha, detail: "ancestry check failed" });
		else if (ancestor.rc === 0) results.push({ status: "PUBLISHED", sha, detail: "reachable from freshly fetched origin/main" });
		else if (ancestor.rc === 1) results.push({ status: "NOT_PUBLISHED", sha, detail: "not reachable from freshly fetched origin/main" });
		else results.push({ status: "UNKNOWN", sha, detail: "ancestry check failed" });
	}
	return results;
}

export interface CandidateCarrier { ref: string; detail: string }

/**
 * SELFREPLAYDEADLOCK1 (ompkit-5a986): the pushed origin branch that carries an exact candidate, or null when none does.
 * A self-replay receipt may bind a reviewed-but-unlanded commit only while some pushed branch still carries those bytes,
 * so the receipt always names bytes a reader can fetch. The close gate keeps its own stricter origin/main ancestry check.
 * Every error fails closed as "no carrier", which refuses the receipt rather than admitting an unreachable one.
 */
export async function carryingOriginBranch(
	repo: string,
	sha: string,
	execute: PublicationGit,
): Promise<CandidateCarrier | null> {
	if (!/^[0-9a-f]{7,40}$/.test(sha.toLowerCase())) return null;
	const runPublicationGit = async (args: string[]) => {
		try { return await execute(repo, args); }
		catch { return { rc: null, out: "", failed: true, failure: "Git could not be started" as const }; }
	};
	const fetched = await runPublicationGit(["fetch", "--no-tags", "--prune", "origin", "+refs/heads/*:refs/remotes/origin/*"]);
	if (fetched.failed || fetched.rc !== 0) return null;
	const commit = await runPublicationGit(["rev-parse", "--verify", `${sha}^{commit}`]);
	if (commit.failed || commit.rc !== 0 || commit.out === "") return null;
	// Only real branches: a detached origin/HEAD alias would name a ref nobody pushed.
	const refs = await runPublicationGit(["for-each-ref", "--contains", commit.out, "--format=%(refname)", "refs/remotes/origin"]);
	if (refs.failed || refs.rc !== 0) return null;
	const ref = refs.out.split("\n").map(line => line.trim())
		.filter(line => line.startsWith("refs/remotes/origin/") && !line.endsWith("/HEAD"))
		.sort()[0];
	return ref === undefined ? null : { ref, detail: `carried by ${ref.replace("refs/remotes/origin/", "")} on origin` };
}
