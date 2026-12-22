#!/bin/sh
# suite-worker-setup.sh -- SUITEREMOTE1 (ompkit-qsktr): bring Linux suite workers to CI parity.
#
# Usage: sh scripts/suite-worker-setup.sh [--host USER@HOST]... [--smoke | --stage | --check | --activate | --rollback | --bootstrap | --stage-storage]
#
# With no --host, the workers are rch's own enabled Linux workers (`python3 scripts/full-suite-remote.py
# workers`, which reads `rch workers list --json`); there is no second inventory. Each host is reached as
# root over ssh (BatchMode). The default stages a complete, smoke-tested role without changing the
# active suite user or legacy tools. --bootstrap also prepares prerequisites on a new worker.
# --smoke checks one temporary role and discards it without publishing a digest.
# --activate requires one drained, explicit worker and atomically selects only a sealed candidate;
# --rollback restores the previous role selector. --check proves the selected digest and live tools.
# --stage-storage stages and verifies only the opt-in receiver closure on one explicit root worker.
# The READY receipt and every versioned executable are in the same immutable role directory.
# Exit: 0 every host ready; 1 a host failed (the others still ran); 2 usage.
set -eu
SCRIPT_DIR=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd -P)
ROOT=$(CDPATH='' cd -- "$SCRIPT_DIR/.." && pwd -P)
SUITE_APT="bubblewrap xz-utils unzip git python3 jq curl ca-certificates util-linux procps gh"
MODE=stage
HOSTS=""
while [ "$#" -gt 0 ]; do
	case "$1" in
		--host) [ "$#" -ge 2 ] || exit 2; HOSTS="$HOSTS $2"; shift 2 ;;
		--smoke|--stage|--check|--activate|--rollback|--bootstrap|--stage-storage) MODE=${1#--}; shift ;;
		-h|--help) sed -n '2,14p' "$0"; exit 0 ;;
		*) printf 'suite-worker-setup: invalid argument: %s\n' "$1" >&2; exit 2 ;;
	esac
done
case "$MODE" in
	smoke|activate|rollback|stage-storage)
		# shellcheck disable=SC2086 # HOSTS contains space-delimited SSH targets.
		set -- $HOSTS
		[ "$#" -eq 1 ] || { echo "$MODE requires one explicit --host" >&2; exit 2; } ;;
