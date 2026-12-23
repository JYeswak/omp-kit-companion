#!/bin/sh
# install-ovnfs-broker.sh — OVNFS-OWNER1 (ompkit-4ssfue.1).
# Standalone broker control, run from the installed kit asset root (no checkout on PATH):
#   install-ovnfs-broker.sh provision --workspace DIR --rollback DIR
#   install-ovnfs-broker.sh enroll --workspace DIR --seat-map FILE --rollback DIR
#   install-ovnfs-broker.sh cutover --workspace DIR --preflight FILE --rollback DIR
#   install-ovnfs-broker.sh rollback --workspace DIR --rollback DIR
# The installer runs as the invoking uid; @PRINCIPAL@ selects only a same-user seat credential and
# never grants authority or a dedicated OS principal. seat.json is a 0600 per-seat credential; seats.json holds only token SHA-256 hashes.
# Every mutation saves the previous plist and state files in ROLLBACK before replacing them.
set -u

LABEL="ai.zeststream.ovnfs-broker"
PROVISIONED=0
SEAT_MAP=""
PREFLIGHT=""
WORKSPACE=""
ROLLBACK=""
VERB=""
EXPECT=""
for arg in "$@"; do
	if [ -n "$EXPECT" ]; then
		case "$EXPECT" in
			workspace) WORKSPACE=$arg ;;
			rollback) ROLLBACK=$arg ;;
			seat-map) SEAT_MAP=$arg ;;
			preflight) PREFLIGHT=$arg ;;
		esac
		EXPECT=""
		continue
	fi
	case "$arg" in
		provision | enroll | cutover | rollback)
			if [ -n "$VERB" ]; then printf 'install-ovnfs-broker: more than one verb\n' >&2; exit 2; fi
			VERB=$arg ;;
		--workspace | --rollback | --seat-map | --preflight)
			EXPECT=${arg#--} ;;
		--workspace=* | --rollback=* | --seat-map=* | --preflight=*)
			key=${arg%%=*}; value=${arg#*=}
			case "$key" in
				--workspace) WORKSPACE=$value ;;
				--rollback) ROLLBACK=$value ;;
				--seat-map) SEAT_MAP=$value ;;
				--preflight) PREFLIGHT=$value ;;
			esac ;;
		-h | --help)
			printf 'usage: install-ovnfs-broker.sh provision|enroll|cutover|rollback --workspace DIR [--seat-map FILE] [--preflight FILE] --rollback DIR\n'
			exit 0 ;;
		*) printf 'install-ovnfs-broker: unknown argument %s\n' "$arg" >&2; exit 2 ;;
	esac
