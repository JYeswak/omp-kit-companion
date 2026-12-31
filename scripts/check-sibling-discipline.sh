#!/bin/sh
# check-sibling-discipline.sh -- executable sibling-dependency discipline (SIBLING1, ompkit-0ckbe.15).
#
# Rule 1: refuse [patch.*]/[replace] substitution tables, path edges to sibling
# checkouts, cargo source replacements, and non-exact fleet version pins.
# Rule 4: audit every asupersync:: symbol the port consumes against the recorded
# registry surface, so a widened import is visible as a diff.
#
# Portable POSIX sh. Manifests are read line-wise (one dependency edge per line,
# the enforced style); no compile and no network needed, so the check runs in
# exactly the broken-tree state it exists to diagnose.
#
# Usage:
#   sh scripts/check-sibling-discipline.sh --root DIR [--surface FILE]
#   sh scripts/check-sibling-discipline.sh --surface FILE [--root DIR]
#   sh scripts/check-sibling-discipline.sh --selftest
set -u

sib_root="."
sib_root_given=0
sib_surface=""
sib_selftest=0

while [ "$#" -gt 0 ]; do
	case "$1" in
		--root)
			[ "$#" -ge 2 ] || { printf 'error: --root needs a directory\n' >&2; exit 2; }
			sib_root="$2"; sib_root_given=1; shift 2 ;;
		--surface)
			[ "$#" -ge 2 ] || { printf 'error: --surface needs a file\n' >&2; exit 2; }
			sib_surface="$2"; shift 2 ;;
		--selftest) sib_selftest=1; shift ;;
		-h|--help)
			printf 'usage: %s [--root DIR] [--surface FILE] | --selftest\n' "$0"
			exit 0 ;;
		*) printf 'error: unknown arg %s\n' "$1" >&2; exit 2 ;;
	esac
done

# Manifest files under a root, excluding build output and VCS metadata.
sib_manifests() {
	find "$1" -name 'Cargo.toml' -not -path '*/target/*' -not -path '*/.git/*' 2>/dev/null
}

