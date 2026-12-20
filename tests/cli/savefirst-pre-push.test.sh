#!/bin/sh
# SAVEFIRST1 component control: exercise the pre-push pressure signal and the full-suite
# guard's refusal on this intentionally incomplete local fixture. This is not AC1's actual
# publication proof; the native publisher must establish that boundary.
# shellcheck source=tests/cli/git-env-fixtures.sh
. "$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)/git-env-fixtures.sh"
set -eu

KITREPO=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P)
REPO_TMP="$KITREPO/var/agent-tmp"
# shellcheck source=scripts/kitlib-tmp.sh
. "$KITREPO/scripts/kitlib-tmp.sh"
# shellcheck disable=SC2034
printenv TMPDIR >/dev/null || KITLIB_TMP_ROOT=$REPO_TMP
kitlib_tmp TMP savefirst-pre-push || exit 1

SOURCE_ROOT=${OMP_KIT_CASE_CWD:-$KITREPO}
SOURCE_IDENTITY=$(bun "$KITREPO/scripts/exact-source.ts" --root "$SOURCE_ROOT") || {
	printf 'FAIL SAVEFIRST1 fixture: no exact source identity at %s (clean checkout or stamped archive export)\n' "$SOURCE_ROOT" >&2
	exit 1
}
SOURCE="$TMP/exact-source"
mkdir -p "$SOURCE"
judging_files=$(PYTHONPATH="$SOURCE_ROOT/scripts" python3 -m suite-metrics judging-files) || exit 1
# Heavy's load census uses the service and Tern readers; keep the real imports in both source modes.
load_extensions='extensions/tern-json.ts extensions/kit-seat-identity.ts'
if [ "$SOURCE_IDENTITY" = "GIT" ]; then
	git -C "$SOURCE_ROOT" rev-parse --show-toplevel >/dev/null 2>&1 || {
		printf 'FAIL SAVEFIRST1 fixture: no Git source checkout at %s\n' "$SOURCE_ROOT" >&2
		exit 1
	}
	SOURCE_SHA=$(git -C "$SOURCE_ROOT" rev-parse HEAD) || exit 1
	# shellcheck disable=SC2086 # Canonical newline-separated repository paths intentionally become archive operands.
	git -C "$SOURCE_ROOT" archive --format=tar "$SOURCE_SHA" \
		$judging_files scripts/pre-push-gate.sh scripts/gate-disk-floor.ts scripts/affected-tests.ts \
		src/heavy.ts src/disk-stage.ts src/state-root.ts src/kitlib src/mutations.ts src/regex-guards.ts \
		src/load-doctor.ts src/service-run.ts src/service-launcher.ts src/infra.ts \
		src/plane-tern.ts src/session-journal.ts src/type-guards.ts src/seat-from-session.ts src/disk-admission.ts src/tern-native.ts extensions/kit-seat.ts $load_extensions \
		config/heavy-labels.json \
		> "$TMP/exact-source.tar"
else
	(
		cd "$SOURCE_ROOT" || exit 1
		# shellcheck disable=SC2086 # Canonical newline-separated repository paths intentionally become archive operands.
		tar -cf "$TMP/exact-source.tar" \
			$judging_files scripts/pre-push-gate.sh scripts/gate-disk-floor.ts scripts/affected-tests.ts \
			src/heavy.ts src/disk-stage.ts src/state-root.ts src/kitlib src/mutations.ts src/regex-guards.ts \
			src/load-doctor.ts src/service-run.ts src/service-launcher.ts src/infra.ts \
			src/plane-tern.ts src/session-journal.ts src/type-guards.ts src/seat-from-session.ts src/disk-admission.ts src/tern-native.ts extensions/kit-seat.ts $load_extensions \
			config/heavy-labels.json
	)
fi
tar -xf "$TMP/exact-source.tar" -C "$SOURCE"
# shellcheck disable=SC2086 # Include every canonical repository-relative judged path as an operand.
tar -cf "$TMP/source-subset.tar" -C "$SOURCE" scripts src config/heavy-labels.json $load_extensions $judging_files

