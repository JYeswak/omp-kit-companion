import { expect } from "bun:test";
import { appendFileSync, chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDiskObservation } from "./fixture-process.ts";
import { command, fixture, git, registerPushCheck, remoteHead, repoRoot, scratch } from "./private-index-land.helpers.ts";

/** LANDSIBLING1 (ompkit-1ra0d.218.2): a fake ovnfs that models `new --name N --rev R` as a full copy of the calling
 * repository (hooks, config and refs included, as the real checkout carries them) detached at R, and `rm N`.
 * LANDIDENT1: real `new --rev` starts tracked files at R and leaves the source's uncommitted bytes behind, so the
 * copy discards its own dirty tracked bytes (never the source's) before detaching. */
function writeExactParentOvnfs(fakeBin: string): void {
	const script = [
		"#!/bin/sh",
		'printf "%s\\n" "$*" >> "$OVNFS_CALL_LOG"',
		'case "$1" in',
		"  new)",
		'    shift; name=""; rev=""',
		'    while [ $# -gt 0 ]; do case "$1" in --name) name="$2"; shift 2 ;; --rev) rev="$2"; shift 2 ;; *) shift ;; esac; done',
		'    if [ -n "$OVNFS_REF_LOG" ]; then git -C "$PWD" for-each-ref --format="%(refname)" refs/omp-kit/land-candidates > "$OVNFS_REF_LOG"; fi',
		'    dest="$OVNFS_COPY_ROOT/$name"',
		'    if [ -e "$dest" ]; then printf "checkout %s exists\\n" "$name" >&2; exit 1; fi',
		'    cp -R "$PWD" "$dest" || exit 1',
		'    git -C "$dest" -c core.hooksPath=/dev/null checkout -q -f --detach "$rev" || exit 1',
		'    printf "%s\\n" "$dest" ;;',
		"  snap)",
		'    if [ "${SNAP_FAIL:-0}" = 1 ]; then printf "snap refused\\n" >&2; exit 1; fi',
		'    printf "snap-%s\\n" "$2" ;;',
		"  ls)",
		'    printf "["; sep=""; for d in "$OVNFS_COPY_ROOT"/*; do [ -d "$d" ] || continue; name=$(basename "$d"); printf \'%s{"name":"%s","path":"%s","source":"%s","dirty":false}\' "$sep" "$name" "$d" "$PWD"; sep=","; done; printf "]\\n" ;;',
		"  rm)",
		'    rm -rf "$OVNFS_COPY_ROOT/$2" ;;',
		"  *) exit 2 ;;",
		"esac",
		"",
	].join("\n");
	writeFileSync(join(fakeBin, "ovnfs"), script);
	chmodSync(join(fakeBin, "ovnfs"), 0o755);
}

const PLANTED_SECRET = "PLANTED_SECRET_TOKEN";

/** The production on-main member plus a pre-push secret scan of exactly the range git is about to push. */
function installOnMainAndRangeScan(work: string): void {
	const hooks = join(work, ".git", "hooks");
	writeFileSync(join(hooks, "pre-push-on-main"), readFileSync(join(repoRoot, "scripts", "check-pushed-on-main.sh")), { mode: 0o755 });
	writeFileSync(join(hooks, "pre-push"), [
		"#!/bin/sh",
		'input=$(cat)',
		'printf "%s\\n" "$input" | sh "$(dirname "$0")/pre-push-on-main" || exit $?',
		'printf "%s\\n" "$input" | while read -r lref lsha rref rsha; do',
		'  case "$lsha" in *[!0]*) ;; *) continue ;; esac',
		'  range="$lsha"; case "$rsha" in *[!0]*) range="$rsha..$lsha" ;; esac',
		`  if git log -p --format= "$range" | grep -q ${PLANTED_SECRET}; then printf 'range-scan: REFUSED planted secret in %s\\n' "$range" >&2; exit 5; fi`,
		"done",
		"",
	].join("\n"), { mode: 0o755 });
}

export type ExactParentSetup = { work: string; fakeBin: string; bare: string; base: string; reviewed: string; held: string[]; calls: string; copyRoot: string; env: Record<string, string>; hold: unknown[] };

/** The companion's scripts/fresh-gate.sh stand-in: logs its arguments when asked, then runs `body` ($2 is the candidate). */
export function writeExactParentGate(work: string, body: string, log: string | null = null): void {
	mkdirSync(join(work, "scripts"), { recursive: true });
	const record = log === null ? "" : `printf '%s\\n' "$*" >> ${JSON.stringify(log)}\n`;
	writeFileSync(join(work, "scripts", "fresh-gate.sh"), `#!/bin/sh\n${record}${body}\n`);
}

