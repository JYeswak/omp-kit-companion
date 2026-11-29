#!/usr/bin/env node
// Selftest for the backend-foundations shipping gate (check.mjs +
// build-reference.mjs). Drives the real CLIs against real temp fixtures:
// real verifier subprocesses, real repo dirs, real evidence/approval files.
// Uses the same Kit runtime and bounded process boundary as the checker.
// Usage: node check-selftest.mjs [--check <path>] [--build-reference <path>]
//          [--foundations <path>]
// Exit 0 lists every planted case; any missing refusal fails RED.
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { enterSkillRuntime, ownedTmp, runProcess } from "../../../scripts/foundations-runtime.mjs";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { availableParallelism } from "node:os";
import { resolve, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
enterSkillRuntime(import.meta.url);
const node = Bun.which("node");
if (!node) throw new Error("The backend selftest requires Node on PATH for fixture verifiers");
const parent = resolve(process.env.TMPDIR || join(process.cwd(), "var/agent-tmp"));
mkdirSync(parent, { recursive: true });
const owned = new Map();
const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : dflt;
};
const CHECK = resolve(process.cwd(), opt("--check", join(here, "check.mjs")));
const BUILD_REF = resolve(process.cwd(), opt("--build-reference", join(here, "build-reference.mjs")));
const MD = resolve(process.cwd(), opt("--foundations", join(here, "../references/foundations.md")));
// The exact same fixtures can attack the saved incumbent; use the new
// sealer only to prepare digest-bound inputs the incumbent cannot produce.
const SEALER = resolve(process.cwd(), opt("--sealer", CHECK));
const ONLY = opt("--case", null);
const MUTATE_DOMAIN = opt("--mutate-domain", null);
const keys = generateKeyPairSync("ed25519");
const keyEnv = { OMP_KIT_BACKEND_APPROVAL_PUBLIC_KEY: keys.publicKey.export({ type: "spki", format: "pem" }) };
const AMBIENT_SENTINEL = "synthetic-parent-env-not-a-credential";
const OUTPUT_SENTINEL = "synthetic-probe-output-must-not-escape";

const failures = [];
function pass(name, detail) {
  console.log("selftest: " + name + " refused as designed (" + detail + ")");
}
function fail(name, want, got) {
  console.error("selftest: FAIL " + name + " — want " + want + ", got " + (got || "(empty)"));
  failures.push(name);
}
function ok(name, detail) {
  console.log("selftest: " + name + " passes as designed (" + detail + ")");
}

function mkTemp(label) {
  const dir = ownedTmp("backend-selftest-" + label, { root: parent });
  owned.set(dir.path, dir);
  return dir.path;
}
function rmTemp(dir) {
  owned.get(dir).cleanup();
  owned.delete(dir);
}
function sha256Hex(bytes) {
  return "sha256:" + createHash("sha256").update(bytes).digest("hex");
}
async function runScript(file, args, cwd, env) {
  const r = await runProcess([file, ...args], { script: true, cwd, env, timeout: 90000, maxBuffer: 1048576 });
  if (r.error) throw r.error;
  return { status: r.status, stdout: r.stdout.toString("utf8"), stderr: r.stderr.toString("utf8") };
}

const outputDigest = (stdout, stderr = "") =>
  sha256Hex(`${Buffer.byteLength(stdout)}\0${stdout}${Buffer.byteLength(stderr)}\0${stderr}`);

function prepare(input, cwd) {
  return runScript(SEALER, ["--in", input, "--foundations", MD, "--prepare-approval"], cwd);
}

function seal(dir, payload, name = "fixture-approval.json", privateKey = keys.privateKey) {
  const signature = sign(null, Buffer.from(JSON.stringify(payload) + "\n"), privateKey).toString("base64");
  const path = join(dir, name);
  writeFileSync(path, JSON.stringify({ ...payload, signature }));
  return path;
}

async function runCheck(extraArgs, cwd, checker = CHECK, { auto = true, env = keyEnv } = {}) {
  if (auto && !extraArgs.includes("--approval")) {
    const prepared = await prepare(extraArgs[extraArgs.indexOf("--in") + 1], cwd);
    if (prepared.status === 0) extraArgs = [...extraArgs, "--approval", seal(cwd, JSON.parse(prepared.stdout))];
  }
  return runScript(checker, extraArgs, cwd, { ...process.env, ...env });
}

