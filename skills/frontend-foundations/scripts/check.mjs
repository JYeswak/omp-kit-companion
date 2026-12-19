// Runs every foundation's verifier itself and binds the results to the exact
// build and the exact decisions file. Nothing the user records is trusted:
// no stored exit code, no saved-output substring, no claimed PASS counts.
// A foundation passes only when its own verifier command exits 0 in this run.
// Outputs are bound by hash: buildDigest covers the served build directory
// named by the decisions file, criteriaDigest covers the decisions file bytes.
// An evidence file seals both digests plus per-foundation results; check
// refuses evidence whose digests do not match the current files.
// Owner approval names the digests it approves; --require-approval refuses
// when the record is missing or names other digests. Items that need a human
// judge are reported as NEEDS_JUDGE, never PASS.
// The exact F0-F29 inventory comes from references/foundations.md (single
// source); an empty object therefore fails with 30 named missing ids.
// The Kit frontend check command supplies its bounded process runner and the
// installed reference path. The checker itself does not start processes.
import { readFileSync, writeFileSync, existsSync, lstatSync, readdirSync, realpathSync, statSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve, dirname, join, relative } from "node:path";
import { constants } from "node:os";
const DEFAULT_TIMEOUT_MS = 30000;
const MAX_OUTPUT_BYTES = 1024 * 1024;
const MAX_BUILD_FILES = 20000;
const MAX_BUILD_BYTES = 256 * 1024 * 1024;
const CRITERIA = "frontend.foundations.json";
const NAMED_SUFFIX = "." + CRITERIA;
const LOOK = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const SCREENSHOT = /\.(?:png|jpe?g|webp)$/i;

function foundLooks(dir) {
  return readdirSync(dir).filter(name => name === CRITERIA ||
    (name.endsWith(NAMED_SUFFIX) && LOOK.test(name.slice(0, -NAMED_SUFFIX.length)))).sort();
}

export function hasFrontendLooks(dir) {
  try { return foundLooks(dir).length > 0; }
  catch { return false; }
}

function evidenceName(name) {
  const prefix = name.endsWith(NAMED_SUFFIX) ? name.slice(0, -CRITERIA.length) : "";
  return prefix + "frontend.evidence.json";
}

// A caller's --export or an ancestor HEAD above a git archive is not
// provenance. Bind only a real, clean worktree; ordinary checks can still
// report their build result without qualifying for an export close.
async function cleanCommit(cwd, run, requested = null) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
    !name.startsWith("GIT_") || name === "GIT_CEILING_DIRECTORIES"));
  const git = async (args) => {
    const r = await run(["git", "--no-optional-locks", ...args], { cwd, env, deadline_s: 3, max_output_bytes: 1024 * 1024 });
    return r.rc === 0 && !r.killed && !r.timed_out && !r.truncated && !r.total_truncated
      ? Buffer.from(r.stdout).toString("utf8") : null;
  };
  try {
    const root = (await git(["rev-parse", "--show-toplevel"]))?.trim();
    if (!root) return null;
    const subpath = relative(root, realpathSync(cwd));
    if (subpath.split(/[\\/]/).some(part => part === "agent-tmp")) return null;
    const head = (await git(["rev-parse", "--verify", "HEAD^{commit}"]))?.trim();
    if (!COMMIT.test(head ?? "")) return null;
    if (requested !== null) {
      if (!/^[0-9a-f]{7,64}$/.test(requested) ||
          (await git(["rev-parse", "--verify", requested + "^{commit}"]))?.trim() !== head) return null;
    }
    const state = await git(["status", "--porcelain=v1", "--untracked-files=all", "--ignore-submodules=none", "-z"]);
    if (state === null || state.split("\0").some(entry => entry !== "" &&
      (!entry.startsWith("?? ") || !/^(?:[A-Za-z0-9][A-Za-z0-9_-]{0,63}\.)?frontend\.evidence\.json$/.test(entry.slice(3).split("/").at(-1))))) return null;
    return head;
  } catch {
    return null;
  }
}

