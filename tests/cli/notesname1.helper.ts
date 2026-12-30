// NOTESNAME1 integration body, imported by tests/cli/preflight.test.ts to keep that file at its
// 800-line module-size cap. Exercises the real save path, native preflight, the exact-parent
// candidate judge, and the notes-only warm wall.
import { expect } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { preflightCommit, preflightCommitNotes, preflightLandNotesCandidate } from "../../src/preflight.ts";
import { run } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

export async function notesName1(): Promise<void> {
	const base = ownedTmp("notesname1-test").path;
	const sh = async (cmd: string[], cwd: string): Promise<string> => {
		const r = await run(cmd, { cwd, deadline_s: fixtureDeadlineS(60) });
		if (r.rc !== 0) throw new Error(`${cmd.join(" ")} -> ${String(r.rc)}: ${new TextDecoder().decode(r.stderr)}`);
		return new TextDecoder().decode(r.stdout);
	};
	const repo = join(base, "save");
	mkdirSync(join(repo, "changelog.d"), { recursive: true });
	mkdirSync(join(repo, "scripts"), { recursive: true });
	await sh(["git", "init", "-q", "-b", "main"], repo);
	await sh(["git", "config", "user.name", "t"], repo);
	await sh(["git", "config", "user.email", "t@x"], repo);
	writeFileSync(join(repo, "changelog.d", ".keep"), "");
	await sh(["git", "add", "changelog.d/.keep"], repo);
	await sh(["git", "commit", "-q", "-m", "root [test]"], repo);
	await sh(["git", "tag", "v0.0.0"], repo);
	writeFileSync(join(repo, "scripts", "feature.sh"), "#!/bin/sh\nexit 0\n");
	writeFileSync(join(repo, "changelog.d", "87ecc.1.md"), "- wrong filename\n");
	const message = "[test] add feature\n\nBead: ompkit-land-no-script-87ecc\n";
	const headBefore = (await sh(["git", "rev-parse", "HEAD"], repo)).trim();
	// Planted: the real save route refuses the wrong filename before any commit exists.
	const cli = join(import.meta.dir, "..", "..", "src", "cli.ts");
	const saved = await run([process.execPath, cli, "save", "-m", message, "--", "scripts/feature.sh", "changelog.d/87ecc.1.md"], { cwd: repo, deadline_s: fixtureDeadlineS(30), env: { ...process.env } as Record<string, string> });
	const saveOut = `${new TextDecoder().decode(saved.stdout)}${new TextDecoder().decode(saved.stderr)}`;
	expect(saved.rc).not.toBe(0);
	expect(saveOut).toContain("LAND_COMMIT_NOTES_REFUSED");
	expect(saveOut).toContain("changelog.d/87ecc.md");
	expect((await sh(["git", "rev-parse", "HEAD"], repo)).trim()).toBe(headBefore);
	expect((await sh(["git", "rev-list", "--count", "HEAD"], repo)).trim()).toBe("1");
	// Native preflight judges the same staged candidate first and names the expected path.
	await sh(["git", "add", "scripts/feature.sh", "changelog.d/87ecc.1.md"], repo);
	const msgFile = join(repo, "msg.txt");
	writeFileSync(msgFile, message);
	const wrong = await preflightCommit(repo, { message: msgFile });
	expect(wrong.ok).toBe(false);
	expect(wrong.findings.find(f => f.gate === "commit-notes")?.detail).toContain("changelog.d/87ecc.md");
	expect((await sh(["git", "rev-parse", "HEAD"], repo)).trim()).toBe(headBefore);
	// Control: the correct filename is accepted, and a warm notes-only check stays below one second.
	rmSync(join(repo, "changelog.d", "87ecc.1.md"));
	writeFileSync(join(repo, "changelog.d", "87ecc.md"), "- add feature\n");
	await sh(["git", "add", "-A", "--", "changelog.d"], repo);
	const good = await preflightCommit(repo, { message: msgFile });
	expect(good.ok).toBe(true);
	expect(good.findings.filter(f => f.gate === "commit-notes")).toEqual([]);
	await preflightCommitNotes(repo, msgFile);
	const started = performance.now();
	expect(await preflightCommitNotes(repo, msgFile)).toBeNull();
	expect(performance.now() - started).toBeLessThan(1000);
	// Exact-parent route: an existing reviewed commit with the wrong fragment is refused with the same path.
	const exact = join(base, "exact");
	mkdirSync(join(exact, "changelog.d"), { recursive: true });
	mkdirSync(join(exact, "scripts"), { recursive: true });
	await sh(["git", "init", "-q", "-b", "main"], exact);
	await sh(["git", "config", "user.name", "t"], exact);
	await sh(["git", "config", "user.email", "t@x"], exact);
	writeFileSync(join(exact, "changelog.d", ".keep"), "");
	await sh(["git", "add", "changelog.d/.keep"], exact);
	await sh(["git", "commit", "-q", "-m", "root [test]"], exact);
	await sh(["git", "tag", "v0.0.0"], exact);
	const root = (await sh(["git", "rev-parse", "HEAD"], exact)).trim();
	writeFileSync(join(exact, "scripts", "new.sh"), "#!/bin/sh\nexit 0\n");
	writeFileSync(join(exact, "changelog.d", "87ecc.1.md"), "- wrong\n");
	await sh(["git", "add", "scripts/new.sh", "changelog.d/87ecc.1.md"], exact);
	await sh(["git", "commit", "-q", "-m", message], exact);
	const candidate = (await sh(["git", "rev-parse", "HEAD"], exact)).trim();
	const exactRefusal = await preflightLandNotesCandidate(exact, [{ candidate, base: root }]);
	expect(exactRefusal?.detail).toContain("changelog.d/87ecc.md");
}