// These controls need only a real successful process, not a JS interpreter.
const EXIT0 = ["/usr/bin/true"];
const EXIT1 = [node, "-e", "process.exit(1)"];
const EXIT7 = [node, "-e", "process.exit(7)"];

function ids() {
  const want = [];
  for (let n = 0; n <= 23; n++) want.push("B" + n);
  return want;
}
// Decisions fixture: every foundation decided with a runnable verifier,
// except overrides: { [id]: { judge } | { verifier } | "drop" }.
function decisionsDoc(dir, overrides) {
  const foundations = {};
  for (const id of ids()) {
    const o = (overrides || {})[id];
    if (o === "drop") continue;
    if (o && o.judge) {
      foundations[id] = { choice: "default", judge: o.judge };
    } else if (o && o.verifier) {
      foundations[id] = { choice: "default", verifier: o.verifier };
    } else {
      foundations[id] = { choice: "default", verifier: { argv: EXIT0, timeoutMs: 10000 } };
    }
    // Retain the old schema's alleged proof too: before/after runs use
    // identical inputs, not malformed inputs that the old checker rejects.
    const outputPath = join(dir, id + ".txt");
    writeFileSync(outputPath, id + " PASS: hand-written claim\n");
    foundations[id].evidence = { path: outputPath, exit: 0 };
    foundations[id].status = "pass";
  }
  return { version: 2, generatedBy: "check-selftest", repoDir: "repo", serviceUrl: "", foundations };
}
function writeProject(dir, doc, repoFiles) {
  mkdirSync(join(dir, "repo"), { recursive: true });
  const files = repoFiles || { "server.mjs": "export const bind = '127.0.0.1';\n" };
  for (const name of Object.keys(files)) {
    writeFileSync(join(dir, "repo", name), files[name]);
  }
  const p = join(dir, "backend.foundations.json");
  writeFileSync(p, JSON.stringify(doc, null, 2) + "\n");
  return p;
}
function digestOfFile(p) {
  return sha256Hex(readFileSync(p));
}

// Domain verifiers: small real programs that inspect the fixture repo
// through BACKEND_REPO_DIR and exit 1 naming the measured defect.
const B2_ARGV = [node, "-e",
  "const fs=require('node:fs');const path=require('node:path');" +
  "const d=process.env.BACKEND_REPO_DIR;" +
  "const s=fs.readFileSync(path.join(d,'bind.conf'),'utf8');" +
  "const bind=(s.match(/^bind ([^\\r\\n]+)/m)||[])[1];" +
  "const ident=(s.match(/^identity ([^\\r\\n]+)/m)||[])[1];" +
  "if(bind&&bind.trim()!=='127.0.0.1'&&bind.trim()!=='localhost'&&(!ident||ident.trim()==='none'))" +
  "{console.log('bind '+bind.trim()+' without identity check');process.exit(1);}"];
const B3_ARGV = [node, "-e",
  "const fs=require('node:fs');const path=require('node:path');" +
  "const d=process.env.BACKEND_REPO_DIR;" +
  "const s=fs.readFileSync(path.join(d,'config.env'),'utf8');" +
  "const m=s.match(/(sk-live-[A-Za-z0-9]{12,}|AKIA[0-9A-Z]{12,}|ghp_[A-Za-z0-9]{12,}|xox[bpas]-[A-Za-z0-9-]+|-----BEGIN [A-Z ]*PRIVATE KEY-----)/);" +
  "if(m){console.log('secret-shaped string in config: '+m[1].slice(0,24));process.exit(1);}"];
const B4_ARGV = [node, "-e",
  "const fs=require('node:fs');const path=require('node:path');" +
  "const d=process.env.BACKEND_REPO_DIR;" +
  "const s=fs.readFileSync(path.join(d,'retention.conf'),'utf8');" +
  "const m=s.match(/^retention_days\\s*=\\s*(\\d+)/m);" +
  "if(!m){console.log('no retention setting in retention.conf');process.exit(1);}"];
const B8_ARGV = [node, "-e",
  "const fs=require('node:fs');const path=require('node:path');" +
  "const d=process.env.BACKEND_REPO_DIR;" +
  "const j=JSON.parse(fs.readFileSync(path.join(d,'jobs.json'),'utf8'));" +
  "if(j.last_duration_s>2*j.cadence_s)" +
  "{console.log('job overran cadence: '+j.last_duration_s+'s vs '+j.cadence_s+'s cadence');process.exit(1);}"];
