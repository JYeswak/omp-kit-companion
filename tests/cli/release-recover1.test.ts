import { afterAll, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";
afterAll(cleanupAllOwnedTmp);

const ROOT = join(import.meta.dir, "..", "..");
const REUSE = join(ROOT, "scripts", "release_reuse.py");
const VERSION = "9.8.76";
const TAG = `v${VERSION}`;
const SOURCE = "0123456789abcdef0123456789abcdef01234567";
const BASE = "v9.8.75";
const PLATFORMS = ["darwin-arm64-none", "linux-arm64-gnu", "linux-x64-gnu"] as const;
const asset = (platform: string) => `omp-kit-v${VERSION}-${platform}.tar.gz`;
const sha = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");

/* R1RECOVER1 [a,b]: the pre-tag checkpoint freezes the exact signed bytes, notes and permit; the resume check
   accepts only those bytes, so a coherent replacement index with matching replacement archives is refused. The
   creation state binds one native run id and one draft id, append-only, and a published index that differs from
   the frozen one is refused before the hosted readback can pass. No network: every byte is local. */
type Fixture = {
	work: string;
	dist: string;
	checkpoint: string;
	state: string;
	notes: string;
	permit: string;
	key: string;
	index: string;
	cleanup(): void;
	rewrite(mutate: (files: { index: Record<string, unknown>; archives: Map<string, Buffer>; notes: string }) => void): void;
};

function fixture(): Fixture {
	const scratch = ownedTmp("r1recover1");
	const work = scratch.path;
	const dist = join(work, "dist");
	mkdirSync(dist);
	const notes = join(work, "release-notes.md");
	const permit = join(work, "permit.json");
	const key = join(work, "cache-key-v1.pem");
	const checkpoint = join(work, "r1-checkpoint.json");
	const state = join(work, "r1-creation-state.jsonl");
	writeFileSync(notes, `## v${VERSION}\n\n- exact checkpointed notes\n`);
	writeFileSync(permit, JSON.stringify({ cadence: "allow", floor: "pass", product_beads: 3 }) + "\n");
	writeFileSync(key, "-----BEGIN PUBLIC KEY-----\nfixture\n-----END PUBLIC KEY-----\n");
	const index: Record<string, unknown> = {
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
			const row = (index.assets as Record<string, Record<string, unknown>>)[platform];
			row.sha256 = sha(bytes);
			row.bytes = bytes.length;
		}
		writeFileSync(join(dist, "release-index.json"), JSON.stringify(index, null, 2) + "\n");
		sums.unshift(`${sha(readFileSync(join(dist, "release-index.json")))}  release-index.json`);
		writeFileSync(join(dist, "SHA256SUMS"), sums.join("\n") + "\n");
	};
	write();
	return {
		work, dist, checkpoint, state, notes, permit, key, index: join(dist, "release-index.json"),
		cleanup: () => scratch.cleanup(),
		rewrite: mutate => { mutate({ index, archives, notes: readFileSync(notes, "utf8") }); write(); },
	};
}

function reuse(f: Fixture, args: string[]) {
	const result = runFixture(["python3", REUSE, ...args], {
		cwd: ROOT, env: { ...process.env, TMPDIR: f.work }, floor_s: 30,
	});
	return { rc: result.rc, output: new TextDecoder().decode(result.stdout) + new TextDecoder().decode(result.stderr) };
}

function checkpoint(f: Fixture, output = f.checkpoint) {
	return reuse(f, ["release-checkpoint", "--repository", "o/r", "--version", VERSION, "--tag", TAG, "--base-tag", BASE,
		"--source-sha", SOURCE, "--dist", f.dist, "--index", f.index, "--notes", f.notes, "--permit", f.permit,
		"--verify-key-v1", f.key, "--output", output]);
}

function resumeCheck(f: Fixture) {
	return reuse(f, ["verify-checkpoint", "--checkpoint", f.checkpoint, "--dist", f.dist, "--notes", f.notes, "--tag", TAG]);
}

function creationCheck(f: Fixture, runId: string, draftId: string) {
	return reuse(f, ["verify-creation-state", "--checkpoint", f.checkpoint, "--digest", sha(readFileSync(f.checkpoint)),
		"--state", f.state, "--run-id", runId, "--draft-id", draftId, "--index", f.index]);
}

test("R1RECOVER1 control: the checkpoint freezes every asset, the notes and the permit with their digests", () => {
	const f = fixture();
	try {
		const made = checkpoint(f);
		expect({ rc: made.rc, output: made.output }).toEqual({ rc: 0, output: "" });
		const frozen = JSON.parse(readFileSync(f.checkpoint, "utf8"));
		expect(frozen.operation).toEqual({ repository: "o/r", version: VERSION, tag: TAG, source_sha: SOURCE, base_tag: BASE });
		expect(frozen.assets.map((row: { name: string }) => row.name).sort())
			.toEqual(["SHA256SUMS", "release-index.json", ...PLATFORMS.map(asset)].sort());
		for (const row of frozen.assets)
			expect(row.sha256, row.name).toBe(sha(readFileSync(join(f.dist, row.name))));
		expect(frozen.notes.sha256).toBe(sha(readFileSync(f.notes)));
		expect(frozen.permit.sha256).toBe(sha(readFileSync(f.permit)));
		expect(frozen.verify_key).toEqual({ name: "cache-key-v1.pem", sha256: sha(readFileSync(f.key)) });
		// A resume reuses exactly those bytes.
		expect(resumeCheck(f).rc).toBe(0);
	} finally { f.cleanup(); }
}, fixtureDeadlineS(60) * 1_000);