# Rule 1: patch/replace/path/source-override ban plus exact fleet pins.
sib_check_root() {
	sib_cr_root="$1"
	[ -d "$sib_cr_root" ] || {
		printf 'error: no such directory %s\n' "$sib_cr_root" >&2
		return 2
	}
	sib_cr_manifests=$(sib_manifests "$sib_cr_root")
	[ -n "$sib_cr_manifests" ] || {
		printf 'FAIL: no Cargo.toml manifests under %s (nothing to judge)\n' "$sib_cr_root" >&2
		return 1
	}
	sib_cr_fail=0

	# Any [patch.<source>] table re-points a published crate at another source.
	sib_cr_patch=$(grep -rnE '^[[:space:]]*\[[[:space:]]*patch\.' --include='Cargo.toml' --exclude-dir=target --exclude-dir=.git "$sib_cr_root" 2>/dev/null) || sib_cr_patch=""
	if [ -n "$sib_cr_patch" ]; then
		printf 'FAIL: %s contains a [patch.*] substitution table (Rule 1)\n' "$sib_cr_root" >&2
		printf '%s\n' "$sib_cr_patch" >&2
		sib_cr_files=$(grep -rlE '^[[:space:]]*\[[[:space:]]*patch\.' --include='Cargo.toml' --exclude-dir=target --exclude-dir=.git "$sib_cr_root" 2>/dev/null) || sib_cr_files=""
		for sib_cr_f in $sib_cr_files; do
			sed -n '/^[[:space:]]*\[[[:space:]]*patch\./,/^[[:space:]]*\[/p' "$sib_cr_f" 2>/dev/null \
				| grep -E '^[[:space:]]*[A-Za-z0-9_.-]+[[:space:]]*=' >&2 || true
		done
		sib_cr_fail=1
	fi

	# The legacy [replace] table substitutes the same way.
	sib_cr_replace=$(grep -rnE '^[[:space:]]*\[[[:space:]]*replace[[:space:]]*\]' --include='Cargo.toml' --exclude-dir=target --exclude-dir=.git "$sib_cr_root" 2>/dev/null) || sib_cr_replace=""
	if [ -n "$sib_cr_replace" ]; then
		printf 'FAIL: %s contains a [replace] substitution table (Rule 1)\n' "$sib_cr_root" >&2
		printf '%s\n' "$sib_cr_replace" >&2
		sib_cr_fail=1
	fi

	# Any path edge pins the build to a disk layout instead of the registry.
	sib_cr_path=$(grep -rnE '(^|[^A-Za-z0-9_.-])path[[:space:]]*=[[:space:]]*"' --include='Cargo.toml' --exclude-dir=target --exclude-dir=.git "$sib_cr_root" 2>/dev/null) || sib_cr_path=""
	if [ -n "$sib_cr_path" ]; then
		printf 'FAIL: %s contains a path dependency edge (Rule 1)\n' "$sib_cr_root" >&2
		printf '%s\n' "$sib_cr_path" >&2
		sib_cr_fail=1
	fi

	# Cargo source replacement under .cargo/ re-points the registry itself.
	for sib_cr_cfg in "$sib_cr_root/.cargo/config.toml" "$sib_cr_root/.cargo/config"; do
		if [ -f "$sib_cr_cfg" ]; then
			sib_cr_src=$(grep -nE 'replace-with[[:space:]]*=|^[[:space:]]*paths[[:space:]]*=' "$sib_cr_cfg" 2>/dev/null) || sib_cr_src=""
			if [ -n "$sib_cr_src" ]; then
				printf 'FAIL: %s overrides a cargo source (Rule 1)\n' "$sib_cr_cfg" >&2
				printf '%s\n' "$sib_cr_src" >&2
				sib_cr_fail=1
			fi
		fi
	done

	# Fleet pins must reduce to one exact version: semver compatibility
	# (admitting 0.1.19 under ^0.1.18) cannot see unreleased breaks. An edge
	# passes only as an exact "=x.y.z" pin or as a pure workspace deferral;
	# table-form [dependencies.asupersync] headers are refused outright
	# (rewrite them inline) so no caret can hide on a following line.
	sib_cr_tbl=$(grep -rnE '^[[:space:]]*\[[^]]*dependencies\.asupersync[[:space:]]*\]' --include='Cargo.toml' --exclude-dir=target --exclude-dir=.git "$sib_cr_root" 2>/dev/null) || sib_cr_tbl=""
	if [ -n "$sib_cr_tbl" ]; then
		printf 'FAIL: %s declares a table-form fleet edge; rewrite it as an inline exact pin (Rule 1)\n' "$sib_cr_root" >&2
		printf '%s\n' "$sib_cr_tbl" >&2
		sib_cr_fail=1
	fi
	sib_cr_dep=$(grep -rhnE 'asupersync([[:space:]]*=|[^#]*version[[:space:]]*=)' --include='Cargo.toml' --exclude-dir=target --exclude-dir=.git "$sib_cr_root" 2>/dev/null \
		| grep -vE '^[[:space:]]*#' ) || sib_cr_dep=""
	if [ -n "$sib_cr_dep" ]; then
		sib_cr_bad=$(printf '%s\n' "$sib_cr_dep" | awk '{ if ($0 ~ /"=/ ) next; if ($0 ~ /workspace[[:space:]]*=[[:space:]]*true/ && $0 !~ /version[[:space:]]*=/) next; print }') || sib_cr_bad=""
		if [ -n "$sib_cr_bad" ]; then
			printf 'FAIL: %s declares asupersync without an exact = pin (Rule 1)\n' "$sib_cr_root" >&2
			printf '%s\n' "$sib_cr_bad" >&2
			sib_cr_fail=1
		fi
	fi

	if [ "$sib_cr_fail" -eq 0 ]; then
		printf 'PASS: no [patch.*]/[replace] tables, no path edges, no source overrides, exact fleet pins under %s\n' "$sib_cr_root"
		return 0
	fi
	return 1
}

