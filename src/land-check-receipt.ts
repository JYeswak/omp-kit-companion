import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { runSync } from "./kitlib/run.ts";
import { releaseRoot } from "./paths.ts";

export const LAND_CHECK_RECEIPT_ENV = "OMP_LAND_CHECK_RECEIPT";
export const LAND_CHECK_RECEIPT_FILE = "push-check-receipt.json";

type PushCheckLike = { status: string; sha256: string | null };

function landGit(repo: string, args: string[]): { code: number | null; out: string } {
	const run = runSync(["git", ...args], { cwd: repo, deadline_s: 30, max_output_bytes: 8 * 1024 * 1024 });
	return { code: run.rc, out: new TextDecoder().decode(run.stdout) };
}

/** Path of the exact-tree push-check PASS receipt in the owning repository's git dir. */
export function landCheckReceiptPath(repo: string): string | null {
	try {
		const gitDir = landGit(repo, ["rev-parse", "--absolute-git-dir"]);
		if (gitDir.code !== 0 || gitDir.out.trim() === "") return null;
		return join(resolve(repo, gitDir.out.trim()), "omp-kit", LAND_CHECK_RECEIPT_FILE);
	} catch { return null; }
}

function landReceiptToolVersion(): string {
	try {
		const manifest = JSON.parse(readFileSync(join(releaseRoot(process.execPath), "release-manifest.json"), "utf8")) as { version?: unknown };
		if (typeof manifest.version === "string" && manifest.version !== "") return manifest.version;
	} catch { /* source run */ }
	return "unreleased";
}

/** Write a pre-push receipt only when the exact candidate push-check passed and the scoped files exist in the commit; never throws or blocks publication. */
export function writeLandCheckReceipt(repo: string, pushRepo: string, candidateSha: string, check: PushCheckLike, mode: "patch" | "exact-parent", receiptPath = landCheckReceiptPath(repo)): string | null {
	try {
		if (receiptPath === null) return null;
		if (check.status !== "PASS" || typeof check.sha256 !== "string" || !check.sha256) return null;
		const tree = landGit(pushRepo, ["rev-parse", "--verify", `${candidateSha}^{tree}`]);
		if (tree.code !== 0 || tree.out.trim() === "") return null;
		const parent = landGit(pushRepo, ["rev-parse", "--verify", "--quiet", `${candidateSha}^1`]);
		const changed = parent.code === 0 && parent.out.trim() !== ""
			? landGit(pushRepo, ["diff", "--name-only", "--diff-filter=ACDMRTUXB", parent.out.trim(), candidateSha])
			: landGit(pushRepo, ["diff-tree", "--root", "--no-commit-id", "--name-only", "-r", "--diff-filter=ACDMRTUXB", candidateSha]);
		if (changed.code !== 0) return null;
		const changedPaths = [...new Set(changed.out.split("\n").map((path) => path.trim()).filter(Boolean))].sort();
		const runner = landGit(pushRepo, ["show", `${candidateSha}:scripts/scoped-pre-push-check.mjs`]);
		const baselineRaw = landGit(pushRepo, ["show", `${candidateSha}:.githooks/scoped-pre-push-baseline.json`]);
		if (runner.code !== 0 || baselineRaw.code !== 0) return null;
		let baseline: unknown;
		try { baseline = JSON.parse(baselineRaw.out); } catch { return null; }
		if (typeof baseline !== "object" || baseline === null) return null;
		const suitesRaw = (baseline as Record<string, unknown>).suites;
		if (!Array.isArray(suitesRaw)) return null;
		const matchedSuites = new Set<string>();
		for (const item of suitesRaw) {
			if (typeof item !== "object" || item === null) return null;
			const suite = item as Record<string, unknown>;
			if (typeof suite.id !== "string" || !Array.isArray(suite.prefixes)) return null;
			const prefixes = suite.prefixes.filter((prefix): prefix is string => typeof prefix === "string");
			if (prefixes.some((prefix) => changedPaths.some((path) => path === prefix || path.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`)))) matchedSuites.add(suite.id);
		}
		const receipt = {
			version: 1,
			commit: candidateSha,
			tree: tree.out.trim(),
			changed_paths: changedPaths,
			check_sha256: check.sha256,
			runner_sha256: createHash("sha256").update(runner.out).digest("hex"),
			baseline_sha256: createHash("sha256").update(baselineRaw.out).digest("hex"),
			suites: [...matchedSuites].sort(),
			rc: 0,
			source: "omp-kit-land",
			tool_version: landReceiptToolVersion(),
			mode,
		};
		mkdirSync(dirname(receiptPath), { recursive: true });
		writeFileSync(receiptPath, `${JSON.stringify(receipt)}\n`);
		return receiptPath;
	} catch { return null; }
}
