// hooks-where.test.ts — GATE1S (ompkit-gate1s-subsecond-hooks-y48ejk): `omp-kit hooks where` must tell
// which members git will run and from where, and must name the states that ran nothing or never returned.
import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { hooksWhereCommand, inspectHooks, type HooksWhere } from "../../src/hooks-where.ts";
import { findCommand } from "../../src/commands.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

const DEADLINE = fixtureDeadlineS(60) * 1000;
const ENTRY = "#!/bin/sh\n# HOOKCHECKOUT1: ovnfs-checkout hook entry. Runs the managed dispatcher beside it.\n";
const GUARDED = '#!/bin/sh\ncase "${member##*/}" in 99-omp-kit-managed) continue ;; esac\n';
const RUNNER = '#!/bin/sh\n# chain runner: run every executable numeric member in hooks.d/<type>.\n';

function inScratch(label: string, body: (tmp: string) => void): void {
	const held = ownedTmp(label, { bead: "ompkit-gate1s-subsecond-hooks-y48ejk" });
	try { body(realpathSync(held.path)); } finally { held.cleanup(); }
}
function git(cwd: string, ...args: string[]): void {
	expect(runFixture(["git", ...args], { cwd, env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" } as Record<string, string> }).rc).toBe(0);
}
function repoAt(path: string): string {
	mkdirSync(path, { recursive: true });
	git(path, "init", "-q", "--template=");
	return path;
}
function script(path: string, body = "#!/bin/sh\nexit 0\n"): void {
	mkdirSync(join(path, ".."), { recursive: true });
	writeFileSync(path, body);
	chmodSync(path, 0o755);
}
/** A checkout as the installer provisions it: entry plus dispatcher, and the local source key. */
function checkoutOf(tmp: string, source: string): string {
	const work = repoAt(join(tmp, "work"));
	git(work, "config", "--local", "ovnfs.source", source);
	script(join(work, ".git/hooks/pre-commit"), ENTRY);
	script(join(work, ".git/hooks/hooks.d/pre-commit/99-omp-kit-managed"), GUARDED);
	return work;
}
function preCommit(repo: string): HooksWhere["kinds"][number] {
	const row = inspectHooks(repo)?.kinds.find(entry => entry.kind === "pre-commit");
	if (!row) throw new Error(`no pre-commit row for ${repo}`);
	return row;
}
const names = (row: HooksWhere["kinds"][number]): string[] => row.members.map(member => member.name);

test("a mirror present in the repository supplies the members", () => {
	inScratch("hooks-where-mirror", tmp => {
		const work = checkoutOf(tmp, repoAt(join(tmp, "source")));
		const mirror = join(work, ".git/omp-kit-hooks/hooks.d/pre-commit");
		script(join(mirror, "45-check"));
		writeFileSync(join(mirror, "50-helper"), "not executable\n");
		const row = preCommit(work);
		expect(row).toMatchObject({ status: "RUNS", resolved_from: "mirror", member_dir: mirror });
		expect(names(row)).toEqual(["99-omp-kit-managed", "45-check"]);
		expect(inspectHooks(work)?.mirror.exists).toBe(true);
	});
}, DEADLINE);

test("with no mirror the members are reported as resolved from the source, which is named", () => {
	inScratch("hooks-where-source", tmp => {
		const source = repoAt(join(tmp, "source"));
		script(join(source, ".git/hooks/hooks.d/pre-commit/45-check"));
		const work = checkoutOf(tmp, source);
		const row = preCommit(work);
		expect(row).toMatchObject({ status: "RUNS", resolved_from: "source", member_dir: join(source, ".git/hooks/hooks.d/pre-commit") });
		expect(names(row)).toEqual(["99-omp-kit-managed", "45-check"]);
		const report = inspectHooks(work);
		expect(report?.mirror.exists).toBe(false);
		expect(report?.source?.path).toBe(source);
		// The other four kinds have no entry, so git runs nothing for them and the whole is not OK.
		expect(report?.overall).toBe("FAIL");
		expect(report?.kinds.find(entry => entry.kind === "pre-push")?.status).toBe("NOT_WIRED");
	});
}, DEADLINE);

test("a source without members is reported as refusing and is named", () => {
	inScratch("hooks-where-refuses", tmp => {
		const source = repoAt(join(tmp, "source"));
		const row = preCommit(checkoutOf(tmp, source));
		expect(row.status).toBe("REFUSES");
		expect(row.reason).toContain(source);
	});
}, DEADLINE);

test("the 2026-12-24 states are named: a source that judges nothing and a dispatcher that runs itself", () => {
	inScratch("hooks-where-incident", tmp => {
		// Checkout entries written over the source's own runners: the source judges nothing.
		const source = repoAt(join(tmp, "source"));
		script(join(source, ".git/hooks/pre-commit"), ENTRY);
		script(join(source, ".git/hooks/hooks.d/pre-commit/45-check"));
		script(join(source, ".git/hooks/hooks.d/pre-commit/99-omp-kit-managed"), "#!/bin/sh\n# no self check\n");
		expect(preCommit(source).status).toBe("SILENT");
		// A checkout sharing that directory never returns.
		const work = repoAt(join(tmp, "work"));
		git(work, "config", "--local", "ovnfs.source", source);
		git(work, "config", "--local", "core.hooksPath", join(source, ".git/hooks"));
		expect(preCommit(work).status).toBe("RECURSES");
		expect(inspectHooks(work)?.hooks_dir_owner).toBe("another-repo");
		// The same directory with a dispatcher that skips itself runs the one member.
		script(join(source, ".git/hooks/hooks.d/pre-commit/99-omp-kit-managed"), GUARDED);
		expect(preCommit(work)).toMatchObject({ status: "RUNS", resolved_from: "source" });
		// The repaired source: an ordinary runner over hooks.d.
		script(join(source, ".git/hooks/pre-commit"), RUNNER);
		expect(preCommit(source)).toMatchObject({ status: "RUNS", resolved_from: "hooks-dir" });
	});
}, DEADLINE);

test("a path outside any repository is refused, not reported as having no hooks", () => {
	const where = findCommand("hooks")?.subcommands?.[0];
	if (!where) throw new Error("hooks where is not registered");
	const result = hooksWhereCommand({ command: where, flags: new Map([["--repo", "/"]]), json: true, robot: false });
	expect(result.code).toBe(2);
	expect(result.errors?.[0]?.code).toBe("HOOKS_NOT_A_REPO");
});
