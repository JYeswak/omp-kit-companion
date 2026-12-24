#!/bin/sh
# install-ovnfs-reaper.sh — OVNFS-REAPER1 (ompkit-4ssfue.3).
# Packaged reaper install, run from the installed kit asset root (no checkout on PATH):
#   install-ovnfs-reaper.sh provision --workspace DIR --rollback DIR
#   install-ovnfs-reaper.sh stage --workspace DIR --rollback DIR
#   install-ovnfs-reaper.sh cutover --workspace DIR --rollback DIR
#   install-ovnfs-reaper.sh rollback --workspace DIR --rollback DIR
# provision renders the plist and saves the previous one in ROLLBACK; stage enrolls the
# single reaper label and records the scratch jobs it must leave alone; cutover verifies
# the staged bytes, refuses a duplicate reaper label or a reused name, installs and
# bootstraps outside any checkout; a failed bootstrap restores the previous plist and
# keeps ROLLBACK intact; rollback restores the previous plist exactly.
set -u

LABEL="ai.zeststream.ovnfs-reaper"
NOUN="install-ovnfs-reaper"
PROVISIONED=0
WORKSPACE=""
ROLLBACK=""
VERB=""
EXPECT=""
for arg in "$@"; do
	if [ -n "$EXPECT" ]; then
		case "$EXPECT" in
			workspace) WORKSPACE=$arg ;;
			rollback) ROLLBACK=$arg ;;
		esac
		EXPECT=""
		continue
	fi
	case "$arg" in
		provision | stage | cutover | rollback)
			if [ -n "$VERB" ]; then printf '%s: more than one verb\n' "$NOUN" >&2; exit 2; fi
			VERB=$arg ;;
		--workspace | --rollback)
			EXPECT=${arg#--} ;;
		--workspace=* | --rollback=*)
			key=${arg%%=*}; value=${arg#*=}
			case "$key" in
				--workspace) WORKSPACE=$value ;;
				--rollback) ROLLBACK=$value ;;
			esac ;;
		-h | --help)
			printf 'usage: install-ovnfs-reaper.sh provision|stage|cutover|rollback --workspace DIR --rollback DIR\n'
			exit 0 ;;
		*) printf '%s: unknown argument %s\n' "$NOUN" "$arg" >&2; exit 2 ;;
	esac
