// Affected-test source dependencies: src/land.ts
// LANDPINRESOLVE1 (ompkit-38ysm): exact-parent pins are created, recorded and deleted by the resolved commit id,
// and a pin that existed before a land started survives every publish path.
import { expect, setDefaultTimeout, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type * as LandModule from "../../src/land.ts";
import type { ParsedCommand } from "../../src/cli.ts";
import { COMMANDS } from "../../src/commands.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { exactParentSetup, type ExactParentSetup } from "./land-exact-parent.helpers.ts";
import { LAND_DEFAULT_TIMEOUT_MS, commandEnvironment, git, remoteHead, scratch } from "./private-index-land.helpers.ts";

// Runtime-selected so the planted box can replay this suite against the parent src/land.ts.
const land = (await import(process.env.LAND_MODULE ?? "../../src/land.ts")) as typeof LandModule;

setDefaultTimeout(Math.max(LAND_DEFAULT_TIMEOUT_MS, Math.round(fixtureDeadlineS(90) * 1000)));

async function landIn(cwd: string, env: NodeJS.ProcessEnv, flags: [string, string | true][]) {
	const before = process.cwd();
	const saved = { ...process.env };
	for (const key of Object.keys(process.env)) delete process.env[key];
	for (const [key, value] of Object.entries(env)) if (value !== undefined) process.env[key] = value;
	try {
		process.chdir(cwd);
		const command = COMMANDS.find((entry) => entry.name === "land");
		if (command === undefined) throw new Error("land is not registered");
		const request: ParsedCommand = { command, flags: new Map(flags), json: true, robot: false };
		return await land.landCommand(request);
	} finally {
		process.chdir(before);
		for (const key of Object.keys(process.env)) delete process.env[key];
		Object.assign(process.env, saved);
	}
}

function runLand(f: ExactParentSetup, sha: string) {
	const env = commandEnvironment(f.work, f.hold, { amDir: f.fakeBin, gitEnv: f.env });
	return landIn(f.work, env, [["--exact-parent", sha], ["--apply", true], ["--yes", true]]);
}

function pins(work: string): string[] {
	const listed = git(work, ["for-each-ref", "--format=%(refname) %(objectname)", "refs/omp-kit/land-candidates"]).trim();
	return listed === "" ? [] : listed.split("\n");
}

function advanceOrigin(f: ExactParentSetup): string {
	const peer = join(scratch, `land-pin-resolve-peer-${globalThis.fixtureNumber++}`);
	git(scratch, ["clone", "--no-hardlinks", "--branch", "main", f.bare, peer]);
	git(peer, ["config", "user.name", "peer"]);
	git(peer, ["config", "user.email", "peer@example.invalid"]);
	writeFileSync(join(peer, "peer-advance.txt"), "peer advance\n");
	git(peer, ["add", "--", "peer-advance.txt"]);
	git(peer, ["commit", "-m", "peer advance [test]"]);
	git(peer, ["push", "origin", "HEAD:refs/heads/main"]);
	return remoteHead(f.work);
}

test("LANDPINRESOLVE1 an abbreviated --exact-parent that refuses before any checkout leaves no pin", async () => {
	const f = exactParentSetup();
	writeFileSync(join(f.fakeBin, "ovnfs"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
	const result = await runLand(f, f.reviewed.slice(0, 7));
	expect(result.code, JSON.stringify(result)).toBe(1);
	expect(result.errors?.[0]?.code).toBe("LAND_EXACT_PARENT_CHECKOUT_UNAVAILABLE");
	expect(pins(f.work)).toEqual([]);
	expect(remoteHead(f.work)).toBe(f.base);
});

test("LANDPINRESOLVE1 an abbreviated --exact-parent that re-parents and publishes records and deletes the full reviewed id", async () => {
	const f = exactParentSetup();
	const tip = advanceOrigin(f);
	const result = await runLand(f, f.reviewed.slice(0, 7));
	expect(result.code, JSON.stringify(result)).toBe(0);
	const data = result.data as {
		overall: string; pushed_sha: string;
		exact_parent_rebase: { root_candidate: string; candidate: string; base: string };
		exact_parent_receipt: { old_sha: string; from_sha: string; new_sha: string; to_sha: string };
	};
	expect(data.overall).toBe("PUSHED");
	expect(data.exact_parent_rebase.root_candidate).toBe(f.reviewed);
	expect(data.exact_parent_receipt.old_sha).toBe(f.reviewed);
	expect(data.exact_parent_receipt.from_sha).toBe(f.reviewed);
	expect(git(f.work, ["show", "-s", "--format=%P", data.pushed_sha]).trim()).toBe(tip);
	expect(pins(f.work)).toEqual([]);
});

test("LANDPINRESOLVE1 a pin present before a direct publish survives the land", async () => {
	const f = exactParentSetup();
	const pin = `refs/omp-kit/land-candidates/${f.reviewed}`;
	git(f.work, ["update-ref", pin, f.reviewed]);
	// Make the canonical remote-tracking ref see the published candidate, so the publication prune can act.
	writeFileSync(join(f.bare, "hooks", "post-receive"), [
		"#!/bin/sh",
		`while read -r old new ref; do [ "$ref" = "refs/heads/main" ] && git -C ${JSON.stringify(f.work)} update-ref refs/remotes/origin/main "$new"; done`,
		"",
	].join("\n"), { mode: 0o755 });
	const result = await runLand(f, f.reviewed);
	expect(result.code, JSON.stringify(result)).toBe(0);
	expect((result.data as { overall?: string }).overall).toBe("PUSHED");
	expect(pins(f.work)).toEqual([`${pin} ${f.reviewed}`]);
});

test("LANDPINRESOLVE1 a stale-lock refusal with no re-parent keeps the original remediation and names the surviving pin", async () => {
	const f = exactParentSetup();
	writeFileSync(join(f.fakeBin, "ovnfs"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
	const realGit = Bun.which("git");
	expect(realGit).not.toBeNull();
	const shim = join(scratch, `land-pin-resolve-shim-${globalThis.fixtureNumber++}`);
	mkdirSync(shim, { recursive: true });
	writeFileSync(join(shim, "git"), [
		"#!/bin/sh",
		'if [ "$1" = "update-ref" ] && [ "$2" != "-d" ]; then',
		'  case "$2" in refs/omp-kit/land-candidates/*)',
		`    ${JSON.stringify(realGit)} "$@" || exit $?`,
		`    : > ${JSON.stringify(join(f.work, ".git"))}/"$2".lock`,
		"    exit 0",
		"  ;; esac",
		"fi",
		`exec ${JSON.stringify(realGit)} "$@"`,
		"",
	].join("\n"), { mode: 0o755 });
	const before = process.env.PATH ?? "";
	process.env.PATH = `${shim}:${before}`;
	try {
		const result = await runLand(f, f.reviewed.slice(0, 7));
		expect(result.code, JSON.stringify(result)).toBe(1);
		const error = result.errors?.[0];
		expect(error?.code).toBe("LAND_EXACT_PARENT_CHECKOUT_UNAVAILABLE");
		const surviving = `refs/omp-kit/land-candidates/${f.reviewed}`;
		expect(pins(f.work)).toEqual([`${surviving} ${f.reviewed}`]);
		const remediation = error?.remediation ?? "";
		expect(remediation).toContain("Resolve the ovnfs refusal");
		expect(remediation).toContain("could not remove the candidate pin");
		expect(remediation).toContain(surviving);
		expect(remediation).toContain(`git update-ref -d ${surviving}`);
	} finally {
		process.env.PATH = before;
	}
});