# Rule 4: every live asupersync:: symbol must be recorded in the surface file.
sib_check_surface() {
	sib_cs_file="$1"
	sib_cs_port="$2"
	[ -f "$sib_cs_file" ] || {
		printf 'FAIL: surface file %s is missing (Rule 4)\n' "$sib_cs_file" >&2
		return 1
	}
	sib_cs_fail=0

	grep -qF 'sibling-surface:v1' "$sib_cs_file" || {
		printf 'FAIL: %s has no sibling-surface:v1 marker (Rule 4)\n' "$sib_cs_file" >&2
		sib_cs_fail=1
	}

	# The recorded pin must equal the single manifest pin (no forked versions).
	sib_cs_want=$(sed -n 's/^exact-pin:.*"\([^"]*\)".*/\1/p' "$sib_cs_file" | head -n 1)
	if [ -z "$sib_cs_want" ]; then
		printf 'FAIL: %s names no exact-pin line (Rule 4)\n' "$sib_cs_file" >&2
		sib_cs_fail=1
	else
		sib_cs_have=$(grep -rhE 'asupersync[^#]*version[[:space:]]*=' --include='Cargo.toml' --exclude-dir=target --exclude-dir=.git --exclude-dir=fixtures "$sib_cs_port" 2>/dev/null \
			| grep -vE '^[[:space:]]*#' | sed -n 's/.*version[[:space:]]*=[[:space:]]*"\([^"]*\)".*/\1/p' | sort -u) || sib_cs_have=""
		if [ -z "$sib_cs_have" ]; then
			printf 'FAIL: no fleet pin under %s to match the recorded %s (Rule 4)\n' "$sib_cs_port" "$sib_cs_want" >&2
			sib_cs_fail=1
		elif [ "$sib_cs_have" != "$sib_cs_want" ]; then
			printf 'FAIL: surface pin %s disagrees with manifests under %s (Rule 4):\n%s\n' "$sib_cs_want" "$sib_cs_port" "$sib_cs_have" >&2
			sib_cs_fail=1
		fi
	fi

	# Every consumed first-segment symbol must appear in the recorded surface.
	sib_cs_live=$(grep -rhoE 'asupersync::[A-Za-z0-9_]+' --include='*.rs' --exclude-dir=target --exclude-dir=.git --exclude-dir=fixtures "$sib_cs_port" 2>/dev/null \
		| sed 's/^asupersync:://' | sort -u) || sib_cs_live=""
	if [ -n "$sib_cs_live" ]; then
		for sib_cs_sym in $sib_cs_live; do
			grep -qF -- "$sib_cs_sym" "$sib_cs_file" || {
				printf 'FAIL: %s consumes asupersync::%s, unrecorded in %s (Rule 4)\n' "$sib_cs_port" "$sib_cs_sym" "$sib_cs_file" >&2
				sib_cs_fail=1
			}
		done
	fi

	if [ "$sib_cs_fail" -eq 0 ]; then
		printf 'PASS: surface %s matches manifests and consumed symbols under %s\n' "$sib_cs_file" "$sib_cs_port"
		return 0
	fi
	return 1
}

