/** Workflow topic for `omp-kit help commit`; there is no `omp-kit commit` command. */
export const COMMIT_HELP_TEXT = [
	"omp-kit commit — workflow topic (there is no omp-kit commit command)",
	"",
	"Commit in your own isolated checkout or feature branch, never on shared main. Create an isolated checkout with `ovnfs new --name NAME --rev origin/main`, then use git commit:",
	"",
	"- Start the subject with a Conventional Commit type and end it with a verification level: [test], [selftest], [live] or [pending].",
	"- Add a trailer naming the existing tracker bead: Bead: <id>",
	"- On deploy-sensitive paths add: Deploy-Step: <command> or Deploy-Step: none (<reason>)",
	"",
	"Before committing, stage only the files this change owns and run:",
	"  sh scripts/commit-preflight.sh --files <every changed path>",
	"  omp-kit preflight commit --json",
	"Pass --message FILE to check the commit message before you commit. omp-kit land publishes a reviewed commit; omp-kit verify replays a bead's acceptance at the exact exported commit.",
].join("\n");

/** Resolve a workflow topic that is not a runnable command in the command registry. */
export function commitHelpTopic(words: readonly string[]): string | undefined {
	return words.length === 1 && words[0] === "commit" ? COMMIT_HELP_TEXT : undefined;
}
