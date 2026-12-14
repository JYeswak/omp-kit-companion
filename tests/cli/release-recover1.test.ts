import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture, runFixtureAsync } from "./fixture-process.ts";
afterAll(cleanupAllOwnedTmp);

const ROOT = join(import.meta.dir, "..", "..");
const REUSE = join(ROOT, "scripts", "release_reuse.py");
const VERSION = "9.8.76";
const TAG = `v${VERSION}`;
const SOURCE = "0123456789abcdef0123456789abcdef01234567";
const BASE = "v9.8.75";
const REPO = "JYeswak/omp-kit-companion";
const PLATFORMS = ["darwin-arm64-none", "linux-arm64-gnu", "linux-x64-gnu"] as const;
const asset = (platform: string) => `omp-kit-v${VERSION}-${platform}.tar.gz`;
const sha = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");

/* R1RECOVER1: pure validators only. The checkpoint freezes the exact signed bytes, notes and permit before the tag;
   a resume re-derives them and must equal the frozen file byte for byte; the creation check binds one run and one
   draft to the checkpoint digest as the operation id. Nothing here spawns a process or opens a socket, and no `gh`
   is reachable from this file, real or fake. */
type Fixture = {
	work: string;
	dist: string;
	checkpoint: string;
	state: string;
	notes: string;
	permit: string;
	index: string;
	cleanup(): void;
	rewrite(mutate: (files: { index: Record<string, any>; archives: Map<string, Buffer> }) => void): void;
};

function fixture(): Fixture {
	const scratch = ownedTmp("r1recover1");
	const work = scratch.path;
	const dist = join(work, "dist");
	mkdirSync(dist);
	const notes = join(work, "release-notes.md");
	const permit = join(work, "permit.json");
	const checkpoint = join(work, "r1-checkpoint.json");
	const state = join(work, "r1-creation-state.jsonl");
	writeFileSync(notes, `## v${VERSION}\n\n- exact checkpointed notes\n`);
	writeFileSync(permit, JSON.stringify({ cadence: "allow", floor: "pass", product_beads: 3 }) + "\n");
	const index: Record<string, any> = {
		schema_version: 1, version: VERSION, source_tag: TAG,
		assets: Object.fromEntries(PLATFORMS.map(platform => [platform, {
			filename: asset(platform), sha256: "", bytes: 0, track: "certified", platform,
		}])),
	};
	const archives = new Map<string, Buffer>();
	const write = () => {
		const sums: string[] = [];
		for (const platform of PLATFORMS) {
			const bytes = archives.get(platform) ?? Buffer.from(`signed archive for ${platform} at ${SOURCE}\n`);
			archives.set(platform, bytes);
			const name = asset(platform);
			writeFileSync(join(dist, name), bytes);
			sums.push(`${sha(bytes)}  ${name}`);
			const row = index.assets[platform];
			row.sha256 = sha(bytes);
			row.bytes = bytes.length;
		}
		writeFileSync(join(dist, "release-index.json"), JSON.stringify(index, null, 2) + "\n");
		sums.unshift(`${sha(readFileSync(join(dist, "release-index.json")))}  release-index.json`);
		writeFileSync(join(dist, "SHA256SUMS"), sums.join("\n") + "\n");
	};
	write();
	return {
		work, dist, checkpoint, state, notes, permit, index: join(dist, "release-index.json"),
		cleanup: () => scratch.cleanup(),
		rewrite: mutate => { mutate({ index, archives }); write(); },
	};
}

function reuse(f: Fixture, args: string[]) {
	const result = runFixture(["python3", REUSE, ...args], {
		cwd: ROOT, env: { ...process.env, TMPDIR: f.work }, floor_s: 30,
	});
	return { rc: result.rc, output: new TextDecoder().decode(result.stdout) + new TextDecoder().decode(result.stderr) };
}

function checkpointArgs(f: Fixture, output = f.checkpoint) {
	return ["release-checkpoint", "--repository", REPO, "--version", VERSION, "--tag", TAG, "--base-tag", BASE,
		"--source-sha", SOURCE, "--dist", f.dist, "--index", f.index, "--notes", f.notes, "--permit", f.permit,
		"--output", output];
}

function resumeCheck(f: Fixture) {
	return reuse(f, ["verify-checkpoint", "--checkpoint", f.checkpoint, "--dist", f.dist, "--notes", f.notes,
		"--permit", f.permit, "--tag", TAG]);
}

function creationCheck(f: Fixture, runId: string, draftId: string, digest = sha(readFileSync(f.checkpoint))) {
	return reuse(f, ["verify-creation-state", "--checkpoint", f.checkpoint, "--digest", digest,
		"--state", f.state, "--run-id", runId, "--draft-id", draftId, "--index", f.index]);
}

