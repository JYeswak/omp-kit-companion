#!/bin/sh
# Fake docker for slice-verify tests: implements create / cp / start -a / rm -f over the
# scratch dir $FAKE_DOCKER_DIR, and records every argv to $FAKE_DOCKER_DIR/calls.log
# (one line per call, arguments joined by a space).
#
# DOCKERMOUNTWEDGE1: a call carrying -v, --volume or --mount fails with exit 97 (the
# wedge's precondition: a bind mount from a network-backed checkout). FAKE_DOCKER_HANG
# makes calls sleep past any deadline: 1 hangs every call, or a comma list of verbs
# (create,cp,start,rm) hangs only those.
#
# A planted SC_EVIL anywhere in the judged file makes `start -a` print a finding, exit 1.
dir=${FAKE_DOCKER_DIR:?FAKE_DOCKER_DIR is required}
mkdir -p "$dir/containers"
printf '%s\n' "$*" >>"$dir/calls.log"

for arg in "$@"; do
	case $arg in
		-v | --volume | --volume=* | --mount | --mount=*) echo "fake-docker: bind mount refused: $arg" >&2; exit 97 ;;
	esac
done

verb=${1:-}
case ${FAKE_DOCKER_HANG:-} in
	'') ;;
	1) sleep 600; exit 1 ;;
	*) case ",$FAKE_DOCKER_HANG," in *",$verb,"*) sleep 600; exit 1 ;; esac ;;
esac
shift

find_container() { # find_container <id-or-name>
	for c in "$dir"/containers/*; do
		[ -d "$c" ] || continue
		if [ "${c##*/}" = "$1" ] || [ "$(cat "$c/name" 2>/dev/null)" = "$1" ]; then
			printf '%s\n' "${c##*/}"
			return 0
		fi
	done
	return 1
}

case $verb in
	create)
		name=
		prev=
		for arg in "$@"; do
			[ "$prev" = "--name" ] && name=$arg
			prev=$arg
		done
		id=$(printf 'c%s%s' "$$" "$(date +%s)")
		mkdir "$dir/containers/$id"
		printf '%s\n' "$name" >"$dir/containers/$id/name"
		printf '%s\n' "$*" >"$dir/containers/$id/argv"
		echo "$id"
		;;
	cp)
		src=$1
		id=${2%%:*}
		dest=${2#*:}
		[ -d "$dir/containers/$id" ] || { echo "fake-docker: no such container: $id" >&2; exit 1; }
		# Copy file by file: BSD `cp -R` fails intermittently on macOS xattrs, GNU cp lacks -X.
		(cd "$src" && find . -type f) | while IFS= read -r f; do
			mkdir -p "$dir/containers/$id/root$dest/$(dirname "$f")"
			cat "$src/$f" >"$dir/containers/$id/root$dest/$f"
		done
		;;
	start)
		shift # -a
		id=$1
		[ -d "$dir/containers/$id" ] || { echo "fake-docker: no such container: $id" >&2; exit 1; }
		want=
		while read -r line; do
			for arg in $line; do
				case $arg in /archive/*) want=$arg ;; esac
			done
		done <"$dir/containers/$id/argv"
		rel=${want#/archive/}
		if [ -n "$rel" ] && grep -q SC_EVIL "$dir/containers/$id/root/archive/$rel" 2>/dev/null; then
			echo "SC_EVIL planted finding in $rel"
			exit 1
		fi
		;;
	rm)
		shift # -f
		id=$(find_container "$1") || { echo "fake-docker: no such container: $1" >&2; exit 1; }
		rm -rf "$dir/containers/$id"
		;;
	*) echo "fake-docker: unsupported verb: $verb" >&2; exit 2 ;;
esac