done
[ -n "$VERB" ] || { printf '%s: a verb is required\n' "$NOUN" >&2; exit 2; }
[ -z "$EXPECT" ] || { printf '%s: %s needs a value\n' "$NOUN" "--$EXPECT" >&2; exit 2; }
need_abs() {
	case "$1" in /*) ;; *) return 1 ;; esac
	na_dir=$(dirname -- "$1")
	na_base=$(basename -- "$1")
	[ "$(CDPATH='' cd -- "$na_dir" 2>/dev/null && pwd -P)/$na_base" = "$1" ]
}
if [ -z "${HOME:-}" ] || ! need_abs "$HOME"; then printf '%s: HOME must be absolute\n' "$NOUN" >&2; exit 2; fi
if [ -z "$WORKSPACE" ] || ! need_abs "$WORKSPACE"; then printf '%s: --workspace must be an absolute normalized directory\n' "$NOUN" >&2; exit 2; fi
if [ -z "$ROLLBACK" ] || ! need_abs "$ROLLBACK"; then printf '%s: --rollback must be an absolute normalized directory\n' "$NOUN" >&2; exit 2; fi
case "$WORKSPACE" in "$ROLLBACK"/* | "$ROLLBACK") printf '%s: rollback must not sit inside the workspace\n' "$NOUN" >&2; exit 2 ;; esac
case "$ROLLBACK" in "$WORKSPACE"/* | "$WORKSPACE") printf '%s: workspace must not sit inside the rollback bundle\n' "$NOUN" >&2; exit 2 ;; esac
ASSETS=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd -P) || { printf '%s: cannot resolve the asset root\n' "$NOUN" >&2; exit 2; }
TEMPLATE="$ASSETS/packaging/macos/$LABEL.plist"
if [ ! -f "$TEMPLATE" ]; then printf '%s: MISSING_TEMPLATE: %s\n' "$NOUN" "$TEMPLATE" >&2; exit 2; fi
STATE_HOME="${XDG_STATE_HOME:-$HOME/.local/state}"
case "$STATE_HOME" in /*) ;; *) printf '%s: XDG_STATE_HOME must be absolute\n' "$NOUN" >&2; exit 2 ;; esac
REAPER_STATE="$STATE_HOME/omp-kit"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/omp-kit/$LABEL.log"
STAGED="$ROLLBACK/rendered.plist"
STAGE_RECORD="$ROLLBACK/reaper-stage.json"
SCRATCH_RECORD="$ROLLBACK/scratch-jobs.json"
uid_of=$(id -u)
owner_of() {
	if stat -f '%u' "$1" >/dev/null 2>&1; then stat -f '%u' "$1"; else stat -c '%u' "$1"; fi
}
private_dir() {
	mkdir -p "$1" || return 1
	chmod 700 "$1" || return 1
	[ "$(owner_of "$1")" = "$uid_of" ] || { printf '%s: REFUSED: %s is not owned by uid %s\n' "$NOUN" "$1" "$uid_of" >&2; return 1; }
}
launchctl_bin=$(command -v launchctl 2>/dev/null) || launchctl_bin=""
sha_file() {
	if command -v shasum >/dev/null 2>&1; then shasum -a 256 "$1" | awk '{print $1}'
	else sha256sum "$1" | awk '{print $1}'; fi
}
resolve_kit() {
	if [ -n "${OMP_KIT_BIN:-}" ]; then KIT_BIN=$OMP_KIT_BIN
	elif [ -x "$HOME/.local/bin/omp-kit" ]; then KIT_BIN="$HOME/.local/bin/omp-kit"
	elif [ -x "$ASSETS/omp-kit" ]; then KIT_BIN="$ASSETS/omp-kit"
	else KIT_BIN=""
	fi
	case "$KIT_BIN" in /*) ;; *) printf '%s: MISSING_ASSET: installed omp-kit executable not found\n' "$NOUN" >&2; return 1 ;; esac
	[ -x "$KIT_BIN" ] || { printf '%s: MISSING_ASSET: %s is not executable\n' "$NOUN" "$KIT_BIN" >&2; return 1; }
	case "$KIT_BIN" in "$WORKSPACE"/*) printf '%s: MISSING_ASSET: omp-kit must install outside the workspace checkout\n' "$NOUN" >&2; return 1 ;; esac
}
save_backup() {
	private_dir "$ROLLBACK" || exit 1
	if [ -f "$PLIST" ]; then cp "$PLIST" "$ROLLBACK/$LABEL.plist.bak" || exit 1; else printf 'absent\n' > "$ROLLBACK/$LABEL.plist.bak" || exit 1; fi
	marker=0
	if [ "$PROVISIONED" = 1 ]; then marker=1
	elif [ -f "$ROLLBACK/provisioned" ] && [ "$(cat "$ROLLBACK/provisioned" 2>/dev/null)" = 1 ]; then marker=1
	fi
	printf '%s\n' "$marker" > "$ROLLBACK/provisioned" || exit 1
}
render_plist() {
	sed -e "s|@KIT@|$KIT_BIN|g" -e "s|@WORKSPACE@|$WORKSPACE|g" -e "s|@STATE@|$STATE_HOME|g" \
		-e "s|@HOME@|$HOME|g" -e "s|@LOG@|$LOG|g" "$TEMPLATE" > "$STAGED" || return 1
}
# Every installed reaper-like label besides ours is a duplicate service (F16). Scratch jobs are
# recorded and left alone; this installer never touches them.
scan_labels() {
	launch_dir="$HOME/Library/LaunchAgents"
	[ -d "$launch_dir" ] || return 0
	for f in "$launch_dir"/*.plist; do
		[ -f "$f" ] || continue
		base=$(basename -- "$f")
		case "$base" in
			*ovnfs-reaper.plist)
				name=${base%.plist}
				if [ "$name" != "$LABEL" ]; then printf 'duplicate %s\n' "$name"; fi ;;
		esac
		if grep -q '<string>com\.omp-kit\.ovnfs-reaper</string>' "$f" 2>/dev/null; then printf 'duplicate com.omp-kit.ovnfs-reaper\n'; fi
		if grep -q '<string>com\.omp-kit\.scratch-reaper</string>' "$f" 2>/dev/null; then printf 'scratch com.omp-kit.scratch-reaper\n'; fi
		if grep -q '<string>com\.omp-kit\.omp-watch</string>' "$f" 2>/dev/null; then printf 'scratch com.omp-kit.omp-watch\n'; fi
	done
}
bootstrap() {
	[ -n "$launchctl_bin" ] || return 0
	private_dir "$HOME/Library/LaunchAgents" || return 1
	private_dir "$(dirname -- "$LOG")" || return 1
	cp "$STAGED" "$PLIST" || return 1
	chmod 600 "$PLIST" || return 1
	if "$launchctl_bin" print "gui/$uid_of/$LABEL" >/dev/null 2>&1; then
		"$launchctl_bin" bootout "gui/$uid_of/$LABEL" >/dev/null 2>&1 || true
	fi
	"$launchctl_bin" bootstrap "gui/$uid_of" "$PLIST" || return 1
	"$launchctl_bin" print "gui/$uid_of/$LABEL" >/dev/null 2>&1 || return 1
}
restore_prior_plist() {
	if [ -f "$ROLLBACK/$LABEL.plist.bak" ]; then
		if [ "$(cat "$ROLLBACK/$LABEL.plist.bak")" = absent ]; then rm -f "$PLIST"; else cp "$ROLLBACK/$LABEL.plist.bak" "$PLIST" && chmod 600 "$PLIST"; fi
	fi
}

case "$VERB" in
	provision)
		private_dir "$REAPER_STATE" || exit 1
		private_dir "$WORKSPACE" || exit 1
		PROVISIONED=1
		save_backup
		resolve_kit || exit 1
		render_plist || { printf '%s: cannot render the reaper plist\n' "$NOUN" >&2; exit 1; }
		chmod 600 "$STAGED" || exit 1
		printf '%s\n' "$PROVISIONED" > "$ROLLBACK/provisioned" || exit 1
		printf '%s: provisioned workspace=%s kit=%s state=%s staged=%s\n' "$NOUN" "$WORKSPACE" "$KIT_BIN" "$REAPER_STATE" "$STAGED"
		;;
	stage)
		[ "$PROVISIONED" = 1 ] || [ -f "$ROLLBACK/provisioned" ] || { printf '%s: provision first\n' "$NOUN" >&2; exit 2; }
		[ -f "$STAGED" ] || { printf '%s: MISSING_STAGE: %s\n' "$NOUN" "$STAGED" >&2; exit 2; }
		[ -f "$TEMPLATE" ] || { printf '%s: MISSING_TEMPLATE: %s\n' "$NOUN" "$TEMPLATE" >&2; exit 2; }
		resolve_kit || exit 1
		PLIST_SHA=$(sha_file "$STAGED")
		TEMPLATE_SHA=$(sha_file "$TEMPLATE")
		# shellcheck disable=SC2016
		STAGED="$STAGED" PLIST_SHA="$PLIST_SHA" TEMPLATE_SHA="$TEMPLATE_SHA" WORKSPACE="$WORKSPACE" KIT_BIN="$KIT_BIN" RECORD="$STAGE_RECORD" "$(command -v python3)" -c '
import json, os, re, sys
staged = open(os.environ["STAGED"], encoding="utf-8").read()
block = staged[staged.index("<key>ProgramArguments</key>"):]
argv = re.findall(r"<string>([^<]*)</string>", block)
label = re.search(r"<key>Label</key>\s*<string>([^<]*)</string>", staged)
if not label or label.group(1) != "ai.zeststream.ovnfs-reaper":
    raise SystemExit("REAPER_STAGE_LABEL")
if any(word == "scratch" or word == "scratch-reaper" for word in argv):
    raise SystemExit("REAPER_SCOPE_SCRATCH")
for need in ("checkouts", "reap", "--apply", "--yes", "--batch-size"):
    if need not in argv:
        raise SystemExit("REAPER_SCOPE_CHECKOUT")
if os.environ["KIT_BIN"] in argv and os.environ["WORKSPACE"] and argv[0].startswith(os.environ["WORKSPACE"] + "/"):
    raise SystemExit("REAPER_ASSET_IN_CHECKOUT")
record = {"schema_version": 1, "label": label.group(1), "plist_sha256": os.environ["PLIST_SHA"],
          "template_sha256": os.environ["TEMPLATE_SHA"], "argv": argv, "workspace": os.environ["WORKSPACE"]}
with open(os.environ["RECORD"], "w", encoding="utf-8") as fh:
    json.dump(record, fh, indent=2)
    fh.write("\n")
os.chmod(os.environ["RECORD"], 0o600)
' || { printf '%s: REAPER_STAGE_REFUSED: staged plist does not match the checkout scope\n' "$NOUN" >&2; exit 1; }
		{ printf 'schema_version 1\n'; printf 'label %s\n' "$LABEL"; scan_labels; } > "$SCRATCH_RECORD" || exit 1
		chmod 600 "$SCRATCH_RECORD" || exit 1
		printf '%s: staged label=%s plist_sha=%s\n' "$NOUN" "$LABEL" "$PLIST_SHA"
		;;
	cutover)
		[ "$PROVISIONED" = 1 ] || [ -f "$ROLLBACK/provisioned" ] || { printf '%s: provision first\n' "$NOUN" >&2; exit 2; }
		[ -f "$STAGED" ] || { printf '%s: MISSING_STAGE: %s\n' "$NOUN" "$STAGED" >&2; exit 2; }
		[ -f "$STAGE_RECORD" ] || { printf '%s: MISSING_STAGE_RECORD: %s\n' "$NOUN" "$STAGE_RECORD" >&2; exit 2; }
		[ -f "$TEMPLATE" ] || { printf '%s: MISSING_TEMPLATE: %s\n' "$NOUN" "$TEMPLATE" >&2; exit 2; }
		resolve_kit || exit 1
		CURRENT_SHA=$(sha_file "$STAGED")
		TEMPLATE_SHA=$(sha_file "$TEMPLATE")
		# shellcheck disable=SC2016
		STAGED="$STAGED" CURRENT_SHA="$CURRENT_SHA" TEMPLATE_SHA="$TEMPLATE_SHA" WORKSPACE="$WORKSPACE" KIT_BIN="$KIT_BIN" RECORD="$STAGE_RECORD" "$(command -v python3)" -c '
import json, os, sys
try:
    rec = json.load(open(os.environ["RECORD"], encoding="utf-8"))
except Exception:
    raise SystemExit("REAPER_STAGE_MISSING")
if rec.get("schema_version") != 1 or rec.get("label") != "ai.zeststream.ovnfs-reaper":
    raise SystemExit("REAPER_STAGE_LABEL")
if rec.get("plist_sha256") != os.environ["CURRENT_SHA"]:
    raise SystemExit("REAPER_STAGE_BYTES")
if rec.get("template_sha256") != os.environ["TEMPLATE_SHA"]:
    raise SystemExit("REAPER_STAGE_ASSET")
argv = rec.get("argv") or []
if "checkouts" not in argv or "reap" not in argv or "--batch-size" not in argv:
    raise SystemExit("REAPER_SCOPE_CHECKOUT")
if "--apply" not in argv or "--yes" not in argv:
    raise SystemExit("REAPER_SCOPE_CHECKOUT")
if any(word == "scratch" or word == "scratch-reaper" for word in argv):
    raise SystemExit("REAPER_SCOPE_SCRATCH")
if rec.get("workspace") != os.environ["WORKSPACE"]:
    raise SystemExit("REAPER_STAGE_WORKSPACE")
if os.environ["KIT_BIN"].startswith(os.environ["WORKSPACE"] + "/"):
    raise SystemExit("REAPER_ASSET_IN_CHECKOUT")
' || { printf '%s: REAPER_STAGE_MISMATCH: staged plist changed or does not match this cutover\n' "$NOUN" >&2; exit 1; }
	DUPES=$(scan_labels | awk '$1 == "duplicate" { print $2 }')
	if [ -n "$DUPES" ]; then
		printf '%s: DUPLICATE_SERVICE: another reaper is installed: %s\n' "$NOUN" "$DUPES" >&2
		exit 1
	fi
	if [ -f "$PLIST" ] && ! grep -q "<string>$LABEL</string>" "$PLIST" 2>/dev/null; then
		printf '%s: NAME_REUSED: %s holds a different job label\n' "$NOUN" "$PLIST" >&2
		exit 1
	fi
	PROVISIONED=1
	if ! bootstrap; then
		restore_prior_plist
		printf '%s: BOOTSTRAP_FAILED: prior plist restored; rollback bundle retained in %s\n' "$NOUN" "$ROLLBACK" >&2
		exit 1
	fi
	if [ -n "$launchctl_bin" ]; then
		"$launchctl_bin" print "gui/$uid_of/$LABEL" > "$ROLLBACK/cutover-readback.txt" 2>&1 || { restore_prior_plist; printf '%s: READBACK_FAILED: prior plist restored\n' "$NOUN" >&2; exit 1; }
	fi
	printf '%s: cutover complete label=%s plist=%s scope=checkouts/reap\n' "$NOUN" "$LABEL" "$PLIST"
	;;
	rollback)
		[ -f "$ROLLBACK/$LABEL.plist.bak" ] || { printf '%s: no rollback bundle in %s\n' "$NOUN" "$ROLLBACK" >&2; exit 2; }
		if [ -n "$launchctl_bin" ]; then "$launchctl_bin" bootout "gui/$uid_of/$LABEL" >/dev/null 2>&1 || true; fi
		if [ "$(cat "$ROLLBACK/$LABEL.plist.bak")" = absent ]; then rm -f "$PLIST"; else cp "$ROLLBACK/$LABEL.plist.bak" "$PLIST" && chmod 600 "$PLIST"; fi
		if [ -n "$launchctl_bin" ] && [ -f "$PLIST" ] && [ -f "$ROLLBACK/provisioned" ] && [ "$(cat "$ROLLBACK/provisioned")" = 1 ]; then
			"$launchctl_bin" bootstrap "gui/$uid_of" "$PLIST" >/dev/null 2>&1 || true
		fi
		printf '%s: restored prior reaper plist from %s\n' "$NOUN" "$ROLLBACK"
		;;
esac