make_checker_controls() {
	repo=$1
	for name in publishability.test.sh doc-drift.test.sh derived-check.test.sh dispatch-check.test.sh br-shim.test.sh public-files.test.sh commit-msg-bead.test.sh check-pushed-beads.test.sh release-train.test.sh check-staged-br-init.test.sh full-suite-verdict-incomplete.test.sh pre-push-gate.test.sh; do
		printf '#!/bin/sh\nprintf "CHECKER-PASS: %s\\n"\n' "$name" > "$repo/tests/cli/$name"
		chmod +x "$repo/tests/cli/$name"
	done
}

prepare_fixture() {
	sf_repo=$1
	sf_remote=$2
	sf_max_wait=$3
	mkdir -p "$sf_repo/scripts" "$sf_repo/src" "$sf_repo/tests/cli" "$sf_repo/rules" "$sf_repo/config/omp-kit" "$sf_repo/var/agent-tmp/savefirst-top-owner.1" "$sf_repo/home" "$sf_bin"
	tar -xf "$TMP/source-subset.tar" -C "$sf_repo"
	# SAVEFIRST1: the in-push main-role suite verifies the coordinator's test-role tools against
	# scripts/test-role.json before any test starts, and a Darwin host with no selected role is
	# RELEASE_ROLE_DRIFT. Select a role whose bin answers with this machine's own tools (their versions
	# are the pins), so the control reaches the incomplete-suite refusal it exists to prove.
	role_bin=$(make_role "$sf_repo") || return 1
	# FIXEDENV1: the gate pins PATH from its own scripts/fixed-env.sh, so a caller PATH cannot select sbh.
	# This fixture's policy puts the sbh stand-in and the selected role first; production policy is
	# unchanged (fixed-env.test.ts).
	sed "s|^PATH=\"|PATH=\"$sf_bin:$role_bin:|" "$sf_repo/scripts/fixed-env.sh" > "$sf_repo/scripts/fixed-env.sh.fixture" \
		&& mv "$sf_repo/scripts/fixed-env.sh.fixture" "$sf_repo/scripts/fixed-env.sh" || return 1
	grep -q "^PATH=\"$sf_bin:" "$sf_repo/scripts/fixed-env.sh" || { echo "fixture policy PATH line moved" >&2; return 1; }
	if [ -n "${OMP_KIT_TEST_GATE_OVERRIDE:-}" ]; then
		cp "$OMP_KIT_TEST_GATE_OVERRIDE" "$sf_repo/scripts/pre-push-gate.sh"
		chmod +x "$sf_repo/scripts/pre-push-gate.sh"
	fi

	# Explicit reaper control: explicit statfs admission must not invoke the sbh percentage reaper.
	cat > "$sf_repo/src/service.ts" <<'SERVICE'
export type ServiceRunner = (args: readonly string[]) => { code: number; stdout: string; stderr: string };
export function runScratchPressureTrigger(): never {
	throw new Error("SAVEFIRST fixture: statfs admission must not invoke the percentage reaper");
}
SERVICE

	# The minimal CLI exposes only the real runHeavy implementation used by the production gate.
	cat > "$sf_repo/src/cli.ts" <<'CLI'
import process from "node:process";
import { runHeavy } from "./heavy.ts";
function registerCommandHandler(_name: string, _handler: () => void): void {}
registerCommandHandler("heavy", () => {});
const commandIndex = process.argv.findIndex((arg, index) => index > 0 && (arg === "--version" || arg === "heavy"));
const args = commandIndex < 0 ? [] : process.argv.slice(commandIndex);
if (args[0] === "--version") {
	console.log("savefirst-fixture 1");
} else if (args[0] === "heavy" && args[1] === "--help") {
	console.log("heavy fixture help");
} else if (args[0] !== "heavy") {
	process.stderr.write("fixture CLI: expected heavy\n");
	process.exitCode = 2;
} else {
	const separator = args.indexOf("--");
	const flags = args.slice(1, separator < 0 ? args.length : separator);
	const command = separator < 0 ? [] : args.slice(separator + 1);
	const labelAt = flags.indexOf("--label");
	const observerAt = flags.indexOf("--disk-observer");
	process.exitCode = await runHeavy(command, {
		noWait: flags.includes("--no-wait"),
		...(labelAt >= 0 ? { label: flags[labelAt + 1] } : {}),
		...(observerAt >= 0 ? { diskObserver: flags[observerAt + 1] } : {}),
	});
}
CLI

	# The real gate requires these files. Their unrelated checks are controls, not claimed evidence.
	printf '#!/bin/sh\nexit 0\n' > "$sf_repo/scripts/build-manifest.sh"
	printf '#!/bin/sh\nexit 0\n' > "$sf_repo/scripts/check-pushed-notes.sh"
	printf 'console.log("README-CONTROL");\n' > "$sf_repo/scripts/readme-check.ts"
	printf 'console.log("TTSR-CONTROL");\n' > "$sf_repo/scripts/ttsr-harness.ts"
	printf 'console.log(["minimal", "always"].join(String.fromCharCode(9)));\n' > "$sf_repo/scripts/rule-class.ts"
	printf '#!/usr/bin/env python3\nimport sys\nsys.exit(0)\n' > "$sf_repo/scripts/regexploit-gate.py"
	printf '# fixture rule\n' > "$sf_repo/rules/minimal.md"
	rule_sha=$(shasum -a 256 "$sf_repo/rules/minimal.md" | cut -d' ' -f1)
	printf 'name\tsha256\tclass\tpack\nminimal\t%s\talways\tfixture\n' "$rule_sha" > "$sf_repo/MANIFEST.tsv"
	printf '{"slots":8,"max_wait_s":%s,"disk_observer":"auto"}\n' "$sf_max_wait" > "$sf_repo/config/omp-kit/load.json"
	make_checker_controls "$sf_repo"
	printf 'label=savefirst-top-owner\npid=%s\nrepo=%s\ncreated=%s\n' "$$" "$sf_repo" "$(date -u +%FT%TZ)" > "$sf_repo/var/agent-tmp/savefirst-top-owner.1/.owner"
	dd if=/dev/zero of="$sf_repo/var/agent-tmp/savefirst-top-owner.1/blob" bs=1024 count=4096 2>/dev/null

	printf '#!/bin/sh\nprintf "BASE-BOUNDARY\\n"\n' > "$sf_repo/tests/cli/br-create-guard-lockfd.test.sh"
	chmod +x "$sf_repo/tests/cli/br-create-guard-lockfd.test.sh"
	# The incomplete fixture the full-suite verifier must refuse: one Bun file in the complement that
	# defines no test, so the suite records no Bun summary for it (bun_count 1, bun_ran 0).
	printf '// SAVEFIRST1 fixture: deliberately defines no test.\nexport {};\n' > "$sf_repo/tests/cli/runtime.test.ts"
	git -C "$sf_repo" init -q --template= --initial-branch=main
	git -C "$sf_repo" config user.email "test@example.invalid"
	git -C "$sf_repo" config user.name "SaveFirstFixture"
	git -C "$sf_repo" config core.hooksPath "$sf_repo/.git/hooks"
	# SAVEFIRST1: the tier manifest reaches the fixture on disk through the judged-path subset, so it
	# must be committed too or the gate's own archive has no tiers file and aborts SUITE_TIMING_INVALID
	# before any suite runs. SAVEFIRST1_PLANTED_PARENT=1 removes that one seed so the control's own
	# planted negative replays on the fixed tree: the push must then fail before any test runs.
	sf_manifest_seed=.github/release-test-tiers.json
	if [ "${SAVEFIRST1_PLANTED_PARENT:-0}" = 1 ]; then sf_manifest_seed=; fi
	git -C "$sf_repo" add -- scripts src extensions tests/cli rules MANIFEST.tsv config/omp-kit/load.json config/heavy-labels.json .github/test-budget.json $sf_manifest_seed
	git -C "$sf_repo" commit -qm "[test] SaveFirst minimal gate base"
	# Only the final push should run a gate; don't inherit hooks in either fixture repo.
	git init -q --bare --template= --initial-branch=main "$sf_remote"
	git -C "$sf_repo" remote add origin "$sf_remote"
	sf_base_push_rc=0
	git -C "$sf_repo" push -q origin main > "$TMP/$(basename "$sf_repo")-baseline.out" 2>&1 || sf_base_push_rc=$?
	if [ "$sf_base_push_rc" -ne 0 ]; then
		cat "$TMP/$(basename "$sf_repo")-baseline.out" >&2
	fi
	mkdir -p "$sf_repo/.git/hooks"
	sf_base=$(git -C "$sf_repo" rev-parse HEAD)
	sf_before=$(git --git-dir="$sf_remote" rev-parse --verify refs/heads/main 2>/dev/null) || sf_before=
	cat > "$sf_repo/tests/cli/br-create-guard-lockfd.test.sh" <<'BOUNDARY'
#!/bin/sh
set -eu
root=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P)
mkdir -p "$root/var/agent-tmp"
marker="$root/var/agent-tmp/savefirst-boundary.$$"
rm -f "$marker"
bun run --no-env-file --config=/dev/null src/cli.ts heavy --label savefirst-boundary --disk-observer statfs -- touch "$marker"
test -f "$marker"
rm -f "$marker"
printf 'SAVEFIRST-BOUNDARY-TEST PASS\n'
BOUNDARY
	chmod +x "$sf_repo/tests/cli/br-create-guard-lockfd.test.sh"
	git -C "$sf_repo" add -- tests/cli/br-create-guard-lockfd.test.sh
	if [ "${4:-}" = compile ]; then
		# A test-only diff skips cli-compile. Give the low-space push a real
		# compile input change so it checks refusal before the child runs.
		printf '\n// SaveFirst low-disk admission probe.\n' >> "$sf_repo/src/cli.ts"
		git -C "$sf_repo" add -- src/cli.ts
	fi
	git -C "$sf_repo" commit -qm "[test] SaveFirst actual caller candidate" -m "Bead: ompkit-774u.16"
	sf_head=$(git -C "$sf_repo" rev-parse HEAD)
	cat > "$sf_repo/.git/hooks/pre-push" <<'HOOK'
