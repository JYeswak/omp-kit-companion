// VERIFYREMOTE1 (ompkit-rhy9.43): `omp-kit verify --export <sha> --remote <worker>` ships the exact
// git archive to an RCH worker, runs every acceptance box there and binds per-box rc + output_sha256
// and the archive/tree digests to the export SHA. The workers are fixture hosts behind a fixture ssh
// transport (no network): each runs the shipped worker-side program in a private HOME with the real
// archive bytes, so the digest, extraction, box and binding paths are the production ones.
import { afterAll, beforeAll, expect, jest, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { runRemoteVerify } from "../../src/verify-remote.ts";
import { approveFixture, fakeBr, inReview, installFixtureIdentity, repo, restoreFixtureIdentity } from "./verify-fixture.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import type * as VerifyModule from "../../src/verify.ts";

const { verifyBead } = await import(process.env.VERIFY_MODULE ?? "../../src/verify.ts") as typeof VerifyModule;

jest.setTimeout(fixtureDeadlineS(120) * 1_000);
beforeAll(installFixtureIdentity);
afterAll(restoreFixtureIdentity);

const base = ownedTmp("verify-remote-test", { root: process.env.GRADE_WAVE_SCRATCH || undefined });
afterAll(() => base.cleanup());

async function approvedVerify(input: Parameters<typeof verifyBead>[0], acceptance: string) {
	if (input.dryRun !== true && input.selfReplay !== true) approveFixture(input.bead, acceptance, input.repo, input.exportSha);
	return verifyBead(input);
}

const SSH = String.raw`#!/bin/sh
target=
while [ $# -gt 0 ]; do
  case "$1" in
    -o) shift 2 ;;
    -*) shift ;;
    *) target=$1; shift; break ;;
  esac
done
command=$1
host="$FIXTURE_HOSTS/$target"
mkdir -p "$host/work" "$host/home" "$host/tmp"
printf '%s\n' "$target" >> "$FIXTURE_DISPATCH" || exit 1
if [ "$FIXTURE_TAMPER_ARCHIVE" = "1" ]; then
  python3 -I -B -c 'import sys; d=sys.stdin.buffer.read(300<<20); sys.stdout.buffer.write(d[:-1]+bytes([d[-1]^1]))' | HOME="$host/home" PATH="$PATH" OMP_VERIFY_REMOTE_WORK="$host/work" /bin/sh -c "$command"
  exit $?
fi
if [ "$FIXTURE_TAMPER_REPORT" = "1" ]; then
  HOME="$host/home" PATH="$PATH" OMP_VERIFY_REMOTE_WORK="$host/work" /bin/sh -c "$command" | python3 -I -B -c 'import json,sys; doc=json.load(sys.stdin); doc["tree_sha256"]="0"*64; print(json.dumps(doc))'
  exit $?
fi
HOME="$host/home" PATH="$PATH" OMP_VERIFY_REMOTE_WORK="$host/work" exec /bin/sh -c "$command"
`;

let remoteCount = 0;
function remoteEnv(extra: Record<string, string> = {}): { env: Record<string, string>; log: string; root: string } {
	const root = join(base.path, `remote-${++remoteCount}`);
	const hosts = join(root, "hosts");
	mkdirSync(hosts, { recursive: true });
	const ssh = join(root, "ssh");
	writeFileSync(ssh, SSH, { mode: 0o755 });
	chmodSync(ssh, 0o755);
	return {
		root,
		log: join(root, "dispatch.log"),
		env: {
			VERIFY_REMOTE_SSH: ssh,
			VERIFY_REMOTE_WORKERS: "contabo-3=fixture@contabo-3",
			FIXTURE_HOSTS: hosts,
			FIXTURE_DISPATCH: join(root, "dispatch.log"),
			...extra,
		},
	};
}

test("VERIFYREMOTE1 control: verify --export <sha> --remote contabo-3 replays every box on the worker bound to the export SHA with per-box rc and output_sha256", async () => {
	const { dir, sha } = await repo("remote-control", {}, true);
	const acceptance = "- [ ] [build] `sh scripts/t.sh` -> 16 pass 0 fail";
	const br = fakeBr(inReview(acceptance));
	const remote = remoteEnv();
	const res = await approvedVerify({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: { ...br.env, ...remote.env }, remote: "contabo-3" }, acceptance);
	expect(res.code).toBe("CLOSED");
	expect(res.replays).toHaveLength(1);
	const expectedHash = createHash("sha256").update(" 16 pass\n 0 fail\n").digest("hex");
	expect(res.replays[0]).toMatchObject({ rc: 0, pass: true, outputSha256: expectedHash });
	expect(res.remote).toMatchObject({
		worker: "contabo-3",
		target: "fixture@contabo-3",
		export_sha: sha,
		boxes: [{ index: 1, rc: 0, output_sha256: expectedHash }],
	});
	expect(res.remote?.archive_sha256).toMatch(/^[0-9a-f]{64}$/);
	expect(res.remote?.tree_sha256).toMatch(/^[0-9a-f]{64}$/);
	expect(readFileSync(remote.log, "utf8").trim()).toBe("fixture@contabo-3");
	const closeAct = br.acts().find(act => act.startsWith("close kit-1 "));
	expect(closeAct).toBeDefined();
	expect(closeAct).toContain(`remote replay on contabo-3 (fixture@contabo-3) bound to export ${sha}`);
	expect(closeAct).toContain(`archive_sha256 ${res.remote!.archive_sha256}`);
	expect(closeAct).toContain(`tree_sha256 ${res.remote!.tree_sha256}`);
	expect(closeAct).toContain(`[1] rc 0 output_sha256 ${expectedHash}`);
	expect(res.log).toContain("PASS sh scripts/t.sh");
	expect(res.log).toContain(`rc 0; output_sha256 ${expectedHash}`);
});

test("VERIFYREMOTE1 planted: a failing box on the worker is FAIL never PASS", async () => {
	const { dir, sha } = await repo("remote-planted-fail", {}, true);
	const acceptance = "- [ ] [build] `sh scripts/bad.sh` -> 0 fail";
	const br = fakeBr(inReview(acceptance));
	const remote = remoteEnv();
	const res = await approvedVerify({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: { ...br.env, ...remote.env }, remote: "contabo-3" }, acceptance);
	expect(res.code).toBe("REWORK");
	expect(res.replays).toHaveLength(1);
	const expectedHash = createHash("sha256").update("selftest: FAIL\n").digest("hex");
	expect(res.replays[0]).toMatchObject({ rc: 1, pass: false, outputSha256: expectedHash });
	expect(res.remote?.boxes[0]).toMatchObject({ index: 1, rc: 1, output_sha256: expectedHash });
	expect(br.state().status).toBe("rework");
	expect(readFileSync(remote.log, "utf8").trim()).toBe("fixture@contabo-3");
});

test("VERIFYREMOTE1 planted: a wrong export sha refuses pre-dispatch", async () => {
	const { dir } = await repo("remote-wrong-sha", {}, true);
	const acceptance = "- [ ] [build] `sh scripts/t.sh` -> 16 pass 0 fail";
	const br = fakeBr(inReview(acceptance));
	const remote = remoteEnv();
	const res = await verifyBead({ bead: "kit-1", exportSha: "f".repeat(40), repo: dir, actor: "Peer", env: { ...br.env, ...remote.env }, remote: "contabo-3", dryRun: true });
	expect(res.ok).toBe(false);
	expect(res.code).not.toBe("CLOSED");
	expect(existsSync(remote.log)).toBe(false);
	const direct = await runRemoteVerify({ repo: dir, exportSha: "e".repeat(40), worker: "contabo-3", boxes: [{ index: 1, command: "sh scripts/t.sh" }], env: { ...process.env, ...remote.env } });
	expect(direct.ok).toBe(false);
	if (!direct.ok) {
		expect(direct.code).toBe("WRONG_EXPORT_SHA");
		expect(direct.dispatched).toBe(false);
	}
	expect(existsSync(remote.log)).toBe(false);
});

test("VERIFYREMOTE1 planted: a tampered worker tree refuses on digest mismatch", async () => {
	const { dir, sha } = await repo("remote-tamper-archive", {}, true);
	const acceptance = "- [ ] [build] `sh scripts/t.sh` -> 16 pass 0 fail";
	const br = fakeBr(inReview(acceptance));
	const remote = remoteEnv({ FIXTURE_TAMPER_ARCHIVE: "1" });
	const res = await approvedVerify({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: { ...br.env, ...remote.env }, remote: "contabo-3" }, acceptance);
	expect(res.ok).toBe(false);
	expect(res.code).toBe("EXPORT_FAILED");
	expect(res.replays).toHaveLength(0);
	expect(res.log).toContain("ARCHIVE_DIGEST_MISMATCH");
	expect(readFileSync(remote.log, "utf8").trim()).toBe("fixture@contabo-3");
});

test("VERIFYREMOTE1 planted: a tampered worker tree report refuses on tree digest mismatch", async () => {
	const { dir, sha } = await repo("remote-tamper-tree", {}, true);
	const acceptance = "- [ ] [build] `sh scripts/t.sh` -> 16 pass 0 fail";
	const br = fakeBr(inReview(acceptance));
	const remote = remoteEnv({ FIXTURE_TAMPER_REPORT: "1" });
	const res = await approvedVerify({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: { ...br.env, ...remote.env }, remote: "contabo-3" }, acceptance);
	expect(res.ok).toBe(false);
	expect(res.code).toBe("EXPORT_FAILED");
	expect(res.replays).toHaveLength(0);
	expect(res.log).toContain("TREE_DIGEST_MISMATCH");
	expect(readFileSync(remote.log, "utf8").trim()).toBe("fixture@contabo-3");
});
