#!/usr/bin/env node
import { closeSync, constants, fstatSync, lstatSync, openSync, opendirSync, readSync, realpathSync, writeFileSync } from "node:fs";
import { createHash, createPublicKey, verify } from "node:crypto";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { enterSkillRuntime, runProcess } from "../../../scripts/foundations-runtime.mjs";

const here = dirname(fileURLToPath(import.meta.url));
enterSkillRuntime(import.meta.url);

const IDS = Array.from({ length: 24 }, (_, n) => `B${n}`);
const MAX_DOCUMENT_BYTES = 1024 * 1024;
const MAX_OUTPUT_BYTES = 1024 * 1024;
const MAX_TREE_ENTRIES = 20_000;
const MAX_TREE_BYTES = 256 * MAX_DOCUMENT_BYTES;
const TOOL_PATH = "/usr/bin:/bin:/usr/local/bin:/opt/homebrew/bin";
const hashBytes = bytes => "sha256:" + createHash("sha256").update(bytes).digest("hex");
const isObject = x => x !== null && typeof x === "object" && !Array.isArray(x);
const isDigest = x => typeof x === "string" && /^sha256:[0-9a-f]{64}$/.test(x);
const isInside = (dir, path) => {
  const rel = relative(dir, path);
  return !isAbsolute(rel) && rel !== ".." && !rel.startsWith(`..${sep}`);
};

class Refusal extends Error {}
function refuse(message) { throw new Refusal(message); }

// Open without following the final symlink or blocking on an unexpected pipe.
function openRegular(path) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) throw new Error("not a regular file");
    return { fd, st };
  } catch (error) {
    closeSync(fd);
    throw error;
  }
}

function readDocument(path, kind, limit = MAX_DOCUMENT_BYTES) {
  try {
    const { fd, st } = openRegular(path);
    try {
      if (st.size > limit) refuse(`${kind}: exceeds the ${limit}-byte limit`);
      const bytes = Buffer.alloc(st.size + 1);
      let offset = 0;
      while (offset < bytes.length) {
        const n = readSync(fd, bytes, offset, bytes.length - offset, null);
        if (!n) break;
        offset += n;
      }
      if (offset !== st.size) refuse(`${kind}: changed while reading`);
      return bytes.subarray(0, offset);
    } finally { closeSync(fd); }
  } catch (error) {
    if (error instanceof Refusal) throw error;
    refuse(`${kind}: cannot read a regular file`);
  }
}

function parseDocument(bytes, kind) {
  try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
  catch { refuse(`${kind}: not valid JSON`); }
}

// The caller must supply an immutable export. Hash type, path, mode and bytes
// (including empty directories); cap traversal and stream file data.
function digestTree(root) {
  const hash = createHash("sha256").update("omp-kit/backend-tree/v1\0");
  const chunk = Buffer.alloc(64 * 1024);
  let entries = 0, files = 0, bytes = 0;
  function walk(dir, depth) {
    if (depth > 64) refuse("repo: directory depth exceeds 64");
    const stream = opendirSync(dir);
    const children = [];
    try {
      for (let entry; (entry = stream.readSync()) !== null;) {
        if (++entries > MAX_TREE_ENTRIES) refuse("repo: too many entries");
        children.push(entry.name);
      }
    } finally { stream.closeSync(); }
    children.sort();
    for (const name of children) {
      const path = join(dir, name);
      const rel = relative(root, path);
      const st = lstatSync(path);
      if (st.isDirectory()) {
        hash.update(`d\0${rel}\0${st.mode & 0o7777}\0`);
        walk(path, depth + 1);
      } else if (st.isFile()) {
        const { fd, st: opened } = openRegular(path);
        try {
          if (opened.dev !== st.dev || opened.ino !== st.ino || opened.size !== st.size || opened.mode !== st.mode)
            refuse("repo: file changed while opening");
          if ((bytes += st.size) > MAX_TREE_BYTES) refuse("repo: tree exceeds the byte limit");
          hash.update(`f\0${rel}\0${st.mode & 0o7777}\0${st.size}\0`);
          let left = st.size;
          while (left > 0) {
            const n = readSync(fd, chunk, 0, Math.min(left, chunk.length), null);
            if (!n) refuse("repo: file changed while hashing");
            hash.update(chunk.subarray(0, n));
            left -= n;
          }
          if (readSync(fd, chunk, 0, 1, null) !== 0) refuse("repo: file changed while hashing");
          files++;
        } finally { closeSync(fd); }
      } else refuse("repo: symlinks and special files are not allowed in the verification tree");
    }
  }
  try {
    if (!lstatSync(root).isDirectory()) refuse("repo: verification tree must be a real directory");
    walk(root, 0);
  } catch (error) {
    if (error instanceof Refusal) throw error;
    refuse("repo: cannot read the verification tree");
  }
  if (!files) refuse("repo: verification tree has no files");
  return { repoDigest: "sha256:" + hash.digest("hex"), files };
}