esac
if [ "$MODE" = stage-storage ]; then
	target=$1
	case "$target" in
		root@|root@*[!a-zA-Z0-9_.:-]*) echo 'stage-storage requires an explicit root@HOST' >&2; exit 2 ;;
		root@*) ;;
		*) echo 'stage-storage requires an explicit root@HOST' >&2; exit 2 ;;
	esac
	# A raw base64 argv would exceed Linux's single-argument limit for this closure.
	files="suite-worker-lease.py kitlib_io.py kitlib_lock.py kitlib_run.py pysafe.py"
	# shellcheck disable=SC2086 # files names the fixed receiver closure above.
	pack=$(python3 -I -B -c '
import base64, hashlib, json, pathlib, sys, zlib
base = pathlib.Path(sys.argv[1])
files = {name: (base / name).read_bytes().decode() for name in sys.argv[2:]}
plain = json.dumps(files, sort_keys=True, separators=(",", ":")).encode()
if len(plain) > (1 << 19): raise SystemExit("STORAGE_STAGE_BUNDLE_TOO_LARGE")
print(hashlib.sha256(plain).hexdigest(), base64.b64encode(zlib.compress(plain)).decode())
' "$SCRIPT_DIR" $files)
	# Both words are encoded data; the receiver validates the full digest and closure.
	digest=${pack%% *}
	bundle=${pack#* }
	[ "${#bundle}" -le 90000 ] || { echo 'STORAGE_STAGE_BUNDLE_TOO_LARGE' >&2; exit 2; }
	ssh -o BatchMode=yes -o ConnectTimeout=10 -o ServerAliveInterval=5 -o ServerAliveCountMax=2 \
		"$target" sh -s -- "$digest" "$bundle" <<'STORAGE'
set -eu
[ "$(id -u)" = 0 ] && [ "$(uname -s)" = Linux ]
base=/opt/omp-kit-suite
role=$base/storage
suite_home=$(getent passwd omp-suite | cut -d: -f6)
[ -n "$suite_home" ] && [ -d "$suite_home/work" ] && [ -d "$base" ] && [ ! -L "$base" ]
[ "$(stat -c %u "$base")" = 0 ] && [ "$(stat -c %d "$base")" = "$(stat -c %d "$suite_home/work")" ]
# Neither lock file is created by this operation; stock native and role setup
# keep their own locking. The separate pilot never changes the active role.
[ -f "$base/setup.lock" ] && [ ! -L "$base/setup.lock" ]
[ -f "$suite_home/work/.suite.lock" ] && [ ! -L "$suite_home/work/.suite.lock" ]
exec 9<"$base/setup.lock"
flock -n 9
exec 8<"$suite_home/work/.suite.lock"
flock -n 8
[ ! -e "$role" ] && [ ! -L "$role" ] || { echo 'STORAGE_STAGE_EXISTS' >&2; exit 2; }
[ "$(df -Pk "$base" | awk 'NR==2 { print $4 }')" -gt 31458304 ] || {
	echo 'STORAGE_STAGE_HEADROOM: receiver was not staged' >&2
	exit 2
}
[ -x /usr/bin/lsof ] || [ -x /usr/sbin/lsof ] || { echo 'STORAGE_CENSUS_UNAVAILABLE' >&2; exit 2; }
umask 077
stage=$(mktemp -d "$base/.storage-stage.XXXXXXXX")
trap 'if [ -n "$stage" ]; then rm -rf -- "$stage"; fi' EXIT
/usr/bin/python3 -I -B -S - "$stage" "$role" "$1" "$2" <<'SEAL'
import base64, hashlib, json, os, pathlib, stat, sys, zlib
stage, role = map(pathlib.Path, sys.argv[1:3])
expected, encoded = sys.argv[3:]
if os.geteuid() != 0 or stage.parent != role.parent:
    raise SystemExit("STORAGE_STAGE_SCOPE")
base_stat = stage.parent.stat()
if base_stat.st_uid != 0 or stat.S_IMODE(base_stat.st_mode) & 0o022:
    raise SystemExit("STORAGE_STAGE_SCOPE")
inflate = zlib.decompressobj()
plain = inflate.decompress(base64.b64decode(encoded, validate=True), 1 << 19)
if not inflate.eof or inflate.unused_data or hashlib.sha256(plain).hexdigest() != expected:
    raise SystemExit("STORAGE_STAGE_BUNDLE_DIGEST")
files = json.loads(plain)
required = {"suite-worker-lease.py", "kitlib_io.py", "kitlib_lock.py", "kitlib_run.py", "pysafe.py"}
if set(files) != required or not all(isinstance(source, str) for source in files.values()):
    raise SystemExit("STORAGE_STAGE_BUNDLE_CLOSURE")
state = stage / "state"
root = stage / "attempts"
state.mkdir(mode=0o700)
root.mkdir(mode=0o700)
device = root.stat().st_dev
boot = pathlib.Path("/proc/sys/kernel/random/boot_id").read_text().strip()
if not boot: raise SystemExit("STORAGE_BOOT_UNAVAILABLE")
for name, source in files.items():
    (stage / name).write_bytes(source.encode())
(state / f"storage-device-{device}.json").write_text(
    json.dumps({"version": 1, "boot": boot, "device": device, "grants": {}}))
(stage / "authority.json").write_text(
    json.dumps({"version": 1, "root": str(role / "attempts"), "state_dir": str(role / "state")}))
SEAL
# A role is not published unless the actual isolated import graph resolves
# every dependency from this protected staging directory, not ambient Python.
verify_storage() {
	/usr/bin/python3 -I -B -S -c '
import pathlib, runpy, sys
root = pathlib.Path(sys.argv[1])
sys.path.insert(0, str(root))
runpy.run_path(str(root / "suite-worker-lease.py"))
for module in ("kitlib_io", "kitlib_lock", "kitlib_run", "pysafe"):
    if pathlib.Path(sys.modules[module].__file__).parent != root:
        raise SystemExit("STORAGE_STAGE_IMPORT_ROOT " + module)
' "$1"
}
verify_storage "$stage"
mv -T -- "$stage" "$role"
stage=
verify_storage "$role"
printf 'STORAGE_RECEIVER_STAGED %s %s\n' "$1" "$(sha256sum "$role/suite-worker-lease.py" | cut -d' ' -f1)"
STORAGE
	exit $?
fi
pins=$(PYTHONPATH="$SCRIPT_DIR" python3 -B -m full-suite-remote pins --root "$ROOT") || { echo "suite-worker-setup: cannot read the CI pins" >&2; exit 1; }
if [ -z "$HOSTS" ]; then
	HOSTS=$(PYTHONPATH="$SCRIPT_DIR" python3 -B -m full-suite-remote workers --format ssh) || { echo "suite-worker-setup: cannot list rch workers" >&2; exit 1; }
	[ -n "$HOSTS" ] || { echo "suite-worker-setup: rch lists no enabled Linux worker" >&2; exit 1; }
fi
# The marker the runner compares (full-suite-remote.py pins --marker): every pin, comma-joined.
marker=$(PYTHONPATH="$SCRIPT_DIR" python3 -B -m full-suite-remote pins --root "$ROOT" --marker) || { echo "suite-worker-setup: cannot read the CI pins" >&2; exit 1; }
marker="$marker,worker_tools=3"
expected_role=$(printf '%s\n' "$marker" | awk -F, '{for (i=1; i<=NF; i++) if ($i ~ /^role_digest=/) print substr($i,13)}')
case "$MODE" in
	activate|check) expected_state=ACTIVE ;;
	rollback) expected_state=ROLLED_BACK ;;
	smoke) expected_state=SMOKE ;;
	*) expected_state=STAGED ;;