test("R1RECOVER1 planted: a coherent replacement index with matching replacement archives is refused by the frozen digests", () => {
	const f = fixture();
	try {
		expect(checkpoint(f).rc).toBe(0);
		f.rewrite(({ archives }) => {
			for (const platform of PLATFORMS) archives.set(platform, Buffer.from(`replacement archive for ${platform}\n`));
		});
		const resumed = resumeCheck(f);
		expect(resumed.rc, resumed.output).toBe(4);
		expect(resumed.output).toContain("differs from the checkpointed");
	} finally { f.cleanup(); }
}, fixtureDeadlineS(60) * 1_000);

test("R1RECOVER1 planted: notes or an archive edited after the checkpoint are refused before any upload", () => {
	const f = fixture();
	try {
		expect(checkpoint(f).rc).toBe(0);
		writeFileSync(f.notes, readFileSync(f.notes, "utf8").replace("exact", "rewritten"));
		const notes = resumeCheck(f);
		expect(notes.rc, notes.output).toBe(4);
		expect(notes.output).toContain("resume notes differ");
		writeFileSync(f.notes, `## v${VERSION}\n\n- exact checkpointed notes\n`);
		expect(resumeCheck(f).rc).toBe(0);
		writeFileSync(join(f.dist, asset("linux-x64-gnu")), "tampered");
		const archive = resumeCheck(f);
		expect(archive.rc, archive.output).toBe(4);
		expect(archive.output).toContain("differs from the checkpointed bytes");
	} finally { f.cleanup(); }
}, fixtureDeadlineS(60) * 1_000);

test("R1RECOVER1 control: one run id and one draft id bind the creation state; a replacement index is refused", () => {
	const f = fixture();
	try {
		expect(checkpoint(f).rc).toBe(0);
		expect(reuse(f, ["bind-draft", "--tag", TAG, "--draft-id", "478979952", "--state", f.state]).rc).toBe(0);
		expect(reuse(f, ["bind-draft", "--tag", TAG, "--draft-id", "999999999", "--state", f.state]).rc).toBe(0);
		expect(readFileSync(f.state, "utf8").trim().split("\n").length).toBe(2);
		// Two draft rows are not one exact operation: the append-only record cannot be rewritten to pick one.
		const twoDrafts = creationCheck(f, "49016216849", "478979952");
		expect(twoDrafts.rc, twoDrafts.output).toBe(4);
		expect(twoDrafts.output).toContain("exactly one dispatch and one draft");
	} finally { f.cleanup(); }
}, fixtureDeadlineS(60) * 1_000);

test("R1RECOVER1 planted: an unknown run id, another tag's draft, or a published index differing from the checkpoint refuse", () => {
	const f = fixture();
	try {
		expect(checkpoint(f).rc).toBe(0);
		const dispatch = reuse(f, ["dispatch-run-id", "--repository", "o/r", "--ref", TAG, "--version", VERSION,
			"--base-tag", BASE, "--state", f.state]);
		// No network in the fixture: `gh` is not stubbed, so the native dispatch refuses without writing state.
		expect(dispatch.rc).not.toBe(0);
		expect(existsSync(f.state)).toBe(false);
		// Plant the exact rows the real call would append, then check what the reader accepts.
		writeFileSync(f.state, [
			JSON.stringify({ base_tag: BASE, kind: "dispatch", ref: TAG, run_id: "49016216849", version: VERSION }),
			JSON.stringify({ draft_id: "478979952", kind: "draft", tag: TAG }),
		].join("\n") + "\n");
		expect(creationCheck(f, "49016216849", "478979952").rc).toBe(0);
		const otherRun = creationCheck(f, "49016216850", "478979952");
		expect(otherRun.rc).toBe(4);
		expect(otherRun.output).toContain("does not bind this exact run");
		// A coherent replacement index shipped into the draft: same identity, so only the frozen digest can tell
		// it apart from the original, and it is not the checkpointed index.
		f.rewrite(({ index }) => { (index.assets as Record<string, Record<string, unknown>>)["linux-x64-gnu"].track = "minimum"; });
		const replaced = creationCheck(f, "49016216849", "478979952");
		expect(replaced.rc, replaced.output).toBe(4);
		expect(replaced.output).toContain("not the checkpointed index");
	} finally { f.cleanup(); }
}, fixtureDeadlineS(120) * 1_000);