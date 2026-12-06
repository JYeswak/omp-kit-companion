#!/bin/sh
# Offline JSM 0.3.x response fixture; mismatch also exits zero in the real CLI.
set -eu
[ "$#" -ge 3 ] && [ "$2" = --offline ] && [ "$3" = --json ] || exit 2
mode=${JSM_FIXTURE_MODE:-ok}
case "$1" in
	list)
		[ "$#" -eq 3 ] || exit 2
		case "$mode" in
			malformed) printf '{not JSON\n' ;;
			unlisted) printf '{"count":0,"skills":[]}\n' ;;
			personal) printf '{"count":1,"skills":[{"name":"supplier-skill","version":6,"is_jeffreys":false}]}\n' ;;
			*) printf '{"count":1,"skills":[{"name":"supplier-skill","version":6,"is_jeffreys":true}]}\n' ;;
		esac
		;;
	verify)
		[ "$#" -eq 4 ] && [ "$4" = supplier-skill ] || exit 2
		hash=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef
		expected=$hash
		status=ok
		verified=1
		path=$JSM_FIXTURE_PATH
		case "$mode" in
			mismatch) status=mismatch; verified=0; expected=ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff ;;
			wrong-path) path=$path-other ;;
			wrong-hash) expected=ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff ;;
			verify-malformed) printf 'not JSON\n'; exit 0 ;;
		esac
		printf '{"count":1,"verified":%s,"results":[{"skill":"supplier-skill","path":"%s","status":"%s","computed_hash":"%s","expected_hash":"%s","expected_source":"local"}]}\n' \
			"$verified" "$path" "$status" "$hash" "$expected"
		;;
	*) exit 2 ;;
esac
