#!/bin/sh
# build-manifest.sh [--check|--stdout]
#
# Writes MANIFEST.tsv from rules/*.md (default pack) and MANIFEST.fleet.tsv from
# rules-fleet/*.md (opt-in fleet pack): name, sha256, class, pack.
# An existing fleet manifest is retained when only its provenance column differs.
#   class  from omp's own parse of each rule (scripts/rule-class.ts, README contract):
#            router   none after ompkit-gpx61.5 retired rs-unsafe-added-router
#            always   alwaysApply true and no condition, astCondition or question
#            reminder interruptMode never
#            tripwire everything else (interruptMode always, tool-only, prose-only, unset)
#   pack   short git SHA of HEAD when a commit exists, else uncommitted-<UTC date>.
#
# --check  exit 1 unless each manifest matches its rules dir on name, sha256 and class.
#          The pack column is ignored because it describes provenance, not rule identity.
# --stdout write the default-pack TSV to stdout without touching MANIFEST.tsv (packaging).
set -eu

# WORKROOTLEAK1: omp's embedded bare `sh` reports a virtual 10-digit $$ that ps cannot see; re-exec through the
# kernel for a real pid (kernel pids fit the owner parser's 7 digits). exec /bin/sh preserves this exact argv and
# the pid lifecycle rather than naming a long-lived ancestor.
case "$$" in ??????????*) exec /bin/sh "$0" "$@" ;; esac

LC_ALL=C
export LC_ALL

ROOT=$(cd "$(dirname "$0")/.." && pwd -P)

check=0
stdout=0
[ "$#" -le 1 ] || { echo "build-manifest: accepts at most one option" >&2; exit 2; }
case "${1:-}" in
  --check) check=1 ;;
  --stdout) stdout=1 ;;
  '') ;;
  -h|--help) sed -n '2,18p' "$0"; exit 0 ;;
  *) echo "build-manifest: unknown argument: $1" >&2; exit 2 ;;
esac

OMP_KIT_BUN="$ROOT/scripts/runtime-adapter.sh"
[ -x "$OMP_KIT_BUN" ] || { echo "build-manifest: runtime adapter missing: $OMP_KIT_BUN" >&2; exit 2; }
pack=$(git -C "$ROOT" rev-parse --short HEAD 2>/dev/null || true)
[ -n "$pack" ] || pack="uncommitted-$(date -u +%Y-%m-%d)"

# A source export has src/ but deliberately no .git or compiled bin/omp-kit. It
# is the gate's portable source input, not a release tree: use private local
# scratch and the direct Bun producer instead of asking the packaged runtime
# adapter to find an embedded launcher that the export cannot contain.
source_export=0
if [ ! -e "$ROOT/.git" ] && [ -d "$ROOT/src" ] && [ ! -x "$ROOT/bin/omp-kit" ]; then
  source_export=1
fi
# shellcheck source=scripts/kitlib-tmp.sh
. "$ROOT/scripts/kitlib-tmp.sh"
if [ "$source_export" = 1 ]; then
  umask 077
  kitlib_tmp work_dir omp-kit-manifest ||
    { echo "build-manifest: cannot create private source-export workdir" >&2; exit 2; }
else
  work_dir=$("$OMP_KIT_BUN" --workdir "$$") ||
    { work_rc=$?; echo "build-manifest: private workdir producer_rc=$work_rc" >&2; exit "$work_rc"; }
fi
[ -n "$work_dir" ] || { echo "build-manifest: empty private workdir" >&2; exit 2; }
tmp="$work_dir/manifest.tsv"
cleanup() {
  rm -f "$tmp" "$tmp.have" "$tmp.want" "$tmp.classes" "$tmp.hashes" "$work_dir/.owner"
  rmdir "$work_dir" 2>/dev/null || true
}
kitlib_tmp_atexit cleanup


# One classifier invocation for the whole ordered rule glob.
classify_rules() {
  if [ "$stdout" = 1 ] || [ "$source_export" = 1 ]; then
    command -v bun >/dev/null 2>&1 || { echo "build-manifest: Bun is required for a source export" >&2; return 127; }
    bun run --no-env-file --config=/dev/null "$ROOT/scripts/rule-class.ts" "$@"
  else
    "$OMP_KIT_BUN" "$ROOT/scripts/rule-class.ts" "$@"
  fi
}

