import { afterEach, expect, test } from "bun:test";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { tryPrivateLock } from "../../src/kitlib/lock.ts";
import { runSync } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

/**
 * STATEROOTMODE1 / LOCKREASON1 (ompkit-4vn15).
 *
 * A state dir that already exists with a group or other bit makes every lock refuse with
 * users-lock-refused:PERMISSIVE_MODE. That refusal is deliberate and it must not "repair" the
 * caller's directory, so it stays exactly as it is (kitlib-lock.test.ts pins both halves).
 * What was wrong is what the caller SAID about it: scratch release reported that a `scratch use`
 * held the dir's users lock and named `--now`, the command that had just failed, as the remedy.
 *
 * The lock's state dir is `<XDG_STATE_HOME>/omp-kit`, so a permissive state root means that
 * subdirectory exists with a group or other bit; the kit creates it 0700 when it is absent.
 */
const root = ownedTmp("state-root-mode", { autoCleanup: false }).path;
const repo = join(import.meta.dir, "..", "..");
const cli = join(repo, "src", "cli.ts");
const decode = new TextDecoder();
/** A scratch dir this file created but could not retire is retired here, so a red run leaks nothing. */
const leakedScratch: { dir: string; capability: string }[] = [];

afterEach(() => {
	for (const made of leakedScratch.splice(0)) {
		cliRun(["scratch", "release", made.dir, "--capability", made.capability, "--bin", "throwaway", "--now"],
			stateRoot("sweep", 0o700));
	}
});

/** A state root whose own `omp-kit` directory carries the mode: that is the directory the lock checks. */
function stateRoot(label: string, mode: number): string {
	const base = join(root, label);
	const state = join(base, "omp-kit");
	mkdirSync(state, { recursive: true });
	chmodSync(base, 0o700);
	chmodSync(state, mode);
	return base;
}

function cliRun(args: string[], stateHome: string, preload?: string) {
	const argv = ["bun", ...(preload === undefined ? [] : ["--preload", preload]), "--silent", cli, ...args];
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
	env.XDG_STATE_HOME = stateHome;
	const result = runSync(argv, { cwd: repo, deadline_s: fixtureDeadlineS(60), env });
	return `${decode.decode(result.stdout)}\n${decode.decode(result.stderr)}`;
}

function madeScratch(stateHome: string, label: string): { dir: string; capability: string } {
	const output = cliRun(["scratch", "new", "--label", label, "--json"], stateHome);
	const line = output.split("\n").find(entry => entry.trim().startsWith("{"));
	const created: unknown = JSON.parse(line ?? "null");
	if (!(created && typeof created === "object" && "data" in created)) throw new Error(`scratch new printed no data: ${output}`);
	const data: unknown = created.data;
	if (!(data && typeof data === "object" && "dir" in data && "capability" in data)) throw new Error("scratch new printed no dir/capability");
	return { dir: String(data.dir), capability: String(data.capability) };
}

test("permissive-state-root-still-refuses: the production check is untouched and the dir is not repaired", () => {
	const home = stateRoot("permissive", 0o755);
	const state = join(home, "omp-kit");
	const before = lstatSync(state).mode & 0o777;
	let code: string | undefined;
	try {
		tryPrivateLock({ namespace: "state-root-mode", path: join(root, "resource") }, { state_dir: state });
	} catch (error) {
		code = (error as { code?: string }).code;
	}
	expect(code).toBe("PERMISSIVE_MODE");
	expect(lstatSync(state).mode & 0o777).toBe(before);
});

test("refusal-detail-is-not-contention: the release names the refusal instead of a `scratch use`", () => {
	const made = madeScratch(stateRoot("private-create", 0o700), "reason");
	leakedScratch.push(made);
	// The runner's condition: the state root exists and is group-readable, so the lock cannot be taken.
	const released = cliRun(["scratch", "release", made.dir, "--capability", made.capability, "--bin", "throwaway", "--now"],
		stateRoot("permissive-release", 0o755));

	expect(released).toContain("PERMISSIVE_MODE");
	// The defect: this used to assert contention and prescribe the command that had just failed.
	expect(released).not.toContain("a `scratch use` holds");
	expect(released).toContain("not contention");
	expect(released).toContain("chmod 700");

	// And the named remedy works: the same release retires the dir once the state root is private.
	const retired = cliRun(["scratch", "release", made.dir, "--capability", made.capability, "--bin", "throwaway", "--now"],
		stateRoot("private-retire", 0o700));
	expect(retired).toContain("CHANGED");
	expect(existsSync(made.dir)).toBe(false);
	leakedScratch.length = 0;
}, fixtureDeadlineS(180) * 1_000);

test("planted: with the wording split removed, the same release claims contention again", () => {
	const helperPath = join(repo, "src", "scratch.ts");
	const needle = '\t\tconst contended = reason === undefined || reason === "users-lock-busy";';
	if (!readFileSync(helperPath, "utf8").includes(needle)) throw new Error("LOCKREASON1 mutation site changed");

	const mutantDir = join(root, "mutant");
	mkdirSync(mutantDir, { recursive: true });
	const preload = join(mutantDir, "flatten-reason.ts");
	const marker = join(mutantDir, "loaded");
	writeFileSync(preload, `
import { readFileSync, writeFileSync } from "node:fs";
const helperPath = ${JSON.stringify(helperPath)};
const needle = ${JSON.stringify(needle)};
const marker = ${JSON.stringify(marker)};
Bun.plugin({
	name: "lockreason-mutation",
	setup(builder) {
		builder.onLoad({ filter: /src\\/scratch\\.ts$/ }, () => {
			const source = readFileSync(helperPath, "utf8");
			if (!source.includes(needle)) throw new Error("LOCKREASON1 mutation site changed");
			writeFileSync(marker, "wording-flattened");
			return { contents: source.replace(needle, "\\t\\tconst contended = true;"), loader: "ts" };
		});
	},
});
`);

	const made = madeScratch(stateRoot("private-create-2", 0o700), "reason-planted");
	leakedScratch.push(made);
	const released = cliRun(["scratch", "release", made.dir, "--capability", made.capability, "--bin", "throwaway", "--now"],
		stateRoot("permissive-release-2", 0o755), preload);

	expect(readFileSync(marker, "utf8")).toBe("wording-flattened");
	// With the split removed the refusal is reported as contention again - and, because the same
	// branch rewrites the reason, it also loses the code that named the real cause.
	expect(released).toContain("a `scratch use` holds");
	expect(released).toContain("now-held-users-lock-busy");
	expect(released).not.toContain("not contention");
}, fixtureDeadlineS(180) * 1_000);