#!/bin/sh
exec sh "$SAVEFIRST_FIXTURE_REPO/scripts/pre-push-gate.sh"
HOOK
	chmod +x "$sf_repo/.git/hooks/pre-push"
}

make_role() {
	role_home=$1
	role_digest=$(shasum -a 256 "$KITREPO/scripts/test-role.json" | cut -d' ' -f1)
	role_root="$role_home/.local/share/omp-kit/test-role"
	role_dir="$role_root/roles/$role_digest"
	role_bin="$role_dir/bin"
	mkdir -p "$role_bin" "$role_root" || return 1
	ln -sfn "$role_dir" "$role_root/active" || return 1
	for tool in node npm bun omp tsc typescript-language-server br python3.11 uv rch regexploit regexploit-js; do
		real=$(command -v "$tool" 2>/dev/null) || continue
		printf '#!/bin/sh\nexec "%s" "$@"\n' "$real" > "$role_bin/$tool" || return 1
		chmod +x "$role_bin/$tool" || return 1
	done
	# The role inventory runs under a scrubbed environment, so name the daemon inside the stub: the
	# pinned-image probe is the only docker call that must succeed for the role to verify.
	real_docker=$(command -v docker 2>/dev/null) || real_docker=
	if [ -n "$real_docker" ]; then
		printf '#!/bin/sh\nDOCKER_HOST="%s" exec "%s" "$@"\n' "$sf_docker_host" "$real_docker" > "$role_bin/docker" || return 1
		chmod +x "$role_bin/docker" || return 1
	fi
	# The regexploit probe imports package metadata through the console script's sibling interpreter.
	real_regex=$(command -v regexploit 2>/dev/null) || real_regex=
	if [ -n "$real_regex" ]; then
		sibling_python=$(python3 -c 'import os, sys; print(os.path.join(os.path.dirname(os.path.realpath(sys.argv[1])), "python"))' "$real_regex") || return 1
		if [ -x "$sibling_python" ]; then
			printf '#!/bin/sh\nexec "%s" "$@"\n' "$sibling_python" > "$role_bin/python" || return 1
			chmod +x "$role_bin/python" || return 1
		fi
	fi
	printf '%s\n' "$role_root/active/bin"
}