test("R1RECOVER1 control: the checkpoint freezes every canonical asset, the notes and the permit, and a resume reuses them", () => {
	const f = fixture();
	try {
		const made = reuse(f, checkpointArgs(f));
		expect({ rc: made.rc, output: made.output }).toEqual({ rc: 0, output: `CHECKPOINT=${sha(readFileSync(f.checkpoint))} existing=created\n` });
		const frozen = JSON.parse(readFileSync(f.checkpoint, "utf8"));
		expect(frozen.operation).toEqual({ repository: REPO, version: VERSION, tag: TAG, source_sha: SOURCE, base_tag: BASE });
		expect(frozen.assets.map((row: { name: string }) => row.name))
			.toEqual(["SHA256SUMS", "release-index.json", ...[...PLATFORMS].map(asset)].sort());
		for (const row of frozen.assets) expect(row.sha256, row.name).toBe(sha(readFileSync(join(f.dist, row.name))));
		expect(frozen.notes.sha256).toBe(sha(readFileSync(f.notes)));
		expect(frozen.permit.sha256).toBe(sha(readFileSync(f.permit)));
		const resumed = resumeCheck(f);
		expect({ rc: resumed.rc, output: resumed.output }).toEqual({ rc: 0, output: `CHECKPOINT=${sha(readFileSync(f.checkpoint))} resumed=identical\n` });
		// Write-once: the identical second call succeeds and rewrites nothing.
		const again = reuse(f, checkpointArgs(f));
		expect({ rc: again.rc, output: again.output }).toEqual({ rc: 0, output: `CHECKPOINT=${sha(readFileSync(f.checkpoint))} existing=identical\n` });
	} finally { f.cleanup(); }
}, fixtureDeadlineS(120) * 1_000);

test("R1RECOVER1 planted: a coherent replacement index with matching replacement archives, a symlink, and a foreign archive name are refused", () => {
	const f = fixture();
	try {
		expect(reuse(f, checkpointArgs(f)).rc).toBe(0);
		const before = readFileSync(f.checkpoint);
		f.rewrite(({ archives }) => {
			for (const platform of PLATFORMS) archives.set(platform, Buffer.from(`replacement archive for ${platform}\n`));
		});
		const resumed = resumeCheck(f);
		expect(resumed.rc, resumed.output).toBe(4);
		expect(resumed.output).toContain("resume inputs are not the checkpointed signed bytes");
		// A later identical call cannot replace the frozen file: the frozen bytes are unchanged.
		const replaced = reuse(f, checkpointArgs(f));
		expect(replaced.rc, replaced.output).toBe(4);
		expect(replaced.output).toContain("CHECKPOINT_NOT_WRITE_ONCE");
		expect(readFileSync(f.checkpoint)).toEqual(before);
	} finally { f.cleanup(); }
}, fixtureDeadlineS(120) * 1_000);

test("R1RECOVER1 planted: an archive that is a symlink, or a name outside the canonical set, refuses before any byte is frozen", () => {
	const f = fixture();
	try {
		const outside = join(f.work, "outside.tar.gz");
		writeFileSync(outside, "not the signed bytes\n");
		rmSync(join(f.dist, asset("linux-x64-gnu")));
		symlinkSync(outside, join(f.dist, asset("linux-x64-gnu")));
		const linked = reuse(f, checkpointArgs(f));
		expect(linked.rc, linked.output).toBe(4);
		expect(existsSync(f.checkpoint)).toBe(false);
		rmSync(join(f.dist, asset("linux-x64-gnu")));
		f.rewrite(() => {});
		// A coherent index that renames the shipped archive to a different file.
		f.rewrite(({ index }) => { index.assets["linux-x64-gnu"].filename = "omp-kit-linux-x64-gnu-other.tar.gz"; });
		const renamed = reuse(f, checkpointArgs(f));
		expect(renamed.rc, renamed.output).toBe(4);
		expect(renamed.output).toContain("canonical archive name");
		expect(existsSync(f.checkpoint)).toBe(false);
	} finally { f.cleanup(); }
}, fixtureDeadlineS(120) * 1_000);