/** Local main holds two unpushed commits; the reviewed commit is built directly on the origin tip on a side branch. */
export function exactParentSetup(secretIn: "reviewed" | "held" | null = null, baseGate: string | null = null, pushCheck?: string): ExactParentSetup {
	const { work, fakeBin } = fixture();
	installOnMainAndRangeScan(work);
	writeExactParentGate(work, `printf 'FRESH-GATE: GREEN commit=%s\\n' "$2"`);
	writeExactParentOvnfs(fakeBin);
	if (baseGate === null) {
		// Default: the parent ships no gate of its own (the fixture seed's real one is removed and pushed), so land falls back to
		// the working tree's stand-in written above.
		git(work, ["rm", "-qf", "--ignore-unmatch", "--", "scripts/fresh-gate.sh"]);
		git(work, ["commit", "--allow-empty", "-m", "feat(gate): the parent ships no gate [test]"]);
		git(work, ["-c", "core.hooksPath=/dev/null", "push", "-q", "origin", "HEAD:refs/heads/main"]);
		writeExactParentGate(work, `printf 'FRESH-GATE: GREEN commit=%s\\n' "$2"`);
		// The stand-in is deliberately untracked (the parent ships no gate). Exclude it the way the template excludes
		// var/agent-tmp: a private checkout copied from this tree must stay clean, or land snapshots it before removal.
		appendFileSync(join(work, ".git", "info", "exclude"), "scripts/fresh-gate.sh\n");
	} else {
		// LANDGATE2: the parent ships its own gate (committed and pushed); a test may then leave a different copy in the working tree.
		writeExactParentGate(work, baseGate);
		git(work, ["add", "--", "scripts/fresh-gate.sh"]);
		git(work, ["commit", "-m", "feat(gate): the parent's own gate [test]"]);
		git(work, ["-c", "core.hooksPath=/dev/null", "push", "-q", "origin", "HEAD:refs/heads/main"]);
	}
	if (pushCheck !== undefined) registerPushCheck(work, pushCheck);
	const bare = git(work, ["remote", "get-url", "origin"]).trim();
	const base = remoteHead(work);
	const id = globalThis.fixtureNumber++;
	const copyRoot = join(scratch, `exact-parent-co-${id}`);
	mkdirSync(copyRoot, { recursive: true });
	const calls = join(scratch, `exact-parent-calls-${id}.log`);
	writeFileSync(calls, "");
	git(work, ["switch", "-q", "-c", "reviewed"]);
	writeFileSync(join(work, "reviewed.txt"), secretIn === "reviewed" ? `${PLANTED_SECRET}=reviewed\n` : "reviewed bytes\n");
	git(work, ["add", "--", "reviewed.txt"]);
	git(work, ["commit", "-m", "feat(land): reviewed exact-parent commit [test]"]);
	const reviewed = git(work, ["rev-parse", "HEAD"]).trim();
	git(work, ["switch", "-q", "main"]);
	const held: string[] = [];
	for (const n of [1, 2]) {
		writeFileSync(join(work, `held-${n}.txt`), secretIn === "held" && n === 1 ? `${PLANTED_SECRET}=held\n` : `held ${n}\n`);
		git(work, ["add", "--", `held-${n}.txt`]);
		git(work, ["commit", "-m", `held ${n} [test]`]);
		held.push(git(work, ["rev-parse", "HEAD"]).trim());
	}
	return {
		work, fakeBin, bare, base, reviewed, held, calls, copyRoot,
		env: { ...fixtureDiskObservation(work), OVNFS_CALL_LOG: calls, OVNFS_COPY_ROOT: copyRoot },
		hold: [{ agent: "DarkFern", path: "reviewed.txt", exclusive: true, remaining_seconds: 3600 }],
	};
}

export function exactParentRun(setup: ExactParentSetup, sha: string, extraEnv: Record<string, string> = {}) {
	return command(setup.work, ["--exact-parent", sha, "--apply", "--yes"], setup.hold, { amDir: setup.fakeBin, gitEnv: { ...setup.env, ...extraEnv } });
}

export function expectUnpublished(setup: ExactParentSetup, sha: string): void {
	expect(() => git(setup.bare, ["cat-file", "-e", `${sha}^{commit}`])).toThrow();
}
