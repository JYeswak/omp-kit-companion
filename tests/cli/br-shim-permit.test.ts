import { expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { run } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { issueClosePermit } from "./lib/close-permit.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

const root = join(import.meta.dir, "..", "..");
const decoder = new TextDecoder();
const CASE_BUDGET_MS = 120_000;

async function git(cwd: string, args: string[]): Promise<string> {
	const r = await run(["git", "-C", cwd, ...args], { deadline_s: fixtureDeadlineS(30), max_output_bytes: 1024 * 1024 });
	if (r.rc !== 0) throw new Error(`git ${args.join(" ")} rc ${r.rc}: ${decoder.decode(r.stderr)}`);
	return decoder.decode(r.stdout).trim();
}

/** Python's non-strict realpath, for the permit's tracker field. */
function realpathLoose(path: string): string {
	let existing = path;
	while (!existsSync(existing)) existing = dirname(existing);
	return join(realpathSync(existing), relative(existing, path));
}

test("CLOSEGUARDRECEIPT1: native close and update --status closed need a begun verify permit; multi-id close guards every id; a hand-written permit admits nothing", async () => {
	const scratch = ownedTmp("br-shim-permit");
	try {
		const repo = join(scratch.path, "repo");
		const origin = join(scratch.path, "origin.git");
		const bin = join(scratch.path, "bin");
		const scripts = join(scratch.path, "scripts");
		const state = join(scratch.path, "state");
		mkdirSync(repo, { recursive: true });
		mkdirSync(bin, { recursive: true });
		mkdirSync(scripts, { recursive: true });
		mkdirSync(state, { recursive: true });
		await git(scratch.path, ["init", "--bare", origin]);
		await git(repo, ["init", "-q", "-b", "main"]);
		await git(repo, ["config", "user.email", "test@invalid.example"]);
		await git(repo, ["config", "user.name", "Test"]);
		await git(repo, ["commit", "--no-verify", "--allow-empty", "-m", "published parent"]);
		await git(repo, ["remote", "add", "origin", origin]);
		await git(repo, ["push", "--set-upstream", "origin", "main"]);
		await git(repo, ["commit", "--no-verify", "--allow-empty", "-m", "unpublished candidate", "-m", "Bead: k-pub", "-m", "Agent: Builder"]);
		const sha = await git(repo, ["rev-parse", "HEAD"]);
		const db = join(repo, ".beads/beads.db");
		mkdirSync(join(repo, ".beads"), { recursive: true });
		const mutations = join(scratch.path, "mutations.jsonl");
		const shim = join(scripts, "br-shim.sh");
		const guard = join(scripts, "close-guard.sh");
		writeFileSync(shim, readFileSync(join(root, "scripts/br-shim.sh"), "utf8"), { mode: 0o755 });
		writeFileSync(guard, readFileSync(join(root, "scripts/close-guard.sh"), "utf8"), { mode: 0o755 });
		for (const module of ["check-bead-replayable.py", "ac_phase.py", "kitlib_run.py", "pysafe.py"]) {
			copyFileSync(join(root, "scripts", module), join(scripts, module));
		}
		writeFileSync(join(scripts, "br-update-lint.py"), `#!/usr/bin/env python3
import os, runpy, sys
real = ${JSON.stringify(join(root, "scripts/br-update-lint.py"))}
if sys.argv[1:2] == ["publication-citations"]:
    sys.path.insert(0, os.path.dirname(real))
    sys.argv[0] = real
    runpy.run_path(real, run_name="__main__")
else:
    raise SystemExit(0)
`, { mode: 0o755 });
		const fakeBr = join(bin, "br");
		writeFileSync(fakeBr, `#!${process.execPath}
import { appendFileSync } from "node:fs";
const args = process.argv.slice(2);
if (args[0] === "--db") args.splice(0, 2);
if (args[0] === "show" && typeof args[1] === "string") {
  console.log(JSON.stringify({ id: args[1], assignee: "Builder", updated_at: "2026-11-01T00:00:00Z", labels: [], acceptance_criteria: "- [ ] [a] [build] control: prints ok \`printf ok\` -> rc 0\\n- [ ] [b] [build] planted: fails \`false\` -> rc 1" }));
} else if (args[0] === "update" || args[0] === "close") {
  appendFileSync(process.env.PUBLISH_MUTATIONS, JSON.stringify(args) + "\\n");
} else {
  console.error("unexpected br command " + JSON.stringify(args));
  process.exit(2);
}
`, { mode: 0o755 });
		writeFileSync(join(bin, "am"), `#!/bin/sh
case "$1:$2" in
  file_reservations:conflicts) printf 'No conflicts detected.\\n' ;;
  *) exit 9 ;;
esac
`, { mode: 0o755 });
		const runShim = async (args: string[]) => {
			const r = await run(["sh", shim, ...args], {
				deadline_s: fixtureDeadlineS(30), cwd: repo, env: {
					...process.env, AGENT_NAME: "Verifier", BEADS_DB: db, BR_REAL: fakeBr,
					PUBLISH_MUTATIONS: mutations, XDG_STATE_HOME: state,
					PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
				}, max_output_bytes: 1024 * 1024,
			});
			return { rc: r.rc, output: decoder.decode(r.stdout) + decoder.decode(r.stderr) };
		};
		const mutationsList = () => readFileSync(mutations, "utf8").split("\n").filter(line => line !== "");
		const handoff = await runShim(["update", "k-pub", "--status", "in_review", "--transition-comment", `DONE k-pub ${sha} evidence`]);
		expect(handoff.rc, handoff.output).toBe(0);
		expect(handoff.output).toContain("close-guard: OK");
		await git(repo, ["push", "origin", "main"]);
		// A native close with a published citation but no verify permit is refused before the real br.
		const receiptless = await runShim(["close", "k-pub", "--reason", `Lesson: none\nexport ${sha}`]);
		expect(receiptless.rc, receiptless.output).toBe(4);
		expect(receiptless.output).toContain("NO_VERIFY_RECEIPT");
		// A status change to closed takes the same guard and the same permit.
		const closedUpdate = await runShim(["update", "k-pub", "--status", "closed", "--reason", `Lesson: none\nexport ${sha}`]);
		expect(closedUpdate.rc, closedUpdate.output).toBe(4);
		expect(closedUpdate.output).toContain("NO_VERIFY_RECEIPT");
		expect(mutationsList()).toHaveLength(1);
		// Multi-id close: a permit for X alone does not admit Y, and neither reaches the real br.
		await issueClosePermit({ XDG_STATE_HOME: state }, "k-pub", db, "Verifier");
		const partial = await runShim(["close", "k-pub", "k-pub2", "--reason", `Lesson: none\nexport ${sha}`]);
		expect(partial.rc, partial.output).toBe(4);
		expect(partial.output).toContain("NO_VERIFY_RECEIPT");
		expect(mutationsList()).toHaveLength(1);
		// Permits for both ids admit the multi-id close.
		await issueClosePermit({ XDG_STATE_HOME: state }, "k-pub", db, "Verifier");
		await issueClosePermit({ XDG_STATE_HOME: state }, "k-pub2", db, "Verifier");
		const both = await runShim(["close", "k-pub", "k-pub2", "--reason", `Lesson: none\nexport ${sha}`]);
		expect(both.rc, both.output).toBe(0);
		expect(both.output).toContain("close-guard: OK");
		expect(mutationsList()).toHaveLength(2);
		expect(JSON.parse(mutationsList()[1] as string).slice(0, 3)).toEqual(["close", "k-pub", "k-pub2"]);
		// A hand-written permit file with a live-readback attempt absent from the verify ledger admits nothing.
		const forgedDir = join(state, "omp-kit", "close-permit");
		mkdirSync(forgedDir, { recursive: true, mode: 0o700 });
		const now = Date.now();
		writeFileSync(join(forgedDir, "k-pub3.json"), JSON.stringify({
			schema: 1, kind: "live-readback", export: "installed", attempt_id: "forged-attempt", verifier: "Verifier",
			bead: "k-pub3", tracker: realpathLoose(db), issued_at_ms: now, expires_at_ms: now + 600_000,
		}), { mode: 0o600 });
		const forged = await runShim(["close", "k-pub3", "--reason", `Lesson: none\nexport ${sha}`]);
		expect(forged.rc, forged.output).toBe(4);
		expect(forged.output).toContain("NO_VERIFY_RECEIPT");
		expect(forged.output).toContain("not in the verify ledger");
		expect(mutationsList()).toHaveLength(2);
	} finally {
		scratch.cleanup();
	}
}, CASE_BUDGET_MS);
