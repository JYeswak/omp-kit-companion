#!/bin/sh
# NFSSCRATCH1 (ompkit-9l7v4) [b]: a caller-named scratch root that lives on a network mount
# resolves to a local disk, and the run records which disk it used.
#
# The captured red this reproduces (2026-12-09): every ovnfs checkout is an NFS client, so a
# fixture that copies a template repository into scratch dies first with
# `ENOTSUP: operation not supported on socket, copyfile .../template/origin.git/hooks` -
# before any assertion. This case forces TMPDIR onto the mount and requires the primitive
# to move the dir off it. Off the mount (a plain disk) it SKIPs, because the hazard is
# absent and a red there would be noise.
set -eu
root=$(git rev-parse --show-toplevel)
mount_dir="$root/var/agent-tmp/nfs-scratch-probe"
mkdir -p "$mount_dir"
# shellcheck disable=SC2016  # the awk program is single-quoted on purpose
fs=$(df -P -T "$mount_dir" 2>/dev/null | tail -1 | awk '{print $2}')
[ -n "$fs" ] || fs=unknown
if [ "$fs" != "nfs" ]; then
	echo "SKIP nfs-scratch: $mount_dir is on '$fs', not a network mount"
	exit 0
fi
# shellcheck disable=SC2016  # the embedded program is single-quoted on purpose: no shell expansion
out=$(TMPDIR="$mount_dir" bun -e '
import { localScratchRoot, ownedTmp } from "./src/kitlib/tmp.ts";
const preferred = process.env.TMPDIR as string;
const resolved = localScratchRoot(preferred);
if (resolved.root === preferred) throw new Error(`root stayed on the mount: ${resolved.root}`);
if (!resolved.basis.startsWith("moved-off-")) throw new Error(`basis did not record the move: ${resolved.basis}`);
// The sanctioned usage: resolve first, then create exactly there. An explicit root is a
// promise, so ownedTmp must not silently relocate it a second time.
const dir = ownedTmp("nfs-scratch", { root: resolved.root });
try {
	if (dir.path.startsWith(preferred)) throw new Error(`owned dir is on the mount: ${dir.path}`);
	if (!dir.path.startsWith(resolved.root)) throw new Error(`owned dir left the resolved root: ${dir.path}`);
	console.log(`PASS nfs-scratch ${resolved.basis}`);
} finally {
	dir.cleanup();
}
' 2>&1) || { echo "FAIL nfs-scratch: $out"; exit 1; }
printf '%s\n' "$out"
case "$out" in
	*"PASS nfs-scratch moved-off-"*) exit 0 ;;
	*) echo "FAIL nfs-scratch: unexpected output"; exit 1 ;;
esac