done
[ -n "$VERB" ] || { printf 'install-ovnfs-broker: a verb is required\n' >&2; exit 2; }
[ -z "$EXPECT" ] || { printf 'install-ovnfs-broker: %s needs a value\n' "--$EXPECT" >&2; exit 2; }
need_abs() {
	case "$1" in /*) ;; *) return 1 ;; esac
	na_dir=$(dirname -- "$1")
	na_base=$(basename -- "$1")
	[ "$(CDPATH='' cd -- "$na_dir" 2>/dev/null && pwd -P)/$na_base" = "$1" ]
}
if [ -z "${HOME:-}" ] || ! need_abs "$HOME"; then printf 'install-ovnfs-broker: HOME must be absolute\n' >&2; exit 2; fi
if [ -z "$WORKSPACE" ] || ! need_abs "$WORKSPACE"; then printf 'install-ovnfs-broker: --workspace must be an absolute normalized directory\n' >&2; exit 2; fi
if [ -z "$ROLLBACK" ] || ! need_abs "$ROLLBACK"; then printf 'install-ovnfs-broker: --rollback must be an absolute normalized directory\n' >&2; exit 2; fi
case "$WORKSPACE" in "$ROLLBACK"/* | "$ROLLBACK") printf 'install-ovnfs-broker: rollback must not sit inside the workspace\n' >&2; exit 2 ;; esac
ASSETS=$(CDPATH='' cd -- "$(dirname -- "$0")/.." && pwd -P) || { printf 'install-ovnfs-broker: cannot resolve the asset root\n' >&2; exit 2; }
TEMPLATE="$ASSETS/packaging/macos/$LABEL.plist"
[ -f "$TEMPLATE" ] || { printf 'install-ovnfs-broker: MISSING_TEMPLATE: %s\n' "$TEMPLATE" >&2; exit 2; }
STATE_HOME="${XDG_STATE_HOME:-$HOME/.local/state}"
case "$STATE_HOME" in /*) ;; *) printf 'install-ovnfs-broker: XDG_STATE_HOME must be absolute\n' >&2; exit 2 ;; esac
BROKER_STATE="$STATE_HOME/omp-kit/ovnfs-broker"
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
LOG="$HOME/Library/Logs/omp-kit/$LABEL.log"
PRINCIPAL="${BROKER_PRINCIPAL:-$(id -un)}"
case "$PRINCIPAL" in "" | *[!A-Za-z0-9._:@-]*) printf 'install-ovnfs-broker: invalid broker principal\n' >&2; exit 2 ;; esac
uid_of=$(id -u)
owner_of() {
	if stat -f '%u' "$1" >/dev/null 2>&1; then stat -f '%u' "$1"; else stat -c '%u' "$1"; fi
}
private_dir() {
	mkdir -p "$1" || return 1
	chmod 700 "$1" || return 1
	[ "$(owner_of "$1")" = "$uid_of" ] || { printf 'install-ovnfs-broker: REFUSED: %s is not owned by uid %s\n' "$1" "$uid_of" >&2; return 1; }
}
launchctl_bin=$(command -v launchctl 2>/dev/null) || launchctl_bin=""
save_backup() {
	private_dir "$ROLLBACK" || exit 1
	if [ -f "$PLIST" ]; then cp "$PLIST" "$ROLLBACK/$LABEL.plist.bak" || exit 1; else printf 'absent\n' > "$ROLLBACK/$LABEL.plist.bak" || exit 1; fi
	if [ -f "$BROKER_STATE/seats.json" ]; then cp "$BROKER_STATE/seats.json" "$ROLLBACK/seats.json.bak" || exit 1; fi
	if [ -f "$BROKER_STATE/seat.json" ]; then cp "$BROKER_STATE/seat.json" "$ROLLBACK/seat.json.bak" || exit 1; fi
	marker=0
	if [ "$PROVISIONED" = 1 ]; then marker=1
	elif [ -f "$ROLLBACK/provisioned" ] && [ "$(cat "$ROLLBACK/provisioned" 2>/dev/null)" = 1 ]; then marker=1
	fi
	printf '%s\n' "$marker" > "$ROLLBACK/provisioned" || exit 1
}
render_plist() {
	sed -e "s|@KIT@|$KIT_BIN|g" -e "s|@WORKSPACE@|$WORKSPACE|g" -e "s|@STATE@|$STATE_HOME|g" \
		-e "s|@HOME@|$HOME|g" -e "s|@LOG@|$LOG|g" "$TEMPLATE" > "$ROLLBACK/rendered.plist" || return 1
}
resolve_kit() {
	if [ -n "${OMP_KIT_BIN:-}" ]; then KIT_BIN=$OMP_KIT_BIN
	elif [ -x "$HOME/.local/bin/omp-kit" ]; then KIT_BIN="$HOME/.local/bin/omp-kit"
	elif [ -x "$ASSETS/omp-kit" ]; then KIT_BIN="$ASSETS/omp-kit"
	else KIT_BIN=""
	fi
	case "$KIT_BIN" in /*) ;; *) printf 'install-ovnfs-broker: MISSING_ASSET: installed omp-kit executable not found\n' >&2; return 1 ;; esac
}
bootstrap() {
	[ -n "$launchctl_bin" ] || return 0
	private_dir "$HOME/Library/LaunchAgents" || return 1
	private_dir "$(dirname -- "$LOG")" || return 1
	cp "$ROLLBACK/rendered.plist" "$PLIST" || return 1
	chmod 600 "$PLIST" || return 1
	if "$launchctl_bin" print "gui/$uid_of/$LABEL" >/dev/null 2>&1; then
		"$launchctl_bin" bootout "gui/$uid_of/$LABEL" >/dev/null 2>&1 || true
	fi
	"$launchctl_bin" bootstrap "gui/$uid_of" "$PLIST" || return 1
	"$launchctl_bin" print "gui/$uid_of/$LABEL" >/dev/null 2>&1 || return 1
}

case "$VERB" in
	provision)
		private_dir "$BROKER_STATE" || exit 1
		private_dir "$BROKER_STATE/identity" || exit 1
		for d in "$WORKSPACE" "$STATE_HOME/omp-kit/ovnfs-owner" "$STATE_HOME/omp-kit/ovnfs-owner/stamps"; do
			private_dir "$d" || exit 1
		done
		PROVISIONED=1
		save_backup
		resolve_kit || exit 1
		render_plist || { printf 'install-ovnfs-broker: cannot render the broker plist\n' >&2; exit 1; }
		bootstrap || { printf 'install-ovnfs-broker: bootstrap failed; prior plist retained in %s\n' "$ROLLBACK" >&2; exit 1; }
		printf 'install-ovnfs-broker: provisioned workspace=%s principal=%s state=%s plist=%s\n' "$WORKSPACE" "$PRINCIPAL" "$BROKER_STATE" "$PLIST"
		;;
	enroll)
		[ "$PROVISIONED" = 1 ] || [ -f "$ROLLBACK/provisioned" ] || { printf 'install-ovnfs-broker: provision the workspace first\n' >&2; exit 2; }
		if [ -z "$SEAT_MAP" ] || ! need_abs "$SEAT_MAP"; then printf 'install-ovnfs-broker: --seat-map must be an absolute file\n' >&2; exit 2; fi
		[ -f "$SEAT_MAP" ] || { printf 'install-ovnfs-broker: MISSING_SEAT_MAP: %s\n' "$SEAT_MAP" >&2; exit 2; }
		private_dir "$BROKER_STATE" || exit 1
		save_backup
		bun_bin=$(command -v bun 2>/dev/null) || bun_bin=""
		[ -n "$bun_bin" ] || { printf 'install-ovnfs-broker: bun is required to hash seat tokens; nothing was changed\n' >&2; exit 1; }
		# shellcheck disable=SC2016
		SEAT_MAP="$SEAT_MAP" BROKER_STATE="$BROKER_STATE" PRINCIPAL="$PRINCIPAL" "$bun_bin" -e '
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
const map = JSON.parse(await Bun.file(process.env.SEAT_MAP).text());
if (map?.schema_version !== 1 || !Array.isArray(map.seats)) throw new Error("seat map schema_version 1 with seats[] required");
const pattern = /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$/;
const seats = [], owners = new Set(), ids = new Set(), hashes = new Set();
let mine = null;
for (const row of map.seats) {
	if (!row || typeof row !== "object" || typeof row.principal !== "string" || typeof row.seat !== "string" || typeof row.token !== "string") throw new Error("each seat needs principal, seat and token");
	if (!pattern.test(row.principal) || !pattern.test(row.seat) || row.token.length < 8) throw new Error("invalid seat map row");
	const hash = createHash("sha256").update(row.token, "utf8").digest("hex");
	if (owners.has(row.principal) || ids.has(row.seat) || hashes.has(hash)) throw new Error("duplicate seat map principal, seat or token");
	owners.add(row.principal); ids.add(row.seat); hashes.add(hash);
	seats.push({ principal: row.principal, seat: row.seat, token_sha256: hash });
	if (row.principal === process.env.PRINCIPAL) mine = row;
}
const dir = process.env.BROKER_STATE;
writeFileSync(join(dir, "seats.json"), `${JSON.stringify({ schema_version: 1, seats }, null, 2)}\n`, { mode: 0o600 });
if (mine) writeFileSync(join(dir, "seat.json"), `${JSON.stringify({ schema_version: 1, principal: mine.principal, seat: mine.seat, token: mine.token }, null, 2)}\n`, { mode: 0o600 });
' || { printf 'install-ovnfs-broker: seat map refused; previous files kept in %s\n' "$ROLLBACK" >&2; exit 1; }
		chmod 600 "$BROKER_STATE/seats.json" 2>/dev/null || true
		[ ! -f "$BROKER_STATE/seat.json" ] || chmod 600 "$BROKER_STATE/seat.json"
		printf 'install-ovnfs-broker: enrolled %s seat(s); credential only for %s\n' "$(grep -c '"seat"' "$BROKER_STATE/seats.json" 2>/dev/null || printf '0')" "$PRINCIPAL"
		;;
	cutover)
		if [ -z "$PREFLIGHT" ] || ! need_abs "$PREFLIGHT"; then printf 'install-ovnfs-broker: --preflight must be an absolute receipt file\n' >&2; exit 2; fi
		[ -f "$PREFLIGHT" ] || { printf 'install-ovnfs-broker: MISSING_PREFLIGHT: %s\n' "$PREFLIGHT" >&2; exit 2; }
		[ -f "$BROKER_STATE/seats.json" ] || { printf 'install-ovnfs-broker: enroll a seat map before cutover\n' >&2; exit 2; }
		save_backup
		resolve_kit || exit 1
		render_plist || exit 1
		bootstrap || { printf 'install-ovnfs-broker: cutover bootstrap failed; prior plist retained in %s\n' "$ROLLBACK" >&2; exit 1; }
		if [ -n "$launchctl_bin" ]; then
			"$launchctl_bin" print "gui/$uid_of/$LABEL" > "$ROLLBACK/cutover-readback.txt" 2>&1 || { printf 'install-ovnfs-broker: installed job readback failed; prior ACL unchanged\n' >&2; exit 1; }
		fi
		printf 'install-ovnfs-broker: cutover complete label=%s plist=%s seat_state=%s\n' "$LABEL" "$PLIST" "$BROKER_STATE"
		;;
	rollback)
		[ -f "$ROLLBACK/$LABEL.plist.bak" ] || { printf 'install-ovnfs-broker: no rollback bundle in %s\n' "$ROLLBACK" >&2; exit 2; }
		if [ -n "$launchctl_bin" ]; then "$launchctl_bin" bootout "gui/$uid_of/$LABEL" >/dev/null 2>&1 || true; fi
		if [ "$(cat "$ROLLBACK/$LABEL.plist.bak")" = absent ]; then rm -f "$PLIST"; else cp "$ROLLBACK/$LABEL.plist.bak" "$PLIST" && chmod 600 "$PLIST"; fi
		if [ -f "$ROLLBACK/seats.json.bak" ]; then cp "$ROLLBACK/seats.json.bak" "$BROKER_STATE/seats.json" && chmod 600 "$BROKER_STATE/seats.json"; else rm -f "$BROKER_STATE/seats.json"; fi
		if [ -f "$ROLLBACK/seat.json.bak" ]; then cp "$ROLLBACK/seat.json.bak" "$BROKER_STATE/seat.json" && chmod 600 "$BROKER_STATE/seat.json"; else rm -f "$BROKER_STATE/seat.json"; fi
		if [ -n "$launchctl_bin" ] && [ -f "$PLIST" ] && [ -f "$ROLLBACK/provisioned" ] && [ "$(cat "$ROLLBACK/provisioned")" = 1 ]; then
			"$launchctl_bin" bootstrap "gui/$uid_of" "$PLIST" >/dev/null 2>&1 || true
		fi
		printf 'install-ovnfs-broker: restored prior plist and seat state from %s\n' "$ROLLBACK"
		;;
esac
