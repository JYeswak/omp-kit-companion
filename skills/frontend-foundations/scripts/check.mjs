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
import { readFileSync, writeFileSync, existsSync, readdirSync, statSync, realpathSync } from "node:fs";
import { createHash } from "node:crypto";
import { resolve, dirname, join, relative, delimiter } from "node:path";
import { constants } from "node:os";
import { checkHeadlines } from "./headline.mjs";
import { checkCredits, loadJsmIndex } from "./credits.mjs";
const DEFAULT_TIMEOUT_MS = 30000;
const MAX_OUTPUT_BYTES = 1024 * 1024;
const MAX_BUILD_FILES = 20000;
const MAX_BUILD_BYTES = 256 * 1024 * 1024;

function sha256Hex(bytes) {
  return "sha256:" + createHash("sha256").update(bytes).digest("hex");
}

// One build-digest algorithm for the checker and the frontend gate: sorted relative paths,
// `path\0size\0bytes\0` each. Both sides must hash the tracked candidate file set.
export function createFrontendBuildHasher() {
  const hash = createHash("sha256");
  return {
    add(path, bytes) {
      hash.update(path + "\0" + bytes.length + "\0");
      hash.update(bytes);
      hash.update("\0");
    },
    digest() {
      return "sha256:" + hash.digest("hex");
    },
  };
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
function digestBuildDir(buildDirAbs) {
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
    const hasher = createFrontendBuildHasher();
    for (const file of files) {
      hasher.add(file.path, readFileSync(file.full));
    }
    return { digest: hasher.digest(), files: files.length, paths: files.map((file) => file.path) };
  } catch (error) {
    return { error: String(error.message || error) };
  }
}

async function gitBuildOutput(run, projectDir, args) {
  try {
    const env = Object.fromEntries(Object.entries(process.env).filter(([name]) =>
      !name.startsWith("GIT_") || name === "GIT_CEILING_DIRECTORIES"));
    const r = await run(["git", "--no-optional-locks", ...args], {
      cwd: projectDir, env, deadline_s: 30, max_output_bytes: 16 << 20,
    });
    if (r.timed_out || r.killed || r.truncated || r.total_truncated || r.rc !== 0) return null;
    return Buffer.from(r.stdout).toString("utf8");
  } catch {
    return null;
  }
}

