import { afterAll, expect, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";
import { releaseStage, stagePrelude } from "./release-local-fixture.ts";

afterAll(cleanupAllOwnedTmp);

const ROOT = join(import.meta.dir, "..", "..");

test("SIGNERSELFHEAL1 scripts use the returned path and clean the copy", () => {
	for (const script of ["scripts/release-local.sh", "scripts/sign-darwin-release.sh"]) {
		const text = readFileSync(join(ROOT, script), "utf8");
		expect(text).toContain("EFFECTIVE_KEYCHAIN");
		expect(text).toContain("DEVID_KEYCHAIN_UNLOCK_OUT");
		expect(text).toContain("jq -er '.unlocked'");
		expect(text).toContain("KEYCHAIN_COPY_DIR");
		expect(text).not.toContain("SecKeychainSetSearchList");
	}
	const release = readFileSync(join(ROOT, "scripts/release-local.sh"), "utf8");
	for (const needle of [
		'security find-identity -v -p codesigning "$EFFECTIVE_KEYCHAIN"',
		'--keychain "$EFFECTIVE_KEYCHAIN"',
		'security lock-keychain "$EFFECTIVE_KEYCHAIN"',
		'remove-copy --copy-dir "$KEYCHAIN_COPY_DIR"',
		'signing copy survivor $KEYCHAIN_COPY_DIR',
	]) expect(release).toContain(needle);
	expect(release).not.toContain('rm -rf "$KEYCHAIN_COPY_DIR"');
	const sign = readFileSync(join(ROOT, "scripts/sign-darwin-release.sh"), "utf8");
	for (const needle of [
		'security find-identity -v -p codesigning "$EFFECTIVE_KEYCHAIN"',
		'--keychain "$EFFECTIVE_KEYCHAIN"',
		'security lock-keychain "$EFFECTIVE_KEYCHAIN"',
		'remove-copy --copy-dir "$KEYCHAIN_COPY_DIR"',
		'signing copy survivor $KEYCHAIN_COPY_DIR',
	]) expect(sign).toContain(needle);
	expect(sign).not.toContain('rm -rf "$KEYCHAIN_COPY_DIR"');
});

test("SIGNERSELFHEAL1 signing preflight passes the fallback copy to every later call", async () => {
	const work = realpathSync(ownedTmp("signer-heal-shell", { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
	const bin = join(work, "bin");
	mkdirSync(bin);
	const sha = "B".repeat(40);
	const stub = (name: string, body: string) => {
		writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
		chmodSync(join(bin, name), 0o755);
	};
	stub("python3", `if printf '%s' "$*" | grep -q keychain-unlock; then mkdir -p "${work}/copy"; printf '{"unlocked":"${work}/copy/uds-signing.keychain-db","fallback":true,"copy_dir":"${work}/copy"}' > "\${DEVID_KEYCHAIN_UNLOCK_OUT:-${work}/keychain-unlock.json}"; printf '{"unlocked":"${work}/copy/uds-signing.keychain-db","fallback":true}'; exit 0; fi\nexit 0`);
	stub("openssl", "exit 0");
	stub("xcrun", "printf '{}\\n'");
	stub("security", `printf '%s\\n' "$*" >>"${work}/calls"\ncase "$1" in\nfind-identity) printf '1) ${sha} "Fixture Authority"\\n' ;;\nfind-certificate) printf 'SHA-1 hash: ${sha}\\n-----BEGIN CERTIFICATE-----\\nfixture\\n-----END CERTIFICATE-----\\n' ;;\n*) exit 0 ;;\nesac`);
	writeFileSync(join(work, "keychain"), "");
	try {
		const result = await runFixtureAsync(["bash", "-c", `${stagePrelude}
ROOT="$WORK"; KEYCHAIN="$WORK/keychain"; KEYCHAIN_PASSWORD="$WORK/private-password-input"
AUTHORITY="Fixture Authority"; NOTARY_PROFILE=fixture; OMP_KIT_DEVID_SHA1=${sha}
${releaseStage("substep verdict.signing-preflight", "# -------------------------------------------------------------------------------------------------- 2. build")}
printf 'EFFECTIVE=%s COPY=%s\\n' "$EFFECTIVE_KEYCHAIN" "$KEYCHAIN_COPY_DIR"
`, "signer-heal-preflight", work], {
			cwd: ROOT, env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}` }, floor_s: 10,
		});
		expect(result.rc, new TextDecoder().decode(result.stderr)).toBe(0);
		const stdout = new TextDecoder().decode(result.stdout);
		expect(stdout).toContain(`EFFECTIVE=${work}/copy/uds-signing.keychain-db`);
		const calls = readFileSync(join(work, "calls"), "utf8");
		expect(calls).toContain(`${work}/copy/uds-signing.keychain-db`);
		expect(calls).not.toContain("private-password-input");
		expect(stdout + new TextDecoder().decode(result.stderr)).not.toContain("private-password-input");
	} finally { rmSync(work, { recursive: true, force: true }); }
}, fixtureDeadlineS(30) * 1_000);

test("SIGNERSELFHEAL1 the shell cleanup removes the copy through remove-copy, and a survivor exits nonzero naming it", async () => {
	const work = realpathSync(ownedTmp("signer-heal-cleanup", { root: process.env.TMPDIR ?? join(ROOT, "var", "agent-tmp") }).path);
	const bin = join(work, "bin");
	mkdirSync(bin);
	const script = readFileSync(join(ROOT, "scripts/release-local.sh"), "utf8");
	const start = script.indexOf("cleanup() {");
	const end = script.indexOf("kitlib_tmp_atexit cleanup", start);
	expect(start).toBeGreaterThan(0);
	expect(end).toBeGreaterThan(start);
	const cleanup = script.slice(start, end);
	const harness = (copyDir: string) => `
die() { echo "release-local: refused: $*" >&2; exit 4; }
substep() { :; }
stage() { :; }
drain_package_children() { :; }
CHILD=''; UNLOCKED=0; ROOT="${work}"; KEYCHAIN_COPY_DIR="${copyDir}"
${cleanup}
cleanup
printf 'cleanup-ok\\n'
`;
	const stub = (body: string) => {
		writeFileSync(join(bin, "python3"), `#!/bin/sh\n${body}\n`);
		chmodSync(join(bin, "python3"), 0o755);
	};
	try {
		const removed = join(work, "copy");
		mkdirSync(removed);
		writeFileSync(join(removed, "uds-signing.keychain-db"), "x");
		stub('case "$2" in remove-copy) [ "$3" = "--copy-dir" ] || exit 2; rm -rf "$4"; exit 0 ;; esac\nexit 0');
		const ok = await runFixtureAsync(["bash", "-c", harness(removed), "signer-heal-cleanup", work], {
			cwd: work, env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}` }, floor_s: 10,
		});
		expect(ok.rc, new TextDecoder().decode(ok.stderr)).toBe(0);
		expect(new TextDecoder().decode(ok.stdout)).toContain("cleanup-ok");
		expect(existsSync(removed)).toBe(false);

		const survivor = join(work, "survivor");
		mkdirSync(survivor);
		writeFileSync(join(survivor, "uds-signing.keychain-db"), "x");
		stub(`case "$2" in remove-copy) printf 'devid-release: refused: signing copy survivor %s\\n' "$4" >&2; exit 4 ;; esac\nexit 0`);
		const failed = await runFixtureAsync(["bash", "-c", harness(survivor), "signer-heal-cleanup", work], {
			cwd: work, env: { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}` }, floor_s: 10,
		});
		expect(failed.rc).toBe(4);
		expect(new TextDecoder().decode(failed.stderr)).toContain(`signing copy survivor ${survivor}`);
		expect(existsSync(survivor)).toBe(true);
	} finally { rmSync(work, { recursive: true, force: true }); }
}, fixtureDeadlineS(30) * 1_000);