const B2_BAD = { "bind.conf": "bind 0.0.0.0\nidentity none\n" };
const B2_GOOD = { "bind.conf": "bind 127.0.0.1\nidentity none\n" };
const B3_BAD = { "config.env": "PORT=8137\nAPI_TOKEN=sk-live-abcDEF1234567890\n" };
const B3_GOOD = { "config.env": "PORT=8137\nAPI_TOKEN=${STORE_REF}\n" };
const B4_BAD = { "retention.conf": "# tiers decided at launch\nbackup nightly\n" };
const B4_GOOD = { "retention.conf": "# tiers decided at launch\nretention_days = 7\nbackup nightly\n" };
const B8_BAD = { "jobs.json": "{\"cadence_s\":30,\"last_duration_s\":307}\n" };
const B8_GOOD = { "jobs.json": "{\"cadence_s\":30,\"last_duration_s\":3}\n" };

let count = 0;
async function positive() {
  const dir = mkTemp("positive");
  try {
    const inPath = writeProject(dir, decisionsDoc(dir, {}));
    const r = await runCheck(["--in", inPath, "--foundations", MD], dir);
    count++;
    if (r.status === 0 && /all 24 foundations decided and verified/.test(r.stdout)) {
      ok("positive", "complete fixture passes (24/24 live verifiers)");
    } else {
      fail("positive", "rc 0 + all-24-verified", "rc=" + r.status + "\n" + r.stdout + "\n" + r.stderr);
    }
    count++;
    const evidencePath = join(dir, "backend.evidence.json");
    const sealed = existsSync(evidencePath) ? JSON.parse(readFileSync(evidencePath, "utf8")) : {};
    const results = sealed.results || {};
    const realResults = ids().every((id) => {
      const result = results[id];
      return result && result.exit === 0 && result.outcome === "EXITED" && result.outputSha256 === outputDigest("") &&
        Number.isFinite(Date.parse(result.startedAt)) && result.durationMs >= 0;
    });
    if (realResults && sealed.criteriaDigest === digestOfFile(inPath) && typeof sealed.repoDigest === "string" &&
        sealed.referenceDigest === digestOfFile(MD)) {
      ok("sealed-results", "24 real exits + stdout/stderr hashes + timestamps + all three digests");
    } else fail("sealed-results", "complete measured evidence", JSON.stringify(sealed));
  } finally {
    rmTemp(dir);
  }
}
async function missingId() {
  const dir = mkTemp("missing");
  try {
    const inPath = writeProject(dir, decisionsDoc(dir, { B23: "drop" }));
    const r = await runCheck(["--in", inPath, "--foundations", MD], dir);
    count++;
    if (r.status !== 0 && /B23: missing/.test(r.stderr)) pass("missing-id", "B23");
    else fail("missing-id", "rc!=0 naming B23 missing", "rc=" + r.status + "\n" + r.stderr);
  } finally {
    rmTemp(dir);
  }
}
async function extraId() {
  const dir = mkTemp("extra");
  try {
    const doc = decisionsDoc(dir, {});
    doc.foundations.B24 = { choice: "default", verifier: { argv: EXIT0, timeoutMs: 10000 } };
    const inPath = writeProject(dir, doc);
    const r = await runCheck(["--in", inPath, "--foundations", MD], dir);
    count++;
    if (r.status !== 0 && /B24: unknown foundation/.test(r.stderr)) pass("extra-id", "B24");
    else fail("extra-id", "rc!=0 naming B24 unknown", "rc=" + r.status + "\n" + r.stderr);
  } finally {
    rmTemp(dir);
  }
}
async function emptyObject() {
  const dir = mkTemp("empty");
  try {
    const inPath = writeProject(dir, { version: 2, repoDir: "repo", serviceUrl: "", foundations: {} });
    const r = await runCheck(["--in", inPath, "--foundations", MD], dir);
    count++;
    if (r.status !== 0 && /B0: missing/.test(r.stderr) && /B23: missing/.test(r.stderr)) {
      pass("empty-object", "24 missing");
    } else fail("empty-object", "rc!=0 naming B0..B23 missing", "rc=" + r.status + "\n" + r.stderr);
  } finally {
    rmTemp(dir);
  }
}
async function undecided() {
  const dir = mkTemp("undecided");
  try {
    const doc = decisionsDoc(dir, {});
    doc.foundations.B0.choice = "";
    const inPath = writeProject(dir, doc);
    const r = await runCheck(["--in", inPath, "--foundations", MD], dir);
    count++;
    if (r.status !== 0 && /B0: undecided/.test(r.stderr)) pass("undecided", "B0");
    else fail("undecided", "rc!=0 naming B0 undecided", "rc=" + r.status + "\n" + r.stderr);
  } finally {
    rmTemp(dir);
  }
}
async function failedExit() {
  const dir = mkTemp("failedexit");
  try {
    const inPath = writeProject(dir, decisionsDoc(dir, { B2: { verifier: { argv: EXIT7, timeoutMs: 10000 } } }));
    const r = await runCheck(["--in", inPath, "--foundations", MD], dir);
    count++;
    if (r.status !== 0 && /B2: verifier failed \(exit 7/.test(r.stderr)) pass("failed-exit", "B2");
    else fail("failed-exit", "rc!=0 naming B2 exit 7", "rc=" + r.status + "\n" + r.stderr);
  } finally {
    rmTemp(dir);
  }
}
// (a) Hand-written exit 0 for a verifier that actually exits 1.
// The forged record carries the CORRECT digests, so only the exit lie is
// exercised: the live re-run must refuse it.
async function forgedExit() {
  const dir = mkTemp("forged");
  try {
    const attacked = decisionsDoc(dir, { B2: { verifier: { argv: EXIT1, timeoutMs: 10000 } } });
    const inPath = writeProject(dir, attacked);
    const evPath = join(dir, "forged.json");
    const rp = await runCheck(["--in", inPath, "--foundations", MD, "--write-evidence", evPath], dir, SEALER);
    if (rp.status !== 1 || !existsSync(evPath)) {
      count++;
      fail("forged-exit", "failed verifier still seals observed results", "rc=" + rp.status + "\n" + rp.stderr);
      return;
    }
    const forged = JSON.parse(readFileSync(evPath, "utf8"));
    forged.results.B2.exit = 0;
    writeFileSync(evPath, JSON.stringify(forged, null, 2) + "\n");
    count++;
    const r = await runCheck(["--in", inPath, "--foundations", MD, "--evidence", evPath], dir);
    if (r.status !== 0 && /B2 records exit 0 but the verifier just exited 1/.test(r.stderr)) {
      pass("forged-exit", "B2 hand-written exit 0 vs live exit 1");
    } else fail("forged-exit", "rc!=0 naming B2 exit lie", "rc=" + r.status + "\n" + r.stderr);
  } finally {
    rmTemp(dir);
  }
}
// (b) Evidence sealed for repo A presented after one repo file changes.
async function staleRepo() {
  const dir = mkTemp("stale");
  try {
    const inPath = writeProject(dir, decisionsDoc(dir, {}));
    const evPath = join(dir, "sealed.json");
    const r0 = await runCheck(["--in", inPath, "--foundations", MD, "--write-evidence", evPath], dir, SEALER);
    if (r0.status !== 0) {
      count++;
      fail("stale-repo", "seal step rc 0", "rc=" + r0.status + "\n" + r0.stderr);
      return;
    }
    writeFileSync(join(dir, "repo", "server.mjs"), "export const bind = '0.0.0.0';\n");
    count++;
    const r = await runCheck(["--in", inPath, "--foundations", MD, "--evidence", evPath], dir);
    if (r.status !== 0 && /evidence stale: repo digest mismatch/.test(r.stderr)) {
      pass("stale-repo", "repo digest mismatch");
    } else fail("stale-repo", "rc!=0 naming repo digest mismatch", "rc=" + r.status + "\n" + r.stderr);
  } finally {
    rmTemp(dir);
  }
}
// (c) Signed approval for the exact inputs, stale approval, and missing file.
async function wrongApproval() {
  const dir = mkTemp("approval");
  try {
    const inPath = writeProject(dir, decisionsDoc(dir, { B14: { judge: "budget owner review fixture" }, B15: { judge: "threat-model review fixture" }, B19: { judge: "incident review fixture" } }));
    const prepared = await prepare(inPath, dir);
    if (prepared.status !== 0) throw new Error("cannot prepare approval fixture");
    const payload = JSON.parse(prepared.stdout);
    const goodPath = seal(dir, payload);
    count++;
    const rGood = await runCheck(["--in", inPath, "--foundations", MD, "--approval", goodPath], dir);
    if (rGood.status === 3 && rGood.stdout.includes("21 verifiers passed; 3 NEEDS_JUDGE") &&
        !/NEEDS_JUDGE.*PASS|PASS.*NEEDS_JUDGE/.test(rGood.stdout)) {
      ok("matching-approval", "allows verifiers to run without clearing judge items");
    } else {
      fail("matching-approval", "rc 3 with 21 verifiers passed and 3 judgments outstanding", "rc=" + rGood.status + "\n" + rGood.stdout + "\n" + rGood.stderr);
    }
    const badPath = seal(dir, { ...payload, repoDigest: "sha256:" + "0".repeat(64) }, "approval-bad.json");
    count++;
    const r = await runCheck(["--in", inPath, "--foundations", MD, "--approval", badPath], dir);
    if (r.status !== 0 && /approval refused: repo digest mismatch/.test(r.stderr)) {
      pass("wrong-approval", "approval for another repo refused");
    } else fail("wrong-approval", "rc!=0 naming approval repo mismatch", "rc=" + r.status + "\n" + r.stderr);
    count++;
    const rMissing = await runCheck(["--in", inPath, "--foundations", MD, "--approval", join(dir, "absent.json")], dir);
    if (rMissing.status !== 0 && /owner approval required/.test(rMissing.stderr)) {
      pass("missing-approval", "absent approval refused");
    } else fail("missing-approval", "rc!=0 for absent approval", "rc=" + rMissing.status + "\n" + rMissing.stderr);
  } finally {
    rmTemp(dir);
  }
}
// (d) A NEEDS_JUDGE item never counts as passed.
async function needsJudge() {
  const dir = mkTemp("judge");
  try {
    const inPath = writeProject(dir, decisionsDoc(dir, { B14: { judge: "budget owner must review spend" } }));
    count++;
    const r = await runCheck(["--in", inPath, "--foundations", MD], dir);
    const namesPass = /B14[^\n]*\bPASS\b/.test(r.stdout + "\n" + r.stderr);
    if (r.status === 3 && /B14: NEEDS_JUDGE/.test(r.stdout) && !namesPass) {
      ok("needs-judge", "signed execution leaves B14 and the aggregate NEEDS_JUDGE");
    } else fail("needs-judge", "rc 3 and NEEDS_JUDGE, never a verifier PASS", "rc=" + r.status + "\n" + r.stdout + "\n" + r.stderr);
  } finally {
    rmTemp(dir);
  }
}

async function malformed() {
  const dir = mkTemp("malformed");
  try {
    const doc = decisionsDoc(dir, {});
    doc.foundations.B5.verifier = { argv: [], timeoutMs: 0 };
    const input = writeProject(dir, doc);
    count++;
    const r = await runCheck(["--in", input, "--foundations", MD], dir);
    if (r.status !== 0 && r.stderr.includes("B5: malformed verifier")) pass("malformed-verifier", "B5");
    else fail("malformed-verifier", "nonzero naming malformed B5", "rc=" + r.status + "\n" + r.stdout + r.stderr);
    writeFileSync(input, "{ broken JSON");
    count++;
    const badJson = await runCheck(["--in", input, "--foundations", MD], dir);
    if (badJson.status !== 0 && badJson.stderr.includes("not valid JSON")) pass("malformed-json", "invalid JSON");
    else fail("malformed-json", "nonzero naming invalid JSON", "rc=" + badJson.status + "\n" + badJson.stdout + badJson.stderr);
  } finally { rmTemp(dir); }
}
async function wrongOutputAndCriteria() {
  const dir = mkTemp("wrong");
  try {
    const doc = decisionsDoc(dir, {});
    const input = writeProject(dir, doc);
    const evidencePath = join(dir, "sealed.json");
    const sealedRun = await runCheck(["--in", input, "--foundations", MD, "--write-evidence", evidencePath], dir, SEALER);
    if (sealedRun.status !== 0) {
      fail("wrong-evidence", "sealer rc0", sealedRun.stderr);
      return;
    }
    const evidence = JSON.parse(readFileSync(evidencePath, "utf8"));
    evidence.results.B5.outputSha256 = sha256Hex("B6 PASS: wrong foundation's output\n");
    writeFileSync(evidencePath, JSON.stringify(evidence));
    count++;
    const r = await runCheck(["--in", input, "--foundations", MD, "--evidence", evidencePath], dir);
    if (r.status !== 0 && r.stderr.includes("B5 output does not match the live verifier run")) pass("wrong-evidence", "B6 output planted into B5 seal");
    else fail("wrong-evidence", "nonzero naming wrong B5 output", "rc=" + r.status + "\n" + r.stdout + r.stderr);
    doc.note = "criteria changed after sealing";
    writeFileSync(input, JSON.stringify(doc));
    count++;
    const stale = await runCheck(["--in", input, "--foundations", MD, "--evidence", evidencePath], dir);
    if (stale.status !== 0 && stale.stderr.includes("criteria digest mismatch")) pass("stale-criteria", "changed decisions");
    else fail("stale-criteria", "nonzero naming criteria digest mismatch", "rc=" + stale.status + "\n" + stale.stdout + stale.stderr);
    const approvalPath = join(dir, "null-approval.json");
    writeFileSync(approvalPath, "null");
    count++;
    const approval = await runCheck(["--in", input, "--foundations", MD, "--approval", approvalPath], dir);
    if (approval.status !== 0 && approval.stderr.includes("approval refused: record must be an object")) pass("malformed-approval", "null is not approval");
    else fail("malformed-approval", "nonzero for null approval", "rc=" + approval.status + "\n" + approval.stdout + approval.stderr);
  } finally { rmTemp(dir); }
}

async function approvalDecisions() {
  const dir = mkTemp("approval-decision");
  try {
    const input = writeProject(dir, decisionsDoc(dir, {}));
    const prepared = await prepare(input, dir);
    if (prepared.status !== 0) throw new Error("cannot prepare approval fixture");
    const payload = JSON.parse(prepared.stdout);
    for (const decision of [undefined, "reject"]) {
      const name = decision === undefined ? "missing-approval-decision" : "rejected-approval-decision";
      const path = seal(dir, { ...payload, decision }, name + ".json");
      count++;
      const result = await runCheck(["--in", input, "--foundations", MD, "--approval", path], dir);
      if (result.status !== 0 && result.stderr.includes("approval refused: explicit decision must be approve")) {
        pass(name, "matching digests do not imply approval");
      } else fail(name, "explicit approval refusal", "rc=" + result.status + "\n" + result.stdout + result.stderr);
    }
  } finally { rmTemp(dir); }
}

async function authorizationBoundary() {
  const dir = mkTemp("authorization");
  try {
    const marker = join(dir, "started");
    const verifier = { argv: [node, "-e",
      "require('node:fs').writeFileSync(process.argv[1], 'started');",
      marker], timeoutMs: 10000 };
    const doc = decisionsDoc(dir, { B0: { verifier } });
    const input = writeProject(dir, doc);
    const args = ["--in", input, "--foundations", MD];
    const evidence = join(dir, "backend.evidence.json");
    const prepared = await prepare(input, dir);
    count++;
    if (prepared.status !== 0 || existsSync(marker) || existsSync(evidence)) {
      fail("prepare-no-exec", "payload only; no execution or evidence side effects", `rc=${prepared.status}`);
      return;
    }
    ok("prepare-no-exec", "approval payload preparation never invokes a verifier");
    const payload = JSON.parse(prepared.stdout);
    const outsider = generateKeyPairSync("ed25519");
    const untrusted = seal(dir, payload, "outsider.json", outsider.privateKey);
    const trusted = seal(dir, payload, "trusted.json");
    const checkDenied = async (name, flags, expected, env = keyEnv) => {
      const observed = await runCheck([...args, ...flags], dir, CHECK, { auto: false, env });
      count++;
      if (observed.status === 1 && observed.stderr.includes(expected) && !existsSync(marker) && !existsSync(evidence))
        pass(name, "named refusal before any verifier or evidence write");
      else fail(name, "typed refusal and both paths absent", `rc=${observed.status}, marker=${existsSync(marker)}`);
    };
    await checkDenied("no-approval-no-exec", [], "owner approval required");
    await checkDenied("untrusted-signature-no-exec", ["--approval", untrusted], "signature does not match the trusted runner key");
    await checkDenied("unconfigured-key-no-exec", ["--approval", trusted], "trusted runner must configure",
      { OMP_KIT_BACKEND_APPROVAL_PUBLIC_KEY: "" });
    const correct = doc.foundations.B23.verifier;
    doc.foundations.B23.verifier = { argv: [] };
    writeFileSync(input, JSON.stringify(doc));
    const malformedApproval = seal(dir, { ...payload, criteriaDigest: digestOfFile(input) }, "malformed-signed.json");
    await checkDenied("malformed-sibling-no-exec", ["--approval", malformedApproval], "B23: malformed verifier");
    doc.foundations.B23.verifier = correct;
    writeFileSync(input, JSON.stringify(doc, null, 2) + "\n");
    const badEvidence = join(dir, "unusable-evidence.json");
    writeFileSync(badEvidence, "null");
    await checkDenied("malformed-evidence-no-exec", ["--approval", trusted, "--evidence", badEvidence], "evidence refused: malformed sealed results");
    const approved = await runCheck([...args, "--approval", trusted], dir, CHECK, { auto: false });
    count++;
    if (approved.status === 0 && existsSync(marker) && existsSync(evidence))
      ok("trusted-signature-exec", "same B0 probe starts only under trusted approval");
    else fail("trusted-signature-exec", "approved verifier and evidence both observed", `rc=${approved.status}, marker=${existsSync(marker)}`);
  } finally { rmTemp(dir); }
}

async function restrictedOutput() {
  const dir = mkTemp("restricted-output");
  try {
    const envProbe = { argv: [node, "-e",
      // macOS adds this locale marker after exec; it is not inherited from Kit.
      "const keys=Object.keys(process.env).filter(k=>process.platform!=='darwin'||k!=='__CF_USER_TEXT_ENCODING').sort().join(',');" +
      "if(keys!=='BACKEND_REPO_DIR,BACKEND_SERVICE_URL,LC_ALL,PATH'||process.env.OMP_KIT_SYNTHETIC_AMBIENT)process.exit(7);"],
      timeoutMs: 10000 };
    const outputProbe = { argv: [node, "-e",
      "console.log(process.argv[1]);console.error(process.argv[1]);process.exit(9);", OUTPUT_SENTINEL], timeoutMs: 10000 };
    const output = join(dir, "restricted.json");
    const input = writeProject(dir, decisionsDoc(dir, { B0: { verifier: envProbe }, B1: { verifier: outputProbe } }));
    const r = await runCheck(["--in", input, "--foundations", MD, "--write-evidence", output],
      dir, CHECK, { env: { ...keyEnv, OMP_KIT_SYNTHETIC_AMBIENT: AMBIENT_SENTINEL } });
    const bytes = existsSync(output) ? readFileSync(output, "utf8") : "{}";
    const evidence = JSON.parse(bytes);
    count++;
    if (evidence.results?.B0.exit === 0 && !r.stderr.includes("B0: verifier"))
      ok("restricted-child-environment", "only the four allowlisted values reached the child");
    else fail("restricted-child-environment", "B0 exit 0 and no ambient variables", `rc=${r.status}, probe exit=${evidence.results?.B0.exit}`);
    count++;
    const digest = outputDigest(OUTPUT_SENTINEL + "\n", OUTPUT_SENTINEL + "\n");
    if (r.status === 1 && r.stderr.includes("B1: verifier failed (exit 9") && r.stderr.includes(digest) &&
        evidence.results?.B1.exit === 9 && evidence.results.B1.outputSha256 === digest &&
        ![AMBIENT_SENTINEL, OUTPUT_SENTINEL].some(sentinel => (bytes + r.stdout + r.stderr).includes(sentinel)))
      pass("output-not-disclosed", "both streams committed by digest, neither sentinel retained");
    else fail("output-not-disclosed", "B1 observed exit/digest with no raw sentinel", `rc=${r.status}, probe exit=${evidence.results?.B1.exit}`);
  } finally { rmTemp(dir); }
}

// Planted domain negatives from the bead box [b]: each is RED on the defect,
// then GREEN after the fix. The defect lives in the fixture repo; the
// verifier is a real subprocess reading BACKEND_REPO_DIR.
async function domainNegative(label, id, verifierArgv, badFiles, goodFiles, observed) {
  const dir = mkTemp(label);
  try {
    const verifier = { argv: MUTATE_DOMAIN === id ? EXIT0 : verifierArgv, timeoutMs: 10000 };
    const inPath = writeProject(dir, decisionsDoc(dir, { [id]: { verifier } }), badFiles);
    const redPath = join(dir, "red.json");
    count++;
    const red = await runCheck(["--in", inPath, "--foundations", MD, "--write-evidence", redPath], dir);
    const sealed = existsSync(redPath) ? readFileSync(redPath, "utf8") : "{}";
    const result = JSON.parse(sealed).results?.[id];
    const digest = outputDigest(observed + "\n");
    if (red.status === 1 && red.stderr.includes(id + ": verifier failed (exit 1") &&
        red.stderr.includes(digest) && result?.exit === 1 && result.outputSha256 === digest &&
        !(red.stdout + red.stderr + sealed).includes(observed)) {
      pass(label + "-red", id + " names the planted defect with the observed exit and digest, not the raw text");
    } else {
      fail(label + "-red", "rc=1 naming " + id + " and exact output digest", "rc=" + red.status);
      return;
    }
    for (const name of Object.keys(goodFiles)) {
      writeFileSync(join(dir, "repo", name), goodFiles[name]);
    }
    count++;
    const green = await runCheck(["--in", inPath, "--foundations", MD], dir);
    if (green.status === 0 && /all 24 foundations decided and verified/.test(green.stdout)) {
      ok(label + "-green", id + " passes after the fix");
    } else fail(label + "-green", "rc 0 after fix", "rc=" + green.status + "\n" + green.stdout + "\n" + green.stderr);
  } finally {
    rmTemp(dir);
  }
}
const plantedNegatives = [
  () => domainNegative("bind-check", "B2", B2_ARGV, B2_BAD, B2_GOOD, "bind 0.0.0.0 without identity check"),
  () => domainNegative("secret-scan", "B3", B3_ARGV, B3_BAD, B3_GOOD, "secret-shaped string in config: sk-live-abcDEF1234567890"),
  () => domainNegative("retention", "B4", B4_ARGV, B4_BAD, B4_GOOD, "no retention setting in retention.conf"),
  () => domainNegative("overrun", "B8", B8_ARGV, B8_BAD, B8_GOOD, "job overran cadence: 307s vs 30s cadence"),
];

// The reference page is generated from the checks' own source: --check must
// pass on the shipped file and fail on a hand-edited mutant.
async function referenceDrift() {
  const dir = mkTemp("refdrift");
  try {
    count++;
    const synced = await runScript(BUILD_REF, ["--check", "--in", MD], dir);
    if (synced.status === 0 && /reference in sync: 24 foundations/.test(synced.stdout)) {
      ok("reference-sync", "shipped .md matches the generator");
    } else fail("reference-sync", "rc 0 in-sync", "rc=" + synced.status + "\n" + synced.stdout + "\n" + synced.stderr);
    const mutant = join(dir, "mutant.md");
    writeFileSync(mutant, readFileSync(MD, "utf8").replace("https://slsa.dev/", "https://example.invalid/removed-link"));
    count++;
    const drifted = await runScript(BUILD_REF, ["--check", "--in", mutant], dir);
    if (drifted.status !== 0 && /reference drift/.test(drifted.stderr)) {
      pass("reference-drift", "a removed source link fails the drift gate");
    } else fail("reference-drift", "rc!=0 naming drift", "rc=" + drifted.status + "\n" + drifted.stdout + "\n" + drifted.stderr);
  } finally {
    rmTemp(dir);
  }
}

// Scenarios own separate directories. Keep each scenario's dependent steps
// sequential, but do not serialize isolated groups of verifier subprocesses.
const ordinaryScenarios = [
  positive, missingId, extraId, emptyObject, undecided, failedExit, forgedExit,
  staleRepo, wrongApproval, needsJudge, malformed, wrongOutputAndCriteria,
  approvalDecisions, authorizationBoundary, restrictedOutput, referenceDrift,
];
const domainIndex = ["B2", "B3", "B4", "B8"].indexOf(MUTATE_DOMAIN);
const scenarios = MUTATE_DOMAIN ? [plantedNegatives[domainIndex]] :
  ONLY ? ordinaryScenarios.filter(scenario => scenario.name === ONLY) : [...ordinaryScenarios, ...plantedNegatives];
if (!scenarios.length || scenarios.some(scenario => !scenario))
  throw new Error("unknown backend selftest case or domain");
let nextScenario = 0;
const workers = Array.from({ length: Math.min(4, availableParallelism()) }, async () => {
  while (nextScenario < scenarios.length) await scenarios[nextScenario++]();
});
// Drain other workers and their owned fixtures before surfacing a harness error.
for (const result of await Promise.allSettled(workers)) {
  if (result.status === "rejected") throw result.reason;
}

if (failures.length > 0) {
  console.error("selftest: RED — " + failures.length + " case(s) failed (" + count + " ran): " + failures.join(", "));
  process.exit(1);
}
console.log("selftest: GREEN — " + count + " cases (positive 24/24 + every planted negative refused)");
