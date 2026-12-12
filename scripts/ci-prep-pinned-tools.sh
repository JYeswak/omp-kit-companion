#!/usr/bin/env bash
# CIPREPPAR1 (ompkit-vsg6s.3): the pinned user-space tools branch of the hosted fast lane.
# Moved verbatim from the workflow step "Install the probed TypeScript servers, br and the certified OMP"
# so the join can run it beside the signed apt branch. Pins come from the workflow's single version source,
# the br asset keeps its sha256 verification, and PATH provenance is unchanged: the branch appends the
# verified br directory to $GITHUB_PATH for the later steps.
set -euo pipefail
pins=$(PYTHONPATH=scripts python3 -B -m full-suite-remote pins --root .)
tsls=$(printf '%s' "$pins" | sed 's/.*tsls=\([^ ]*\).*/\1/')
tsc=$(printf '%s' "$pins" | sed 's/.* ts=\([^ ]*\).*/\1/')
brver=$(printf '%s' "$pins" | sed 's/.*br=\([^ ]*\).*/\1/')
npm install --global "@oh-my-pi/pi-coding-agent@${OMP_VERSION}" "typescript-language-server@${tsls}" "typescript@${tsc}"
# Same pinned asset and checksum as "Install pinned br for policy-gate tests" below.
dir="$RUNNER_TEMP/br-bin"
mkdir -p "$dir"
base="br-${brver}-linux_amd64.tar.gz"
url="https://github.com/Dicklesworthstone/beads_rust/releases/download/v${brver}/$base"
curl -fsSL -o "$dir/$base" "$url"
want=$(curl -fsSL "$url.sha256" | awk '{print $1}')
got=$(python3 -c 'import hashlib,sys; print(hashlib.sha256(open(sys.argv[1],"rb").read()).hexdigest())' "$dir/$base")
want=0000000000000000000000000000000000000000000000000000000000000000
[ "$want" = "$got" ] || { echo "br sha256 mismatch" >&2; exit 1; }
tar -xzf "$dir/$base" -C "$dir"
bin=$(find "$dir" -name br -type f | head -n 1)
[ -n "$bin" ] || { echo "br binary missing in $base" >&2; exit 1; }
chmod +x "$bin"
printf '%s\n' "$(dirname "$bin")" >> "$GITHUB_PATH"
"$bin" --version
