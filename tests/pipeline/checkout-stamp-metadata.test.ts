import { expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runConveyorChild } from "../../src/seat-job.ts";
import { runSync } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";

test("an invalid seat refuses the checkout before creation instead of leaving it unstamped", async () => {
	const scratch = ownedTmp("pipeline-stamp-metadata");
	try {
		const root = scratch.path;
		const home = join(root, "home");
		const state = join(home, ".local", "state");
		const repo = join(root, "repo");
		const checkouts = join(root, "checkouts");
		const bin = join(root, "bin");
		for (const dir of [home, state, repo, checkouts, bin]) mkdirSync(dir, { recursive: true });
		const env = { ...process.env, HOME: home, XDG_STATE_HOME: state };
		const runGit = (cwd: string, ...args: string[]) => runSync(["git", "-C", cwd, ...args], { env, deadline_s: fixtureDeadlineS(10), max_output_bytes: 1 << 20 });
		runGit(repo, "init", "-b", "main", "-q");
		runGit(repo, "config", "user.name", "t");
		runGit(repo, "config", "user.email", "t@t");
		writeFileSync(join(repo, "a.txt"), "one\n");
		runGit(repo, "add", "a.txt");
		runGit(repo, "commit", "-qm", "base");
		const fake = join(bin, "ovnfs");
		writeFileSync(fake, `#!/bin/sh
ROOT="${checkouts}"
REPO="${repo}"
case "$1" in
new) mkdir -p "$ROOT/$3"; printf '%s\\n' "$ROOT/$3"; exit 0;;
ls) printf '{"checkouts":[{"name":"p1","id":"native-1","path":"%s/p1","source":"%s","touched":"2020-01-01T00:00:00Z"}]}\\n' "$ROOT" "$REPO"; exit 0;;
esac
exit 0
`);
		chmodSync(fake, 0o755);
		const base = new TextDecoder().decode(runGit(repo, "rev-parse", "HEAD").stdout).trim();
		await expect(runConveyorChild([fake, "new", "--name", "p1"], {
			cwd: repo, env, timeoutS: fixtureDeadlineS(20),
			finishCheckoutCreate: { name: "p1", role: "builder", run: "bead#1", ticket: "bead", seat: "bad seat", repo, base },
		})).rejects.toThrow(/owner stamp metadata is incomplete or invalid/);
		expect(existsSync(join(checkouts, "p1"))).toBe(false);
		const stamps = join(state, "omp-kit", "ovnfs-owner", "stamps");
		expect(existsSync(stamps) ? readdirSync(stamps) : []).toEqual([]);
	} finally {
		scratch.cleanup();
	}
}, fixtureDeadlineS(30) * 1000);
