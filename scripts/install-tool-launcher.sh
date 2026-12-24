#!/bin/sh
# install-tool-launcher.sh NAME TARGET [BIN_DIR]
# QOSLAUNCH1: install a ~/.local/bin launcher that execs TARGET through
# /usr/sbin/taskpolicy -a on macOS when available and not already active
# (OMP_KIT_TASKPOLICY_ACTIVE=1), and execs TARGET directly otherwise.
set -eu
if [ "$#" -lt 2 ] || [ "$#" -gt 3 ]; then
  echo "usage: install-tool-launcher.sh NAME TARGET [BIN_DIR]" >&2
  exit 2
fi
name=$1
target=$2
bin_dir=${3:-"${HOME}/.local/bin"}
case "$name" in
  ''|.*|*[!A-Za-z0-9._-]*)
    echo "install-tool-launcher: invalid launcher name: $name" >&2
    exit 2
    ;;
esac
case "$target" in
  /*) ;;
  *)
    echo "install-tool-launcher: TARGET must be an absolute path: $target" >&2
    exit 2
    ;;
esac
case "$target" in
  *'
'*)
    echo "install-tool-launcher: TARGET must not contain a newline" >&2
    exit 2
    ;;
esac
if [ ! -x "$target" ]; then
  echo "install-tool-launcher: TARGET is not executable: $target" >&2
  exit 2
fi
mkdir -p "$bin_dir"
dest="$bin_dir/$name"
if [ -e "$dest" ] || [ -L "$dest" ]; then
  if [ ! -L "$dest" ]; then
    if [ -d "$dest" ] || ! grep -q '^# OMP_KIT_TASKPOLICY_LAUNCHER=1$' "$dest"; then
      echo "install-tool-launcher: refusing to replace non-launcher file $dest" >&2
      exit 2
    fi
  fi
fi
tmp="$bin_dir/.$name.qos-launcher.$$"
cleanup() { rm -f "$tmp"; }
trap cleanup EXIT HUP INT TERM
quoted=$(printf '%s' "$target" | sed "s/'/'\\\\''/g")
cat >"$tmp" <<EOF
#!/bin/sh
# OMP_KIT_TASKPOLICY_LAUNCHER=1
real='$quoted'
tp=\${OMP_KIT_TASKPOLICY:-/usr/sbin/taskpolicy}
if [ "\${OMP_KIT_TASKPOLICY_ACTIVE:-}" != "1" ] && [ -x "\$tp" ]; then
  OMP_KIT_TASKPOLICY_ACTIVE=1 exec "\$tp" -a "\$real" "\$@"
fi
exec "\$real" "\$@"
EOF
chmod 0755 "$tmp"
mv -f "$tmp" "$dest"
trap - EXIT HUP INT TERM
printf '%s\n' "$dest"
