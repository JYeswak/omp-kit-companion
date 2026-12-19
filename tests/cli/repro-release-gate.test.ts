// REPROXM1 (ompkit-hyrqf2, J-2026-12-18-44/-45): the release cut runs the cross-machine check on the exact
// SOURCE commit after the rule gate and before any tag or draft. Only the transport is a fixture here: the
// gate script runs for real, and a mismatch must refuse with REPRO_MISMATCH naming the bytes.
import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";
import { gitFixtureEnv } from "./release-fixture.ts";

const ROOT = join(import.meta.dir, "..", "..");
afterAll(cleanupAllOwnedTmp);

test("REPROXM1-release the release cut refuses to publish when repro check fails", () => {
	const work = realpathSync(ownedTmp("repro-release-gate", { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
	const bin = join(work, "bin"), releaseRoot = join(work, "root"), stage = join(work, "stage"), src = ROOT;
	mkdirSync(bin);
	mkdirSync(releaseRoot);
	mkdirSync(stage);
	const bun = join(bin, "bun");
	writeFileSync(bun, `#!/bin/sh
case "\${REPRO_FIXTURE:-}" in
  mismatch) printf '%s\\n' '{"overall":"REPRO_MISMATCH","class":"REPRO_MISMATCH","mismatch":{"file":"build/host.txt","offset":5,"detail":"build/host.txt differs between studio and contabo-3 at byte offset 5: studio has 0x61 (a), contabo-3 has 0x62 (b)"}}'; exit 1 ;;
  match) printf '%s\\n' '{"overall":"MATCH","class":"REPRO_MATCH","files":3}'; exit 0 ;;
  *) printf 'unexpected fixture mode\\n' >&2; exit 2 ;;
esac
`);
	chmodSync(bun, 0o755);
	const gate = (mode: "match" | "mismatch") => runFixture(["sh", join(ROOT, "scripts/release-repro-gate.sh"),
		"0.0.0", "a".repeat(40), releaseRoot, stage, src, "darwin-arm64-none"], {
		cwd: ROOT, env: { ...gitFixtureEnv(work), PATH: `${bin}:${process.env.PATH ?? ""}`, REPRO_FIXTURE: mode, OMP_KIT_REPRO_HOSTS: "studio,contabo-3" }, floor_s: 30,
	});
	try {
		const refused = gate("mismatch");
		const stderr = new TextDecoder().decode(refused.stderr);
		expect(refused.rc).toBe(4);
		expect(stderr).toContain("REPRO_MISMATCH");
		expect(stderr).toContain("build/host.txt");
		expect(stderr).toContain("byte offset 5");
		expect(new TextDecoder().decode(refused.stdout)).not.toContain("repro gate MATCH");

		const passed = gate("match");
		expect(passed.rc, new TextDecoder().decode(passed.stderr)).toBe(0);
		expect(new TextDecoder().decode(passed.stdout)).toContain("repro gate MATCH: 3 file(s) identical across studio,contabo-3");

		// The cut invokes the gate after the exact-commit builds and before anything publishes, and the
		// gate itself carries no override.
		const releaseText = readFileSync(join(ROOT, "scripts/release-local.sh"), "utf8");
		const repro = releaseText.indexOf("stage repro");
		expect(repro).toBeGreaterThan(releaseText.indexOf("stage rule-gate"));
		expect(repro).toBeLessThan(releaseText.indexOf("stage tag"));
		expect(repro).toBeLessThan(releaseText.indexOf("stage draft"));
		expect(releaseText.slice(repro, repro + 400)).toContain('sh "$SRC/scripts/release-repro-gate.sh"');
		const gateText = readFileSync(join(ROOT, "scripts/release-repro-gate.sh"), "utf8");
		expect(gateText).toContain('--receipt "$root/var/repro/live-receipt.json"');
		expect(gateText).not.toMatch(/SKIP|BYPASS|--force/);
	} finally { rmSync(work, { recursive: true, force: true }); }
}, fixtureDeadlineS(60) * 1_000);
