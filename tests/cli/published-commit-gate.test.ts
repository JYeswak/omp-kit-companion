import { expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { run } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";

const base = ownedTmp("published-commit-gate-test").path;
const cliPath = join(import.meta.dir, "..", "..", "src", "cli.ts");

async function runOk(args: string[], cwd: string): Promise<string> {
	const result = await run(args, { cwd, deadline_s: 60 });
	if (result.rc !== 0) throw new Error(`${args.join(" ")} -> ${result.rc}: ${new TextDecoder().decode(result.stderr)}`);
	return new TextDecoder().decode(result.stdout).trim();
}

async function makeRepo(root = base): Promise<{ dir: string; sha: string; env: Record<string, string>; marker: string }> {
	const dir = join(root, "repo");
	mkdirSync(dir, { recursive: true });
	await runOk(["git", "init", "-q"], dir);
	await runOk(["git", "-c", "user.name=test", "-c", "user.email=test@example.test", "commit", "-q", "--allow-empty", "-m", "root [test]"], dir);

	const origin = join(root, "origin.git");
	await runOk(["git", "init", "--bare", "-q", origin], root);
	await runOk(["git", "remote", "add", "origin", origin], dir);
	await runOk(["git", "push", "-q", "origin", "HEAD:main"], dir);

	const marker = join(root, "replayed.marker");
	mkdirSync(join(dir, "scripts"), { recursive: true });
	writeFileSync(join(dir, "scripts", "replay.sh"), "#!/bin/sh\nprintf 'replayed' > \"$PUBLICATION_REPLAY_MARKER\"\nprintf 'replay ok\\n'\n");
	chmodSync(join(dir, "scripts", "replay.sh"), 0o755);
	await runOk(["git", "add", "scripts/replay.sh"], dir);
	await runOk(["git", "-c", "user.name=test", "-c", "user.email=test@example.test", "commit", "-q", "-m", "unpublished replay fixture [test]"], dir);
	const sha = await runOk(["git", "rev-parse", "HEAD"], dir);

	const bin = join(root, "bin");
	mkdirSync(bin, { recursive: true });
	const bead = {
		id: "kit-1",
		status: "in_review",
		assignee: "Author",
		updated_at: "2026-11-01T00:00:00Z",
		labels: [],
		acceptance_criteria: "- [ ] [a] [build] `sh scripts/replay.sh` -> replay ok",
	};
	writeFileSync(join(bin, "br"), `#!/bin/sh\nif [ \"$1\" = show ]; then printf '%s' '${JSON.stringify([bead])}'; exit 0; fi\nexit 0\n`);
	chmodSync(join(bin, "br"), 0o755);
	return { dir, sha, marker, env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}`, PUBLICATION_REPLAY_MARKER: marker } };
}

test("omp-kit verify refuses an unpublished export before replay and admits it after publish", async () => {
	const { dir, sha, marker, env } = await makeRepo();
	const args = (exportSha: string) => [
		"bun", "run",
		...(process.env.PUBLISH_GATE_MUTATION_PRELOAD ? ["--preload", process.env.PUBLISH_GATE_MUTATION_PRELOAD] : []),
		"--silent", cliPath, "verify", "kit-1", "--export", exportSha, "--project", dir, "--actor", "Peer", "--lesson", "publication fixture", "--dry-run", "--json",
	];

	const missingSha = "0".repeat(40);
	const missing = await run(args(missingSha), { cwd: base, deadline_s: 60, env });
	const unknown = JSON.parse(new TextDecoder().decode(missing.stdout)) as { data: { overall: string; replays: unknown[]; acts: unknown[] } };
	expect({ overall: unknown.data.overall, replayed: existsSync(marker) }).toEqual({ overall: "UNKNOWN", replayed: false });
	expect(unknown.data.replays).toEqual([]);
	expect(unknown.data.acts).toEqual([]);

	const refused = await run(args(sha), { cwd: base, deadline_s: 60, env });
	const refusal = JSON.parse(new TextDecoder().decode(refused.stdout)) as { data: { overall: string; log: string; replays: unknown[]; acts: unknown[] } };
	expect({ overall: refusal.data.overall, replayed: existsSync(marker) }).toEqual({ overall: "NOT_PUBLISHED", replayed: false });
	expect(refusal.data.log).toContain(sha.slice(0, 7));
	expect(refusal.data.log).toContain("git_converge.py --push");
	expect(refusal.data.replays).toEqual([]);
	expect(refusal.data.acts).toEqual([]);

	await runOk(["git", "push", "-q", "origin", "HEAD:main"], dir);
	const admitted = await run(args(sha), { cwd: base, deadline_s: 60, env });
	expect(admitted.rc).toBe(0);
	const result = JSON.parse(new TextDecoder().decode(admitted.stdout)) as { data: { overall: string; replays: { pass: boolean | null }[] } };
	expect(result.data.overall).toBe("DRY_RUN");
	expect(result.data.replays.map(replay => replay.pass)).toEqual([true]);
	expect(readFileSync(marker, "utf8")).toBe("replayed");

	unlinkSync(marker);
	await runOk(["git", "remote", "set-url", "origin", join(base, "missing-origin.git")], dir);
	const fetchFailure = await run(args(sha), { cwd: base, deadline_s: 60, env });
	const fetchUnknown = JSON.parse(new TextDecoder().decode(fetchFailure.stdout)) as { data: { overall: string; replays: unknown[]; acts: unknown[] } };
	expect({ overall: fetchUnknown.data.overall, replayed: existsSync(marker) }).toEqual({ overall: "UNKNOWN", replayed: false });
	expect(fetchUnknown.data.replays).toEqual([]);
	expect(fetchUnknown.data.acts).toEqual([]);
}, 60_000);

test("VERIFYFETCHDIAG1 preserves UNKNOWN and classifies exact-ref lock and incomplete capture without exposing child output", async () => {
	const root = join(base, "fetch-diagnostic");
	const { dir, sha, env, marker } = await makeRepo(root);
	const realGit = Bun.which("git");
	if (realGit === null) throw new Error("Git is required for the publication fixture");
	// Advance the bare repo from its side; newer Git can update a local tracking ref even on a push by path.
	const origin = join(root, "origin.git");
	await runOk(["git", "fetch", "--no-tags", dir, "HEAD:refs/heads/main"], origin);
	expect(await runOk(["git", "rev-parse", "refs/heads/main"], origin)).toBe(sha);
	expect(await runOk(["git", "rev-parse", "refs/remotes/origin/main"], dir)).not.toBe(sha);
	const decoder = new TextDecoder();
	const verify = async (extra: Record<string, string> = {}) => {
		const result = await runFixtureAsync([process.execPath, "run", "--no-env-file", "--config=/dev/null", "--silent",
			cliPath, "verify", "kit-1", "--export", sha, "--project", dir, "--actor", "Peer", "--lesson",
			"publication diagnostic fixture", "--dry-run", "--json"],
		{ cwd: root, env: { ...env, LC_ALL: "C", ...extra }, floor_s: 15 });
		return { rc: result.rc, stderr: decoder.decode(result.stderr),
			json: JSON.parse(decoder.decode(result.stdout)) as {
				data: { overall: string; log: string; replays: { pass: boolean }[]; acts: unknown[] };
			} };
	};
	const refLock = join(dir, ".git", "refs", "remotes", "origin", "main.lock");
	writeFileSync(refLock, "");
	try {
		const locked = await verify();
		expect(locked.rc).toBe(2);
		expect(locked.json.data).toMatchObject({ overall: "UNKNOWN", replays: [], acts: [] });
		expect(locked.json.data.log).toContain("fresh origin/main fetch failed: origin/main tracking ref could not be locked");
		expect(existsSync(marker)).toBe(false);
	} finally {
		unlinkSync(refLock);
	}
	const admitted = await verify();
	expect(admitted.rc).toBe(0);
	expect(admitted.json.data).toMatchObject({ overall: "DRY_RUN", replays: [{ pass: true }] });
	expect(readFileSync(marker, "utf8")).toBe("replayed");
	unlinkSync(marker);

	const sentinel = "fixture-credential-never-return-in-diagnostics";
	writeFileSync(join(root, "bin", "git"), `#!/bin/sh
if [ "$1" = -C ] && [ "$3" = fetch ] && [ "$4" = --no-tags ]; then
	printf '%s\\n' "$FETCH_FIXTURE_SENTINEL" >&2
	printf '%17000s\\n' '' >&2
	exit 0
fi
exec "$FETCH_FIXTURE_GIT" "$@"
`, { mode: 0o700 });
	const incomplete = await verify({ FETCH_FIXTURE_GIT: realGit, FETCH_FIXTURE_SENTINEL: sentinel });
	expect(incomplete.rc).toBe(2);
	expect(incomplete.json.data).toMatchObject({ overall: "UNKNOWN", replays: [], acts: [] });
	expect(incomplete.json.data.log).toContain("fresh origin/main fetch failed: output exceeded capture limit");
	expect(JSON.stringify(incomplete)).not.toContain(sentinel);
	expect(existsSync(marker)).toBe(false);
}, fixtureDeadlineS(60) * 1_000);

test("PUBANYREF1: a candidate published only on a wip branch is admitted, because that is the only ref the push guard allows", async () => {
	const root = join(base, "any-ref");
	const { dir, sha, marker, env } = await makeRepo(root);
	const verify = async () => {
		const result = await run([
			"bun", "run", "--silent", cliPath, "verify", "kit-1", "--export", sha, "--project", dir,
			"--actor", "Peer", "--lesson", "wip publication fixture", "--dry-run", "--json",
		], { cwd: base, deadline_s: 60, env });
		const json = JSON.parse(new TextDecoder().decode(result.stdout)) as { data: { overall: string; log: string } };
		return { rc: result.rc, overall: json.data.overall, log: json.data.log };
	};

	// Unpushed: still refused, so the widening cannot admit local-only bytes.
	const local = await verify();
	expect({ rc: local.rc, overall: local.overall, replayed: existsSync(marker) })
		.toEqual({ rc: 2, overall: "NOT_PUBLISHED", replayed: false });
	expect(local.log).toContain("not reachable from any freshly fetched remote branch");

	// Pushed to a wip branch only - the single ref BRANCHGUARD1 permits - and admitted.
	await runOk(["git", "push", "-q", "origin", "HEAD:refs/heads/wip/peer/any-ref"], dir);
	const published = await verify();
	expect({ rc: published.rc, overall: published.overall }).toEqual({ rc: 0, overall: "DRY_RUN" });
	expect(readFileSync(marker, "utf8")).toBe("replayed");

	// The refusal case still holds for a commit on no ref at all, even after another branch exists.
	unlinkSync(marker);
	// The identity is supplied per invocation, as makeRepo already does for its own commits: git
	// auto-detects an author from the host when none is configured (macOS does, a bare Ubuntu
	// runner does not), so relying on it makes this case pass here and fail there with
	// "Author identity unknown". Same fixture, same bytes, both hosts.
	await runOk(["git", "-c", "user.name=test", "-c", "user.email=test@example.test", "commit", "-q", "--allow-empty", "-m", "unpushed sibling [test]"], dir);
	const sibling = await runOk(["git", "rev-parse", "HEAD"], dir);
	const result = await run([
		"bun", "run", "--silent", cliPath, "verify", "kit-1", "--export", sibling, "--project", dir,
		"--actor", "Peer", "--lesson", "wip publication fixture", "--dry-run", "--json",
	], { cwd: base, deadline_s: 60, env });
	const json = JSON.parse(new TextDecoder().decode(result.stdout)) as { data: { overall: string } };
	expect({ rc: result.rc, overall: json.data.overall, replayed: existsSync(marker) })
		.toEqual({ rc: 2, overall: "NOT_PUBLISHED", replayed: false });
}, 120_000);

test("PUBANYREF1 prune: a branch deleted on the remote stops publishing its commits", async () => {
	const root = join(base, "any-ref-prune");
	const { dir, sha, marker, env } = await makeRepo(root);
	const verify = async () => {
		const result = await run([
			"bun", "run", "--silent", cliPath, "verify", "kit-1", "--export", sha, "--project", dir,
			"--actor", "Peer", "--lesson", "prune fixture", "--dry-run", "--json",
		], { cwd: base, deadline_s: 60, env });
		const json = JSON.parse(new TextDecoder().decode(result.stdout)) as { data: { overall: string } };
		return { rc: result.rc, overall: json.data.overall };
	};

	await runOk(["git", "push", "-q", "origin", "HEAD:refs/heads/wip/peer/gone"], dir);
	expect(await verify()).toEqual({ rc: 0, overall: "DRY_RUN" });
	expect(readFileSync(marker, "utf8")).toBe("replayed");
	unlinkSync(marker);

	// Delete it on the SERVER, without the clone observing it: a push --delete would also drop the
	// local tracking ref, so only a server-side delete leaves the state that --prune exists to fix.
	await runOk(["git", "--git-dir", join(root, "origin.git"), "update-ref", "-d", "refs/heads/wip/peer/gone"], root);
	expect(await runOk(["git", "--git-dir", join(root, "origin.git"), "for-each-ref", "refs/heads/"], root)).not.toContain("wip/peer/gone");
	// The clone's own tracking ref must still exist here, or the fixture would not exercise the case.
	expect(await runOk(["git", "for-each-ref", "--format=%(refname)", "refs/remotes/origin/wip/"], dir)).toContain("refs/remotes/origin/wip/peer/gone");
	expect(await verify()).toEqual({ rc: 2, overall: "NOT_PUBLISHED" });
	expect(existsSync(marker)).toBe(false);
}, 120_000);

test("planted negative: removing the ancestry check makes the unpublished regression fail", async () => {
	const helperPath = join(import.meta.dir, "..", "..", "extensions", "kit-published-commit.ts");
	const helperSource = readFileSync(helperPath, "utf8");
	const needle = 'const ancestor = await runPublicationGit(["merge-base", "--is-ancestor", commit.out, tip.out]);';
	if (!helperSource.includes(needle)) throw new Error("published-commit mutation site changed");

	const mutationDir = join(base, "mutation");
	mkdirSync(mutationDir, { recursive: true });
	const preloadPath = join(mutationDir, "disable-ancestry-check.ts");
	const markerPath = join(mutationDir, "mutant-loaded");
	writeFileSync(preloadPath, `
import { readFileSync, writeFileSync } from "node:fs";
const helperPath = ${JSON.stringify(helperPath)};
const markerPath = ${JSON.stringify(markerPath)};
const needle = ${JSON.stringify(needle)};
Bun.plugin({
	name: "published-commit-ancestry-mutation",
	setup(builder) {
		builder.onLoad({ filter: /kit-published-commit\\.ts$/ }, () => {
			const source = readFileSync(helperPath, "utf8");
			if (!source.includes(needle)) throw new Error("published-commit mutation site changed");
			writeFileSync(markerPath, "ancestry-check-removed");
			return {
				contents: source.replace(needle, 'const ancestor = { rc: 0, out: "", failed: false };'),
				loader: "ts",
			};
		});
	},
});
`);

	const testPath = join(import.meta.dir, "published-commit-gate.test.ts");
	const result = await run([
		"bun", "test", "--timeout", "60000", "--test-name-pattern",
		"omp-kit verify refuses an unpublished export before replay and admits it after publish",
		testPath,
	], {
		cwd: join(import.meta.dir, "..", ".."),
		deadline_s: 90,
		env: {
			...process.env,
			PUBLISH_GATE_MUTATION_PRELOAD: preloadPath,
		},
	});
	const output = `${new TextDecoder().decode(result.stdout)}\n${new TextDecoder().decode(result.stderr)}`;
	expect(result.rc).toBe(1);
	if (!existsSync(markerPath)) throw new Error(output);
	expect(output).toContain("NOT_PUBLISHED");
	expect(output).toContain("DRY_RUN");
}, 90_000);