build_one() { # build_one <rulesdir>: write candidate manifest to $tmp
  rulesdir=$1
  printf 'name\tsha256\tclass\tpack\n' > "$tmp"
  found=0
  for f in "$rulesdir"/*.md; do if [ -f "$f" ]; then found=1; fi; done
  [ "$found" = 1 ] || { echo "build-manifest: no rules in $rulesdir" >&2; exit 1; }
  # Classifier and hasher consume the same ordered argv. Join by row, not by
  # whitespace-splitting shasum's filename (rule names may contain spaces).
  if classes=$(classify_rules "$rulesdir"/*.md); then
    :
  else
    class_rc=$?
    echo "build-manifest: scripts/rule-class.ts producer_rc=$class_rc" >&2
    exit "$class_rc"
  fi
  printf '%s\n' "$classes" > "$tmp.classes"
  shasum -a 256 "$rulesdir"/*.md > "$tmp.hashes"
  awk -F '\t' -v pack="$pack" '
    NR == FNR { names[FNR] = $1; classes[FNR] = $2; count = FNR; next }
    {
      name = names[FNR]
      class = classes[FNR]
      if (class !~ /^(always|tripwire|reminder|canary|router)$/) {
        printf "build-manifest: no class for %s (got '\''%s'\'')\n", name, class > "/dev/stderr"
        bad = 1
        exit 1
      }
      hash = $0
      sub(/ .*/, "", hash)
      printf "%s\t%s\t%s\t%s\n", name, hash, class, pack
      hashed = FNR
    }
    END {
      if (!bad && hashed != count) {
        print "build-manifest: rule checksum/class count mismatch" > "/dev/stderr"
        exit 1
      }
    }
  ' "$tmp.classes" "$tmp.hashes" >> "$tmp"
}

check_one() { # check_one <rulesdir> <manifestfile>
  rulesdir=$1; manifestfile=$2
  build_one "$rulesdir"
  if [ ! -f "$manifestfile" ]; then
    echo "build-manifest --check: FAIL: $manifestfile missing" >&2; exit 1
  fi
  want=$(cut -f1-3 "$tmp")
  have=$(cut -f1-3 "$manifestfile")
  if [ "$want" = "$have" ]; then
    echo "build-manifest --check: OK $manifestfile ($(($(wc -l < "$tmp") - 1)) rules, pack $(sed -n '2p' "$manifestfile" | cut -f4))"
    return 0
  fi
  echo "build-manifest --check: FAIL: $manifestfile does not match $rulesdir (< manifest, > rules dir)" >&2
  printf '%s\n' "$have" > "$tmp.have"
  printf '%s\n' "$want" > "$tmp.want"
  diff "$tmp.have" "$tmp.want" >&2 || true
  rm -f "$tmp.have" "$tmp.want"
  exit 1
}

write_one() { # write_one <rulesdir> <manifestfile> [keep-pack]
  rulesdir=$1; manifestfile=$2
  build_one "$rulesdir"
  # The committed fleet manifest describes the same rule bytes until a rule
  # row changes. Do not dirty a clean packaging checkout merely for a new HEAD.
  if [ "${3:-}" = keep-pack ] && [ -f "$manifestfile" ] &&
    [ "$(tail -c 1 "$manifestfile" | wc -l)" -eq 1 ] &&
    awk -F '\t' '
      function rule_fields() { return $1 FS $2 FS $3 }
      FILENAME == ARGV[1] { pack_pattern = $0; next }
      FILENAME == ARGV[2] { expected[FNR] = (FNR == 1 ? $0 : rule_fields()); count++; next }
      NF != 4 || (FNR == 1 ? $0 : rule_fields()) != expected[FNR] ||
        (FNR > 1 && $4 !~ pack_pattern) { bad=1; exit }
      { seen++ }
      END { exit (!length(pack_pattern) || bad || seen != count) }
    ' "$ROOT/scripts/kitlib-manifest-pack.txt" "$tmp" "$manifestfile"; then
    echo "build-manifest: kept $manifestfile (rule rows unchanged)"
    return 0
  fi
  cp "$tmp" "$manifestfile.tmp.$$"
  mv -f "$manifestfile.tmp.$$" "$manifestfile"
  echo "build-manifest: wrote $manifestfile ($(($(wc -l < "$manifestfile") - 1)) rules, pack $pack)"
}

if [ "$check" = 1 ]; then
  check_one "$ROOT/rules" "$ROOT/MANIFEST.tsv"
  check_one "$ROOT/rules-fleet" "$ROOT/MANIFEST.fleet.tsv"
  exit 0
fi

if [ "$stdout" = 1 ]; then
  build_one "$ROOT/rules"
  cat "$tmp"
else
  write_one "$ROOT/rules" "$ROOT/MANIFEST.tsv"
  write_one "$ROOT/rules-fleet" "$ROOT/MANIFEST.fleet.tsv" keep-pack
fi
