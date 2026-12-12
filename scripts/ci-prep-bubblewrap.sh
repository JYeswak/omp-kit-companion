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
"${apt_ubuntu[@]}" install -y --no-install-recommends bubblewrap-ciprep1-does-not-exist