esac
# Transport the actual PATH policy as one shell-safe word, not a second copy of it.
fixed_env=$(base64 <"$SCRIPT_DIR/fixed-env.sh")
fixed_env=$(printf '%s' "$fixed_env" | tr -d '\n')
apt_list=$(printf '%s' "$SUITE_APT" | tr ' ' ',')
worker_request() {
	# The body runs as root on the worker; its arguments are pins without spaces (ssh re-splits the remote
	# command line), never interpolated code.
	# shellcheck disable=SC2086 # $pins is a space-separated key=value list with no spaces inside values
	ssh -o BatchMode=yes -o ConnectTimeout=15 -o ServerAliveInterval=15 -o ServerAliveCountMax=8 "$1" \
		sh -s -- "$MODE" "$apt_list" "$marker" "$fixed_env" $pins <<'REMOTE'
set -eu
MODE=$1; SUITE_APT=$(printf '%s' "$2" | tr ',' ' '); MARKER=$3
FIXED_ENV=$(printf '%s' "$4" | base64 -d); shift 4
for pin in "$@"; do
	case "$pin" in
		bun=*) BUN_VERSION=${pin#bun=} ;;
		tsls=*) TSLS_VERSION=${pin#tsls=} ;;
		ts=*) TS_VERSION=${pin#ts=} ;;
		br=*) BR_VERSION=${pin#br=} ;;
		node=*) NODE_VERSION=${pin#node=} ;;
		node_sha256=*) NODE_SHA256=${pin#node_sha256=} ;;
		npm=*) NPM_VERSION=${pin#npm=} ;;
		role_digest=*) ROLE_DIGEST=${pin#role_digest=} ;;
		shellcheck=*) SHELLCHECK_IMAGE=${pin#shellcheck=} ;;
		uv=*) UV_VERSION=${pin#uv=} ;;
		python311=*) PYTHON311_VERSION=${pin#python311=} ;;
		regexploit=*) REGEXPLOIT_VERSION=${pin#regexploit=} ;;
		rch=*) RCH_VERSION=${pin#rch=} ;;
		*) echo "unknown pin $pin" >&2; exit 2 ;;
	esac
done
SUITE_HOME=/opt/omp-kit-suite
SUITE_USER=omp-suite
host=$(hostname)
installed=""
note() { installed="$installed $1"; printf 'suite-worker-setup[%s]: %s\n' "$host" "$1"; }
die() { printf 'suite-worker-setup[%s]: FAILED: %s\n' "$host" "$1" >&2; exit 1; }
[ "$(id -u)" = 0 ] || die "must run as root"
[ "$(uname -s)/$(uname -m)" = Linux/x86_64 ] || die "only Linux/x86_64 workers are supported (CI's ubuntu-24.04 leg)"
. /etc/os-release
[ "${ID:-}" = ubuntu ] || die "only Ubuntu workers are supported, not ${ID:-unknown}"
case "$ROLE_DIGEST" in ''|*[!0-9a-f]*) die "invalid role digest" ;; esac
[ "${#ROLE_DIGEST}" = 64 ] || die "invalid role digest length"
state=FAILED
detail=unexpected_worker_exit
restored=-
stage=
finish() {
	code=$?
	trap - EXIT
	if [ -n "$stage" ] && ! rm -rf -- "$stage"; then
		code=1
		detail=owned_stage_cleanup_failed
	fi
	if [ "$code" -ne 0 ]; then state=FAILED; fi
	printf 'ROLE_OUTCOME %s %s %s %s\n' "$state" "$ROLE_DIGEST" "$restored" "$detail"
	exit "$code"
}
trap finish EXIT

