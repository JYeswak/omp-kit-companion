import { afterAll, expect, test } from "bun:test";
import { chmodSync, copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { cleanupAllOwnedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";
import { ROOT, decode, fixture, originMain, publishEvidence } from "./release-fixture.ts";
import type { Fixture } from "./release-fixture.ts";
afterAll(cleanupAllOwnedTmp);

// ADVANCERACE1 (ompkit-4ym6p): the post-cut version advance fails whenever a land arrives mid-run,
// so the train stalls between cuts. The advance prepared at the pre-run tip, then reproduced the
// change from the published source; any post-tag drift on an advance path (a fragment edited after
// the cut, a stamped line) made the two diffs differ and the run refused
// NEXT_VERSION_REPRODUCTION_MISMATCH, even when the mid-run land itself touched nothing the advance
// owns. The fix pins the independent reproduction to the advance's own parent: both runs prepare the
// same base with the same tools, so a mid-run land is owned after the compare by the second
// re-parent (disjoint paths) or a named NEXT_VERSION_MAIN_MOVED refusal (overlap).
//
// The planted run executes this file against the parent commit's release-local.sh
// (RELEASE_LOCAL_SCRIPT), where the reproduction is still source-based and this scenario refuses.

// The script under test; the helper travels with it so a planted run mixes no generations.
const script = resolve(process.env.RELEASE_LOCAL_SCRIPT ?? join(ROOT, "scripts/release-local.sh"));
const helper = join(dirname(script), "next-version-advance.sh");

/** Published v1.2.4 with post-tag drift on an advance path, plus a conveyor that lands one disjoint commit mid-gate. */
function setupMidRunLand(label: string) {
	const f = fixture(label, "1.2.4");
	const source = f.git(f.repo, "rev-parse", "HEAD");
	f.git(f.repo, "tag", "v1.2.4", source);
	f.git(f.repo, "push", "-q", "origin", "v1.2.4");
	// Post-tag drift on an advance path: the shipped fragment gains an entry after the cut.
	// The parent's source-based reproduction folds the fragment without this entry and mismatches.
	const shipped = join(f.repo, "changelog.d/shipped.md");
	writeFileSync(shipped, `${readFileSync(shipped, "utf8").trimEnd()}\n\n- Post-tag drift.\n`);
	f.git(f.repo, "add", ".");
	f.git(f.repo, "commit", "-qm", "post-tag fragment drift");
	f.git(f.repo, "push", "-q", "origin", "main");
	publishEvidence(f);
	f.env.AGENT_NAME = "fixture";
	// The conveyor: the clone's pre-commit hook lands one disjoint commit on hosted main mid-gate.
	writeFileSync(join(f.repo, "scripts/install-commit-msg-bead.sh"), `#!/bin/sh
mkdir -p "$1/.git/hooks"
cat >"$1/.git/hooks/pre-commit" <<'HOOK'
#!/bin/sh
set -e
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_PREFIX
if [ -f "${f.work}/conveyor.done" ]; then exit 0; fi
touch "${f.work}/conveyor.done"
rm -rf "${f.work}/conveyor"
git clone -q "${f.origin}" "${f.work}/conveyor"
cd "${f.work}/conveyor" || exit 1
git -c user.name=conveyor -c user.email=conveyor@example.invalid config user.name conveyor
echo "conveyor bead 1" >conveyor-1.txt
git add -A
git -c user.name=conveyor -c user.email=conveyor@example.invalid commit -qm "conveyor landed 1"
git push -q origin HEAD:refs/heads/main
HOOK
chmod +x "$1/.git/hooks/pre-commit"
`);
	writeFileSync(join(f.repo, "scripts/install-pre-push-gate.sh"), "#!/bin/sh\nexit 0\n");
	copyFileSync(script, join(f.repo, "scripts/release-local.sh"));
	copyFileSync(helper, join(f.repo, "scripts/next-version-advance.sh"));
	f.git(f.repo, "add", "scripts");
	f.git(f.repo, "commit", "-qm", "advance tooling");
	f.git(f.repo, "push", "-q", "origin", "main");
	const log = join(f.work, "land.log");
	writeFileSync(join(f.work, "bin/land-stub"), `#!/bin/sh
printf '%s\\t%s\\n' "$PWD" "$*" >>"${log}"
exit 97
`);
	chmodSync(join(f.work, "bin/land-stub"), 0o755);
	f.env.RELEASE_LAND_CMD = join(f.work, "bin/land-stub");
	f.env.RELEASE_RESERVE_CMD = "true";
	f.env.RELEASE_RELEASE_CMD = "true";
	const prLog = join(f.work, "pr.log");
	writeFileSync(join(f.work, "bin/pr-stub"), `#!/bin/sh
printf '%s\\t%s\\t%s\\n' "$PWD" "$(git rev-parse HEAD)" "$*" >>"${prLog}"
printf '{"ok":true,"data":{"overall":"PUSHED","sha":"%s","pr":{"number":1,"url":"https://example.invalid/advance/1"}}}\\n' "$(git rev-parse HEAD)"
`);
	chmodSync(join(f.work, "bin/pr-stub"), 0o755);
	f.env.RELEASE_PR_CMD = join(f.work, "bin/pr-stub");
	return { f, source, log, prLog, before: originMain(f) };
}


function expectAdvancePending(result: { rc: number; stdout: Uint8Array; stderr: Uint8Array }, f: Fixture, prLog: string, log: string, before: string) {
	const output = decode(result.stdout) + decode(result.stderr);
	expect(result.rc, output).toBe(3);
	// The conveyor landed mid-gate, so the advance re-parented instead of refusing.
	expect(output).toContain("NEXT_VERSION_REPARENTED");
	expect(output).toContain("next-version reproduction matches");
	expect(output).toContain("NEXT_VERSION_PR_PENDING https://example.invalid/advance/1");
	expect(output).not.toContain("REPRODUCTION_MISMATCH");
	expect(output).not.toContain("NEXT_VERSION_MAIN_MOVED");
	const prCalls = readFileSync(prLog, "utf8").split("\n").filter(Boolean);
	expect(prCalls).toHaveLength(1);
	const parts = prCalls[0]?.split("\t") ?? [];
	expect(parts).toHaveLength(3);
	const [where, head, args] = parts;
	if (typeof head !== "string" || typeof args !== "string") throw new Error("PR log line carries no commit");
	expect(where).not.toBe(f.repo);
	expect(head).toMatch(/^[0-9a-f]{40}$/);
	expect(args).toContain("--bead ompkit-d8qic");
	expect(args).toContain("--slug next-version-1.2.5");
	// The advance names its re-parented commit, and the PR carries exactly that commit.
	const reparented = output.split("\n").map((line) => line.match(/NEXT_VERSION_REPARENTED: [0-9a-f]+ -> ([0-9a-f]+)/)?.[1]).find(Boolean);
	expect(reparented).toBe(head);
	expect(f.git(f.repo, "show", "-s", "--format=%s", head)).toMatch(/^chore\(release\): next version 1\.2\.5 /);
	expect(f.git(f.repo, "show", `${head}:package.json`)).toContain('"version": "1.2.5"');
	// The pending step never pushes and never lands: hosted main carries only the conveyor's land.
	try {
		expect(readFileSync(log, "utf8").split("\n").filter(Boolean)).toEqual([]);
	} catch (error) {
		// No land call wrote the log: the pending step never lands. Tolerate ONLY an absent log (ENOENT):
		// a bare catch also swallowed this expect's own failure, so a land call that DID write the log
		// passed the "never pushes and never lands" box.
		const absent = error !== null && typeof error === "object" && "code" in error && error.code === "ENOENT";
		if (!absent) throw error;
	}
	expect(originMain(f)).not.toBe(before);
	expect(f.git(f.origin, "log", "-1", "--format=%s", "refs/heads/main")).toMatch(/^conveyor landed /);
	expect(f.git(f.origin, "show", "refs/heads/main:package.json")).toContain('"version": "1.2.4"');
	return { output, head };
}

test("advance race: a land arriving mid-advance does not fail the advance (mid-run land)", () => {
	const { f, prLog, log, before } = setupMidRunLand("advance-race-mid-run-land");
	// The shipped hosted-main advance entry: what the default publish tail and autocut both start.
	const result = runFixture(["bash", join(f.repo, "scripts/release-local.sh"), "--advance-only", "--fresh-main", "--version", "1.2.4"],
		{ cwd: f.repo, env: f.env, floor_s: 240 });
	expectAdvancePending(result, f, prLog, log, before);
}, fixtureDeadlineS(240) * 1_000);

test("advance race: the parent incident reproduces, then lands on the re-parented tip (parent reproduction)", () => {
	const { f, source, prLog, log, before } = setupMidRunLand("advance-race-parent-reproduction");
	const result = runFixture(["bash", join(f.repo, "scripts/release-local.sh"), "--advance-only", "--fresh-main", "--version", "1.2.4"],
		{ cwd: f.repo, env: f.env, floor_s: 240 });
	const { head } = expectAdvancePending(result, f, prLog, log, before);
	// The precondition that broke the parent: the advance parent carries post-tag drift on an
	// advance path, so a source-based reproduction (parent behavior) cannot match this commit.
	const parent = f.git(f.repo, "rev-parse", `${head}^`);
	expect(f.git(f.repo, "diff", "--name-only", source, parent, "--", "changelog.d/shipped.md")).toContain("changelog.d/shipped.md");
}, fixtureDeadlineS(240) * 1_000);
