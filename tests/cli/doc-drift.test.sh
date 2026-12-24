#!/bin/sh
# shellcheck source=tests/cli/git-env-fixtures.sh
. "$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)/git-env-fixtures.sh"
# doc-drift.test.sh — PUB1a gate contract
# (ompkit-rc-epic-land-fix-release-dogfood-rz5.106.1).
# Builds fixture git repos with a minimal command registry at two revisions;
# every verdict comes from the checker's exit code plus its complete output.
set -u

CHECK=$(CDPATH='' cd -- "$(dirname -- "$0")/../../scripts" && pwd)/doc-drift-check.sh
REPO_TMP=$(CDPATH='' cd -- "$(dirname -- "$0")/../../var/agent-tmp" && pwd)
# shellcheck source=scripts/kitlib-tmp.sh
. "$(dirname -- "$CHECK")/kitlib-tmp.sh"
[ -n "$(printenv TMPDIR)" ] || KITLIB_TMP_ROOT=$REPO_TMP
kitlib_tmp TMP doc-drift-test || exit 1

pass=0
fail=0

mkregistry() {
	dir=$1
	shift
	mkdir -p "$dir/src"
	cat > "$dir/src/commands.ts" <<EOF
export const COMMANDS = [
  { name: "status", usage: "status", flags: [] }$(printf '%b' "$1")
];
EOF
}

mkrepo() {
	name=$1
	extra=$2
	docs=$3
	repo="$TMP/$name"
	rm -rf "$repo"
	mkdir -p "$repo"
	git -C "$repo" init -q
	git -C "$repo" config user.email "test@example.invalid"
	git -C "$repo" config user.name "worker-1"
	mkregistry "$repo" ""
	git -C "$repo" add -A
	git -C "$repo" commit -qm "[test] base fixture"
	mkregistry "$repo" "$extra"
	if [ "$docs" = "docs" ]; then
		mkdir -p "$repo/docs"
		printf '# new flag\n' > "$repo/docs/usage.md"
	elif [ "$docs" = "readme" ]; then
		printf '# fixture\n\n## Command reference\n\nomp-kit serve --port PORT\n' > "$repo/README.md"
	elif [ "$docs" = "internal" ]; then
		printf '# internal refactor note\n' > "$repo/notes.txt"
	fi
	git -C "$repo" add -A
	git -C "$repo" commit -qm "[test] head fixture"
	printf '%s' "$repo"
}

# 1. planted: new flag, no doc change -> refused naming the surface
repo=$(mkrepo planted ',\n  { name: "serve", usage: "serve [--port PORT]", flags: [{ name: "--port" }] }' nodocs)
if sh "$CHECK" HEAD~1 HEAD "$repo" > "$TMP/out" 2>&1; then
	fail=$((fail + 1)); printf 'FAIL planted: rc=0\n'
else
	got_rc=$?
	if [ "$got_rc" = "1" ] && grep -q "serve|flag:--port" "$TMP/out"; then pass=$((pass + 1));
	else fail=$((fail + 1)); printf 'FAIL planted: rc=%s out<<<%s>>>\n' "$got_rc" "$(cat "$TMP/out")"; fi
fi

# 2. same surface change with a doc change -> passes
repo=$(mkrepo documented ',\n  { name: "serve", usage: "serve [--port PORT]", flags: [{ name: "--port" }] }' docs)
if sh "$CHECK" HEAD~1 HEAD "$repo" > "$TMP/out" 2>&1; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL documented: rc=%s\n' "$(cat "$TMP/out")"
fi

# 2b. same surface change documented only in README.md -> passes (README.md is a doc)
repo=$(mkrepo readme-documented ',\n  { name: "serve", usage: "serve [--port PORT]", flags: [{ name: "--port" }] }' readme)
if sh "$CHECK" HEAD~1 HEAD "$repo" > "$TMP/out" 2>&1 && grep -q "docs touched" "$TMP/out"; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL readme-documented: rc=%s\n' "$(cat "$TMP/out")"
fi

# 3. pure-internal change (identical surface) with no docs -> quiet
repo=$(mkrepo internal '' internal)
if sh "$CHECK" HEAD~1 HEAD "$repo" > "$TMP/out" 2>&1; then
	pass=$((pass + 1))
else
	fail=$((fail + 1)); printf 'FAIL internal: rc=%s\n' "$(cat "$TMP/out")"
fi

# want NAME RC PATTERN: the last run ($got_rc, $TMP/out) exited RC and printed PATTERN.
want() {
	if [ "$got_rc" = "$2" ] && grep -q "$3" "$TMP/out"; then pass=$((pass + 1));
	else fail=$((fail + 1)); printf 'FAIL %s: rc=%s want=%s out<<<%s>>>\n' "$1" "$got_rc" "$2" "$(cat "$TMP/out")"; fi
}
SERVE=',\n  { name: "serve", usage: "serve [--port PORT]", flags: [{ name: "--port" }] }'

# 3b. the registry file changed but its surface did not -> the surfaces are read and match
repo=$(mkrepo same-surface '\n  // comment only' nodocs)
got_rc=0; sh "$CHECK" HEAD~1 HEAD "$repo" > "$TMP/out" 2>&1 || got_rc=$?
want same-surface 0 'OK (no surface change)'