// Re-read the existing evidence and its current inputs, never run a
// project-controlled verifier from a close or assistant-message hook.
export async function readPassingFrontend(cwd, run, exportSha = null) {
  const commit = await cleanCommit(cwd, run, exportSha);
  if (!commit || (exportSha !== null && !commit.startsWith(exportSha))) {
    return { refusal: "source tree is not clean at the recorded export commit" };
  }
  try {
    const looks = foundLooks(cwd);
    if (looks.length === 0) return { refusal: "no frontend decisions files found in " + cwd };
    const screenshots = new Map();
    for (const name of looks) {
      const criteria = join(cwd, name);
      const path = join(cwd, evidenceName(name));
      if (!existsSync(path)) return { refusal: "missing passing frontend evidence for " + name };
      const inputs = [lstatSync(criteria), lstatSync(path)];
      if (inputs.some(info => !info.isFile() || info.size > MAX_OUTPUT_BYTES)) {
        return { refusal: "non-regular or oversized decisions or evidence for " + name };
      }
      const bytes = readFileSync(criteria);
      const doc = JSON.parse(bytes.toString("utf8"));
      const receipt = JSON.parse(readFileSync(path, "utf8"));
      if (receipt?.version !== 1 || receipt.check !== "frontend-foundations check.mjs" ||
          receipt.decisionsFile !== name ||
          receipt.projectDir !== realpathSync(cwd) ||
          receipt.overall !== "VERIFIED" || receipt.sourceCommit !== commit ||
          receipt.criteriaDigest !== sha256Hex(bytes) || receipt.buildDir !== doc.buildDir) {
        return { refusal: "no passing exact-export evidence for " + name };
      }
      const results = receipt.results;
      const complete = results && Object.keys(results).length === 30 && Array.from({ length: 30 }, (_, i) => results["F" + i]).every(result =>
        result?.kind === "verifier" ? result.exit === 0 && !result.timedOut && !result.refusal &&
          /^sha256:[0-9a-f]{64}$/.test(result.outputSha256) :
          result?.kind === "judge" && result.status === "NEEDS_JUDGE" &&
          typeof receipt.approver === "string" && receipt.approver.trim() !== "");
      if (!complete) return { refusal: "no complete passing verifier evidence for " + name };
      const build = resolve(cwd, doc.buildDir);
      const inside = relative(realpathSync(cwd), realpathSync(build));
      if (!inside || inside === ".." || inside.startsWith("../") || inside.startsWith("..\\") ||
          realpathSync(build) !== join(realpathSync(cwd), relative(cwd, build))) {
        return { refusal: "unbound build directory for " + name };
      }
      const current = digestBuildDir(build, exportSha !== null);
      if (!current.digest || current.digest !== receipt.buildDigest || current.files !== receipt.buildFiles) {
        return { refusal: "stale or unreadable build for " + name };
      }
      if (!Array.isArray(receipt.screenshotDigests) ||
          (exportSha !== null && JSON.stringify(current.screenshots) !== JSON.stringify(receipt.screenshotDigests))) {
        return { refusal: "stale screenshot inventory for " + name };
      }
      screenshots.set(name === CRITERIA ? "<default>" : name.slice(0, -NAMED_SUFFIX.length), new Set(current.screenshots));
    }
    if (await cleanCommit(cwd, run) !== commit) return { refusal: "source changed while reading frontend evidence" };
    return { screenshots };
  } catch {
    return { refusal: "missing or unreadable frontend decisions, evidence or build in " + cwd };
  }
}

function sha256Hex(bytes) {
  return "sha256:" + createHash("sha256").update(bytes).digest("hex");
}

function canonicalIds(md, source) {
  const ids = [];
  for (const line of md.split("\n")) {
    const m = line.match(/^\|([^|]*)\|([^|]*)\|([^|]*)\|([^|]*)\|([^|]*)\|$/);
    if (!m) continue;
    const cells = m.slice(1, 6).map((c) => c.trim());
    if (!/^F\d+$/.test(cells[0])) continue;
    if (!ids.includes(cells[0])) ids.push(cells[0]);
  }
  const want = [];
  for (let n = 0; n <= 29; n++) want.push("F" + n);
  const missing = want.filter((id) => !ids.includes(id));
  const extra = ids.filter((id) => !want.includes(id));
  if (missing.length > 0 || extra.length > 0) {
    const parts = [];
    if (missing.length > 0) parts.push("missing " + missing.join(", "));
    if (extra.length > 0) parts.push("unexpected " + extra.join(", "));
    throw new Error(source + " must name exactly F0-F29 (" + parts.join("; ") + ")");
  }
  return want;
}

