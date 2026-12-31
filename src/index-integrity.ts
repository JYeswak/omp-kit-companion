import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { Finding } from "./diagnostics.ts";
import { run } from "./kitlib/run.ts";

const GIT_SELECTORS = new Set([
	"GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR",
	"GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES",
]);

function cleanGitEnv(): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) {
		if (value !== undefined && !GIT_SELECTORS.has(key)) env[key] = value;
	}
	return env;
}

export interface MissingIndexBlob {
	path: string;
	blob: string;
}

function text(bytes: Uint8Array): string {
	return Buffer.from(bytes).toString("utf8");
}

function unavailable(repo: string, reason: string, evidence: Record<string, unknown> = {}): Finding {
	return {
		component: "index-integrity",
		status: "FAIL",
		reason,
		recommended_action: `Back up ${repo}/.git/index, then run \`git -C ${repo} read-tree HEAD\` and rerun \`omp-kit doctor --scope repo-index --project ${repo} --json\`.`,
		evidence: { repo, ...evidence },
	};
}

/** Stream the index's blob ids through git cat-file and report every missing path+blob pair. */
export async function inspectIndexIntegrity(repoInput: string): Promise<Finding> {
	const repo = resolve(repoInput);
	if (!existsSync(resolve(repo, ".git")))
		return {
			component: "index-integrity",
			status: "OK",
			reason: "not a Git checkout root; index integrity is not applicable",
			recommended_action: "No action: run doctor --scope repo-index --project PATH at a Git repository root.",
			evidence: { repo, applicable: false },
		};
	const env = cleanGitEnv();
	let listed;
	try {
		listed = await run(["git", "--no-optional-locks", "ls-files", "-s", "-z"], {
			cwd: repo, env, deadline_s: 60, max_output_bytes: 64 * 1024 * 1024,
		});
	} catch (error) {
		return unavailable(repo, `could not start git to inspect ${repo}'s index`, { error: error instanceof Error ? error.message : String(error) });
	}
	if (listed.rc !== 0 || listed.timed_out || listed.killed || listed.truncated) {
		const stderr = text(listed.stderr);
		if (listed.rc !== 0 && /not a git repository/i.test(stderr))
			return {
				component: "index-integrity",
				status: "OK",
				reason: "not a Git checkout; index integrity is not applicable",
				recommended_action: "No action: run doctor --scope repo-index --project PATH for a Git repository.",
				evidence: { repo, applicable: false },
			};
		return unavailable(repo, `could not read the Git index in ${repo}`, {
			rc: listed.rc, timed_out: listed.timed_out, killed: listed.killed, truncated: listed.truncated,
		});
	}
	const entries: MissingIndexBlob[] = [];
	for (const record of text(listed.stdout).split("\0")) {
		if (record === "") continue;
		const tab = record.indexOf("\t");
		if (tab < 0) continue;
		const header = record.slice(0, tab).trim().split(/\s+/);
		if (header.length < 3) continue;
		const blob = header[1];
		if (blob === undefined || blob === "") continue;
		entries.push({ path: record.slice(tab + 1), blob });
	}
	const uniqueBlobs = [...new Set(entries.map((entry) => entry.blob))];
	if (uniqueBlobs.length === 0)
		return {
			component: "index-integrity",
			status: "OK",
			reason: "the Git index is empty",
			recommended_action: "No action needed.",
			evidence: { repo, entries: entries.length, unique_blobs: 0, missing: [] },
		};
	let checked;
	try {
		checked = await run(["git", "--no-optional-locks", "cat-file", "--batch-check"], {
			cwd: repo, env, stdin: `${uniqueBlobs.join("\n")}\n`, deadline_s: 60, max_output_bytes: 64 * 1024 * 1024,
		});
	} catch (error) {
		return unavailable(repo, `could not start git cat-file to inspect ${repo}'s index`, { error: error instanceof Error ? error.message : String(error) });
	}
	if (checked.rc !== 0 || checked.timed_out || checked.killed || checked.truncated)
		return unavailable(repo, `could not verify the Git index blobs in ${repo}`, {
			rc: checked.rc, timed_out: checked.timed_out, killed: checked.killed, truncated: checked.truncated,
		});
	const missingBlobs = new Set<string>();
	for (const line of text(checked.stdout).split("\n")) {
		if (line === "") continue;
		const parts = line.trim().split(/\s+/);
		if (parts.length >= 2 && parts[1] === "missing") missingBlobs.add(parts[0]!);
	}
	const missing = entries
		.filter((entry) => missingBlobs.has(entry.blob))
		.sort((left, right) => left.path.localeCompare(right.path) || left.blob.localeCompare(right.blob));
	if (missing.length === 0)
		return {
			component: "index-integrity",
			status: "OK",
			reason: `all ${String(entries.length)} index path(s) resolve to existing blobs`,
			recommended_action: "No action needed.",
			evidence: { repo, entries: entries.length, unique_blobs: uniqueBlobs.length, missing: [] },
		};
	const shown = missing.slice(0, 5).map((entry) => `${entry.path} (${entry.blob})`).join(", ");
	const more = missing.length > 5 ? `, and ${String(missing.length - 5)} more` : "";
	return {
		component: "index-integrity",
		status: "FAIL",
		reason: `${String(missing.length)} index path(s) name blob(s) missing from the object store: ${shown}${more}`,
		recommended_action: `Back up ${repo}/.git/index, then run \`git -C ${repo} read-tree HEAD\` and rerun \`omp-kit doctor --scope repo-index --project ${repo} --json\`.`,
		evidence: {
			repo,
			entries: entries.length,
			unique_blobs: uniqueBlobs.length,
			missing_count: missing.length,
			missing: missing.slice(0, 200),
			missing_truncated: missing.length > 200,
		},
	};
}
