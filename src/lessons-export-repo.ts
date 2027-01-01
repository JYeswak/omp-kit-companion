import { run } from "./kitlib/run.ts";

/** GAP1 (ompkit-apaeq): a cited lesson target is a fact about the EXACT EXPORT, which lives in the
 * --project repo. Validate it there whenever that repo has the export commit; fall back to the
 * tracker repo only when the project checkout has no such commit. */
export async function lessonValidationRepo(projectRepo: string, trackerRepo: string, sha: string, env: Record<string, string>): Promise<string> {
	const commit = sha.trim();
	if (!/^[0-9a-f]{7,64}$/i.test(commit)) return trackerRepo;
	const probe = await run(["git", "rev-parse", "--verify", "--quiet", "--end-of-options", `${commit}^{commit}`], { cwd: projectRepo, deadline_s: 30, env });
	return probe.rc === 0 && !probe.timed_out && !probe.killed && !probe.truncated && !probe.total_truncated ? projectRepo : trackerRepo;
}