// Never silently omit unreadable directories, symlinks or special files: a
// served file outside this tree would otherwise escape the build binding.
function digestBuildDir(buildDirAbs, includeScreenshots = false) {
  try {
    const files = [];
    let total = 0;
    const walk = (dirAbs) => {
      for (const entry of readdirSync(dirAbs, { withFileTypes: true })) {
        const full = join(dirAbs, entry.name);
        if (entry.isDirectory()) walk(full);
        else if (entry.isFile()) {
          if (files.length >= MAX_BUILD_FILES) throw new Error("build file limit exceeded");
          const size = statSync(full).size;
          total += size;
          if (total > MAX_BUILD_BYTES) throw new Error("build byte limit exceeded");
          files.push({ full, path: relative(buildDirAbs, full).split("\\").join("/") });
        } else throw new Error("unsupported build entry (symlink or special file): " + full);
      }
    };
    walk(buildDirAbs);
    files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
    const hash = createHash("sha256");
    const screenshots = [];
    for (const file of files) {
      const bytes = readFileSync(file.full);
      hash.update(file.path + "\0" + bytes.length + "\0");
      hash.update(bytes);
      hash.update("\0");
      // Only captures in the build's screenshot inventory qualify, not ordinary image assets.
      if (includeScreenshots && file.path.startsWith("screenshots/") && SCREENSHOT.test(file.path)) {
        const png = bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
        const jpeg = bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
        const webp = bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP";
        if (png || jpeg || webp) screenshots.push(sha256Hex(bytes));
      }
    }
    return { digest: "sha256:" + hash.digest("hex"), files: files.length, screenshots };
  } catch (error) {
    return { error: String(error.message || error) };
  }
}

function validArgv(v) {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const argv = v.argv;
  if (!Array.isArray(argv) || argv.length === 0) return null;
  if (!argv.every((a) => typeof a === "string" && a.length > 0)) return null;
  let timeoutMs = DEFAULT_TIMEOUT_MS;
  if (v.timeoutMs !== undefined) {
    if (!Number.isInteger(v.timeoutMs) || v.timeoutMs < 1 || v.timeoutMs > 300000) return null;
    timeoutMs = v.timeoutMs;
  }
  return { argv, timeoutMs };
}

// Runs the verifier command itself: argv only, no shell, bounded time and
// output. Returns the real exit plus a hash of the real output.
async function runVerifier(argv, timeoutMs, cwd, run) {
  const started = Date.now();
  const startedAt = new Date(started).toISOString();
  const finish = (result) => ({ ...result, startedAt, durationMs: Date.now() - started });
  let r;
  try {
    r = await run(argv, { cwd, deadline_s: timeoutMs / 1000, max_output_bytes: MAX_OUTPUT_BYTES });
  } catch (error) {
    return finish({ exit: null, refusal: "could not start (" + String(error.message || error) + ")", outputSha256: sha256Hex("") });
  }
  const hash = createHash("sha256");
  hash.update(r.stdout);
  hash.update(r.stderr);
  const result = {
    exit: r.rc !== null && r.rc >= 0 ? r.rc : null,
    outputSha256: "sha256:" + hash.digest("hex"),
    signal: r.rc < 0 ? Object.keys(constants.signals).find((name) => constants.signals[name] === -r.rc) ?? null : null,
  };
  if (r.timed_out) result.timedOut = true;
  else if (r.truncated) result.refusal = "exceeded its output limit";
  else if (r.killed) result.refusal = "left running descendants";
  return finish(result);
}