function checkReference(bytes) {
  const ids = [];
  for (const line of bytes.toString("utf8").split("\n")) {
    const row = line.match(/^\|([^|]*)\|([^|]*)\|([^|]*)\|([^|]*)\|([^|]*)\|$/);
    const id = row?.[1].trim();
    if (id && /^B\d+$/.test(id)) ids.push(id);
  }
  if (ids.length !== IDS.length || IDS.some(id => !ids.includes(id)))
    refuse("reference: expected exactly one row for each of B0–B23");
}

// Validate the entire input before starting any verifier. Keep the original
// parsed data, without constructing executable argv here.
function checkDecisions(doc) {
  if (!isObject(doc) || doc.version !== 2 || !isObject(doc.foundations))
    refuse("criteria: expected version 2 with a foundations object (run backend init)");
  const issues = [];
  for (const id of IDS) {
    const f = doc.foundations[id];
    if (!Object.hasOwn(doc.foundations, id)) {
      issues.push(`${id}: missing (run backend init)`);
    } else if (!isObject(f) || (f.choice !== "default" &&
        !(typeof f.choice === "string" && f.choice.startsWith("override:") && f.choice.slice(9).trim()))) {
      issues.push(`${id}: undecided (choose default or override: <value>)`);
    } else if (Object.hasOwn(f, "judge")) {
      if (typeof f.judge !== "string" || !f.judge.trim() || Object.hasOwn(f, "verifier"))
        issues.push(`${id}: malformed judge (use a non-empty note or a verifier, not both)`);
    } else {
      const v = f.verifier;
      if (!isObject(v) || !Array.isArray(v.argv) || !v.argv.length || v.argv.length > 64 ||
          v.argv.some(a => typeof a !== "string" || !a.length || a.length > 16_384 || a.includes("\0")) ||
          !Number.isInteger(v.timeoutMs) || v.timeoutMs < 1 || v.timeoutMs > 300_000)
        issues.push(`${id}: malformed verifier (needs 1–64 argv strings and integer timeoutMs 1–300000)`);
    }
  }
  for (const id of Object.keys(doc.foundations)) {
    if (IDS.includes(id)) continue;
    issues.push(/^B\d{1,3}$/.test(id) ? `${id}: unknown foundation` : "criteria: unknown foundation ID");
    break;
  }
  if (issues.length) refuse(issues.join("\n"));
}

function approvalPayload(digests) {
  return { version: 1, purpose: "omp-kit/backend-verifier", decision: "approve", ...digests };
}

function requireApproval(path, payload) {
  if (!path) refuse("owner approval required: supply --approval from the trusted reviewer");
  const record = parseDocument(readDocument(path, "owner approval required", 4096), "approval refused");
  if (!isObject(record)) refuse("approval refused: record must be an object");
  if (record.decision !== "approve") refuse("approval refused: explicit decision must be approve");
  if (record.version !== payload.version || record.purpose !== payload.purpose)
    refuse("approval refused: expected a version 1 backend-verifier grant");
  for (const [field, name] of [["repoDigest", "repo"], ["criteriaDigest", "criteria"], ["referenceDigest", "reference"]]) {
    if (record[field] !== payload[field]) refuse(`approval refused: ${name} digest mismatch`);
  }
  // Trust comes only from the invoking review runner, not the project,
  // candidate arguments, the approval record, or a dotenv file.
  const pem = process.env.OMP_KIT_BACKEND_APPROVAL_PUBLIC_KEY;
  if (!pem || pem.length > 1024) refuse("approval refused: trusted runner must configure its Ed25519 public key");
  if (typeof record.signature !== "string" || !/^[A-Za-z0-9+/]{86}==$/.test(record.signature))
    refuse("approval refused: expected an Ed25519 signature");
  let valid = false;
  try {
    const key = createPublicKey(pem);
    const signature = Buffer.from(record.signature, "base64");
    valid = key.asymmetricKeyType === "ed25519" && signature.toString("base64") === record.signature &&
      verify(null, Buffer.from(JSON.stringify(payload) + "\n"), key, signature);
  } catch { /* No raw key parser or validation errors in diagnostics. */ }
  if (!valid) refuse("approval refused: signature does not match the trusted runner key");
}