// The tracked build set, read from the index and the working tree: the same files
// land sees in the candidate commit. Files on disk that git ignores (or leaves
// untracked) are named as not covered, never silently hashed into the digest.
async function digestTrackedBuild(projectDir, buildDirGiven, run) {
  const inside = await gitBuildOutput(run, projectDir, ["rev-parse", "--is-inside-work-tree"]);
  if (inside === null || inside.trim() !== "true") return null;
  const top = await gitBuildOutput(run, projectDir, ["rev-parse", "--show-toplevel"]);
  if (top === null) return null;
  try {
    if (realpathSync(top.trim()) !== realpathSync(projectDir)) return null;
  } catch {
    return null;
  }
  const buildAbs = resolve(projectDir, buildDirGiven);
  const relativeBuild = relative(projectDir, buildAbs).split("\\").join("/");
  const pathspec = relativeBuild.length === 0 ? "." : relativeBuild;
  const trackedOut = await gitBuildOutput(run, projectDir, ["ls-files", "-z", "--cached", "--", pathspec]);
  if (trackedOut === null) return { error: "cannot list tracked files in build directory " + buildDirGiven };
  const tracked = [...new Set(trackedOut.split("\0").filter((path) => path.length > 0))].sort();
  // With no tracked candidate files under buildDir, keep the legacy disk binding
  // for untracked/ignored build dirs; report every disk file as not covered.
  if (tracked.length === 0) {
    const disk = digestBuildDir(buildAbs);
    if (disk.error) return disk;
    const notCovered = (disk.paths ?? []).map((path) => ({
      path: relative(projectDir, resolve(buildAbs, path)).split("\\").join("/"),
      reason: "not tracked; disk hash kept for untracked build directory",
    })).sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    return { digest: disk.digest, files: disk.files, notCovered };
  }
  const ignoredOut = await gitBuildOutput(run, projectDir, ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--", pathspec]);
  const untrackedOut = await gitBuildOutput(run, projectDir, ["ls-files", "-z", "--others", "--exclude-standard", "--", pathspec]);
  if (ignoredOut === null || untrackedOut === null) return { error: "cannot list uncovered files in build directory " + buildDirGiven };
  const notCovered = [];
  const seen = new Set();
  for (const [out, reason] of [
    [ignoredOut, "git-ignored; commit it or keep it out of buildDir"],
    [untrackedOut, "untracked; git add it or keep it out of buildDir"],
  ]) {
    for (const path of out.split("\0")) {
      if (path.length === 0 || seen.has(path)) continue;
      seen.add(path);
      notCovered.push({ path: relative(projectDir, resolve(projectDir, path)).split("\\").join("/"), reason });
    }
  }
  notCovered.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const files = [];
  let total = 0;
  for (const filePath of tracked) {
    const abs = resolve(projectDir, filePath);
    let info;
    try {
      info = statSync(abs);
    } catch {
      return { error: "tracked build file missing on disk: " + filePath };
    }
    if (!info.isFile()) return { error: "unsupported build entry (symlink or special file): " + abs };
    if (files.length >= MAX_BUILD_FILES) return { error: "build file limit exceeded" };
    total += info.size;
    if (total > MAX_BUILD_BYTES) return { error: "build byte limit exceeded" };
    files.push({ full: abs, path: relative(buildAbs, abs).split("\\").join("/") });
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const hasher = createFrontendBuildHasher();
  for (const file of files) hasher.add(file.path, readFileSync(file.full));
  return { digest: hasher.digest(), files: files.length, notCovered };
}

async function digestServedBuild(projectDir, buildDirGiven, run) {
  const tracked = await digestTrackedBuild(projectDir, buildDirGiven, run);
  if (tracked !== null) return tracked;
  const disk = digestBuildDir(resolve(projectDir, buildDirGiven));
  return disk.error ? disk : { digest: disk.digest, files: disk.files, notCovered: [] };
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

const STDERR_HEAD_LINES = 10;
const STDERR_HEAD_BYTES = 8 * 1024;
const IMPORT_FAILURE = /^\s*(?:\w+\.)*(?:ImportError|ModuleNotFoundError)(?::|\s|$)/;

// Transient only: the first ten stderr lines classify a missing import for the
// message; the sealed evidence keeps the hash, never this text.
function stderrHeadOf(stderr) {
  const text = Buffer.from(stderr ?? []).toString("utf8");
  return text.split(/\r?\n/).slice(0, STDERR_HEAD_LINES).join("\n").slice(0, STDERR_HEAD_BYTES);
}

function classifyVerifierStderr(head) {
  if (typeof head !== "string") return null;
  for (const line of head.split(/\r?\n/).slice(0, STDERR_HEAD_LINES)) {
    if (IMPORT_FAILURE.test(line)) return line.trim().slice(0, 160);
  }
  return null;
}

function resolveInterpreter(command) {
  if (command.includes("/")) return command;
  for (const dir of (process.env.PATH || "").split(delimiter)) {
    if (!dir) continue;
    const candidate = join(dir, command);
    try {
      if (existsSync(candidate) && statSync(candidate).isFile()) return candidate;
    } catch { /* unreadable PATH entry */ }
  }
  return command;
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
    return finish({ exit: null, refusal: "could not start (" + String(error.message || error) + ")", outputSha256: sha256Hex(""), stderrHead: "" });
  }
  const hash = createHash("sha256");
  hash.update(r.stdout);
  hash.update(r.stderr);
  const result = {
    exit: r.rc !== null && r.rc >= 0 ? r.rc : null,
    outputSha256: "sha256:" + hash.digest("hex"),
    signal: r.rc < 0 ? Object.keys(constants.signals).find((name) => constants.signals[name] === -r.rc) ?? null : null,
    stderrHead: stderrHeadOf(r.stderr),
  };
  if (r.timed_out) result.timedOut = true;
  else if (r.truncated) result.refusal = "exceeded its output limit";
  else if (r.killed) result.refusal = "left running descendants";
  return finish(result);
}

async function evaluate(doc, ctx, run, judgesApproved) {
  const problems = [];
  const needsEnv = [];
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
    const raw = await runVerifier(verifier.argv, verifier.timeoutMs, ctx.projectDir, run);
    const stderrHead = typeof raw.stderrHead === "string" ? raw.stderrHead : "";
    const live = { ...raw };
    delete live.stderrHead;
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
      if (live.exit !== null) {
        const importError = classifyVerifierStderr(stderrHead);
        if (importError !== null) {
          const interpreter = resolveInterpreter(verifier.argv[0]);
          results[id].status = "NEEDS_ENV";
          results[id].interpreter = interpreter;
          results[id].importError = importError;
          needsEnv.push(id + ": NEEDS_ENV interpreter " + interpreter + " argv " + verifier.argv.join(" ") + " - " + importError);
          continue;
        }
      }
      problems.push(id + ": verifier failed (exit " + live.exit + " after " + live.durationMs + "ms)");
      continue;
    }
  }
  return { problems, needsEnv, results };
}

