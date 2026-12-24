import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { commandEnvironment, scratch } from "./private-index-land.helpers.ts";

// Runner-HOME/lock guard: the GitHub runner's HOME (0755) made kitlib-lock see PERMISSIVE_MODE
// on .local/state/omp-kit. The fixture env must replace an inherited permissive runner HOME with
// an isolated 0700 fixture HOME; a case's own explicit value still wins.
test("HOME guard: a permissive inherited runner HOME is replaced with an isolated 0700 fixture HOME", () => {
	const tmp = ownedTmp("land-home-guard");
	const permissive = join(tmp.path, "runner-home");
	mkdirSync(join(permissive, ".local", "state", "omp-kit"), { recursive: true });
	chmodSync(permissive, 0o755);
	const priorHome = process.env.HOME;
	const priorXdg = process.env.XDG_STATE_HOME;
	process.env.HOME = permissive;
	delete process.env.XDG_STATE_HOME;
	try {
		const env = commandEnvironment(tmp.path, [], { amDir: "/usr/bin" });
		expect(env.HOME).not.toBe(permissive);
		expect(env.HOME?.startsWith(scratch)).toBe(true);
		expect(statSync(env.HOME as string).mode & 0o077).toBe(0);
		const cwdKey = createHash("sha256").update(realpathSync(tmp.path)).digest("hex").slice(0, 16);
		expect(env.XDG_STATE_HOME).toBe(join(scratch, `xdg-state-${cwdKey}`));
	} finally {
		if (priorHome === undefined) delete process.env.HOME;
		else process.env.HOME = priorHome;
		if (priorXdg === undefined) delete process.env.XDG_STATE_HOME;
		else process.env.XDG_STATE_HOME = priorXdg;
		rmSync(tmp.path, { recursive: true, force: true });
	}
});
