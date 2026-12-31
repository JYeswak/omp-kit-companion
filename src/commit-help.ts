import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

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

export type PublicDocs = { readme: string; setup: string; install: string; usage: string };

/** The public clean-room checks: every required instruction is discoverable in the shipped docs and help. */
export function checkOutsiderDocs(docs: PublicDocs, commitHelp: string): string[] {
	const findings: string[] = [];
	const all = [docs.readme, docs.setup, docs.install, docs.usage].join("\n").replace(/\s+/g, " ");
	commitHelp = commitHelp.replace(/\s+/g, " ");
	const has = (text: string, needle: string) => text.includes(needle);
	const missing = (label: string, text: string, needles: readonly string[]) => {
		const absent = needles.filter((needle) => !has(text, needle));
		if (absent.length > 0) findings.push(`${label}: missing ${absent.join(", ")}`);
	};

	if (has(commitHelp, "UNKNOWN_TOPIC") || has(commitHelp, "Unknown help topic")) {
		findings.push("commit topic: help command refuses the commit topic");
	} else {
		missing("commit topic", commitHelp, ["git commit", "[test]", "Bead:", "Deploy-Step:"]);
	}
	if (!has(all, "omp-kit help commit")) findings.push("commit topic: public docs do not point to `omp-kit help commit`");

	missing("project add", all, ["project add", "absolute canonical path", "OMP_KIT_RESPAWN_SEAT", "respawnSeat", "standalone", ".omp/fleet.json", "no seats"]);
	missing("published update", all, ["update --plan", "update --apply", "--yes", "consent", "--version", "--index", "--archive", "local", "published release"]);
	missing("SHA256SUMS", all, ["SHA256SUMS"]);
	if (!has(all, "shasum -a 256 -c") && !has(all, "sha256sum -c")) findings.push("SHA256SUMS: missing checksum verification command");
	const normalized = (text: string) => text.replace(/\s+/g, " ");
	missing("release-pinned installer", normalized(docs.install), ["installer/get.sh", "sh -s --", "releases/latest"]);
	missing("release-pinned installer", normalized(docs.readme), ["installer/get.sh", "sh -s --", "releases/latest"]);
	return findings;
}

export function completeFixture(): { docs: PublicDocs; commitHelp: string } {
	const readme = [
		"Manual project add uses `project add`. A standalone project mints no seats; it writes .omp/fleet.json.",
		"`update --plan` and `update --apply --yes` need explicit consent; published release or local --version --index --archive.",
		"Verify SHA256SUMS with shasum -a 256 -c - or sha256sum -c -.",
		"Use `omp-kit help commit` after installer/get.sh resolves releases/latest and passes the tag with sh -s --.",
	].join("\n");
	const setup = "A standalone project add needs an absolute canonical path, no OMP_KIT_RESPAWN_SEAT or respawnSeat, and creates .omp/fleet.json with no seats.\n";
	const install = "sh -c '... installer/get.sh ... releases/latest ... sh -s -- \"$tag\"'; verify SHA256SUMS with shasum -a 256 -c.\n";
	const usage = "`update --plan --json` resolves the published release; `update --apply --yes` requires consent. The local opt-out passes --version, --index and --archive.\n";
	const commitHelp = "Use git commit with [test] in the subject, Bead: <id> and Deploy-Step: none (<reason>).";
	return { docs: { readme, setup, install, usage }, commitHelp };
}

export function readPublicDocs(root = resolve(import.meta.dir, "..")): PublicDocs {
	const read = (path: string) => readFileSync(join(root, path), "utf8");
	return {
		readme: read("README.md"),
		setup: read("docs/setup.md"),
		install: read("docs/guides/install.md"),
		usage: read("docs/usage.md"),
	};
}