make_sbh() {
	sf_bin=$1
	mkdir -p "$sf_bin"
	cat > "$sf_bin/sbh" <<'SBH'
#!/bin/sh
if [ "$1 $2 $3" = "check --need 10G" ]; then
	printf '%s\n' '{"command":"check","exit_code":1,"free_pct":11.7}'
	exit 1
fi
exit 0
SBH
	chmod +x "$sf_bin/sbh"
}

push_fixture() {
	sf_name=$1
	sf_repo=$2
	sf_remote=$3
	sf_outfile=$4
	sf_rc=0
	mkdir -p "$TMP/gate-work"
	SAVEFIRST_FIXTURE_REPO="$sf_repo" HOME="$sf_repo/home" XDG_CONFIG_HOME="$sf_repo/config" \
		XDG_STATE_HOME="$sf_repo/state" XDG_DATA_HOME="$sf_repo/data" XDG_CACHE_HOME="$sf_repo/cache" \
		TMPDIR="$TMP" OMP_KIT_GATE_WORK_ROOT="$TMP/gate-work" DOCKER_HOST="$sf_docker_host" OMP_KIT_DISK_OBSERVER="" OMP_KIT_HEAVY_FAKE_LOAD1=0.5 \
		FULL_SUITE_TIMEOUT_SECS=60 PRE_PUSH_FULL_SUITE=push AGENT_NAME=SaveFirstProbe TMUX_PANE="" PATH="$sf_bin:$PATH" \
		git -C "$sf_repo" push origin main > "$sf_outfile" 2>&1 || sf_rc=$?
	sf_after=$(git --git-dir="$sf_remote" rev-parse --verify refs/heads/main 2>/dev/null) || sf_after=
	printf 'SAVEFIRST1 fixture gate %s push_rc=%s base=%s head=%s origin_after=%s\n' \
		"$sf_name" "$sf_rc" "$sf_base" "$sf_head" "$sf_after"
	while IFS= read -r sf_line || [ -n "$sf_line" ]; do
		printf 'SAVEFIRST1 nested: %s\n' "$sf_line"
	done < "$sf_outfile"
}