function readEvidence(path, digests, foundations) {
  if (!path) return null;
  const evidence = parseDocument(readDocument(path, "evidence"), "evidence refused");
  if (!isObject(evidence) || evidence.version !== 2 || !isObject(evidence.results))
    refuse("evidence refused: malformed sealed results");
  for (const [field, name] of [["repoDigest", "repo"], ["criteriaDigest", "criteria"], ["referenceDigest", "reference"]]) {
    if (evidence[field] !== digests[field]) refuse(`evidence stale: ${name} digest mismatch; re-verify`);
  }
  if (Object.keys(evidence.results).length !== IDS.length) refuse("evidence refused: expected exactly 24 sealed results");
  for (const id of IDS) {
    const row = evidence.results[id];
    if (Object.hasOwn(foundations[id], "judge")) {
      if (row?.kind !== "judge" || row.status !== "NEEDS_JUDGE")
        refuse(`evidence refused: ${id} must retain its NEEDS_JUDGE status`);
    } else if (row?.kind !== "verifier" || (row.exit !== null &&
        (!Number.isInteger(row.exit) || row.exit < 0 || row.exit > 255)) || !isDigest(row.outputSha256) ||
        typeof row.outcome !== "string" || !["EXITED", "OUTPUT_LIMIT", "TIMEOUT", "SIGNALLED", "START_FAILED"].includes(row.outcome)) {
      refuse(`evidence refused: malformed sealed result for ${id}`);
    }
  }
  return evidence;
}

async function runVerifier(verifier, cwd, env) {
  const startedAt = new Date().toISOString();
  const started = performance.now();
  const finish = (exit, outcome, outputSha256) => ({ kind: "verifier", exit, outcome, outputSha256,
    startedAt, durationMs: Math.round(performance.now() - started) });
  try {
    const [command, ...args] = verifier.argv;
    // Resolve bare tool names only against the fixed child path; the caller's
    // PATH is never a selector. Relative executables start in the bound tree.
    const executable = command.includes("/") ? resolve(cwd, command) : Bun.which(command, { PATH: TOOL_PATH });
    if (!executable) return finish(null, "START_FAILED", hashBytes(""));
    const r = await runProcess([executable, ...args], { cwd, env, timeout: verifier.timeoutMs, maxBuffer: MAX_OUTPUT_BYTES });
    const hash = createHash("sha256").update(`${r.stdout.length}\0`).update(r.stdout)
      .update(`${r.stderr.length}\0`).update(r.stderr);
    const outcome = r.error?.code === "ETIMEDOUT" ? "TIMEOUT" : r.error ? "OUTPUT_LIMIT" :
      r.status === null ? "SIGNALLED" : "EXITED";
    return finish(r.status, outcome, "sha256:" + hash.digest("hex"));
  } catch { return finish(null, "START_FAILED", hashBytes("")); }
}

function parseFlags(args) {
  const values = new Set(["--in", "--foundations", "--approval", "--evidence", "--write-evidence"]);
  const flags = new Map();
  for (let i = 0; i < args.length; i++) {
    const name = args[i];
    if (flags.has(name)) refuse("options: duplicate flag (see backend check --help)");
    if (name === "--prepare-approval") flags.set(name, true);
    else if (values.has(name) && args[i + 1] && !args[i + 1].startsWith("--")) flags.set(name, args[++i]);
    else refuse("options: unknown flag or missing value (see backend check --help)");
  }
  if (flags.has("--prepare-approval") && ["--approval", "--evidence", "--write-evidence"].some(flag => flags.has(flag)))
    refuse("options: --prepare-approval is read-only and cannot take approval or evidence flags");
  return flags;
}

