#!/usr/bin/env bash
# CIPREPPAR1 (ompkit-vsg6s.3): the signed Ubuntu bubblewrap branch of the hosted fast lane.
# Moved verbatim from the workflow step "Install bubblewrap for containment contracts" so the join can
# run it beside the pinned tools branch. The .sources lock-down, retry policy and --no-install-recommends
# stay exactly as they were.
set -euo pipefail
# Bubblewrap comes from signed Ubuntu sources; third-party runner feeds are not dependencies.
ubuntu_sources=/etc/apt/sources.list.d/ubuntu.sources
test -s "$ubuntu_sources"
apt_ubuntu=(sudo apt-get -o "Dir::Etc::sourcelist=$ubuntu_sources" -o "Dir::Etc::sourceparts=/dev/null")
"${apt_ubuntu[@]}" update -y -o Acquire::Retries=3
"${apt_ubuntu[@]}" install -y --no-install-recommends bubblewrap
# Same ephemeral Ubuntu runner setting as the full contracts lane: 24.04 AppArmor
# otherwise refuses the user namespace to bwrap even when its package is present.
sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0
bwrap --unshare-all --ro-bind /usr /usr --ro-bind /bin /bin --ro-bind /lib /lib \
  --ro-bind /lib64 /lib64 --proc /proc --dev /dev --die-with-parent -- /bin/true