if [ "$sib_selftest" -eq 1 ]; then
	sib_tmp=$(mktemp -d "${TMPDIR:-/tmp}/sibdisc-selftest.XXXXXX") || exit 2 # tempsafe: one dir, removed by the EXIT trap below, under the gate's TMPDIR
	trap 'rm -rf "$sib_tmp"' EXIT
	sib_st_fail=0

	# t1: patch table is refused and names the patched crate.
	mkdir -p "$sib_tmp/t1"
	printf '[workspace]\n\n[patch.crates-io]\nasupersync = { path = "../asupersync" }\n' > "$sib_tmp/t1/Cargo.toml"
	sib_st_out="$sib_tmp/t1.out"
	if sib_check_root "$sib_tmp/t1" >"$sib_st_out" 2>&1; then
		printf 'SELFTEST FAIL: t1 patch fixture passed (guard cannot fail)\n' >&2
		sib_st_fail=1
	elif grep -q 'asupersync' "$sib_st_out"; then
		printf 'SELFTEST ok: t1 patch fixture refused, crate named\n'
	else
		printf 'SELFTEST FAIL: t1 refusal did not name the patched crate\n' >&2
		sib_st_fail=1
	fi

	# t2: a relative path edge is refused.
	mkdir -p "$sib_tmp/t2"
	printf '[package]\nname = "thing"\nversion = "0.1.0"\n\n[dependencies]\nhelper = { path = "../sibling/crates/helper" }\n' > "$sib_tmp/t2/Cargo.toml"
	if sib_check_root "$sib_tmp/t2" >"$sib_tmp/t2.out" 2>&1; then
		printf 'SELFTEST FAIL: t2 path fixture passed (guard cannot fail)\n' >&2
		sib_st_fail=1
	else
		printf 'SELFTEST ok: t2 path fixture refused\n'
	fi

	# t3: a caret range on the fleet edge is refused and names the crate.
	mkdir -p "$sib_tmp/t3"
	printf '[workspace]\n\n[workspace.dependencies]\nasupersync = "0.6.0"\n' > "$sib_tmp/t3/Cargo.toml"
	if sib_check_root "$sib_tmp/t3" >"$sib_tmp/t3.out" 2>&1; then
		printf 'SELFTEST FAIL: t3 caret fixture passed (guard cannot fail)\n' >&2
		sib_st_fail=1
	elif grep -q 'asupersync' "$sib_tmp/t3.out"; then
		printf 'SELFTEST ok: t3 caret fixture refused, crate named\n'
	else
		printf 'SELFTEST FAIL: t3 refusal did not name the crate\n' >&2
		sib_st_fail=1
	fi

	# t4: exact pin behind a feature gate passes.
	mkdir -p "$sib_tmp/t4"
	printf '[workspace]\n\n[workspace.dependencies]\nasupersync = { version = "=0.6.0", default-features = false, optional = true }\n' > "$sib_tmp/t4/Cargo.toml"
	if sib_check_root "$sib_tmp/t4" >"$sib_tmp/t4.out" 2>&1; then
		printf 'SELFTEST ok: t4 exact-pin fixture passes\n'
	else
		printf 'SELFTEST FAIL: t4 exact-pin fixture refused\n' >&2
		cat "$sib_tmp/t4.out" >&2
		sib_st_fail=1
	fi

	# t5: a consumed symbol missing from the surface file is refused by name.
	mkdir -p "$sib_tmp/t5/src"
	printf '[workspace]\n\n[workspace.dependencies]\nasupersync = { version = "=0.6.0", default-features = false }\n' > "$sib_tmp/t5/Cargo.toml"
	printf 'use asupersync::Cx;\nuse asupersync::WidenedNewImport;\n' > "$sib_tmp/t5/src/lib.rs"
	printf 'sibling-surface:v1\nexact-pin: asupersync = "=0.6.0"\nCx\n' > "$sib_tmp/t5/SURFACE.md"
	if sib_check_surface "$sib_tmp/t5/SURFACE.md" "$sib_tmp/t5" >"$sib_tmp/t5.out" 2>&1; then
		printf 'SELFTEST FAIL: t5 widened-symbol fixture passed (guard cannot fail)\n' >&2
		sib_st_fail=1
	elif grep -q 'WidenedNewImport' "$sib_tmp/t5.out"; then
		printf 'SELFTEST ok: t5 widened symbol refused, symbol named\n'
	else
		printf 'SELFTEST FAIL: t5 refusal did not name the symbol\n' >&2
		sib_st_fail=1
	fi

	# t6: a recorded surface passes.
	mkdir -p "$sib_tmp/t6/src"
	printf '[workspace]\n\n[workspace.dependencies]\nasupersync = { version = "=0.6.0", default-features = false }\n' > "$sib_tmp/t6/Cargo.toml"
	printf 'use asupersync::Cx;\n' > "$sib_tmp/t6/src/lib.rs"
	printf 'sibling-surface:v1\nexact-pin: asupersync = "=0.6.0"\nCx\nScope\n' > "$sib_tmp/t6/SURFACE.md"
	if sib_check_surface "$sib_tmp/t6/SURFACE.md" "$sib_tmp/t6" >"$sib_tmp/t6.out" 2>&1; then
		printf 'SELFTEST ok: t6 recorded surface passes\n'
	else
		printf 'SELFTEST FAIL: t6 recorded surface refused\n' >&2
		cat "$sib_tmp/t6.out" >&2
		sib_st_fail=1
	fi

	if [ "$sib_st_fail" -eq 0 ]; then
		printf 'SELFTEST PASS\n'
		exit 0
	fi
	printf 'SELFTEST FAIL\n' >&2
	exit 1
fi

sib_rc=0
if [ -n "$sib_surface" ]; then
	sib_port="$sib_root"
	if [ "$sib_root_given" -eq 0 ]; then
		if [ -d rust ]; then
			sib_port="rust"
		else
			sib_port="."
		fi
	fi
	sib_check_surface "$sib_surface" "$sib_port" || sib_rc=1
else
	sib_check_root "$sib_root" || sib_rc=1
fi
# Both flags together run both checks; either may fail the run.
if [ -n "$sib_surface" ] && [ "$sib_root_given" -eq 1 ]; then
	sib_check_root "$sib_root" || sib_rc=1
fi
exit "$sib_rc"