test("R1RECOVER1 planted: two processes racing the same target can never replace each other's bytes", async () => {
	const f = fixture();
	try {
		const args = checkpointArgs(f);
		// Barrier: both children wait for one file so they observe and commit at the same moment.
		const gate = join(f.work, "go");
		const child = join(f.work, "child.py");
		writeFileSync(child, [
			"import os, subprocess, sys, time",
			"gate, reuse, *rest = sys.argv[1:]",
			"while not os.path.exists(gate): time.sleep(0.001)",
			"done = subprocess.run([sys.executable, reuse, *rest], capture_output=True, text=True)",
			"sys.stdout.write(done.stdout); sys.stderr.write(done.stderr)",
			"sys.exit(done.returncode)",
			"",
		].join("\n"));
		const spawn = () => runFixtureAsync(["python3", child, gate, REUSE, ...args],
			{ cwd: ROOT, env: { ...process.env, TMPDIR: f.work }, floor_s: 60 });
		const a = spawn(), b = spawn();
		await Bun.write(gate, "go");
		const settled = await Promise.all([a, b]);
		const codes = settled.map(result => result.rc);
		const outputs = settled.map(result => new TextDecoder().decode(result.stdout));
		// Identical inputs, simultaneous: both succeed, exactly one creates and the other reports the winner's
		// identical bytes. Measured with the lock; without it the kit's own writer refuses the concurrent staging
		// and neither racer succeeds, so this pair is the predicate that makes the lock load-bearing.
		expect({ codes, statuses: outputs.map(text => (/existing=created/.test(text) ? "created" : /existing=identical/.test(text) ? "identical" : text.trim())).sort() })
			.toEqual({ codes: [0, 0], statuses: ["created", "identical"] });
		const frozen = readFileSync(f.checkpoint);
		expect(JSON.parse(frozen.toString()).operation.version).toBe(VERSION);
		// Different bytes for the same path: the loser refuses and the winner's bytes stay untouched.
		const other = join(f.work, "other-notes.md");
		writeFileSync(other, "different notes\n");
		const conflict = reuse(f, checkpointArgs(f).map(value => value === f.notes ? other : value));
		expect(conflict.rc).toBe(4);
		expect(conflict.output).toContain("CHECKPOINT_NOT_WRITE_ONCE");
		expect(conflict.output).toContain("it is never replaced");
		expect(readFileSync(f.checkpoint)).toEqual(frozen);
		// Simultaneous different writers on ONE absent target: exactly one wins, the other refuses, and the bytes
		// at the path belong to exactly one input, never to a blend or to the loser.
		const notesB = join(f.work, "notes-b.md");
		writeFileSync(notesB, "## v9.8.76\n\n- other exact notes\n");
		const shared = join(f.work, "race.json");
		const gate2 = join(f.work, "go2");
		const runA = () => runFixtureAsync(["python3", child, gate2, REUSE, ...checkpointArgs(f, shared)],
			{ cwd: ROOT, env: { ...process.env, TMPDIR: f.work }, floor_s: 60 });
		const runB = () => runFixtureAsync(["python3", child, gate2, REUSE,
			...checkpointArgs(f, shared).map(value => value === f.notes ? notesB : value)],
		{ cwd: ROOT, env: { ...process.env, TMPDIR: f.work }, floor_s: 60 });
		const c = runA(), d = runB();
		await Bun.write(gate2, "go");
		const pair = (await Promise.all([c, d])).map(result => result.rc);
		expect(pair.sort()).toEqual([0, 4]);
		const winner = JSON.parse(readFileSync(shared).toString());
		expect([sha(readFileSync(f.notes)), sha(readFileSync(notesB))]).toContain(winner.notes.sha256);
		expect(readFileSync(f.checkpoint)).toEqual(frozen);
	} finally { f.cleanup(); }
}, fixtureDeadlineS(180) * 1_000);

test("R1RECOVER1 control: one run and one draft bind the operation id; two operations over one tag cannot join", () => {
	const f = fixture();
	try {
		expect(reuse(f, checkpointArgs(f)).rc).toBe(0);
		const digest = sha(readFileSync(f.checkpoint));
		// Rows for another operation on the same version and tag, whose signed bytes differ.
		const other = join(f.work, "other-dist");
		mkdirSync(other);
		for (const name of ["SHA256SUMS", "release-index.json", ...PLATFORMS.map(asset)])
			writeFileSync(join(other, name), readFileSync(join(f.dist, name)));
		writeFileSync(join(other, asset("darwin-arm64-none")), "different darwin bytes\n");
		// A second operation's digest: same identity, different signed material.
		const otherDigest = sha(Buffer.concat([readFileSync(f.checkpoint), Buffer.from("other")]));
		writeFileSync(f.state, [
			JSON.stringify({ draft_id: "478979952", kind: "draft", operation_id: otherDigest }),
			JSON.stringify({ kind: "dispatch", operation_id: otherDigest, run_id: "49016216849" }),
		].join("\n") + "\n");
		const crossed = creationCheck(f, "49016216849", "478979952", digest);
		expect(crossed.rc, crossed.output).toBe(4);
		expect(crossed.output).toContain("does not bind this exact operation");
		writeFileSync(f.state, [
			JSON.stringify({ draft_id: "478979952", kind: "draft", operation_id: digest }),
			JSON.stringify({ kind: "dispatch", operation_id: digest, run_id: "49016216849" }),
		].join("\n") + "\n");
		expect(creationCheck(f, "49016216849", "478979952", digest).rc).toBe(0);
		const otherRun = creationCheck(f, "49016216850", "478979952", digest);
		expect(otherRun.rc, otherRun.output).toBe(4);
		expect(otherRun.output).toContain("does not bind this exact operation");
		// A coherent replacement index shipped into the draft is still not the checkpointed byte.
		f.rewrite(({ index }) => { index.assets["linux-x64-gnu"].track = "minimum"; });
		const replaced = creationCheck(f, "49016216849", "478979952", digest);
		expect(replaced.rc, replaced.output).toBe(4);
		expect(replaced.output).toContain("not the checkpointed index");
	} finally { f.cleanup(); }
}, fixtureDeadlineS(120) * 1_000);