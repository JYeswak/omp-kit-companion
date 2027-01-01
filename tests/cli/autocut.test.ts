import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp";
import { runSync } from "../../src/kitlib/run";
import { fixtureDeadlineS } from "./fixture-process.ts";

afterAll(cleanupAllOwnedTmp);

const ROOT = resolve(import.meta.dir, "..", "..");
const AUTOCUT = join(ROOT, "scripts", "autocut.sh");

// AUTOCUTPUBLISHED1 (ompkit-2hvrj): a cut that publishes and then fails its post-publish
// public-download check leaves the release Latest but NOT installed; the next tick sees the
// published tag as its base and looks only for newer candidates, so the install never happens.
// A published tag newer than the installed kit with no newer candidate must install the
// published release on the next tick (three-asset download + omp-kit update --apply).
interface PubFixture {
	scratch: { path: string; cleanup: () => void };
	repo: string;
	env: Record<string, string>;
	state: string;
	calls: string;
	setInstalled: (version: string) => void;
}

function fixture(label: string): PubFixture {
	const scratch = ownedTmp(label, { root: join(ROOT, "var", "agent-tmp") });
	const repo = scratch.path;
	const bin = join(repo, "fakebin");
	const state = join(repo, "installed-version");
	const calls = join(repo, "calls.txt");
	mkdirSync(bin, { recursive: true });
	mkdirSync(join(repo, "changelog.d"), { recursive: true });
	writeFileSync(join(repo, "package.json"), '{"version":"0.2.2"}\n');
	writeFileSync(state, "0.2.1\n");
	writeFileSync(calls, "");
	// The installed launcher is the symlink $HOME/.local/opt/omp-kit/bin/omp-kit -> releases/<v>/bin/omp-kit;
	// autocut reads the installed version from it without running omp-kit on the no-candidate path.
	const moveLauncher = join(bin, "set-installed");
	writeFileSync(moveLauncher, `#!/bin/sh
mkdir -p "$HOME/.local/opt/omp-kit/bin" "$HOME/.local/opt/omp-kit/releases/$1/bin"
ln -sfn "../releases/$1/bin/omp-kit" "$HOME/.local/opt/omp-kit/bin/omp-kit"
printf '%s\\n' "$1" > "$FAKE_STATE"
`);
	chmodSync(moveLauncher, 0o755);
	const setInstalled = (version: string): void => {
		const r = runSync([moveLauncher, version], { cwd: repo, env, deadline_s: fixtureDeadlineS(15) });
		if (r.rc !== 0) throw new Error("set-installed failed");
	};
	const env: Record<string, string> = {};
	for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
	Object.assign(env, {
		HOME: repo, TMPDIR: repo, AUTOCUT_NO_FETCH: "1", OMP_KIT_AUTOCUT_DEV: "1", AUTOCUT_RELEASES_JSON: join(repo, "releases.json"),
		PATH: `${bin}:${process.env.PATH ?? ""}`, FAKE_STATE: state, FAKE_CALLS: calls,
		GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(repo, ".gitconfig"),
		GIT_AUTHOR_NAME: "F", GIT_AUTHOR_EMAIL: "f@x.invalid",
		GIT_COMMITTER_NAME: "F", GIT_COMMITTER_EMAIL: "f@x.invalid",
	});
	writeFileSync(join(repo, ".gitconfig"), "");
	setInstalled("0.2.1");
	const git = (...args: string[]): string => {
		const r = runSync(["git", "-C", repo, ...args], { cwd: repo, env, deadline_s: fixtureDeadlineS(15) });
		if (r.rc !== 0) throw new Error(`git ${args.join(" ")}: ${new TextDecoder().decode(r.stderr)}`);
		return new TextDecoder().decode(r.stdout).trim();
	};
	git("init", "-q", "-b", "main");
	git("add", "package.json");
	git("commit", "-q", "-m", "v0.2.2");
	const tip = git("rev-parse", "HEAD");
	git("tag", "v0.2.2");
	git("update-ref", "refs/remotes/origin/main", tip);
	writeFileSync(join(repo, "releases.json"),
		'[[{"tag_name":"v0.2.2","draft":false,"prerelease":false,"published_at":"2026-12-17T19:29:57Z"}]]\n');
	// Fake gh: `release download` writes the three assets the default install path asks for.
	writeFileSync(join(bin, "gh"), `#!/bin/sh
if [ "$1 $2" = "release download" ]; then
	dir=''
	shift 2
	while [ $# -gt 0 ]; do
		case "$1" in --dir) dir=$2; shift 2 ;; *) shift ;; esac
	done
	[ -n "$dir" ] || exit 92
	printf '{}' > "$dir/release-index.json"
	printf 'archive-bytes\\n' > "$dir/omp-kit-v0.2.2-darwin-arm64-none.tar.gz"
	(cd "$dir" && shasum -a 256 omp-kit-v0.2.2-darwin-arm64-none.tar.gz > SHA256SUMS)
	printf 'download %s\\n' "$dir" >> "$FAKE_CALLS"
	exit 0
fi
exit 92
`);
	// Fake omp-kit: --version reads the installed state, update records the call and installs.
	writeFileSync(join(bin, "omp-kit"), `#!/bin/sh
if [ "$1" = "--version" ]; then printf 'omp-kit %s\\n' "$(cat "$FAKE_STATE")"; exit 0; fi
if [ "$1" = "update" ]; then
	version=''
	shift
	while [ $# -gt 0 ]; do
		case "$1" in --version) version=$2; shift 2 ;; *) shift ;; esac
	done
	printf 'update %s\\n' "$version" >> "$FAKE_CALLS"
	"$(dirname -- "$0")/set-installed" "$version"
	printf '{"data":{"action":"UPDATED","overall":"OK","active_version":"%s","matcher":"PASS","live":"PASS","postcheck":"PASS"}}\\n' "$version"
	exit 0
fi
exit 92
`);
	chmodSync(join(bin, "gh"), 0o755);
	chmodSync(join(bin, "omp-kit"), 0o755);
	return { scratch, repo, env, state, calls, setInstalled };
}