selector_identity() {
	target=$1
	if [ -z "$target" ]; then printf 'none\n'; return; fi
	digest=${target##*/}
	case "$digest" in ''|*[!0-9a-f]*) return 1 ;; esac
	[ "${#digest}" = 64 ] && [ "$target" = "$roles/$digest" ] && [ -d "$target/bin" ] || return 1
	prior_marker=$(ready_marker "$target") || return 1
	case ",$prior_marker," in *",role_digest=$digest,"*) printf '%s\n' "$digest" ;; *) return 1 ;; esac
}
roles="$SUITE_HOME/roles"
role="$roles/$ROLE_DIGEST"

ready_marker() {
	python3 -c 'import json,sys; print(json.load(open(sys.argv[1]))["pins"])' "$1/READY.json"
}

probe_role() {
	# The effective child PATH starts with the candidate, not with the active role.
	runuser -u "$SUITE_USER" -- env -i HOME="$suite_home" /bin/sh -eu -c "$FIXED_ENV"'
		bin=$1/bin
		regex_version=$2
		shellcheck_image=$3
		shift 3
		PATH="$bin:${PATH#"$HOME/.local/share/omp-kit/test-role/active/bin:"}"
		export PATH
		hash -r
		for spec do
			tool=${spec%%=*}; want=${spec#*=}
			path=$(command -v "$tool")
			[ "$path" = "$bin/$tool" ] || { echo "$tool escaped the candidate PATH" >&2; exit 1; }
			got=$(timeout -k 1 10 "$path" --version)
			case "$tool" in rch|uv) got=$(printf "%s\n" "$got" | cut -d " " -f1-2) ;; esac
			[ "$got" = "$want" ] || { printf "%s: expected %s, observed %s\n" "$tool" "$want" "$got" >&2; exit 1; }
			printf "%s=%s\n" "$tool" "$got"
		done
		[ "$(command -v tsserver)" = "$bin/tsserver" ]
		python=$(command -v python3)
		system_python=$(timeout -k 1 10 "$python" --version)
		printf "system_python=%s\n" "$system_python"
		regex_dir=$(dirname "$(readlink -f "$bin/regexploit")")
		[ "$regex_dir" = "$(dirname "$(readlink -f "$bin/regexploit-js")")" ]
		regex=$(timeout -k 1 10 "$regex_dir/python" -c "from importlib.metadata import version; print(version(\"regexploit\"))")
		[ "$regex" = "$regex_version" ]
		printf "regexploit=%s\nregexploit-js=%s\n" "$regex" "$regex"
		timeout -k 1 10 "$bin/regexploit" --help >/dev/null
		timeout -k 1 10 "$bin/regexploit-js" --help >/dev/null
		shellcheck=$(timeout -k 1 10 docker run --pull=never --rm --network none "$shellcheck_image" --version)
		version=${shellcheck_image##*:v}
		printf "%s\n" "$shellcheck" | grep -Fxq "version: $version"
		printf "shellcheck=%s\n" "$version"
		timeout -k 1 10 bwrap --ro-bind / / --proc /proc --dev /dev --share-net --die-with-parent -- /usr/bin/true
	' sh "$1" "$REGEXPLOIT_VERSION" "$SHELLCHECK_IMAGE" \
		"node=v$NODE_VERSION" "npm=$NPM_VERSION" "bun=$BUN_VERSION" \
		"typescript-language-server=$TSLS_VERSION" "tsc=Version $TS_VERSION" "br=br $BR_VERSION" \
		"rch=rch $RCH_VERSION" "uv=uv $UV_VERSION" "python3.11=Python $PYTHON311_VERSION"
}

select_role() {
	# A suite-account path is never followed by a privileged write.
	runuser -u "$SUITE_USER" -- env -i HOME="$suite_home" /bin/sh -eu -c '
		mkdir -p -- "$1"
		if [ -z "$2" ]; then
			[ -L "$1/active" ]; unlink "$1/active"; exit
		fi
		stage=$(mktemp -d "$1/.activate.XXXXXXXX")
		trap '\''rm -rf -- "$stage"'\'' EXIT
		ln -s -- "$2" "$stage/active"
		python3 -c "import os,sys; os.replace(sys.argv[1], sys.argv[2])" "$stage/active" "$1/active"
	' sh "$role_dir" "$1"
}

must_restore() {
	detail=rollback_failed
	restored=unknown
	prior_identity=$(selector_identity "$1") || die "previous role has no sealed identity"
	if ! select_role "$1" || [ "$(readlink "$role_dir/active" || :)" != "$1" ]; then
		die "previous role failed readback"
	fi
	restored=$prior_identity
}

if [ "$MODE" != bootstrap ]; then
	suite_home=$(getent passwd "$SUITE_USER" | cut -d: -f6)
	[ -n "$suite_home" ] || die "worker must be bootstrapped before staging a role"
	role_dir="$suite_home/.local/share/omp-kit/test-role"
fi
if [ "$MODE" = check ]; then
	detail=active_role_unverified
	[ "$(readlink "$role_dir/active")" = "$role" ] && [ "$(ready_marker "$role")" = "$MARKER" ] ||
		die "active role does not match the exact staged receipt"
	probe_role "$role" || die "active role child did not match the requested version"
	state=ACTIVE detail=-
	exit 0
fi
mkdir -p "$SUITE_HOME"
# Serialize production runs so candidate publication and READY cannot interleave.
exec 9>"$SUITE_HOME/setup.lock"
flock -n 9 || die "another setup is running"
if [ "$MODE" = activate ] || [ "$MODE" = rollback ]; then
	detail=worker_lease_unavailable
	# Use the same lock as SHARD's flock. Do not create or chown a lock for the suite user.
	[ -f "$suite_home/work/.suite.lock" ] || die "existing suite lease unavailable"
	exec 8<"$suite_home/work/.suite.lock"
	flock -n 8 || die "worker owns a suite lease; no role mutation"
	previous="$roles/rollback-$ROLE_DIGEST"
	if [ "$MODE" = rollback ]; then
		[ "$(readlink "$role_dir/active")" = "$role" ] && [ -f "$previous" ] || die "no owned rollback for this active role"
		old=$(cat "$previous")
		must_restore "$old"
		state=ROLLED_BACK detail=-
		exit 0
	fi
	detail=preactivation_refused
	[ "$(ready_marker "$role")" = "$MARKER" ] || die "stage the exact role before activation"
	probe_role "$role" || die "candidate failed before activation"
	old=$(readlink "$role_dir/active" || :)
	if [ "$old" != "$role" ]; then
		[ -n "$old" ] || [ ! -e "$role_dir/active" ] || die "active selector is not a symlink"
		selector_identity "$old" >/dev/null || die "previous role has no sealed identity"
		previous_tmp=$(mktemp "$roles/.rollback.XXXXXXXX")
		printf '%s\n' "$old" >"$previous_tmp"
		mv -f -- "$previous_tmp" "$previous"
		detail=activation_write_unverified
		select_role "$role" || die "activation failed before selector publication"
	fi
	if [ "$(readlink "$role_dir/active")" != "$role" ] || ! probe_role "$role_dir/active"; then
		if [ "$old" != "$role" ]; then
			must_restore "$old"
			detail=activation_readback_restored
		else
			detail=active_role_unverified
		fi
		die "activation readback failed; preserved or restored prior selector"
	fi
	state=ACTIVE detail=-
	exit 0
fi
if [ "$MODE" = bootstrap ]; then
# 1. apt packages, bounded on the dpkg lock (rch builds share these boxes).
missing=""
for package in $SUITE_APT; do
	dpkg-query -W -f='${Status}' "$package" 2>/dev/null | grep -q 'install ok installed' || missing="$missing $package"
done
if [ -n "$missing" ]; then
	DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=300 -q update >/dev/null
	# shellcheck disable=SC2086
	DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=300 -q -y install $missing >/dev/null
	note "apt:$(echo $missing | tr ' ' ',')"
fi
# 2. unprivileged user namespaces for bwrap (CI: sysctl -w per run; here persisted).
conf=/etc/sysctl.d/60-omp-kit-suite-userns.conf
if [ "$(cat "$conf" 2>/dev/null)" != "kernel.apparmor_restrict_unprivileged_userns = 0" ]; then
	printf 'kernel.apparmor_restrict_unprivileged_userns = 0\n' >"$conf"
	note "sysctl-file:$conf"
fi
if [ "$(sysctl -n kernel.apparmor_restrict_unprivileged_userns 2>/dev/null || echo 0)" != 0 ]; then
	sysctl -q -w kernel.apparmor_restrict_unprivileged_userns=0
	note "sysctl:apparmor_restrict_unprivileged_userns=0"
fi
# 2b. lsof stats every mount point. A root-only debugfs (mode 700) makes it warn on every call
# ("can't stat() tracefs file system /sys/kernel/debug/tracing"), and the kit's lsof probes treat
# any warning as unavailable (fail closed), so open-file tests read UNKNOWN; CI runners print no
# such warning. Traversal only: files under debugfs keep their own modes. tmpfiles keeps it at boot.
conf=/etc/tmpfiles.d/60-omp-kit-suite-debugfs.conf
if [ "$(cat "$conf" 2>/dev/null)" != "z /sys/kernel/debug 0711 root root -" ]; then
	printf 'z /sys/kernel/debug 0711 root root -\n' >"$conf"
	note "tmpfiles:$conf"
fi
if [ -d /sys/kernel/debug ] && [ "$(stat -c %a /sys/kernel/debug)" != 711 ]; then
	chmod 0711 /sys/kernel/debug
	note "debugfs:0711"
fi
# 2c. CI runners keep their system zone at UTC. bun test runs JavaScript in UTC whatever the host
# zone, while children such as `ps -o lstart=` print the system zone, so on a Europe/Berlin worker a
# live process's start read an hour late and scratch tests judged its pid reused (ompkit-ltawi).
if [ "$(timedatectl show -p Timezone --value 2>/dev/null)" != UTC ]; then
	timedatectl set-timezone UTC
	note "timezone:UTC"
fi
# 3. the suite user, reachable with root's keys, and its work root.
if ! id -u "$SUITE_USER" >/dev/null 2>&1; then
	useradd --create-home --shell /bin/bash "$SUITE_USER"
	note "user:$SUITE_USER"
fi
suite_home=$(getent passwd "$SUITE_USER" | cut -d: -f6)
[ -n "$suite_home" ] || die "suite user has no home"
role_dir="$suite_home/.local/share/omp-kit/test-role"
install -d -m 700 -o "$SUITE_USER" -g "$SUITE_USER" "$suite_home/.ssh" "$suite_home/work"
if ! cmp -s /root/.ssh/authorized_keys "$suite_home/.ssh/authorized_keys"; then
	install -m 600 -o "$SUITE_USER" -g "$SUITE_USER" /root/.ssh/authorized_keys "$suite_home/.ssh/authorized_keys"
	note "authorized_keys:$SUITE_USER"
fi
fi

if [ "$MODE" = smoke ]; then
	stage=$(mktemp -d "$SUITE_HOME/.smoke-$ROLE_DIGEST.XXXXXXXX")
else
	mkdir -p -- "$roles"
	if [ -d "$role" ]; then
		[ "$(ready_marker "$role")" = "$MARKER" ] && probe_role "$role" || die "existing digest role does not match its receipt"
		state=STAGED detail=-
		exit 0
	fi
	stage=$(mktemp -d "$roles/.stage-$ROLE_DIGEST.XXXXXXXX")
fi
chmod 755 "$stage"
mkdir "$stage/bin" "$stage/node"
fetch() { curl -fsSL --connect-timeout 10 --max-time 90 "$@"; }

# Stage the exact Node archive and then the separately pinned npm and JS packages.
# Do not install into the shared npm-global prefix or alter /usr/local/bin.
node_dir="$stage/node/bin"
node_bin="$node_dir/node"
npm_cli="$stage/node/lib/node_modules/npm/bin/npm-cli.js"
fetch -o "$stage/node.tar.xz" "https://nodejs.org/dist/v$NODE_VERSION/node-v$NODE_VERSION-linux-x64.tar.xz"
[ "$(sha256sum "$stage/node.tar.xz" | cut -d' ' -f1)" = "$NODE_SHA256" ] || die "node $NODE_VERSION sha256 mismatch"
tar -xJf "$stage/node.tar.xz" -C "$stage/node" --strip-components=1 --no-same-owner --no-same-permissions
rm -- "$stage/node.tar.xz"
ln -s ../node/bin/node "$stage/bin/node"
PATH="$node_dir:$PATH" timeout -k 2 120 "$node_bin" "$npm_cli" install --global --prefix "$stage" --cache "$stage/.npm-cache" \
	--ignore-scripts --fetch-timeout=30000 --fetch-retries=0 --no-fund --no-audit --loglevel=error "npm@$NPM_VERSION" \
	"@oh-my-pi/pi-coding-agent@latest" "typescript-language-server@$TSLS_VERSION" "typescript@$TS_VERSION" >/dev/null
# MACQUALIFY2 (ompkit-x9msas.109): omp moves daily, so the role takes the current release and never pins or checks it.
note "role-npm:$NPM_VERSION+omp:latest+typescript:$TS_VERSION+tsls:$TSLS_VERSION"
rm -rf -- "$stage/.npm-cache"

bun="/usr/local/bin/bun"
if [ "$("$bun" --version 2>/dev/null || :)" = "$BUN_VERSION" ]; then
	# Bind to its archive executable, not the system's mutable symlink.
	ln -s "$(readlink -f "$bun")" "$stage/bin/bun"
else
	base="https://github.com/oven-sh/bun/releases/download/bun-v$BUN_VERSION"
	fetch -o "$stage/bun.zip" "$base/bun-linux-x64.zip"
	want=$(fetch "$base/SHASUMS256.txt" | awk '$2 == "bun-linux-x64.zip" { print $1 }')
	[ -n "$want" ] && [ "$want" = "$(sha256sum "$stage/bun.zip" | cut -d' ' -f1)" ] || die "bun $BUN_VERSION sha256 mismatch"
	unzip -q "$stage/bun.zip" -d "$stage"
	rm -- "$stage/bun.zip"
	ln -s ../bun-linux-x64/bun "$stage/bin/bun"
fi
# 6b. Docker and the shellcheck engine scripts/commit-preflight.py pins (CI's ubuntu runner and the Mac carry
# both; without them the preflight suites report UNJUDGED shellcheck). The suite user joins the docker group.
if [ "$MODE" = bootstrap ]; then
if ! command -v docker >/dev/null 2>&1; then
	DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=300 -q update >/dev/null
	DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=300 -q -y install docker.io >/dev/null
	note "apt:docker.io"
fi
systemctl is-active --quiet docker || { systemctl enable --now docker >/dev/null 2>&1; note "service:docker"; }
if ! id -nG "$SUITE_USER" | tr ' ' '\n' | grep -qx docker; then
	usermod -aG docker "$SUITE_USER"
	note "group:docker+$SUITE_USER"
fi
if ! docker image inspect "$SHELLCHECK_IMAGE" >/dev/null 2>&1; then
	docker pull -q "$SHELLCHECK_IMAGE" >/dev/null
	note "docker:$SHELLCHECK_IMAGE"
fi
fi
runuser -u "$SUITE_USER" -- docker image inspect "$SHELLCHECK_IMAGE" >/dev/null ||
	die "shellcheck image is unavailable to the suite user; no role changed"
# 6c. python3.11 and regexploit/regexploit-js in one venv (what the Mac's omp-kit-regex-tools provides; the
# regexploit gate and its suites require both), built with a sha256-checked uv release.
uv_bin="$SUITE_HOME/uv-$UV_VERSION/uv"
if [ "$("$uv_bin" --version 2>/dev/null | cut -d' ' -f1-2 || :)" != "uv $UV_VERSION" ]; then
	[ "$MODE" = bootstrap ] || die "pinned uv prerequisite is unavailable; no role changed"
	base="https://github.com/astral-sh/uv/releases/download/$UV_VERSION/uv-x86_64-unknown-linux-gnu.tar.gz"
	rm -rf "$SUITE_HOME/uv-$UV_VERSION"; mkdir -p "$SUITE_HOME/uv-$UV_VERSION"
	curl -fsSL -o "$SUITE_HOME/uv-$UV_VERSION/uv.tar.gz" "$base"
	want=$(curl -fsSL "$base.sha256" | awk '{print $1}')
	[ -n "$want" ] && [ "$want" = "$(sha256sum "$SUITE_HOME/uv-$UV_VERSION/uv.tar.gz" | cut -d' ' -f1)" ] || die "uv $UV_VERSION sha256 mismatch"
	tar -xzf "$SUITE_HOME/uv-$UV_VERSION/uv.tar.gz" -C "$SUITE_HOME/uv-$UV_VERSION" --strip-components=1
	note "uv:$UV_VERSION"
fi
venv="$SUITE_HOME/regexploit-$REGEXPLOIT_VERSION-py$PYTHON311_VERSION"
if [ "$("$venv/bin/python" --version 2>/dev/null || :)" != "Python $PYTHON311_VERSION" ] ||
	! "$venv/bin/python" -c 'import importlib.metadata as m, sys; sys.exit(m.version("regexploit") != sys.argv[1])' "$REGEXPLOIT_VERSION" 2>/dev/null; then
	[ "$MODE" = bootstrap ] || die "pinned Python/regexploit prerequisite is unavailable; no role changed"
	export UV_PYTHON_INSTALL_DIR="$SUITE_HOME/uv-python" UV_CACHE_DIR="$SUITE_HOME/uv-cache"
	"$uv_bin" python install -q "$PYTHON311_VERSION"
	rm -rf "$venv"
	"$uv_bin" venv -q --python "$PYTHON311_VERSION" "$venv"
	"$uv_bin" pip install -q --python "$venv/bin/python" "regexploit==$REGEXPLOIT_VERSION"
	chmod -R a+rX "$SUITE_HOME/uv-python" "$venv"
	note "regexploit:$REGEXPLOIT_VERSION+python:$PYTHON311_VERSION"
fi
js_dir=$(ls -d "$venv"/lib/python*/site-packages/regexploit/bin/javascript 2>/dev/null | head -n 1)
[ -n "$js_dir" ] || die "regexploit $REGEXPLOIT_VERSION ships no JavaScript scanner"
if [ ! -d "$js_dir/node_modules" ]; then
	[ "$MODE" = bootstrap ] || die "regexploit-js parsers are unavailable; no role changed"
	# regexploit-js refuses without its parser modules ("Run (cd .../bin/javascript; npm install)").
	(cd "$js_dir" && PATH="$node_dir:$PATH" "$node_bin" "$npm_cli" install --no-fund --no-audit --loglevel=error >/dev/null)
	chmod -R a+rX "$js_dir/node_modules"
	note "npm:regexploit-js-parsers"
fi
ln -s "$uv_bin" "$stage/bin/uv"
for tool in python3.11 regexploit regexploit-js; do
	ln -s "$venv/bin/$tool" "$stage/bin/$tool"
done

stage_binary() {
	tool=$1 url=$2
	dir="$stage/$tool"
	mkdir "$dir"
	fetch -o "$stage/$tool.tgz" "$url"
	want=$(fetch "$url.sha256" | awk '{print $1}')
	[ -n "$want" ] && [ "$want" = "$(sha256sum "$stage/$tool.tgz" | cut -d' ' -f1)" ] || die "$tool sha256 mismatch"
	tar -xzf "$stage/$tool.tgz" -C "$dir" --no-same-owner --no-same-permissions
	rm -- "$stage/$tool.tgz"
	bin=$(find "$dir" -name "$tool" -type f | head -n 1)
	[ -n "$bin" ] && [ -x "$bin" ] || die "$tool executable missing from pinned release"
	ln -s "../${bin#"$stage/"}" "$stage/bin/$tool"
}
stage_binary br "https://github.com/Dicklesworthstone/beads_rust/releases/download/v$BR_VERSION/br-$BR_VERSION-linux_amd64.tar.gz"
stage_binary rch "https://github.com/Dicklesworthstone/remote_compilation_helper/releases/download/v$RCH_VERSION/rch-v$RCH_VERSION-x86_64-unknown-linux-gnu.tar.gz"

# The exact receipt moves with the checked bin directory. Until this rename neither the staged
# digest nor any active tool changes. Activation under the suite lease is a separate command.
verify=$(probe_role "$stage") || die "staged role failed its actual-path smoke; no role changed"
if [ "$MODE" = smoke ]; then
	printf '%s\n' "$verify"
	state=SMOKE detail=-
	exit 0
fi
python3 -c 'import json,sys; print(json.dumps({"pins": sys.argv[1], "verified": sys.argv[2], "user": sys.argv[3]}, sort_keys=True))' \
	"$MARKER" "$verify" "$SUITE_USER" >"$stage/READY.json"
mv -T -- "$stage" "$role"
stage=
	printf '%s\n' "$verify"
	state=STAGED detail=-
REMOTE
}