# 4. DOCDRIFTHANG1: judging must not run the repository's own hooks. On 2026-12-24 a ref-update hook
# started from inside this gate never returned and held every push.
repo=$(mkrepo hooks "$SERVE" docs)
mkdir -p "$repo/.git/hooks"
for hook in reference-transaction post-checkout post-index-change; do
	printf '#!/bin/sh\nprintf "%s\\n" >> "%s"\n' "$hook" "$TMP/hooks-ran" > "$repo/.git/hooks/$hook"
	chmod +x "$repo/.git/hooks/$hook"
done
got_rc=0; sh "$CHECK" HEAD~1 HEAD "$repo" > "$TMP/out" 2>&1 || got_rc=$?
want hooks 0 'docs touched'
if [ ! -e "$TMP/hooks-ran" ]; then pass=$((pass + 1)); else fail=$((fail + 1)); printf 'FAIL hooks: the gate ran %s\n' "$(sort -u "$TMP/hooks-ran" | tr '\n' ' ')"; fi

# 5. an inherited TMPDIR belongs to someone else: it is not written, and the repo's own scratch is left empty
mkdir "$TMP/foreign"
chmod 500 "$TMP/foreign"
got_rc=0; TMPDIR="$TMP/foreign" sh "$CHECK" HEAD~1 HEAD "$repo" > "$TMP/out" 2>&1 || got_rc=$?
want foreign-tmpdir 0 'docs touched'
chmod 700 "$TMP/foreign"
left=$(find "$repo/var/agent-tmp" -mindepth 1 -maxdepth 1)
if [ -z "$left" ]; then pass=$((pass + 1)); else fail=$((fail + 1)); printf 'FAIL foreign-tmpdir: scratch left behind: %s\n' "$left"; fi

# 5b. a checkout whose .git is a file stages on the local gate-work root, not on its own mount
repo=$(mkrepo gitfile "$SERVE" docs)
mv "$repo/.git" "$TMP/gitfile.git"
printf 'gitdir: %s\n' "$TMP/gitfile.git" > "$repo/.git"
got_rc=0; OMP_KIT_GATE_WORK_ROOT="$TMP/gate-work" sh "$CHECK" HEAD~1 HEAD "$repo" > "$TMP/out" 2>&1 || got_rc=$?
want gitfile 0 'docs touched'
if [ -d "$TMP/gate-work" ] && [ ! -e "$repo/var" ]; then pass=$((pass + 1)); else fail=$((fail + 1)); printf 'FAIL gitfile: scratch was not staged on the gate-work root\n'; fi

# 6. planted: the step that reads the trees stalls, or fails -> a named refusal, never a hang or a pass
real_git=$(command -v git)
mkdir "$TMP/shim"
cat > "$TMP/shim/git" <<EOF
#!/bin/sh
for arg do
	[ "\$arg" = archive ] || continue
	case "\$PLANT" in stall) exec sleep 600 ;; broken) echo 'fatal: planted' >&2; exit 128 ;; esac
done
exec "$real_git" "\$@"
EOF
chmod +x "$TMP/shim/git"
got_rc=0; PLANT=stall DOC_DRIFT_DEADLINE_SECS=2 PATH="$TMP/shim:$PATH" sh "$CHECK" HEAD~1 HEAD "$repo" > "$TMP/out" 2>&1 || got_rc=$?
want planted-stall 2 'DOC_DRIFT_DEADLINE'
got_rc=0; PLANT=broken PATH="$TMP/shim:$PATH" sh "$CHECK" HEAD~1 HEAD "$repo" > "$TMP/out" 2>&1 || got_rc=$?
want planted-broken 2 'DOC_DRIFT_TREE_UNAVAILABLE'

# 7. the repo's scratch root cannot be made -> named refusal, no fallback to another directory
repo=$(mkrepo noscratch "$SERVE" docs)
printf 'not a directory\n' > "$repo/var"
got_rc=0; sh "$CHECK" HEAD~1 HEAD "$repo" > "$TMP/out" 2>&1 || got_rc=$?
want no-scratch 2 'DOC_DRIFT_SCRATCH_UNAVAILABLE'

# 8. a registry that starts importing from an unlisted root is refused by name, not judged without it
repo=$(mkrepo newroot "$SERVE" docs)
mkdir "$repo/elsewhere"
printf 'export const extra = 1;\n' > "$repo/elsewhere/extra.ts"
printf 'import { extra } from "../elsewhere/extra.ts";\nexport const COMMANDS = [{ name: "status", usage: String(extra), flags: [] }];\n' > "$repo/src/commands.ts"
git -C "$repo" add -A
git -C "$repo" commit -qm "[test] new root fixture"
got_rc=0; sh "$CHECK" HEAD~1 HEAD "$repo" > "$TMP/out" 2>&1 || got_rc=$?
want new-root 2 'DOC_DRIFT_SURFACE_UNREADABLE'

printf 'doc-drift: %s pass %s fail\n' "$pass" "$fail"
[ "$fail" = "0" ]