async function evaluate(doc, ctx, run, judgesApproved) {
  const problems = [];
  const results = {};
  const canonical = canonicalIds(ctx.foundationsMd, ctx.foundationsSource);
  const foundations = (doc && doc.foundations) || {};
  for (const id of canonical) {
    if (!Object.prototype.hasOwnProperty.call(foundations, id)) {
      problems.push(id + ": missing (no decision in " + ctx.decisionsName + "; run init.mjs)");
    }
  }
  for (const id of Object.keys(foundations).sort()) {
    const f = foundations[id] || {};
    if (!canonical.includes(id)) {
      problems.push(id + ": unknown foundation (not in " + ctx.foundationsSource + ")");
      continue;
    }
    const choice = f.choice;
    const decided =
      choice === "default" ||
      (typeof choice === "string" &&
        choice.startsWith("override:") &&
        choice.slice("override:".length).trim().length > 0);
    if (!decided) {
      problems.push(id + ": undecided (choice must be \"default\" or \"override: <value>\")");
      continue;
    }
    if (Object.prototype.hasOwnProperty.call(f, "judge") &&
        (typeof f.judge !== "string" || !f.judge.trim() || f.verifier !== undefined)) {
      problems.push(id + ": malformed judge (use a non-empty judge note OR verifier.argv, not both)");
      continue;
    }
    if (typeof f.judge === "string" && f.judge.trim().length > 0) {
      const reason = f.judge.trim();
      results[id] = { kind: "judge", reason, status: "NEEDS_JUDGE" };
      if (!judgesApproved) problems.push(id + ": NEEDS_JUDGE (" + reason.slice(0, 160) + ")");
      continue;
    }
    const verifier = validArgv(f.verifier);
    if (!verifier) {
      problems.push(id + ": malformed verifier (needs non-empty verifier.argv and an integer timeoutMs from 1 to 300000; legacy evidence/status never trusted)");
      continue;
    }
    const live = await runVerifier(verifier.argv, verifier.timeoutMs, ctx.projectDir, run);
    results[id] = { kind: "verifier", argv: verifier.argv, ...live };
    if (live.refusal) {
      problems.push(id + ": verifier " + live.refusal.slice(0, 160));
      continue;
    }
    if (live.timedOut) {
      problems.push(id + ": verifier timed out after " + verifier.timeoutMs + "ms");
      continue;
    }
    if (live.exit !== 0) {
      problems.push(id + ": verifier failed (exit " + live.exit + " after " + live.durationMs + "ms)");
      continue;
    }
  }
  return { problems, results };
}

export async function checkFrontend(flags, options) {
  const { cwd, err } = options;
  const look = flags.get("--look");
  const all = flags.has("--all");
  if ((look !== undefined && (typeof look !== "string" || !LOOK.test(look) || flags.has("--in") || all)) ||
      (all && flags.has("--in"))) {
    err("--look requires a look name (letters, numbers, _ or -); use only one of --look, --in or --all");
    return 1;
  }
  let files;
  try {
    files = flags.has("--in") ? [flags.get("--in")] : look !== undefined ? [look + NAMED_SUFFIX] : foundLooks(cwd);
  } catch {
    err("cannot list frontend decisions in " + cwd);
    return 1;
  }
  if (files.length === 0) {
    err("no frontend.foundations.json or named look found in " + cwd + " (run init.mjs first)");
    return 1;
  }
  if (files.length > 1 && !all) {
    err("multiple frontend looks: " + files.join(", ") + "; select --look NAME, --in PATH or verify all explicitly with --all");
    return 1;
  }
  if (files.length > 1 && ["--approval", "--evidence", "--write-evidence"].some(name => flags.has(name))) {
    err("explicit approval and evidence paths require one look; use --look or --in");
    return 1;
  }
  let status = 0;
  for (const name of files) {
    const one = new Map(flags);
    if (files.length > 1 && flags.has("--require-approval")) {
      one.set("--approval", evidenceName(name).replace(/\.evidence\.json$/, ".approval.json"));
    }
    const prefix = files.length > 1 ? name + ": " : "";
    try {
      const rc = await checkLook(one, { ...options, inPath: resolve(cwd, name),
        out: text => options.out(prefix + text), err: text => err(prefix + text) });
      if (rc !== 0) status = 1;
    } catch (error) {
      err(prefix + String(error.message || error));
      status = 1;
    }
  }
  return status;
}

