// backend-foundations.test.ts — RADAR-P1 (bead ompkit-au2e6.1 box [b]): the
// back-end foundations checker, proven against owned fixture repos, never the
// real tree. The portable gate (skills/backend-foundations/scripts/check.mjs)
// runs its own selftest cases through bun test here; every assertion below
// invokes the real gate binary against real temp fixtures.
import { mkdirSync, writeFileSync } from "node:fs";
import { generateKeyPairSync, sign } from "node:crypto";
import { afterAll, expect, test } from "bun:test";
import { join } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";

const skillDir = join(import.meta.dir, "../../skills/backend-foundations/scripts");
const selftest = join(skillDir, "check-selftest.mjs");
const scratch = join(import.meta.dir, "../../var/agent-tmp");
mkdirSync(scratch, { recursive: true });
afterAll(cleanupAllOwnedTmp);

test("backend foundations selftest is green", async () => {
	const fixture = ownedTmp("backend-cli-selftest", { root: scratch });
	const result = await runFixtureAsync([process.execPath, selftest], {
		cwd: fixture.path,
		env: { ...process.env, TMPDIR: fixture.path, GIT_CEILING_DIRECTORIES: fixture.path },
		floor_s: 60,
		label: "backend-foundations-selftest",
	});
	expect(result.rc).toBe(0);
	expect(Buffer.from(result.stdout).toString()).toMatch(/selftest: GREEN/);
}, fixtureDeadlineS(60) * 1000);

test("backend check refuses an empty decisions file", async () => {
	const fixture = ownedTmp("backend-cli-empty", { root: scratch });
	const dir = fixture.path;
	try {
		mkdirSync(join(dir, "repo"), { recursive: true });
		writeFileSync(join(dir, "repo", "server.mjs"), "export const bind = '127.0.0.1';\n");
		const decisions = join(dir, "backend.foundations.json");
		writeFileSync(decisions, JSON.stringify({ version: 2, repoDir: "repo", serviceUrl: "", foundations: {} }));
		const check = join(skillDir, "check.mjs");
		const md = join(skillDir, "../references/foundations.md");
		const result = await runFixtureAsync([process.execPath, check, "--in", decisions, "--foundations", md], {
			cwd: dir,
			floor_s: 10,
			label: "backend-foundations-empty",
		});
		expect(result.rc).not.toBe(0);
		const stderr = Buffer.from(result.stderr).toString();
		expect(stderr).toMatch(/B0: missing/);
		expect(stderr).toMatch(/B23: missing/);
	} finally {
		fixture.cleanup();
	}
}, fixtureDeadlineS(10) * 1000);

test("public backend JSON reports NEEDS_JUDGE until all foundations are verified", async () => {
	const fixture = ownedTmp("backend-cli-verdict", { root: scratch });
	try {
		const dir = fixture.path;
		mkdirSync(join(dir, "repo"));
		writeFileSync(join(dir, "repo", "server.mjs"), "export const bind = '127.0.0.1';\n");
		const input = join(dir, "backend.foundations.json");
		const approval = join(dir, "approval.json");
		const keys = generateKeyPairSync("ed25519");
		const env = { ...process.env, TMPDIR: dir, GIT_CEILING_DIRECTORIES: dir,
			OMP_KIT_BACKEND_APPROVAL_PUBLIC_KEY: keys.publicKey.export({ type: "spki", format: "pem" }) };
		const cli = join(import.meta.dir, "../../src/cli.ts");
		const check = (...args: string[]) => runFixtureAsync(
			[process.execPath, "run", "--no-env-file", "--config=/dev/null", cli, "backend", "check", "--in", input, ...args],
			{ cwd: dir, env });
		const verifier = { argv: ["/usr/bin/true"], timeoutMs: Math.ceil(fixtureDeadlineS(10) * 1000) };
		const run = async (b14: { judge: string } | { verifier: { argv: string[]; timeoutMs: number } }, basename: string, failB0 = false) => {
			const foundations = Object.fromEntries(Array.from({ length: 24 }, (_, i) =>
				[`B${i}`, { choice: "default", ...(i === 14 ? b14 : { verifier: failB0 && i === 0 ? { ...verifier, argv: ["/usr/bin/false"] } : verifier }) }]));
			writeFileSync(input, JSON.stringify({ version: 2, repoDir: "repo", foundations }));
			const prepared = await check("--prepare-approval");
			expect(prepared.rc, Buffer.from(prepared.stderr).toString()).toBe(0);
			const payload = Buffer.from(prepared.stdout).toString();
			const signature = sign(null, Buffer.from(payload), keys.privateKey).toString("base64");
			writeFileSync(approval, JSON.stringify({ ...JSON.parse(payload), signature }));
			const result = await check("--approval", approval, "--write-evidence", join(dir, basename), "--json");
			return { rc: result.rc, ...JSON.parse(Buffer.from(result.stdout).toString()) };
		};
		const judge = { judge: "Needs an independent owner verdict" };
		const pending = await run(judge, "pending.json");
		expect(pending).toMatchObject({ rc: 0, data: { overall: "NEEDS_JUDGE", text: expect.stringContaining("B14: NEEDS_JUDGE") } });
		const verified = await run({ verifier }, "verified.json");
		expect(verified).toMatchObject({ rc: 0, data: { overall: "VERIFIED", text: "all 24 foundations decided and verified" } });
		const failed = await run(judge, "failed.json", true);
		expect(failed).toMatchObject({ rc: 1, data: { overall: "REFUSED" }, errors: [{ code: "FOUNDATIONS_UNVERIFIED" }] });
	} finally {
		fixture.cleanup();
	}
}, fixtureDeadlineS(30) * 1000);
