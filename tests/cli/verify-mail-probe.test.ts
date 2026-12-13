/** AMPROBE1 (ompkit-yc1am): neither `omp-kit verify` nor the br pane shim asks Agent Mail who a seat is. */
import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import type * as Verify from "../../src/verify.ts";
import { run } from "../../src/kitlib/run.ts";
import { ownedTmp, type OwnedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { fixturePycachePrefix } from "./lib/fixture-pycache.ts";
import { fakeBr, inReview, installFixtureIdentity, repo, restoreFixtureIdentity } from "./verify-fixture.ts";

// The planted box (scripts/plant-parent.sh) points VERIFY_MODULE at the parent's verify module.
const { verifyBead } = (await import(process.env.VERIFY_MODULE ?? "../../src/verify.ts")) as typeof Verify;

const root = resolve(import.meta.dir, "../..");
const decoder = new TextDecoder();
const SEAT = "NeverRegistered";
const scratches: OwnedTmp[] = [];

beforeAll(installFixtureIdentity);
afterAll(() => {
	restoreFixtureIdentity();
	for (const scratch of scratches) scratch.cleanup();
});

/** A scratch dir under this checkout's var/agent-tmp, so the shim's fixture scope can own it. */
function scratchDir(label: string): string {
	const scratchRoot = join(root, "var/agent-tmp");
	mkdirSync(scratchRoot, { recursive: true });
	const scratch = ownedTmp(label, { root: scratchRoot });
	scratches.push(scratch);
	return scratch.path;
}

/** An `am` that records every invocation and answers `agents show` the way the mailbox answers a seat it never
 * registered, so a caller that still asks is both recorded and refused. */
function recordingAm(home: string): { bin: string; env: Record<string, string>; calls: () => string[] } {
	const bin = join(home, "am-bin"), log = join(home, "am-calls.log");
	mkdirSync(bin);
	writeFileSync(join(bin, "am"), [
		"#!/bin/sh",
		"printf '%s\\n' \"$*\" >> \"$AMPROBE_AM_LOG\"",
		"case \"$1:$2\" in",
		"\tagents:show) printf '%s\\n' '{\"error\":{\"type\":\"AGENT_NOT_FOUND\",\"message\":\"Agent not found in project\"}}' >&2; exit 1 ;;",
		"esac",
		"exit 2",
		"",
	].join("\n"), { mode: 0o755 });
	return { bin, env: { AMPROBE_AM_LOG: log }, calls: () => existsSync(log) ? readFileSync(log, "utf8").split("\n").filter(Boolean) : [] };
}

test("AMPROBE1 verify: a dry run through a shim-mediated br replays for a seat the mailbox never registered and runs no am", async () => {
	const { dir, sha } = await repo("amprobe");
	const br = fakeBr(inReview("- [ ] [a] [build] `sh scripts/t.sh` -> 16 pass 0 fail"));
	const am = recordingAm(scratchDir("amprobe-verify"));
	const result = await verifyBead({ bead: "kit-1", exportSha: sha, repo: dir, actor: SEAT, dryRun: true,
		env: { ...br.env, ...am.env, PATH: `${am.bin}${delimiter}${br.env.PATH ?? ""}` } });
	expect(am.calls()).toEqual([]);
	// The result a registered verifier got before: the box is replayed and nothing is written.
	expect({ code: result.code, replays: result.replays.map(replay => [replay.letter, replay.pass]) }).toEqual({ code: "DRY_RUN", replays: [["a", true]] });
	expect(br.acts()).toEqual([]);
}, fixtureDeadlineS(120) * 1_000);

/** The candidate shim as the pane SEAT, ahead of a backend `br` that records its arguments. The tracker is the scratch
 * dir's own. `owned` declares this checkout as the caller workspace, so the tracker is an owned native fixture; otherwise
 * the scratch dir is the declared workspace and the tracker is a fleet tracker, as in br-shim.test.ts's lease fixtures. */
function shimFixture(label: string, owned: boolean, implicit = false) {
	const home = scratchDir(label);
	const am = recordingAm(home);
	const boardLog = join(home, "board-calls.log");
	const verdicts = [".beads/issues.jsonl", ".beads/beads.db"].map(path => ({ path, covered: false, conflicts: [] }));
	writeFileSync(join(am.bin, "omp-kit"), `#!/bin/sh
[ "$1" = reservations ] || exit 2
printf '%s\\n' "$*" >> "$AMPROBE_BOARD_LOG"
printf '%s\\n' '${JSON.stringify({ ok: true, data: { overall: "OK", verdicts } })}'
`, { mode: 0o755 });
	mkdirSync(join(home, ".beads"));
	const backend = join(home, "backend-br"), backendLog = join(home, "backend-calls.log");
	writeFileSync(backend, "#!/bin/sh\nprintf '%s\\n' \"$*\" >> \"$AMPROBE_BR_LOG\"\n", { mode: 0o755 });
	// The implicit case is the fresh-gate export: scratch under var/agent-tmp, no declared
	// workspace. Bind .owner to this tree so the walk admits it, then omit OMP_KIT_CASE_CWD.
	if (implicit) writeFileSync(join(home, ".owner"), readFileSync(join(home, ".owner"), "utf8").replace(/^repo=.*$/m, `repo=${realpathSync(root)}`));
	const env: Record<string, string> = { ...am.env, PATH: `${am.bin}${delimiter}${process.env.PATH ?? "/usr/bin:/bin"}`, HOME: home, TMPDIR: home,
		XDG_STATE_HOME: join(home, "state"), BR_REAL: backend, PYTHONPYCACHEPREFIX: fixturePycachePrefix(),
		AGENT_NAME: SEAT, AMPROBE_BR_LOG: backendLog, AMPROBE_BOARD_LOG: boardLog };
	if (!implicit) env.OMP_KIT_CASE_CWD = owned ? root : home;
	return {
		home, am, db: join(home, ".beads/beads.db"),
		board: () => existsSync(boardLog) ? readFileSync(boardLog, "utf8").trimEnd().split("\n") : [],
		backend: () => existsSync(backendLog) ? readFileSync(backendLog, "utf8").split("\n").filter(Boolean) : [],
		async write(args: string[]) {
			const result = await run(["/bin/sh", join(root, "scripts/br-shim.sh"), ...args], { cwd: home, env, deadline_s: fixtureDeadlineS(30), max_output_bytes: 1024 * 1024 });
			return { rc: result.rc, output: decoder.decode(result.stdout) + decoder.decode(result.stderr) };
		},
	};
}

test("AMPROBE1 shim: a pane's write to an owned native fixture reaches br and runs no am", async () => {
	const f = shimFixture("amprobe-fixture", true);
	const written = await f.write(["--db", f.db, "update", "fx-1", "--add-label", "probe"]);
	expect(written.rc, written.output).toBe(0);
	expect(f.am.calls()).toEqual([]);
	expect(f.board()).toEqual([]);
	expect(f.backend()).toEqual([`--db ${f.db} update fx-1 --add-label probe`]);
}, fixtureDeadlineS(60) * 1_000);

test("AMPROBE1 shim: a fleet tracker write takes Board custody and uses the native actor without am", async () => {
	const f = shimFixture("amprobe-fleet", false);
	const written = await f.write(["--db", f.db, "label", "add", "fx-1", "probe"]);
	expect(written.rc, written.output).toBe(0);
	expect(f.am.calls()).toEqual([]);
	expect(f.board()).toEqual([`reservations --project ${f.home} --path .beads/issues.jsonl --path .beads/beads.db --json`]);
	expect(f.backend()).toEqual([`--db ${f.db} label add fx-1 probe --actor ${SEAT}`]);
}, fixtureDeadlineS(60) * 1_000);

test("AMPROBE1 shim: an implicit owned fixture keeps fleet policy and never asks who the pane is", async () => {
	const f = shimFixture("amprobe-implicit", true, true);
	const written = await f.write(["--db", f.db, "label", "add", "fx-1", "probe"]);
	expect(written.rc, written.output).toBe(0);
	expect(f.am.calls()).toEqual([]);
	expect(f.board()).toEqual([`reservations --project ${f.home} --path .beads/issues.jsonl --path .beads/beads.db --json`]);
	expect(f.backend()).toEqual([`--db ${f.db} label add fx-1 probe --actor ${SEAT}`]);
}, fixtureDeadlineS(60) * 1_000);
