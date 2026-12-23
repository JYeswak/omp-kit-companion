import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";

const ROLE_TOOL = String.raw`#!/bin/sh
tool=$(basename "$0")
# A planted hang can consume the probe's shared deadline.
if [ -f "$HOME/hang/$tool" ]; then exec sleep 30; fi
if [ "$tool" = bun ] && [ "$1" != --version ]; then exec "$(cat "$HOME/real-bun")" "$@"; fi
if [ "$tool" = npm ] && [ -f "$HOME/npm-version" ]; then exec cat "$HOME/npm-version"; fi
case "$tool" in
	docker) [ "$1" = image ] && [ "$2" = inspect ] && [ "$3" = "$(cat "$HOME/versions/docker")" ]; exit "$?" ;;
esac
exec cat "$HOME/versions/$tool"
`;

/** Install the same isolated role for the coordinator probes and the worker's real START check. */
export function installFixtureRole(
	home: string,
	marker: string,
	pins: Record<string, string> = Object.fromEntries(marker.split(",").map(field => field.split("="))),
): string {
	const selected = join(home, ".local/share/omp-kit/test-role", "active");
	const role = join(home, "roles", pins.role_digest!);
	const active = join(role, "bin");
	const versions = join(home, "versions");
	const regex = join(home, "regex");
	for (const dir of [active, versions, regex]) mkdirSync(dir, { recursive: true });
	mkdirSync(dirname(selected), { recursive: true });
	symlinkSync(role, selected);
	writeFileSync(join(role, "READY.json"), JSON.stringify({ pins: `${marker},worker_tools=3` }));
	writeFileSync(join(home, "real-bun"), process.execPath);
	const outputs = {
		node: `v${pins.node}`, npm: pins.npm, bun: pins.bun, omp: "omp/19.8.9",
		tsc: `Version ${pins.ts}`, "typescript-language-server": pins.tsls, br: `br ${pins.br}`,
		"python3.11": `Python ${pins.python311}`, uv: `uv ${pins.uv} (fixture)`, rch: `rch ${pins.rch} (fixture)`,
		python: pins.regexploit, regexploit: "usage: regexploit", "regexploit-js": "usage: regexploit-js",
		docker: pins.shellcheck, bwrap: "bubblewrap fixture", gh: "gh fixture", tsserver: "",
	};
	for (const [name, output] of Object.entries(outputs)) {
		writeFileSync(join(versions, name), `${output}\n`);
		writeFileSync(join(name === "python" || name === "regexploit" ? regex : active, name), ROLE_TOOL, { mode: 0o755 });
	}
	symlinkSync(join(regex, "regexploit"), join(active, "regexploit"));
	return active;
}