export async function checkFrontend(flags, { cwd, reference, run, out, err }) {
  const opt = (name, dflt) => flags.get(name) ?? dflt;
  const inPath = resolve(cwd, opt("--in", "frontend.foundations.json"));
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
  // Credit before ship (CREDIT1, J-2026-12-18-42): a public page that tells readers to use a
  // third-party tool names its author, its source and its license, and a JSM-library skill names
  // Jeffrey Emanuel's paid service. The install list lives in the decisions file so the gate reads
  // the same claims the page renders.
  const credits = checkCredits(doc, { jsm: loadJsmIndex() });
  for (const finding of credits.findings) problems.push("credits: " + finding.code + ": " + finding.path + ": " + finding.detail);
  let buildDigest = null;
  let buildFiles = 0;
  let notCovered = [];
  if (!buildDirGiven || buildDirGiven.length === 0) {
    problems.push("build: decisions file names no build directory (add buildDir; results bind to the served build)");
  } else {
    const buildAbs = resolve(projectDir, buildDirGiven);
    if (!existsSync(buildAbs) || !statSync(buildAbs).isDirectory()) {
      problems.push("build: directory missing at " + buildAbs);
    } else {
      const bd = await digestServedBuild(projectDir, buildDirGiven, run);
      if (bd.error) {
        problems.push("build: " + bd.error);
      } else if (bd.files === 0) {
        problems.push("build: directory " + buildAbs + " is empty (nothing to bind results to)");
      } else {
        buildDigest = bd.digest;
        buildFiles = bd.files;
        notCovered = bd.notCovered;
        for (const item of notCovered) out("not covered: " + item.path + " (" + item.reason + ")");
        // HEADLINECHECK1: a published headline is a claim the body pays off.
        // Every served .html page carries one passing headline (predicates in
        // ./headline.mjs); a reasoned headline.exempt entry excuses a page
        // that is not a story page. Runs on the digest-bound bytes, so a
        // stale-evidence run still checks the current build.
        problems.push(...checkHeadlines(buildAbs, doc));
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
  let live = { problems: [], needsEnv: [], results: {} };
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
    const after = buildDirGiven ? await digestServedBuild(projectDir, buildDirGiven, run) : {};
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
  const writePath = opt("--write-evidence", evidencePath === null ? join(projectDir, "frontend.evidence.json") : null);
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
    const sealed = {
      version: 1,
      check: "frontend-foundations check.mjs",
      buildDir: buildDirGiven,
      buildDigest,
      criteriaDigest,
      buildFiles,
      ...(notCovered.length > 0 ? { notCovered: notCovered.map((item) => item.path + " (" + item.reason + ")") } : {}),
      createdAt: new Date().toISOString(),
      results: live.results,
    };
    try {
      writeFileSync(outAbs, JSON.stringify(sealed, null, 2) + "\n");
    } catch {
      err("cannot write " + writePath);
      return 1;
    }
  }

  const needsEnv = live.needsEnv ?? [];
  if (problems.length > 0 || needsEnv.length > 0) {
    if (problems.length > 0) err(problems.join("\n"));
    if (needsEnv.length > 0) err(needsEnv.join("\n"));
    const judgedNote = judged.length > 0
      ? (approvalOk ? " (" + judged.length + " judged by owner approval from " + approver + ")" : " (" + judged.length + " NEEDS_JUDGE)")
      : "";
    err(problems.length + " finding(s)" +
      (needsEnv.length > 0 ? ", " + needsEnv.length + " NEEDS_ENV" : "") +
      judgedNote + " — build " + String(buildDigest).slice(0, 19) + ", criteria " + String(criteriaDigest).slice(0, 19));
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