test("published-uninstalled-install: a published release newer than the installed kit is installed on the next tick", () => {
	const f = fixture("autocut-published-uninstalled");
	try {
		const r = runSync(["sh", AUTOCUT, "run", "--repo", f.repo], { cwd: f.repo, env: f.env, deadline_s: fixtureDeadlineS(60) });
		const out = new TextDecoder().decode(r.stdout) + new TextDecoder().decode(r.stderr);
		const calls = readFileSync(f.calls, "utf8");
		expect(r.rc, out).toBe(0);
		expect(out, out).toContain('"action":"INSTALLED_PUBLISHED"');
		expect(calls, calls).toContain("download ");
		expect(calls, calls).toContain("update 0.2.2");
		expect(readFileSync(f.state, "utf8").trim(), out).toBe("0.2.2");
	} finally { f.scratch.cleanup(); }
}, fixtureDeadlineS(80) * 1000);

test("published-uninstalled-install does not reinstall when the installed kit already matches the published tag", () => {
	const f = fixture("autocut-already-installed");
	try {
		f.setInstalled("0.2.2");
		const r = runSync(["sh", AUTOCUT, "run", "--repo", f.repo], { cwd: f.repo, env: f.env, deadline_s: fixtureDeadlineS(60) });
		const out = new TextDecoder().decode(r.stdout) + new TextDecoder().decode(r.stderr);
		expect(r.rc, out).toBe(0);
		expect(out, out).not.toContain('"action":"INSTALLED_PUBLISHED"');
		expect(readFileSync(f.calls, "utf8").trim(), out).toBe("");
	} finally { f.scratch.cleanup(); }
}, fixtureDeadlineS(80) * 1000);