async function checkLook(flags, { cwd, reference, run, out, err, inPath, writeEvidence }) {
  const opt = (name, dflt) => flags.get(name) ?? dflt;
  const mdPath = resolve(cwd, opt("--foundations", reference));
  const decisionsName = relative(cwd, inPath) || inPath;

  let docBytes;
  try {
    docBytes = readFileSync(inPath);
  } catch {
    err("cannot read " + inPath + " (run init.mjs first)");
    return 1;
  }
  let doc;
  try {
    doc = JSON.parse(docBytes.toString("utf8"));
  } catch {
    err(inPath + " is not valid JSON");
    return 1;
  }
  let md;
  try {
    md = readFileSync(mdPath, "utf8");
  } catch {
    err("cannot read " + mdPath);
    return 1;
  }
  const criteriaDigest = sha256Hex(docBytes);
  const projectDir = dirname(inPath);
  const buildDirGiven = doc && typeof doc.buildDir === "string" ? doc.buildDir : null;
  const sourceBefore = flags.has("--foundations") || flags.has("--evidence") || flags.has("--write-evidence")
    ? null : await cleanCommit(projectDir, run);
  const problems = [];
  // The 30 are a floor: the owner's questions-not-asked pass is recorded
  // beside them and cannot be skipped (references/foundations.md).
  const asked = doc && doc.questionsNotAsked;
  if (!Array.isArray(asked) || asked.length === 0) {
    problems.push("questionsNotAsked: required — list what the owner would ask that F0-F29 do not, each with its answer (references/foundations.md: Questions we are not asking)");
  } else {
    asked.forEach((entry, index) => {
      const q = entry && typeof entry.question === "string" ? entry.question.trim() : "";
      const a = entry && typeof entry.answer === "string" ? entry.answer.trim() : "";
      if (!q || !a) {
        problems.push("questionsNotAsked[" + index + "]: " + (!q
          ? "missing question text"
          : "unanswered (answer states the decision, 'not relevant: <reason>' or 'open: <what settles it>')"));
      }
    });
  }
  // Story before pixels (STORYFIRST1, J-2026-12-18-27): the decisions file states the page's story
  // before any foundation, token or render — one thesis and 3-7 ordered beats, each carrying what
  // changed, its evidence, the turning point, its cost and the visual that shows it operating.
  const story = doc && doc.story;
  if (!story || typeof story !== "object" || Array.isArray(story)) {
    problems.push("story: required — write the page's story first: one thesis and 3-7 beats, each with finding, evidence, turningPoint, cost and visual (references/foundations.md: Q13)");
  } else {
    const thesis = typeof story.thesis === "string" ? story.thesis.trim() : "";
    if (!thesis) problems.push("story.thesis: required — the sentence the reader should believe after ten seconds (references/foundations.md: Q13)");
    const beats = Array.isArray(story.beats) ? story.beats : [];
    if (beats.length < 3 || beats.length > 7) problems.push("story.beats: needs 3-7 ordered beats (has " + beats.length + ") (references/foundations.md: Q13)");
    const reasons = {
      finding: "what changed",
      evidence: "source file and field or ledger id, and the value",
      turningPoint: "the decision that caused it, in the owner's own words where they exist",
      cost: "what it cost or saved",
      visual: "what the reader sees operating, never a count on its own",
    };
    beats.forEach((entry, index) => {
      const beat = entry && typeof entry === "object" ? entry : {};
      for (const field of Object.keys(reasons)) {
        if (typeof beat[field] !== "string" || !beat[field].trim()) {
          problems.push("story.beats[" + index + "]." + field + ": required — " + reasons[field] + " (references/foundations.md: Q13)");
        }
      }
    });
  }
  let buildDigest = null;
  let buildFiles = 0;
  let screenshotDigests = [];
  if (!buildDirGiven || buildDirGiven.length === 0) {
    problems.push("build: decisions file names no build directory (add buildDir; results bind to the served build)");
  } else {
    const buildAbs = resolve(projectDir, buildDirGiven);
    if (!existsSync(buildAbs) || !statSync(buildAbs).isDirectory()) {
      problems.push("build: directory missing at " + buildAbs);
    } else {
      const bd = digestBuildDir(buildAbs, sourceBefore !== null);
      if (bd.error) {
        problems.push("build: " + bd.error);
      } else if (bd.files === 0) {
        problems.push("build: directory " + buildAbs + " is empty (nothing to bind results to)");
      } else {
        buildDigest = bd.digest;
        buildFiles = bd.files;
        screenshotDigests = bd.screenshots;
      }
    }
  }

  // Evidence presented for validation: digests must match before anything
  // else is believed. A stale record refuses fast, without running verifiers.
  const evidencePath = opt("--evidence", null);
  let evidence = null;
  if (evidencePath !== null) {
    const evAbs = resolve(cwd, evidencePath);
    try {
      evidence = JSON.parse(readFileSync(evAbs, "utf8"));
    } catch {
      problems.push("evidence: cannot read " + evAbs);
    }
    if (!evidence || typeof evidence !== "object" || Array.isArray(evidence)) {
      problems.push("evidence: " + evidencePath + " is not an evidence object");
      evidence = null;
    }
  }
  if (evidence !== null) {
    if (evidence.version !== 1 || !evidence.results || typeof evidence.results !== "object" || Array.isArray(evidence.results)) {
      problems.push("evidence refused: malformed sealed results");
    }
    if (evidence.buildDigest !== buildDigest) {
      problems.push(
        "evidence stale: build digest mismatch (evidence " + String(evidence.buildDigest).slice(0, 19) +
          ", current " + String(buildDigest).slice(0, 19) + "; rebuild changed, re-verify)"
      );
    }
    if (evidence.criteriaDigest !== criteriaDigest) {
      problems.push(
        "evidence stale: criteria digest mismatch (evidence " + String(evidence.criteriaDigest).slice(0, 19) +
          ", current " + String(criteriaDigest).slice(0, 19) + "; decisions changed, re-verify)"
      );
    }
  }

  // Approval gate for shipping. Approval never makes a judge item PASS;
  // it records the owner judging the NEEDS_JUDGE items against these digests.
  const requireApproval = flags.has("--require-approval");
  const approvalPath = opt("--approval", null);
  let approval = null;
  let approvalOk = false;
  let approver = "";
  if (requireApproval) {
    if (approvalPath === null) {
      problems.push("owner approval required (--require-approval) but no --approval file was given");
    } else {
      const apAbs = resolve(cwd, approvalPath);
      try {
        approval = JSON.parse(readFileSync(apAbs, "utf8"));
        if (!approval || typeof approval !== "object" || Array.isArray(approval)) {
          problems.push("approval refused: record must be an object");
          approval = null;
        }
      } catch {
        problems.push("owner approval required but cannot read " + apAbs);
      }
      if (approval !== null) {
        if (approval.decision !== "approve") problems.push("approval refused: explicit decision must be approve");
        approver = typeof approval.approver === "string" ? approval.approver.trim() : "";
        if (approver.length === 0) problems.push("approval refused: no approver named in " + approvalPath);
        if (approval.buildDigest !== buildDigest) {
          problems.push(
            "approval refused: it names build digest " + String(approval.buildDigest).slice(0, 19) +
              " but the current build is " + String(buildDigest).slice(0, 19)
          );
        }
        if (approval.criteriaDigest !== criteriaDigest) {
          problems.push(
            "approval refused: it names criteria digest " + String(approval.criteriaDigest).slice(0, 19) +
              " but the current criteria are " + String(criteriaDigest).slice(0, 19)
          );
        }
      }
    }
  }
  if (requireApproval && approval !== null && problems.every((p) => !p.startsWith("approval refused") && !p.startsWith("owner approval"))) {
    approvalOk = approver.length > 0;
  }

  const ctx = {
    foundationsMd: md,
    foundationsSource: "references/foundations.md",
    decisionsName,
    projectDir,
  };
  let live = { problems: [], results: {} };
  const evidenceStale = problems.some((p) => p.startsWith("evidence stale"));
  if (!evidenceStale) {
    try {
      live = await evaluate(doc, ctx, run, approvalOk);
    } catch (error) {
      err(String(error.message || error));
      return 1;
    }
    problems.push(...live.problems);
  }
  // A verifier may not change the thing being certified. Bind again after
  // execution, not just before it, and refuse approval/evidence if it moved.
  let inputsStable = true;
  try {
    const after = buildDirGiven ? digestBuildDir(resolve(projectDir, buildDirGiven)) : {};
    if (after.digest !== buildDigest || sha256Hex(readFileSync(inPath)) !== criteriaDigest) {
      inputsStable = false;
      problems.push("inputs changed during verification: build or criteria digest mismatch; re-verify immutable inputs");
    }
  } catch {
    inputsStable = false;
    problems.push("inputs unreadable after verification");
  }

  // Cross-check presented evidence against the live run: a hand-written exit
  // or output hash that disagrees with what the verifier just did is refused.
  if (evidence !== null && !evidenceStale) {
    const evResults = (evidence.results && typeof evidence.results === "object") ? evidence.results : {};
    for (const id of Object.keys(live.results).sort()) {
      const claimed = evResults[id];
      const got = live.results[id];
      if (got.kind === "judge") {
        if (claimed && String(claimed.status).toUpperCase() === "PASS") {
          problems.push("evidence refused: it claims PASS for NEEDS_JUDGE item " + id);
        }
        continue;
      }
      if (!claimed || typeof claimed !== "object") {
        problems.push("evidence refused: no sealed result for " + id);
        continue;
      }
      if (claimed.exit !== got.exit) {
        problems.push(
          "evidence refused: " + id + " records exit " + String(claimed.exit) +
            " but the verifier just exited " + String(got.exit)
        );
        continue;
      }
      if (claimed.outputSha256 !== got.outputSha256) {
        problems.push("evidence refused: " + id + " output does not match the live verifier run");
      }
    }
  }

  const judged = Object.keys(live.results).filter((id) => live.results[id].kind === "judge").sort();
  const writePath = opt("--write-evidence", evidencePath === null ? join(projectDir, evidenceName(relative(projectDir, inPath))) : null);
  if (writePath !== null && inputsStable && !evidenceStale) {
    const outAbs = resolve(cwd, writePath);
    const buildRelative = buildDirGiven ? relative(resolve(projectDir, buildDirGiven), outAbs) : "..";
    if (outAbs === inPath || outAbs === mdPath ||
        (approvalPath !== null && outAbs === resolve(cwd, approvalPath)) ||
        (buildRelative !== ".." && !buildRelative.startsWith("../") && !buildRelative.startsWith("..\\"))) {
      err("refusing: evidence output must be outside the build and may not overwrite criteria, reference or approval");
      return 1;
    }
    if (evidencePath !== null && resolve(cwd, evidencePath) === outAbs) {
      err("refusing: --evidence and --write-evidence name the same file");
      return 1;
    }
    const sourceCommit = sourceBefore && await cleanCommit(projectDir, run) === sourceBefore ? sourceBefore : null;
    const sealed = {
      version: 1,
      check: "frontend-foundations check.mjs",
      overall: problems.length === 0 ? "VERIFIED" : "REFUSED",
      sourceCommit,
      decisionsFile: relative(projectDir, inPath),
      projectDir: realpathSync(projectDir),
      screenshotDigests,
      ...(approvalOk ? { approver } : {}),
      buildDir: buildDirGiven,
      buildDigest,
      criteriaDigest,
      buildFiles,
      createdAt: new Date().toISOString(),
      results: live.results,
    };
    try {
      if (writeEvidence) writeEvidence(outAbs, JSON.stringify(sealed, null, 2) + "\n");
      else writeFileSync(outAbs, JSON.stringify(sealed, null, 2) + "\n");
    } catch {
      err("cannot write " + writePath);
      return 1;
    }
  }

  if (problems.length > 0) {
    err(problems.join("\n"));
    const judgedNote = judged.length > 0
      ? (approvalOk ? " (" + judged.length + " judged by owner approval from " + approver + ")" : " (" + judged.length + " NEEDS_JUDGE)")
      : "";
    err(problems.length + " finding(s)" + judgedNote + " — build " + String(buildDigest).slice(0, 19) + ", criteria " + String(criteriaDigest).slice(0, 19));
    return 1;
  }
  for (const id of judged) {
    out(id + ": NEEDS_JUDGE (covered by explicit owner approval from " + approver + ")");
  }
  out(
    (judged.length === 0 ? "all 30 foundations decided and verified" :
      (30 - judged.length) + " verifiers passed; " + judged.length + " NEEDS_JUDGE covered by explicit owner approval") +
      " (build " + String(buildDigest).slice(0, 19) + ", " + buildFiles + " files; criteria " + String(criteriaDigest).slice(0, 19) + ")" +
      (approvalOk ? " + owner approval by " + approver : "")
  );
  return 0;
}