failed=0
for host in $HOSTS; do
	echo "== suite-worker-setup $host"
	if response=$(worker_request "$host"); then ssh_rc=0; else ssh_rc=$?; fi
	if ! printf '%s\n' "$response" | awk -v host="$host" -v expected="$expected_state" \
		-v digest="$expected_role" -v rc="$ssh_rc" '
		$1 == "ROLE_OUTCOME" {
			++count; state=$2; observed=$3; restored=$4; reason=$5; fields=NF; final=1; next
		}
		{ print; final=0 }
		END {
			valid = count == 1 && final && fields == 5 && observed == digest && length(digest) == 64
			restore = restored == "none" || (length(restored) == 64 && restored ~ /^[0-9a-f]+$/)
			if (valid && rc == 0 && state == expected && reason == "-" &&
				((state == "ROLLED_BACK" && restore) || (state != "ROLLED_BACK" && restored == "-"))) {
				print "ROLE_RESULT", host, state, digest, restored, "-"; exit 0
			}
			if (!(valid && rc != 0 && rc != 255 && state == "FAILED" && reason ~ /^[a-z_]+$/ && (restore || restored == "-" || restored == "unknown"))) {
				restored="unknown"; reason="missing_or_invalid_worker_receipt"
			}
			print "ROLE_RESULT", host, "FAILED", digest, restored, reason; exit 1
		}'; then
		failed=1
	fi
done
exit "$failed"
