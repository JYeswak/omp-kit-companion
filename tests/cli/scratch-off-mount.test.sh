#!/bin/sh
# NFSSCRATCH1 (ompkit-9l7v4) [b]: a caller-named scratch root that is copy-hostile resolves
# to a local disk, and the run records which disk it used.
#
# The captured red (2026-12-09): every ovnfs checkout is an NFS client, so a fixture that copies
# a template repository into scratch died first with `ENOTSUP: operation not supported on socket,
# copyfile .../template/origin.git/hooks` - before any assertion. This witness forces TMPDIR onto
# a scratch root marked copy-hostile through the same capability hook the real NFS probe feeds,
# so it runs the same code path on any filesystem without ambient host state and never skips.
set -eu
root=$(CDPATH='' cd -- "$(dirname -- "$0")/../.." && pwd -P)
probe_parent="$root/var/agent-tmp"
mount_dir="$probe_parent/nfs-scratch-probe"
local_dir="$probe_parent/nfs-scratch-local"
mkdir -p "$mount_dir" "$local_dir"
cleanup() { rmdir "$mount_dir" "$local_dir" 2>/dev/null || true; }
trap cleanup EXIT HUP INT TERM
# shellcheck disable=SC2016  # the embedded program is single-quoted on purpose: no shell expansion
out=$(TMPDIR="$mount_dir" NFS_SCRATCH_LOCAL="$local_dir" bun -e '
import { realpathSync } from "node:fs";
import { localScratchRoot, ownedTmp } from "./src/kitlib/tmp.ts";
const preferred = realpathSync(process.env.TMPDIR as string);
const fallback = realpathSync(process.env.NFS_SCRATCH_LOCAL as string);
const hostile = (root: string) => root === preferred;
const control = localScratchRoot(preferred, { hostile: () => false, fallbacks: [fallback] });
if (control.root !== preferred || control.basis !== "preferred=copy-ok")
	throw new Error(`local control did not keep its root: ${JSON.stringify(control)}`);
const resolved = localScratchRoot(preferred, { hostile, fallbacks: [fallback] });
if (resolved.root !== fallback) throw new Error(`root did not take the local fallback: ${JSON.stringify(resolved)}`);
if (!resolved.basis.startsWith("moved-off-copy-hostile=")) throw new Error(`basis did not record the move: ${resolved.basis}`);
// The sanctioned usage: resolve first, then create exactly there. An explicit root is a
// promise, so ownedTmp must not silently relocate it a second time.
const dir = ownedTmp("nfs-scratch", { root: resolved.root });
try {
	if (dir.path.startsWith(preferred)) throw new Error(`owned dir is on the mount: ${dir.path}`);
	if (!dir.path.startsWith(resolved.root)) throw new Error(`owned dir left the resolved root: ${dir.path}`);
} finally {
	dir.cleanup();
}
// The default root is the forced TMPDIR on the simulated mount; ownedTmp resolves off it.
const moved = ownedTmp("nfs-scratch-default", { hostile, fallbacks: [fallback] });
try {
	if (moved.path.startsWith(preferred)) throw new Error(`default owned dir stayed on the mount: ${moved.path}`);
	if (!moved.path.startsWith(fallback)) throw new Error(`default owned dir left the local disk: ${moved.path}`);
	if (!moved.rootBasis.startsWith("moved-off-copy-hostile=")) throw new Error(`default basis did not record the move: ${moved.rootBasis}`);
	console.log(`PASS nfs-scratch ${moved.rootBasis}`);
} finally {
	moved.cleanup();
}
' 2>&1) || { echo "FAIL nfs-scratch: $out"; echo "1 fail"; exit 1; }
printf '%s\n' "$out"
case "$out" in
	*"PASS nfs-scratch moved-off-copy-hostile="*) ;;
	*) echo "FAIL nfs-scratch: unexpected output"; echo "1 fail"; exit 1 ;;
esac
echo "1 pass"
echo "0 fail"