sf_bin="$TMP/savefirst-sbh"
make_sbh "$sf_bin"
# The fixture's HOME is its own tree, so the host's docker context config is out of reach; name the
# daemon the host actually uses so the pinned shellcheck runner and the role probe both resolve it.
sf_docker_host=$(docker context inspect --format '{{.Endpoints.docker.Host}}' 2>/dev/null) || sf_docker_host=
[ -n "$sf_docker_host" ] || sf_docker_host=unix:///var/run/docker.sock

# Component control: pressure warning and statfs admission must pass, while the full-suite verifier must refuse this incomplete fixture.
high_repo=
KITLIB_TMP_ROOT="$TMP"
kitlib_tmp high_repo savefirst-positive || exit 1
KITLIB_TMP_ROOT="$REPO_TMP"
sf_repo=$high_repo
sf_remote="$TMP/savefirst-positive-origin.git"
prepare_fixture "$sf_repo" "$sf_remote" 5
high_out="$TMP/savefirst-positive.out"
push_fixture pressure-control "$sf_repo" "$sf_remote" "$high_out"
sf_high_rc=$sf_rc
sf_high_after=$sf_after
if [ "$sf_base_push_rc" = 0 ] && [ "$sf_before" = "$sf_base" ] && [ "$sf_high_rc" -ne 0 ] && [ "$sf_high_after" = "$sf_base" ] \
	&& grep -Fq 'WARN disk-pressure: sbh reports 11.7% free' "$high_out" \
	&& grep -Fq 'top_scratch=savefirst-top-owner:' "$high_out" \
	&& grep -Fq 'FRESH-GATE: GREEN' "$high_out" \
	&& grep -Fq 'SAVEFIRST-BOUNDARY-TEST PASS' "$high_out" \
	&& grep -Eq 'FULL-SUITE: RED: (full suite ended without complete evidence|RELEASE_WORKER_UNAVAILABLE:)' "$high_out" \
	&& ! grep -Fq 'FULL-SUITE: VERDICT REUSED PASS' "$high_out"; then
	printf 'PASS SAVEFIRST1 component control: pressure warned, statfs step ran, incomplete fixture refused, local origin unchanged\n'
