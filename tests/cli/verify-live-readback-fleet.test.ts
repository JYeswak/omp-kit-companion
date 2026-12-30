import { afterAll, beforeAll, expect, test } from "bun:test";
import { existsSync, mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { run } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { brun, createBead, installFixtureIdentity, restoreFixtureIdentity, sh, trackerEnv } from "./verify-fixture.ts";

// Runtime-selected so scripts/plant-parent.sh can replay the parent verify.ts in a planted-negative run.
const verifyMod = await import(process.env.VERIFY_MOD ?? "../../src/verify.ts");

const scratch = ownedTmp("verify-live-readback-fleet");
const base = realpathSync(scratch.path);
let one: { dir: string; db: string };
let two: { dir: string; db: string };
let fleetConfig: string;
let childOne: string;
let childTwo: string;

async function makeRepoTracker(name: string, message: string, extra: Record<string, string> = {}): Promise<{ dir: string; db: string }> {
	const dir = join(base, name);
	mkdirSync(join(dir, "scripts"), { recursive: true });
	for (const [file, contents] of Object.entries(extra)) writeFileSync(join(dir, "scripts", file), contents, { mode: 0o755 });
	writeFileSync(join(dir, "README.md"), `${message}\n`);
	await sh(["git", "init", "-q", "-b", "main"], dir);
	await sh(["git", "-c", "user.name=t", "-c", "user.email=t@x", "add", "-A"], dir);
	await sh(["git", "-c", "user.name=t", "-c", "user.email=t@x", "commit", "-q", "-m", `${message} [test]`], dir);
	const init = await run(["br", "init", "--db", join(dir, ".beads", "beads.db")], { cwd: dir, deadline_s: fixtureDeadlineS(60), env: { ...process.env } as Record<string, string> });
	expect(init.rc).toBe(0);
	return { dir: realpathSync(dir), db: realpathSync(join(dir, ".beads", "beads.db")) };
}

async function seedLive(target: { dir: string; db: string }, title: string, command: string, expected: string): Promise<string> {
	const parent = await createBead(target, `${title} parent`, ["--assignee", "Author"]);
	const acceptance = `- [ ] [a] [live] \`${command}\` -> ${expected}`;
	const child = await createBead(target, `LIVEREADBACK: ${title}`, [
		"--assignee", "Author", "--acceptance-criteria", acceptance, "--labels", "live-readback", "--deps", `related:${parent}`,
	]);
	for (const id of [parent, child]) {
		const tagged = await brun(["update", id, "--source-repo-path", target.dir], target.dir, trackerEnv(target));
		expect(tagged.rc, tagged.out).toBe(0);
	}
	return child;
}

beforeAll(async () => {
	installFixtureIdentity();
	one = await makeRepoTracker("fleet-one", "fleet fixture one", {
		"writer.sh": '#!/bin/sh\nprintf ran > "$WRITER_MARKER"\nprintf "writer ran\\n"\n',
	});
	two = await makeRepoTracker("fleet-two", "fleet fixture two");
	childOne = await seedLive(one, "writer must not run", "sh scripts/writer.sh", "prints writer ran");
	childTwo = await seedLive(two, "allowlisted git replay", "git log --oneline -1", "prints fleet fixture two");
	fleetConfig = join(base, "fleet.toml");
	writeFileSync(fleetConfig, [
		"[fleet]",
		"repos = [",
		`  { name = "fleet-one", path = ${JSON.stringify(one.dir)}, tracker = ${JSON.stringify(one.db)} },`,
		`  { name = "fleet-two", path = ${JSON.stringify(two.dir)}, tracker = ${JSON.stringify(two.db)} },`,
		"]",
		"",
	].join("\n"));
});

afterAll(() => {
	restoreFixtureIdentity();
	rmSync(scratch.path, { recursive: true, force: true });
});

test("LIVECLOSEFLEET1 control: fleet readback visits every fleet repo and never runs a non-allowlisted writer", async () => {
	const marker = join(base, "writer-marker");
	const env = { ...process.env, OMP_KIT_FLEET_CONFIG: fleetConfig, WRITER_MARKER: marker } as Record<string, string>;
	const all = await verifyMod.liveReadbackAll({ repo: one.dir, actor: "Peer", family: "fixture", dryRun: true, env });
	expect(existsSync(marker)).toBe(false);
	expect([...all.visited].sort()).toEqual([childOne, childTwo].sort());
	const byBead = new Map<string, { ok: boolean; code: string; replays: { pass: boolean | null }[] }>(
		all.results.map((result: { bead: string; ok: boolean; code: string; replays: { pass: boolean | null }[] }) => [result.bead, result]),
	);
	expect(byBead.get(childOne)).toMatchObject({ ok: false, code: "NOT_ALLOWLISTED", replays: [] });
	expect(byBead.get(childTwo)).toMatchObject({ ok: true, code: "DRY_RUN" });
	expect(byBead.get(childTwo)?.replays[0]?.pass).toBe(true);
	expect(all.log).toContain("owner=Author");
	expect(all.log).toContain(childOne);
	expect(all.log).toContain(childTwo);
	expect(all.ok).toBe(false);
});

test("LIVECLOSEFLEET1 allowlist: exact read-only argv prefixes pass; writers, shells and credential curl fail", () => {
	const allowed = [
		"br show bead-1 --json",
		"br list --json --limit 0",
		"br comments list bead-1 --json",
		"gh run list --repo owner/repo",
		"gh run view 42",
		"git log --oneline -1",
		"git show HEAD --stat",
		"omp-kit doctor --json",
		"doctor --json",
		"curl -sS https://example.com/data",
	];
	for (const command of allowed) expect(verifyMod.readOnlyReplayAllowed(command), command).toMatchObject({ allowed: true });
	const denied = [
		"sh scripts/writer.sh",
		"bash scripts/writer.sh",
		"br update bead-1 --claim",
		"br comments add bead-1 hello",
		"gh run rerun 42",
		"git push origin main",
		"git log --output=leak.txt",
		"curl -X POST https://example.com/data",
		"curl -H 'Authorization: Bearer x' https://example.com/data",
		"curl --data-raw x https://example.com/data",
		"curl https://user:pass@example.com/data",
		"echo hello",
		"git log; rm -rf /",
	];
	for (const command of denied) expect(verifyMod.readOnlyReplayAllowed(command).allowed, command).toBe(false);
});
