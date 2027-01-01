/** Shared PATH-shim harness for pipeline tests: fake `br`, `vb`, `omp`, `omp-kit land/verify`, `ovnfs` so no model ever runs. */
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import { run as kitRun } from "../../src/kitlib/run.ts";
import { chmodSync, copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import type * as PipelineModule from "../../src/bead-pipeline.ts";
import type { ParsedCommand } from "../../src/cli.ts";

// The module is runtime-selected: a planted box sets PIPELINE_MODULE to the parent commit's bead-pipeline.ts (relative to this directory).
const { pipelineCommand } = (await import(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts")) as typeof PipelineModule;

export type IsolationMode = "ovnfs" | "shared";

/** Resolve the isolation mode: explicit option, else OMP_KIT_ISOLATION, else ovnfs. A value that is neither mode throws. */
export function resolveIsolationMode(explicit?: string): IsolationMode {
	const value = explicit ?? process.env["OMP_KIT_ISOLATION"];
	if (value === undefined || value === "") return "ovnfs";
	if (value === "ovnfs" || value === "shared") return value;
	throw new Error(`isolation mode must be "ovnfs" or "shared", got ${JSON.stringify(value)}`);
}

export interface Harness {
	mode: IsolationMode;
	dir: string;
	bin: string;
	repo: string;
	parent: string;
	landed: string;
	resultDir: string;
	env: Record<string, string>;
	logPath: (name: string) => string;
	beadFile: (bead: string) => string;
	registerTracker: (dir: string, ids?: string[]) => void;
	mkBead: (bead: string, opts?: { boxes?: string[]; paths?: string | null; live?: boolean; title?: string; assignee?: string | null; status?: string; plantParent?: string | null }) => void;
	setReady: (ids: string[]) => void;
	request: (sub: string, flags: Record<string, string | true>) => ParsedCommand;
	run: (sub: string, flags: Record<string, string | true>, extraEnv?: Record<string, string>) => Promise<{ code: number; data: Record<string, unknown> }>;
	calls: (name: string) => string[];
}

// The unified house form `omp-kit verify` replays. The control is red at the parent and green wherever the fake builder's
// product file is present (it appends "pipeline build" to every owned path, src/work.txt among them); it greps src/ only,
// because the red-green proof overlays the candidate's non-product paths (tests, fixtures, notes) onto the parent.
const HOUSE_BOXES = [
	"- [ ] [a] [build] first: the acceptance runs: `true` -> rc 0",
	"- [ ] [b] [build] control: the build is present: `git grep -q 'pipeline build' -- src` -> rc 0",
	"- [ ] [c] [build] planted: the planted command fails: `false` -> rc 1",
];

function sh(body: string): string {
	return `#!/bin/sh\n${body}\n`;
}

	// Hermetic git: the operator machine may carry init.templatedir hooks
	// (e.g. a commit-msg verification gate) that would refuse the fixture's
	// throwaway commits. An explicit empty hooks path rides every git call the
	// harness and its shims make, so fixtures never depend on machine config.
export async function makeHarness(opts: { mode?: IsolationMode; files?: Record<string, string>; landed?: Record<string, string>; policy?: "strict" | "gateless" } = {}): Promise<Harness> {
	const mode = resolveIsolationMode(opts.mode);
	const dir = ownedTmp("pipeline-test").path;
	const bin = join(dir, "bin");
	const work = join(dir, "work");
	const resultDir = join(dir, "results");
	const ovnfsRoot = join(dir, "ovnfs");
	mkdirSync(bin, { recursive: true });
	mkdirSync(work, { recursive: true });
	mkdirSync(resultDir, { recursive: true });
	mkdirSync(ovnfsRoot, { recursive: true });
	const emptyHooks = join(dir, "empty-hooks");
	mkdirSync(emptyHooks, { recursive: true });
	const gitNoHooks = { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.hooksPath", GIT_CONFIG_VALUE_0: emptyHooks };
	const gitEnv = (): Record<string, string> => {
		const out: Record<string, string> = {};
		for (const [key, value] of Object.entries(process.env)) if (value !== undefined) out[key] = value;
		return { ...out, ...gitNoHooks };
	};
	const gx = async (...args: string[]): Promise<void> => {
		const done = await kitRun(["git", ...args], { env: gitEnv(), deadline_s: fixtureDeadlineS(60) });
		if (done.rc !== 0) throw new Error(`fixture git ${args.join(" ")} exited ${String(done.rc)}: ${new TextDecoder().decode(done.stderr).slice(0, 200)}`);
	};

	// Fixture git repo: c1 (parent, origin/main) + dangling c2 (land target).
	const repo = join(work, "repo");
	const g = async (...args: string[]): Promise<string> => {
		const done = await kitRun(["git", ...args], { cwd: repo, env: gitEnv(), deadline_s: fixtureDeadlineS(60) });
		if (done.rc !== 0) throw new Error(`fixture git ${args.join(" ")} exited ${String(done.rc)}: ${new TextDecoder().decode(done.stderr).slice(0, 200)}`);
		return new TextDecoder().decode(done.stdout).trim();
	};
	mkdirSync(repo, { recursive: true });
	await gx("init", "-b", "main", "-q", repo);
	await gx("-C", repo, "config", "user.name", "t");
	await gx("-C", repo, "config", "user.email", "t@t");
	writeFileSync(join(repo, "work.txt"), "one\n");
	// Repo files a test needs before the parent commit (a neighbouring suite a box only reads): committed into c1.
	for (const [path, body] of Object.entries(opts.files ?? {})) {
		mkdirSync(join(repo, dirname(path)), { recursive: true });
		writeFileSync(join(repo, path), body);
	}
	await gx("-C", repo, "add", ".");
	await gx("-C", repo, "commit", "-qm", "c1");
	const parent = await g("rev-parse", "HEAD");
	mkdirSync(join(repo, "src"), { recursive: true });
	writeFileSync(join(repo, "src/work.txt"), "pipeline build\n");
	writeFileSync(join(repo, "work.txt"), "one\npipeline build\n");
	// Files the fake land's target carries beyond the parent (c2): a candidate that CREATES a file needs the landed tree
	// to hold it, exactly as a real land does, or the post-land replay cannot see it.
	for (const [path, body] of Object.entries(opts.landed ?? {})) {
		mkdirSync(join(repo, dirname(path)), { recursive: true });
		writeFileSync(join(repo, path), body);
	}
	await gx("-C", repo, "add", ".");
	await gx("-C", repo, "commit", "-qm", "c2");
	const landed = await g("rev-parse", "HEAD");
	await gx("-C", repo, "update-ref", "refs/remotes/origin/main", parent);
	await gx("-C", repo, "reset", "-q", "--hard", parent);

	const logPath = (name: string): string => join(dir, `${name}.log`);
	const beadFile = (bead: string): string => join(dir, `br-${bead}.json`);
	// Per-fixture tracker identity: the br stub walks up from its working directory for `.beads/ids`
	// and refuses (rc 3) when no tracker is found or the bead id is not listed in that tracker.
	const trackerIds = new Map<string, Set<string>>();
	const writeTrackerRegistry = (dir: string): void => {
		const ids = trackerIds.get(dir) ?? new Set<string>();
		mkdirSync(join(dir, ".beads"), { recursive: true });
		writeFileSync(join(dir, ".beads", "ids"), ids.size === 0 ? "" : `${[...ids].join("\n")}\n`);
	};
	const registerTracker = (dir: string, ids: string[] = []): void => {
		const set = trackerIds.get(dir) ?? new Set<string>();
		for (const id of ids) set.add(id);
		trackerIds.set(dir, set);
		writeTrackerRegistry(dir);
	};
	registerTracker(repo);
	if (opts.policy !== "gateless") writeFileSync(join(repo, ".beads", "policy.yaml"), readFileSync(join(import.meta.dir, "../../config/beads-policy.template.yaml"), "utf8"));

	const mkBead = (bead: string, opts: { boxes?: string[]; paths?: string | null; live?: boolean; title?: string; assignee?: string | null; status?: string; plantParent?: string | null } = {}): void => {
		registerTracker(repo, [bead]);
		const boxes = opts.boxes ?? HOUSE_BOXES;
		const pathsLine = opts.paths === null ? "" : `\npaths: ${opts.paths ?? `work.txt src/work.txt tests/work.test.txt changelog.d/${bead.split("-").at(-1)}.md`}\n`;
		// ADMITPLANT1: a build bead declares its parent module and symbol; the parent c1 holds work.txt with `one`.
		const plantLine = opts.plantParent === null ? "" : `\nplant-parent: ${opts.plantParent ?? "work.txt one"}`;
		const live = opts.live === true ? "- [ ] [z] [live] live proof: `true` -> rc 0\n" : "";
		writeFileSync(
			beadFile(bead),
			JSON.stringify([
				{
					id: bead,
					title: opts.title ?? `bead ${bead}`,
					status: opts.status ?? "open",
					assignee: opts.assignee ?? null,
					acceptance_criteria: `${boxes.join("\n")}\n${live}`,
					description: `WHAT: test bead ${bead}${plantLine}\n${pathsLine}`,
				},
			]),
		);
	};

	const setReady = (ids: string[]): void => {
		writeFileSync(join(dir, "br-ready.json"), JSON.stringify(ids.map((id) => ({ id, title: id, status: "open" }))));
	};
	setReady([]);

	// The tracker's gate and status rules, enforced like br 0.7.x does against the kit's strict policy (tests/fixtures/pipeline/br-policy.json):
	// a status change must be an allowed transition with its required fields, and `gate report --to T` must name a gated edge from the CURRENT status.
	copyFileSync(join(import.meta.dir, `../fixtures/pipeline/br-policy${opts.policy === "gateless" ? "-gateless" : ""}.json`), join(dir, "tracker-policy.json"));
	writeFileSync(join(dir, "tracker-policy.py"), `import json, os, sys
dirp, args = sys.argv[1], sys.argv[2:]
policy = json.load(open(os.path.join(dirp, "tracker-policy.json")))
def fail(rc, msg):
    sys.stderr.write(msg + "\\n"); sys.exit(rc)
def flags(rest):
    out = {}
    i = 0
    while i < len(rest):
        a = rest[i]
        if a == "--claim": out["--claim"] = "1"; i += 1
        elif a.startswith("--") and i + 1 < len(rest): out[a] = rest[i + 1]; i += 2
        else: i += 1
    return out
verb = args[0]
if verb == "update":
    bead, rest = args[1], args[2:]
    path = os.path.join(dirp, "br-%s.json" % bead)
    if not os.path.exists(path): fail(1, "Issue not found: %s" % bead)
    d = json.load(open(path)); row = d[0]
    f = flags(rest)
    actor = f.get("--actor", "")
    cur = row.get("status") or "open"
    if "--claim" in f:
        held = row.get("assignee")
        if held and held != actor: fail(4, "ASSIGNED: %s is assigned to %s" % (bead, held))
    target = f.get("--status")
    if "--claim" in f and target is None and cur == "open": target = "in_progress"
    if target is not None and not ("--claim" in f and cur == target):
        if target not in policy["statuses"]: fail(1, "Validation failed: status: unknown status '%s'" % target)
        if target not in policy["transitions"].get(cur, []): fail(1, "Validation failed: status: workflow does not allow transition '%s -> %s'" % (cur, target))
        edge = "%s -> %s" % (cur, target)
        needs = policy["required_fields"].get(edge, []) + policy["required_fields"].get(target, [])
        if "transition_comment" in needs and not f.get("--transition-comment", "").strip(): fail(1, "Validation failed: transition_comment is required for '%s'" % edge)
        if any(n.startswith("acceptance_criteria") for n in needs) and not (row.get("acceptance_criteria") or "").strip(): fail(1, "Validation failed: acceptance criteria are required for '%s'" % edge)
        gate = policy["gates"].get(edge)
        if gate is not None:
            gpath = os.path.join(dirp, "tracker-gates-%s.json" % bead)
            hist = json.load(open(gpath)) if os.path.exists(gpath) else []
            passed = len([h for h in hist if h["gate"] == "min_reviewers" and h["passed"] and h["to_status"] == target])
            if passed < gate["min_reviewers"]: fail(1, "Validation failed: gate 'min_reviewers' is not satisfied for '%s'" % edge)
        row["status"] = target
    if "--claim" in f: row["assignee"] = actor
    if "--assignee" in f: row["assignee"] = f["--assignee"] or None
    json.dump(d, open(path, "w"))
elif verb == "gate" and args[1] == "report":
    bead, rest = args[2], args[3:]
    path = os.path.join(dirp, "br-%s.json" % bead)
    if not os.path.exists(path): fail(1, "Issue not found: %s" % bead)
    forced = int(os.environ.get("GATE_REPORT_RC", "0"))
    if forced != 0: fail(forced, "gate report refused (GATE_REPORT_RC)")
    row = json.load(open(path))[0]
    f = flags(rest)
    cur = row.get("status") or "open"
    to = f.get("--to", "")
    edge = "%s -> %s" % (cur, to)
    gate = f.get("--gate", "")
    if edge not in policy["gates"] or gate not in policy["gates"][edge]:
        fail(1, "Validation failed: to: workflow does not require gate '%s' for transition '%s'" % (gate, edge))
    gpath = os.path.join(dirp, "tracker-gates-%s.json" % bead)
    hist = json.load(open(gpath)) if os.path.exists(gpath) else []
    hist.append({"gate": gate, "passed": f.get("--status") == "pass", "to_status": to, "provider": f.get("--provider", ""), "from_status": cur})
    json.dump(hist, open(gpath, "w"))
elif verb == "gate" and args[1] == "list":
    bead = args[2]
    row = json.load(open(os.path.join(dirp, "br-%s.json" % bead)))[0]
    override = os.environ.get("BR_GATE_LIST_FILE", "")
    if override and os.path.exists(override): sys.stdout.write(open(override).read()); sys.exit(0)
    gpath = os.path.join(dirp, "tracker-gates-%s.json" % bead)
    hist = json.load(open(gpath)) if os.path.exists(gpath) else []
    print(json.dumps({"issue_id": bead, "current_status": row.get("status") or "open", "history": hist, "legacy_results": [], "gated_transitions": []}))
`);

	writeFileSync(join(bin, "br"), sh(`
BR_LOG="${dir}/br.log"
ARGLINE=$(printf 'br %s\\tcwd=%s' "$*" "$PWD" | tr '\\n' '~')
printf '%s~\\n' "$ARGLINE" >> "$BR_LOG"
find_ids() {
	d="$PWD"
	while :; do
		if [ -f "$d/.beads/ids" ]; then printf '%s\\n' "$d/.beads/ids"; return 0; fi
		[ "$d" = "/" ] && return 1
		d=$(dirname "$d")
	done
}
IDS_FILE=$(find_ids) || { echo "no beads tracker at or above $PWD" >&2; exit 3; }
case "$1" in
	show|update) bead="$2";;
	comments|gate) bead="$3";;
	*) bead="";;
esac
if [ -n "$bead" ] && ! grep -Fxq "$bead" "$IDS_FILE"; then echo "Issue not found: $bead" >&2; exit 3; fi
case "$1" in
	show) f="${dir}/br-$2.json"; if [ -f "$f" ]; then cat "$f"; else echo "Issue not found: $2" >&2; exit 1; fi;;
	ready) cat "${dir}/br-ready.json";;
	update) exec python3 "${dir}/tracker-policy.py" "${dir}" "$@";;
	comments) exit 0;;
	gate) exec python3 "${dir}/tracker-policy.py" "${dir}" "$@";;
	*) exit 0;;
esac
`));

	writeFileSync(join(bin, "vb"), sh(`
{ echo "vb $*"; echo; } | tr '\\n' '~' | sed 's/~~$/~/' >> "${dir}/vb.log"; echo >> "${dir}/vb.log"
exit 0
`));

	writeFileSync(join(bin, "omp-kit"), sh(`
	{ echo "omp-kit $*"; echo; } | tr '\\n' '~' | sed 's/~~$/~/' >> "${dir}/kit.log"; echo >> "${dir}/kit.log"
	assignee_of() { python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))[0].get("assignee") or "")' "$1"; }
	case "$1 $2" in
		"preflight claim")
			bead="$3"; actor=""
			prev=""
			for a in "$@"; do if [ "$prev" = "--actor" ]; then actor="$a"; fi; prev="$a"; done
		cur=$(assignee_of "${dir}/br-\${bead}.json")
			if [ -n "$cur" ] && [ "$cur" != "$actor" ]; then echo "ASSIGNED: $bead is assigned to $cur" >&2; exit 1; fi
			exit 0;;
	"reserve "*|"reserve") exit "\${KIT_RESERVE_RC:-0}";;
	"release"*) exit 0;;
	"pr open") exec bun "\${PIPELINE_TEST_PR_CLI:?}" "$@";;
	"land "*)
		if [ "\${KIT_TEST_LAND_QUEUE:-0}" = "1" ]; then exec python3 "${dir}/land-queue.py" "$@"; fi
		if [ "\${KIT_LAND_RC:-0}" != "0" ]; then printf '%s\\n' "\${KIT_LAND_TEXT:-RED MAIN andon: main-role FAIL}"; exit "\${KIT_LAND_RC:-1}"; fi
		sha="$KIT_LANDED_SHA"
		if [ "\${KIT_TEST_LAND_EXACT:-0}" = "1" ]; then
			[ "$2" = "--exact-parent" ] || exit 2
			sha="$3"
			# Fake land publication stub: pr open's real gate already judged the candidate; simulated land push bypasses fixture hooks.
			git push --no-verify -q origin "$sha:refs/heads/main" || exit 1
		fi
		printf '{"data":{"pushed_sha":"%s"}}' "$sha";;
	"verify "*) lbl=""; act=""; par=""; prev=""; for a in "$@"; do if [ "$prev" = "--verifier-label" ]; then lbl="$a"; fi; if [ "$prev" = "--actor" ]; then act="$a"; fi; if [ "$prev" = "--verifier-parent" ]; then par="$a"; fi; prev="$a"; done; if [ -n "$lbl" ] && [ "$lbl" = "$act" ]; then echo "LABEL_IS_AUTHOR" >&2; exit 1; fi; cur=$(assignee_of "${dir}/br-$2.json"); if [ -n "$par" ] && [ -n "$cur" ] && [ "$par" = "$cur" ]; then echo "PARENT_IS_AUTHOR" >&2; exit 1; fi; echo "CLOSED"; exit 0;;
	*) exit 0;;
esac
`));

	writeFileSync(join(bin, "ovnfs"), sh(`
{ echo "ovnfs $*"; echo; } | tr '\\n' '~' | sed 's/~~$/~/' >> "${dir}/ovnfs.log"; echo >> "${dir}/ovnfs.log"
ROOT="${ovnfsRoot}"
if [ "$1" = "new" ]; then
	name=""; rev=""
	while [ $# -gt 0 ]; do case "$1" in --name) name="$2"; shift 2;; --rev) rev="$2"; shift 2;; *) shift;; esac; done
	# Real ovnfs resolves --rev in the cwd repo only: a commit that lives in another checkout is refused.
	if [ -n "$rev" ] && ! git -C "$(pwd)" rev-parse --verify -q "$rev^{commit}" >/dev/null 2>&1; then
		echo "ovnfs: cannot resolve revision \"$rev^{commit}\" in $(pwd)" >&2
		exit 1
	fi
	dest="$ROOT/$name"
	rm -rf "$dest"
	git clone -q -s "$(pwd)" "$dest" 2>/dev/null || cp -r "$(pwd)" "$dest"
	if [ -n "$rev" ]; then git -C "$dest" checkout -q "$rev" 2>/dev/null || true; fi
	git -C "$dest" rev-parse --verify HEAD > "$dest/.git/kit-fixture-base" || exit 2
	# ovnfs preserves the source origin; git clone normally points at the fixture worktree.
	if [ -n "\${PIPELINE_TEST_PR_CLI:-}" ]; then
		origin=$(git remote get-url origin) && git -C "$dest" remote set-url origin "$origin" || exit 1
	fi
	printf '%s\\n' "$dest"
	exit 0
fi
if [ "$1" = "ls" ]; then
	shift
	name=""
	for a in "$@"; do case "$a" in --json) ;; *) name="$a";; esac; done
	if [ -n "$name" ] && [ -d "$ROOT/$name" ]; then
		printf '{"checkouts":[{"name":"%s","id":"instance-%s","path":"%s","source":"%s","dirty":false,"created":"2020-01-01T00:00:00Z","touched":"2020-01-01T00:00:00Z","session":null}]}\\n' "$name" "$name" "$ROOT/$name" "$(pwd)"
	else
		printf '{"checkouts":[]}\\n'
	fi
	exit 0
fi
if [ "$1" = "diff" ]; then
	dest="$ROOT/$2"
	exec python3 - "$dest" <<'PYEOF'
import json, os, subprocess, sys
path = sys.argv[1]
base = open(os.path.join(path, ".git", "kit-fixture-base")).read().strip()
def git(*args):
    return subprocess.check_output(["git", "-C", path, *args]).decode().split("\\0")
raw = git("diff", "--name-status", "-z", "--no-renames", base, "--")
changes = [{"status": s, "path": p} for s, p in zip(raw[::2], raw[1::2]) if p]
changes.extend({"status": "A", "path": p} for p in git("ls-files", "--others", "--exclude-standard", "-z") if p)
print(json.dumps({"changes": changes}))
PYEOF
fi
if [ "$1" = "rm" ]; then
	name="$2"; shift 2
	while [ "$#" -gt 0 ]; do
		case "$1" in
			--if-id) [ "\${2-}" = "instance-$name" ] || exit 4; shift 2;;
			--if-touched) [ "\${2-}" = "2020-01-01T00:00:00Z" ] || exit 4; shift 2;;
			*) shift;;
		esac
	done
	rm -rf "$ROOT/$name"; exit 0
fi
exit 0
`));

	// Fake role runner: parses the prompt packet, acts per role, writes the result file.
	writeFileSync(join(bin, "omp"), sh(`
{ echo "omp $*"; echo; } | tr '\\n' '~' | sed 's/~~$/~/' >> "${dir}/omp.log"; echo >> "${dir}/omp.log"
if [ "$1" = "usage" ]; then
prov=""
uprev=""
for a in "$@"; do if [ "$uprev" = "--provider" ]; then prov="$a"; fi; uprev="$a"; done
if [ "\${OMP_USAGE_RC:-0}" != "0" ]; then echo "usage probe failed" >&2; exit "\${OMP_USAGE_RC:-1}"; fi
if [ -n "\${OMP_USAGE_JSON:-}" ]; then printf '%s' "$OMP_USAGE_JSON"; else printf '{"generatedAt":0,"reports":[{"provider":"%s","limits":[{"window":{"resetsAt":4102444800000},"amount":{"usedFraction":0.1}}]}]}' "$prov"; fi
exit 0
fi
if [ "\${OMP_REFUSE:-0}" = "1" ]; then echo "usage_limit_reached at provider"; exit 0; fi
prompt=""
model=""
label=""
prev=""
for a in "$@"; do
case "$a" in @*) prompt="\${a#@}";; esac
if [ "$prev" = "--model" ]; then model="$a"; fi
if [ "$prev" = "--agent-name" ]; then label="$a"; fi
prev="$a"
done
if [ -z "$prompt" ] || [ ! -f "$prompt" ]; then echo "no prompt file" >&2; exit 2; fi
export PROMPT="$prompt" OMP_LOG_MODEL="$model" OMP_LOG_LABEL="$label"
python3 - <<'PYEOF'
import json, os, subprocess
prompt = open(os.environ["PROMPT"]).read()
packet, _ = json.JSONDecoder().raw_decode(prompt.split("Packet:\\n", 1)[1])
role = packet["role"]
result_file = packet["output"]["resultFile"]
tokens = int(os.environ.get("OMP_ROLE_TOKENS", "1000"))
verdicts = {"builder": os.environ.get("OMP_BUILDER_VERDICT", "DONE"), "reviewer": os.environ.get("OMP_REVIEWER_VERDICT", "APPROVE"), "verifier": os.environ.get("OMP_VERIFIER_VERDICT", "PASS")}
# OMP_REVIEWER_VERDICTS="REWORK,APPROVE" gives the reviewers their verdicts in spawn order; the last value repeats.
if role == "reviewer" and os.environ.get("OMP_REVIEWER_VERDICTS"):
    seq = [v for v in os.environ["OMP_REVIEWER_VERDICTS"].split(",") if v]
    counter = "${dir}/reviewer-spawns.count"
    n = int(open(counter).read()) if os.path.exists(counter) else 0
    open(counter, "w").write(str(n + 1))
    verdicts["reviewer"] = seq[min(n, len(seq) - 1)]
# GATEAPPROVE1: the driver's second reviewer spawns under a seat-second-reviewer label. OMP_SECOND_FAIL=1 fails
# that spawn (exit nonzero, no result file); OMP_SECOND_VERDICT overrides its verdict; OMP_SECOND_SESSION states the
# session its result file claims (default a fixed test session, always distinct from the first reviewer's record,
# which states none). Labels without the second-reviewer infix behave exactly as before.
second = role == "reviewer" and "second-reviewer" in os.environ.get("OMP_LOG_LABEL", "")
if second and os.environ.get("OMP_SECOND_FAIL") == "1":
    import sys
    sys.stderr.write("second reviewer spawn failed (OMP_SECOND_FAIL)\\n")
    sys.exit(1)
if second and os.environ.get("OMP_SECOND_VERDICT"):
    verdicts["reviewer"] = os.environ["OMP_SECOND_VERDICT"]
verdict = verdicts[role]
# A faithful fake agent echoes the session token the driver's prompt states;
# OMP_SECOND_SESSION overrides the echo (a planted identity mismatch).
import re
echoed = re.search(r"review session id is ([0-9A-Za-z_-]+)", prompt)
second_session = os.environ.get("OMP_SECOND_SESSION") or (echoed.group(1).rstrip(":") if echoed else "") or "second-test-session"
if not second:
    second_session = ""
file = {"v": 1, "bead": packet["bead"], "role": role, "agent": os.environ["OMP_LOG_LABEL"], "model": os.environ["OMP_LOG_MODEL"], "attempt": 1,
  "parentSha": packet.get("parentSha", ""), "candidateSha": "", "landedSha": packet.get("targetSha", ""),
  "independence": {"wroteChange": False, "wroteFixture": False, "priorRoles": []},
  "commands": [], "control": {"cmd": packet.get("passingControl", ""), "rc": 0}, "planted": {"cmd": packet.get("plantedFailure", ""), "rc": 1},
  "usage": {"calls": 1, "tokens": tokens}, "verdict": verdict, "findings": []}
# OMP_REVIEWER_FINDINGS (a JSON array) is the reviewer's findings; OMP_BUILDER_PACKET_LOG (a file) gets each builder's packet, one JSON line per spawn.
if role == "reviewer" and os.environ.get("OMP_REVIEWER_FINDINGS"):
    file["findings"] = json.loads(os.environ["OMP_REVIEWER_FINDINGS"])
if role == "builder" and os.environ.get("OMP_BUILDER_PACKET_LOG"):
    with open(os.environ["OMP_BUILDER_PACKET_LOG"], "a") as log: log.write(json.dumps(packet) + "\\n")
if role == "reviewer":
    # A reviewer binds the bytes it judged: the diff hash and the candidate commit the packet names.
    file["candidateSha"] = packet.get("targetSha", "")
    file["diffSha256"] = next((a.split(":", 1)[1] for a in packet.get("acceptance", []) if a.startswith("DIFF_SHA256:")), "")
    if second_session:
        file["session"] = second_session
if role == "builder":
    cwd = os.getcwd()
    owned = packet.get("ownedPaths", []) or ["."]
    b = packet["bead"].replace("/", "-")
    targets = []
    for target in owned:
        if target == ".":
            # No declared paths: the fake builder ships a product file, a test and the release note the notes gate wants.
            targets += ["src/work-%s.txt" % b, "tests/work-%s.txt" % b, "changelog.d/%s.md" % packet["bead"].split("-")[-1]]
        elif target.endswith("/"):
            targets.append(target + "work-%s.txt" % b)
        else:
            targets.append(target)
    for target in targets:
        d = os.path.dirname(target)
        if d: os.makedirs(os.path.join(cwd, d), exist_ok=True)
        with open(os.path.join(cwd, target), "a") as fh: fh.write("pipeline build\\n")
    # OMP_BAD_FIRST=trailer|twocommits makes the first attempt's commit malformed; rework builders (label -rN) amend into one good commit.
    commit = ["git", "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-q"]
    good = ["-m", "pipeline [test]", "-m", "Bead: %s" % packet["bead"]]
    rework = "-r" in os.environ["OMP_LOG_LABEL"] and os.environ["OMP_LOG_LABEL"].rsplit("-r", 1)[-1].isdigit()
    bad = "" if rework else os.environ.get("OMP_BAD_FIRST", "")
    subprocess.run(["git", "add", "-A"], cwd=cwd, check=True)
    if bad == "twocommits":
        subprocess.run(commit + good, cwd=cwd, check=True)
        with open(os.path.join(cwd, owned[0]), "a") as fh: fh.write("two\\n")
        subprocess.run(["git", "add", "-A"], cwd=cwd, check=True)
        subprocess.run(commit + good, cwd=cwd, check=True)
    elif rework and os.environ.get("OMP_BAD_FIRST") == "twocommits":
        subprocess.run(["git", "reset", "-q", "--soft", packet["parentSha"]], cwd=cwd, check=True)
        subprocess.run(commit + good, cwd=cwd, check=True)
    elif rework:
        subprocess.run(commit + ["--amend"] + good, cwd=cwd, check=True)
    else:
        subprocess.run(commit + (["-m", "pipeline"] if bad == "trailer" else good), cwd=cwd, check=True)
    file["candidateSha"] = subprocess.run(["git", "rev-parse", "HEAD"], cwd=cwd, capture_output=True, text=True).stdout.strip()
    if os.environ.get("OMP_BUILDER_SHORT_SHA") == "1": file["candidateSha"] = file["candidateSha"][:12]
    if os.environ.get("OMP_BUILDER_MALFORMED_SHA") == "1": file["candidateSha"] = 7
    if os.environ.get("OMP_BUILDER_SHADOW_SHA") == "1":
        alias = file["candidateSha"][:12]
        subprocess.run(["git", "update-ref", "refs/heads/" + alias, packet["parentSha"]], cwd=cwd, check=True)
        file["candidateSha"] = alias
    workspace_mode = os.environ.get("OMP_BUILDER_WORKSPACE", "")
    repo = packet.get("repo", "")
    def cgit(*args):
        return subprocess.run(["git", "-c", "user.name=t", "-c", "user.email=t@t", *args], cwd=repo, check=True, capture_output=True, text=True)
    if workspace_mode in ("canonical-commit", "canonical-dirty"):
        target = next((t for t in targets if t != "."), owned[0])
        d = os.path.dirname(target)
        if d: os.makedirs(os.path.join(repo, d), exist_ok=True)
        if workspace_mode == "canonical-commit":
            with open(os.path.join(repo, target), "a") as fh: fh.write("pipeline canonical\\n")
            cgit("add", "--", target)
            cgit("commit", "-q", "-m", "canonical")
            if os.environ.get("OMP_BUILDER_CANDIDATE_SOURCE", "canonical") == "canonical":
                file["candidateSha"] = cgit("rev-parse", "HEAD").stdout.strip()
        else:
            with open(os.path.join(repo, target), "a") as fh: fh.write("pipeline canonical dirty\\n")
    elif workspace_mode == "clean" and os.environ.get("OMP_BUILDER_BENIGN"):
        os.makedirs(os.path.join(repo, ".git", "info"), exist_ok=True)
        with open(os.path.join(repo, ".git", "info", "exclude"), "a") as fh: fh.write("var/\\n")
        os.makedirs(os.path.join(repo, "var"), exist_ok=True)
        with open(os.path.join(repo, "var", "x"), "a") as fh: fh.write("ignored\\n")
        cgit("checkout", "-q", "-b", "seat-land")
        with open(os.path.join(repo, "notes.txt"), "a") as fh: fh.write("seat\\n")
        cgit("add", "--", "notes.txt")
        cgit("commit", "-q", "-m", "seat land")
        cgit("checkout", "-q", "main")
        cgit("checkout", "-q", "-b", "farm")
        with open(os.path.join(repo, "remote-note.txt"), "a") as fh: fh.write("remote\\n")
        cgit("add", "--", "remote-note.txt")
        cgit("commit", "-q", "-m", "remote land")
        cgit("update-ref", "refs/remotes/origin/main", "HEAD")
        cgit("checkout", "-q", "main")
        cgit("merge", "-q", "--ff-only", "origin/main")
    malformed = os.environ.get("OMP_BUILDER_NULL_EVIDENCE")
    if malformed in ("control", "planted"): file[malformed] = None
    field = os.environ.get("OMP_BUILDER_OBJECT_EVIDENCE")
    if field == "control": file[field] = {"rc": {"toString": None}}
    elif field == "verdict": file[field] = {"toString": None}
# OMP_RESULT_OMIT="reviewer:agent,reviewer:diffSha256" drops those keys from that role's result; OMP_RESULT_SET="reviewer:agent=Other" overrides a value.
for item in [i for i in os.environ.get("OMP_RESULT_OMIT", "").split(",") if i]:
    r, key = item.split(":", 1)
    if r == role: file.pop(key, None)
for item in [i for i in os.environ.get("OMP_RESULT_SET", "").split(",") if i]:
    target, value = item.split("=", 1)
    r, key = target.split(":", 1)
    if r == role: file[key] = value
open(result_file, "w").write(json.dumps(file))
print(json.dumps({"type": "session_header", "session_id": "test-sess"}))
if role == "builder" and os.environ.get("OMP_BUILDER_USAGE_EVENTS"):
    for event in json.loads(os.environ["OMP_BUILDER_USAGE_EVENTS"]): print(json.dumps(event))
else:
    print(json.dumps({"type": "message_end", "usage": {"calls": 1, "tokens": tokens}}))
PYEOF
exit 0
`));

	for (const name of ["br", "vb", "omp-kit", "ovnfs", "omp"]) {
		chmodSync(join(bin, name), 0o755);
	}


	const env: Record<string, string> = {
		...Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)),
		PATH: `${bin}:${process.env["PATH"] ?? "/usr/bin:/bin"}`,
		AGENT_NAME: "TestSeat",
		PIPELINE_LEAD: "TestLead",
		PIPELINE_BOARD_CHANNEL: "testchan",
		PIPELINE_RESULT_DIR: resultDir,
		PIPELINE_TIMEOUT_S: "60",
		PIPELINE_MODEL: "test-prov/test-model",
		PIPELINE_MAX_AGENTS: "5",
		PIPELINE_DISK_NEED_BYTES: "1",
		PIPELINE_FAKE_LOAD1: "0.5",
		PIPELINE_FAKE_NCPU: "4",
		XDG_STATE_HOME: join(dir, "xdg-state"),
		PIPELINE_SBH_ADAPTER: "0",
		PIPELINE_BV: "/nonexistent/bv-shim",
		OMP_KIT_PR_CI_SCOPE: "not-applicable",
		KIT_LANDED_SHA: landed,
		OMP_KIT_ISOLATION: mode,
		...gitNoHooks,
	};

	const request = (sub: string, flags: Record<string, string | true>): ParsedCommand =>
		({
			command: { name: "pipeline", description: "", usage: "", example: "", flags: [], subcommands: [], runnable: true },
			flags: new Map(Object.entries(flags)),
			argument: sub,
			json: true,
			robot: false,
		}) as unknown as ParsedCommand;

	const run = async (sub: string, flags: Record<string, string | true>, extraEnv: Record<string, string> = {}): Promise<{ code: number; data: Record<string, unknown>; errors: readonly { code: string; message: string }[] }> => {
		const merged: Record<string, string> = { ...env, ...extraEnv };
		const saved = new Map<string, string | undefined>();
		for (const key of Object.keys(merged)) {
			saved.set(key, process.env[key]);
			const value: string | undefined = merged[key];
			if (value !== undefined) process.env[key] = value;
		}
		try {
			const out = await pipelineCommand(request(sub, flags));
			return { code: out.code, data: out.data as Record<string, unknown>, errors: out.errors ?? [] };
		} finally {
			for (const [key, value] of saved) {
				if (value === undefined) delete process.env[key];
				else process.env[key] = value;
			}
		}
	};

	const calls = (name: string): string[] => {
		try {
			return readFileSync(logPath(name), "utf8").split("\n").filter((line) => line.trim() !== "");
		} catch {
			return [];
		}
	};

	return { mode, dir, bin, repo, parent, landed, resultDir, env, logPath, beadFile, registerTracker, mkBead, setReady, request, run, calls };
}