else
	printf 'FAIL SAVEFIRST1 component control: base_rc=%s push_rc=%s before=%s base=%s after=%s head=%s\n' \
		"$sf_base_push_rc" "$sf_high_rc" "$sf_before" "$sf_base" "$sf_high_after" "$sf_head" >&2
	exit 1
fi
if [ "${OMP_KIT_CHECKER_CONTRACT_DRIFT_PROBE:-0}" = 1 ]; then
	printf 'checker-contract fixture control PASS\n'
	exit 0
fi

# Negative: use a genuine <10 GiB statfs root (APFS supplied by the test runner on macOS, /dev/shm on Linux).
low_root=${OMP_KIT_TEST_LOW_FS_DIR:-}
if [ -z "$low_root" ] && [ "$(uname -s)" = Linux ] && [ -d /dev/shm ]; then low_root=/dev/shm; fi
if [ -n "$low_root" ] && [ -d "$low_root" ]; then
	df_output=$(df -k "$low_root")
	low_free_kb=$(printf '%s\n' "$df_output" | awk 'END { print $4 }')
	if [ "$low_free_kb" -lt 10485760 ]; then
		low_repo=
		KITLIB_TMP_ROOT="$low_root"
		kitlib_tmp low_repo savefirst-lowfs || exit 1
		KITLIB_TMP_ROOT="$TMP"
		sf_repo=$low_repo
		sf_remote="$TMP/savefirst-lowfs-origin.git"
		prepare_fixture "$sf_repo" "$sf_remote" 5 compile
		low_out="$TMP/savefirst-lowfs.out"
		push_fixture lowfs "$sf_repo" "$sf_remote" "$low_out"
		if [ "$sf_base_push_rc" = 0 ] && [ "$sf_before" = "$sf_base" ] && [ "$sf_rc" -ne 0 ] && [ "$sf_after" = "$sf_base" ] \
			&& grep -Fq 'heavy: REFUSED reason=DISK_BELOW_FLOOR need=10G' "$low_out" \
			&& grep -Fq 'FRESH-GATE: RED: heavy refused admission for cli-compile' "$low_out" \
			&& grep -Fq 'free at least 10 GiB' "$low_out" && ! grep -Fq 'SAVEFIRST-BOUNDARY-TEST PASS' "$low_out"; then
			printf 'PASS SAVEFIRST1 actual pre-push low-space negative: typed refusal, no child, origin unchanged\n'
		else
			printf 'FAIL SAVEFIRST1 actual pre-push low-space negative: base_rc=%s push_rc=%s before=%s base=%s after=%s\n' \
				"$sf_base_push_rc" "$sf_rc" "$sf_before" "$sf_base" "$sf_after" >&2
			exit 1
		fi
	else
		printf 'SKIP SAVEFIRST1 actual pre-push low-space negative: %s has %s KiB available, not below 10 GiB\n' "$low_root" "$low_free_kb"
	fi
else
	printf 'SKIP SAVEFIRST1 actual pre-push low-space negative: set OMP_KIT_TEST_LOW_FS_DIR to a mounted filesystem below 10 GiB\n'
fi