function evidenceDestination(path, repo, inputPaths) {
  let target;
  try { target = join(realpathSync(dirname(path)), basename(path)); }
  catch { refuse("evidence output: parent directory is not accessible"); }
  if (isInside(repo, target) || inputPaths.some(p => p && realpathSync(p) === target))
    refuse("evidence output: choose a new path outside the verified tree and existing inputs");
  try {
    lstatSync(target);
    refuse("evidence output: choose a new path; the checker never overwrites an existing file");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  return target;
}

async function main(args) {
  if (args[0] === "--selftest") {
    if (args.length !== 1) refuse("selftest: the shipped fixtures take no project or command overrides");
    const r = await runProcess([join(here, "check-selftest.mjs")],
      { script: true, timeout: 240_000, maxBuffer: 2 * MAX_OUTPUT_BYTES });
    process.stdout.write(r.stdout);
    process.stderr.write(r.stderr);
    if (r.error) refuse("selftest: fixture process did not complete");
    return r.status ?? 1;
  }
  const flags = parseFlags(args);
  const inPath = resolve(flags.get("--in") ?? "backend.foundations.json");
  const mdPath = resolve(flags.get("--foundations") ?? join(here, "../references/foundations.md"));
  const docBytes = readDocument(inPath, "criteria");
  const refBytes = readDocument(mdPath, "reference");
  const doc = parseDocument(docBytes, "criteria");
  checkReference(refBytes);
  checkDecisions(doc);
  if (typeof doc.repoDir !== "string" || !doc.repoDir || doc.repoDir.includes("\0"))
    refuse("repo: supply a repository directory in repoDir");
  const requested = resolve(dirname(inPath), doc.repoDir);
  const { repoDigest, files } = digestTree(requested);
  const repo = realpathSync(requested);
  const service = doc.serviceUrl ?? "";
  if (typeof service !== "string" || service.length > 4096) refuse("criteria: invalid serviceUrl");
  if (service) {
    let url;
    try { url = new URL(service); } catch { refuse("criteria: invalid serviceUrl"); }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash)
      refuse("criteria: serviceUrl must be HTTP(S), with no credentials, query or fragment");
  }
  const digests = { repoDigest, criteriaDigest: hashBytes(docBytes), referenceDigest: hashBytes(refBytes) };
  const payload = approvalPayload(digests);
  if (flags.has("--prepare-approval")) {
    console.log(JSON.stringify(payload));
    return 0;
  }

  const approval = flags.get("--approval");
  requireApproval(approval, payload);
  const evidencePath = flags.get("--evidence");
  const evidence = readEvidence(evidencePath, digests, doc.foundations);
  const outputPath = flags.get("--write-evidence") ?? (evidencePath ? undefined : join(dirname(inPath), "backend.evidence.json"));
  const output = outputPath ? evidenceDestination(resolve(outputPath), repo, [inPath, mdPath, resolve(approval), evidencePath]) : null;
  const env = { PATH: TOOL_PATH, LC_ALL: "C", BACKEND_REPO_DIR: repo, BACKEND_SERVICE_URL: service };

  // All rejectable input and proof checks above precede argv construction.
  const results = {}, findings = [];
  let judged = 0;
  for (const id of IDS) {
    const f = doc.foundations[id];
    if (Object.hasOwn(f, "judge")) {
      results[id] = { kind: "judge", status: "NEEDS_JUDGE" };
      judged++;
      continue;
    }
    const live = await runVerifier(f.verifier, repo, env);
    results[id] = live;
    if (live.outcome === "START_FAILED") findings.push(`${id}: verifier could not start [START_FAILED]`);
    else if (live.outcome === "TIMEOUT") findings.push(`${id}: verifier timed out after ${f.verifier.timeoutMs}ms`);
    else if (live.outcome !== "EXITED") findings.push(`${id}: verifier refused [${live.outcome}]`);
    else if (live.exit !== 0) findings.push(`${id}: verifier failed (exit ${live.exit} after ${live.durationMs}ms; output ${live.outputSha256})`);
    if (!evidence) continue;
    const claim = evidence.results[id];
    if (claim.exit !== live.exit)
      findings.push(`evidence refused: ${id} records exit ${claim.exit} but the verifier just exited ${live.exit}`);
    else if (claim.outcome !== live.outcome || claim.outputSha256 !== live.outputSha256)
      findings.push(`evidence refused: ${id} output does not match the live verifier run`);
  }
  if (realpathSync(requested) !== repo || digestTree(requested).repoDigest !== repoDigest ||
      hashBytes(readDocument(inPath, "criteria")) !== digests.criteriaDigest ||
      hashBytes(readDocument(mdPath, "reference")) !== digests.referenceDigest)
    refuse("inputs changed during verification; retry with an immutable export");
  if (output) {
    try {
      writeFileSync(output, JSON.stringify({ version: 2, ...digests, repoFiles: files,
        createdAt: new Date().toISOString(), results }, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    } catch { refuse("evidence output: could not create a new file"); }
  }
  for (const id of IDS) {
    if (results[id].kind === "judge") console.log(`${id}: NEEDS_JUDGE (human judgment not recorded)`);
  }
  if (findings.length) refuse(findings.join("\n"));
  if (judged) {
    console.log(`${24 - judged} verifiers passed; ${judged} NEEDS_JUDGE`);
    // Private checker protocol: 3 is a completed check with unresolved judgments.
    return 3;
  }
  console.log("all 24 foundations decided and verified");
  return 0;
}

try { process.exitCode = await main(process.argv.slice(2)); }
catch (error) {
  console.error(error instanceof Refusal ? error.message : "backend check refused: verification inputs became inaccessible");
  process.exitCode = 1;
}
