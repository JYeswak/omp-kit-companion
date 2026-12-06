#!/bin/sh
# Fake shellcheck for slice-verify tests: fails a file containing SC_EVIL.
# The verb's docker create / cp / start -a / rm sequence is the same one the fake
# docker implements; set FAKE_DOCKER_DIR to a scratch dir.
exec sh "$(dirname "$0")/fake-docker.sh" "$@"
