// LANDGLASS1 (ompkit-uujst): a break-glass land of a HIGH-risk gate or authority path refuses
// LAND_REVIEW_REQUIRED unless a non-author approved that exact full-index binary diff, or the
// commit carries a --review auto binding. LOW-risk land is unchanged.
// Affected-test source dependencies: src/land.ts, src/land-glass.ts, src/high-risk-review.ts, config/high-risk-paths.toml
import { expect, setDefaultTimeout, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type * as LandModule from "../../src/land.ts";
import type { ParsedCommand } from "../../src/cli.ts";
import { COMMANDS } from "../../src/commands.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { LAND_DEFAULT_TIMEOUT_MS, commandEnvironment, git, remoteHead, repoRoot, scratch, templateBare } from "./private-index-land.helpers.ts";
import { makeHarness } from "../pipeline/harness.ts";
import type { Harness } from "../pipeline/harness.ts";

const land = (await import(process.env.LAND_MODULE ?? "../../src/land.ts")) as typeof LandModule;
setDefaultTimeout(Math.max(LAND_DEFAULT_TIMEOUT_MS, Math.round(fixtureDeadlineS(90) * 1000)));

function writeOvnfs(fakeBin: string): void {
	const script = [
		"#!/bin/sh",
		'case "$1" in',
		"  new)",
		'    shift; name=""; rev=""',
		'    while [ $# -gt 0 ]; do case "$1" in --name) name="$2"; shift 2 ;; --rev) rev="$2"; shift 2 ;; *) shift ;; esac; done',
		'    dest="$OVNFS_COPY_ROOT/$name"',
		'    git clone -q --no-hardlinks "$PWD" "$dest" || exit 1',
		'    git -C "$dest" remote set-url origin "$(git remote get-url origin)" || exit 1',
		'    git -C "$dest" checkout -q --detach "$rev" || exit 1',
		'    printf "%s\\n" "$dest" ;;',
		"  rm)",
		'    rm -rf "$OVNFS_COPY_ROOT/$2" ;;',
		"  *) exit 2 ;;",
		"esac",
		"",
	].join("\n");
	writeFileSync(join(fakeBin, "ovnfs"), script);
	chmodSync(join(fakeBin, "ovnfs"), 0o755);
}

interface GlassFixture {
	bead: string;
	work: string;
	reviewed: string;
	digest: string;
	fakeBin: string;
	hold: { agent: string; path: string; exclusive: boolean; remaining_seconds: number }[];
	env: { OVNFS_COPY_ROOT: string };
}

/** One bare origin, canonical clone and reviewed commit: HIGH changes src/land.ts, LOW changes reviewed.txt. */
function setup(bead: string, kind: "high" | "low"): GlassFixture {
	const id = globalThis.fixtureNumber++;
	const bare = join(scratch, `glass-origin-${id}.git`);
	const work = join(scratch, `glass-work-${id}`);
	git(scratch, ["clone", "-q", "--bare", "--no-hardlinks", templateBare, bare]);
	git(scratch, ["clone", "-q", "--no-hardlinks", bare, work]);
	mkdirSync(join(work, ".git", "info"), { recursive: true });
	writeFileSync(join(work, ".git", "info", "exclude"), "/var/agent-tmp/\n", { flag: "a" });
	git(work, ["rm", "-qf", "--ignore-unmatch", "--", "scripts/fresh-gate.sh"]);
	git(work, ["commit", "--allow-empty", "-m", "feat(gate): the parent ships no gate [test]"]);
	git(work, ["-c", "core.hooksPath=/dev/null", "push", "-q", "origin", "HEAD:refs/heads/main"]);
	mkdirSync(join(work, "scripts"), { recursive: true });
	mkdirSync(join(work, "var", "agent-tmp"), { recursive: true });
	writeFileSync(join(work, "scripts", "fresh-gate.sh"), `#!/bin/sh\nprintf 'FRESH-GATE: GREEN commit=%s\\n' "$2"\n`);
	mkdirSync(join(work, "config"), { recursive: true });
	mkdirSync(join(work, "src"), { recursive: true });
	writeFileSync(join(work, "config", "high-risk-paths.toml"), readFileSync(join(repoRoot, "config", "high-risk-paths.toml"), "utf8"));
	writeFileSync(join(work, "src", "land.ts"), "// base land authority\n");
	git(work, ["add", "--", "config/high-risk-paths.toml", "src/land.ts"]);
	git(work, ["-c", "core.hooksPath=/dev/null", "commit", "-m", "chore(fixture): seed high-risk classifier and authority file [test]"]);
	git(work, ["-c", "core.hooksPath=/dev/null", "push", "-q", "origin", "HEAD:refs/heads/main"]);
	const parent = git(work, ["rev-parse", "HEAD"]).trim();
	git(work, ["switch", "-q", "-c", "reviewed"]);
	const path = kind === "high" ? "src/land.ts" : "reviewed.txt";
	writeFileSync(join(work, path), kind === "high" ? "// reviewed land authority change\n" : "low path reviewed change\n");
	git(work, ["add", "--", path]);
	git(work, ["commit", "-m", `feat(land): reviewed ${kind} path change [test]`, "-m", `Bead: ${bead}`]);
	const reviewed = git(work, ["rev-parse", "HEAD"]).trim();
	git(work, ["switch", "-q", "main"]);
	const diff = git(work, ["diff", "--full-index", "--binary", parent, reviewed, "--"]);
	const digest = createHash("sha256").update(diff, "utf8").digest("hex");
	const fakeBin = join(scratch, `glass-bin-${id}`);
	mkdirSync(fakeBin);
	writeOvnfs(fakeBin);
	const copyRoot = join(scratch, `glass-co-${id}`);
	mkdirSync(copyRoot);
	const hold = [{ agent: "DarkFern", path, exclusive: true, remaining_seconds: 3600 }];
	return { bead, work, reviewed, digest, fakeBin, hold, env: { OVNFS_COPY_ROOT: copyRoot } };
}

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

async function breakGlassLand(h: Harness, fixture: GlassFixture) {
	h.registerTracker(fixture.work, [fixture.bead]);
	const env = commandEnvironment(fixture.work, fixture.hold, { amDir: fixture.fakeBin, gitEnv: fixture.env });
	env.PIPELINE_BR = join(h.bin, "br");
	return landIn(fixture.work, env, [["--exact-parent", fixture.reviewed], ["--apply", true], ["--yes", true]]);
}

function setComments(h: Harness, bead: string, assignee: string, comments: { author: string; text: string }[]): void {
	const file = h.beadFile(bead);
	const rows = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>[];
	rows[0]!.assignee = assignee;
	rows[0]!.comments = comments;
	writeFileSync(file, JSON.stringify(rows));
}

function errorCode(result: { errors?: readonly { code?: string }[] }): string | undefined {
	return result.errors?.[0]?.code;
}

test("control: a HIGH-path land with a non-author APPROVE naming the exact diff digest publishes", async () => {
	const bead = `kit-lg-hi-${globalThis.fixtureNumber}`;
	const h = await makeHarness();
	h.mkBead(bead, { status: "open", assignee: "AuthorSeat" });
	const fixture = setup(bead, "high");
	setComments(h, bead, "AuthorSeat", [{ author: "ReviewerSeat", text: `APPROVE ReviewerSeat ${fixture.reviewed.slice(0, 12)} ${fixture.digest}` }]);
	const result = await breakGlassLand(h, fixture);
	expect(result.code, JSON.stringify(result)).toBe(0);
	expect((result.data as { overall?: string }).overall).toBe("PUSHED");
	expect(remoteHead(fixture.work)).toBe(fixture.reviewed);
});

test("control: a LOW-path land without any approval publishes unchanged", async () => {
	const bead = `kit-lg-lo-${globalThis.fixtureNumber}`;
	const h = await makeHarness();
	h.mkBead(bead, { status: "open", assignee: "AuthorSeat" });
	const fixture = setup(bead, "low");
	const result = await breakGlassLand(h, fixture);
	expect(result.code, JSON.stringify(result)).toBe(0);
	expect((result.data as { overall?: string }).overall).toBe("PUSHED");
	expect(remoteHead(fixture.work)).toBe(fixture.reviewed);
});

test("control: an unreviewed HIGH-path land refuses LAND_REVIEW_REQUIRED with nothing published", async () => {
	const bead = `kit-lg-no-${globalThis.fixtureNumber}`;
	const h = await makeHarness();
	h.mkBead(bead, { status: "open", assignee: "AuthorSeat" });
	const fixture = setup(bead, "high");
	const before = remoteHead(fixture.work);
	const result = await breakGlassLand(h, fixture);
	expect(result.code, JSON.stringify(result)).toBe(1);
	expect(errorCode(result)).toBe("LAND_REVIEW_REQUIRED");
	expect(JSON.stringify(result.errors)).toContain("src/land.ts");
	expect(JSON.stringify(result.errors)).toContain(fixture.digest);
	expect(remoteHead(fixture.work)).toBe(before);
});

test("stale or self approval refuses LAND_REVIEW_REQUIRED", async () => {
	const bead = `kit-lg-bad-${globalThis.fixtureNumber}`;
	const h = await makeHarness();
	h.mkBead(bead, { status: "open", assignee: "AuthorSeat" });
	const fixture = setup(bead, "high");
	const before = remoteHead(fixture.work);
	// Stale: the APPROVE names another diff digest than the candidate's exact bytes.
	setComments(h, bead, "AuthorSeat", [{ author: "ReviewerSeat", text: `APPROVE ReviewerSeat ${fixture.reviewed.slice(0, 12)} ${"0".repeat(64)}` }]);
	const stale = await breakGlassLand(h, fixture);
	expect(stale.code, JSON.stringify(stale)).toBe(1);
	expect(errorCode(stale)).toBe("LAND_REVIEW_REQUIRED");
	expect(remoteHead(fixture.work)).toBe(before);
	// Self: the exact digest is named, but the reviewer is the bead's author/assignee.
	setComments(h, bead, "AuthorSeat", [{ author: "AuthorSeat", text: `APPROVE AuthorSeat ${fixture.reviewed.slice(0, 12)} ${fixture.digest}` }]);
	const self = await breakGlassLand(h, fixture);
	expect(self.code, JSON.stringify(self)).toBe(1);
	expect(errorCode(self)).toBe("LAND_REVIEW_REQUIRED");
	expect(remoteHead(fixture.work)).toBe(before);
});
