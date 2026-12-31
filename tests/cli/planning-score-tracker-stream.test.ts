import { afterAll, expect, test } from "bun:test";
import { closeSync, mkdirSync, openSync, readFileSync, symlinkSync, writeFileSync, writeSync } from "node:fs";
import { join, resolve } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";
const api = (await import(process.env.PLANNING_SCORE_MODULE ?? "../../src/planning-score.ts")) as typeof import("../../src/planning-score.ts");
afterAll(cleanupAllOwnedTmp);

const repoRoot = resolve(import.meta.dir, "../..");
const scratchRoot = join(repoRoot, "var", "agent-tmp");
mkdirSync(scratchRoot, { recursive: true });
const scratch = ownedTmp("planning-score-tracker-stream-test", { root: scratchRoot }).path;
const decoder = new TextDecoder();

function fixture(label: string): string {
	const path = join(scratch, label);
	mkdirSync(path, { recursive: true });
	return path;
}
// TRACKERSTREAM1 (ompkit-1ra0d.254): tracker reads must stream JSONL lines instead of
// holding the whole export, while preserving malformed, oversize, symlink and history refusals.
function trackerRoot(label: string): string {
	const root = fixture(label);
	mkdirSync(join(root, ".beads"), { recursive: true });
	return root;
}
function writeTrackerText(root: string, text: string): string {
	const path = join(root, ".beads", "issues.jsonl");
	writeFileSync(path, text);
	return path;
}
function writeTrackerRows(root: string, rows: readonly Record<string, unknown>[]): string {
	return writeTrackerText(root, rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
}
function writeRepeatedTrackerLine(root: string, line: string, count: number): string {
	const path = writeTrackerText(root, "");
	const fd = openSync(path, "w");
	try {
		const payload = Buffer.from(line, "utf8");
		for (let i = 0; i < count; i++) writeSync(fd, payload);
	} finally { closeSync(fd); }
	return path;
}
function trackerGit(label: string, floorS = 60) {
	const root = trackerRoot(label);
	const env = { ...process.env, GIT_CEILING_DIRECTORIES: scratch };
	const git = (args: string[]): string => {
		const result = runFixture(["git", ...args], { cwd: root, env, floor_s: floorS });
		expect(result.rc, decoder.decode(result.stderr)).toBe(0);
		return decoder.decode(result.stdout).trim();
	};
	git(["init", "--quiet"]);
	git(["config", "user.name", "Tracker Fixture"]);
	git(["config", "user.email", "tracker-fixture@example.invalid"]);
	return { root, git };
}
function commitTracker(git: (args: string[]) => string, message: string): string {
	git(["add", "-A"]);
	git(["commit", "--quiet", "-m", message]);
	return git(["rev-parse", "HEAD"]);
}

test("TRACKERSTREAM1 reads JSONL rows across chunk boundaries, UTF-8 and blank lines", () => {
	const root = trackerRoot("tracker-stream-boundary");
	const prefix = '{"id":"utf8-boundary","description":"';
	const pad = 65_535 - Buffer.byteLength(prefix);
	const rows = [
		{ id: "utf8-boundary", description: "a".repeat(pad) + "é".repeat(45_000) },
		{ id: "ascii-span", description: "b".repeat(140_000) },
		{ id: "final-no-newline", description: "done" },
	];
	writeTrackerText(root, "\n  \n" + JSON.stringify(rows[0]) + "\n\n" + JSON.stringify(rows[1]) + "\n" + JSON.stringify(rows[2]));
	expect(api.readIssues(root)).toEqual(rows);
});

test("TRACKERSTREAM1 refuses malformed tracker rows", () => {
	const cases: Array<[string, string]> = [
		["bad-json", '{"id":"ok"}\n{broken}\n'],
		["non-object", '{"id":"ok"}\n42\n'],
		["array-row", '{"id":"ok"}\n[]\n'],
	];
	for (const [label, text] of cases) {
		const root = trackerRoot("tracker-malformed-" + label);
		writeTrackerText(root, text);
		expect(api.readIssues(root), label).toBeNull();
	}
});

test("TRACKERSTREAM1 refuses symlink, directory and missing trackers", () => {
	const target = trackerRoot("tracker-target");
	writeTrackerRows(target, [{ id: "target", description: "readable" }]);
	const linked = trackerRoot("tracker-symlink");
	symlinkSync(join(target, ".beads", "issues.jsonl"), join(linked, ".beads", "issues.jsonl"));
	expect(api.readIssues(linked)).toBeNull();
	const directory = fixture("tracker-directory");
	mkdirSync(join(directory, ".beads", "issues.jsonl"), { recursive: true });
	expect(api.readIssues(directory)).toBeNull();
	expect(api.readIssues(fixture("tracker-missing"))).toBeNull();
});

test("TRACKERSTREAM1 rejects a line over the 64MiB line bound", () => {
	const root = trackerRoot("tracker-oversize");
	const fd = openSync(join(root, ".beads", "issues.jsonl"), "w");
	try {
		writeSync(fd, '{"id":"oversize","description":"');
		const block = Buffer.alloc(1024 * 1024, 0x61);
		const total = 64 * 1024 * 1024 + 1;
		for (let written = 0; written < total;) {
			const size = Math.min(block.length, total - written);
			writeSync(fd, block, 0, size);
			written += size;
		}
		writeSync(fd, '"}\n');
	} finally { closeSync(fd); }
	expect(api.readIssues(root)).toBeNull();
}, fixtureDeadlineS(60) * 1000);

test("TRACKERSTREAM1 reads a tracker larger than the old 64MiB full-file cap", () => {
	const root = trackerRoot("tracker-large");
	const prefix = '{"id":"large","description":"';
	const suffix = '"}';
	const payload = prefix + "x".repeat(1024 * 1024 - Buffer.byteLength(prefix) - Buffer.byteLength(suffix) - 1) + suffix + "\n";
	const count = 66;
	expect(Buffer.byteLength(payload) * count).toBeGreaterThan(64 * 1024 * 1024);
	writeRepeatedTrackerLine(root, payload, count);
	const rows = api.readIssues(root);
	expect(rows).not.toBeNull();
	expect(rows).toHaveLength(count);
	expect(rows?.[0]).toMatchObject({ id: "large" });
	expect(rows?.[count - 1]).toMatchObject({ id: "large" });
}, fixtureDeadlineS(120) * 1000);

test("TRACKERSTREAM1 reads exact tracker bytes at each commit and refuses malformed or missing history", () => {
	const { root, git } = trackerGit("tracker-git-history");
	const firstRows = [{ id: "first", description: "initial" }];
	writeTrackerRows(root, firstRows);
	const first = commitTracker(git, "first tracker [test]");
	writeTrackerText(root, '{"id":"first"}\n{"id":\n');
	const malformed = commitTracker(git, "malformed tracker [test]");
	const laterRows = [{ id: "later-1" }, { id: "later-2" }];
	writeTrackerRows(root, laterRows);
	const later = commitTracker(git, "later tracker [test]");
	git(["rm", "--quiet", ".beads/issues.jsonl"]);
	const removed = commitTracker(git, "removed tracker [test]");
	expect(api.readIssuesAtCommit(root, first)).toEqual(firstRows);
	expect(api.readIssuesAtCommit(root, malformed)).toBeNull();
	expect(api.readIssuesAtCommit(root, later)).toEqual(laterRows);
	expect(api.readIssuesAtCommit(root, removed)).toBeNull();
	expect(api.readIssuesAtCommit(root, "--all")).toBeNull();
	expect(api.readIssuesAtCommit(root, "missing-revision")).toBeNull();
}, fixtureDeadlineS(60) * 1000);

test("TRACKERSTREAM1 reads a historical tracker larger than 64MiB from git", () => {
	const { root, git } = trackerGit("tracker-git-large", 120);
	const prefix = '{"id":"large-history","description":"';
	const suffix = '"}';
	const payload = prefix + "y".repeat(1024 * 1024 - Buffer.byteLength(prefix) - Buffer.byteLength(suffix) - 1) + suffix + "\n";
	const count = 66;
	expect(Buffer.byteLength(payload) * count).toBeGreaterThan(64 * 1024 * 1024);
	writeRepeatedTrackerLine(root, payload, count);
	const sha = commitTracker(git, "large historical tracker [test]");
	const rows = api.readIssuesAtCommit(root, sha);
	expect(rows).not.toBeNull();
	expect(rows).toHaveLength(count);
	expect(rows?.[0]).toMatchObject({ id: "large-history" });
}, fixtureDeadlineS(180) * 1000);

test("TRACKERSTREAM1 successor commit binds landed streaming fix", () => {
	expect(typeof api.readIssues).toBe("function");
	expect(typeof api.readIssuesAtCommit).toBe("function");
	const changelog = resolve(repoRoot, process.env.TRACKERSTREAM_CHANGELOG ?? "changelog.d/1ra0d.254.x12.md");
	const text = readFileSync(changelog, "utf8");
	expect(text).toContain("TRACKERSTREAM1");
	expect(text).toContain("15a12383c288a3c42e9479fafe8b1b81c73c9c2f");
	expect(text).toMatch(/^Bead:\s*ompkit-1ra0d\.254\.12\s*$/m);
});
