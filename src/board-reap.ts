/**
 * BOARDREAP1 (ompkit-0kdw5): reap non-terminal Board task cards whose work is provably gone.
 *
 * A card is closed only by evidence, never by its age alone:
 *   - its referenced bead is terminal (closed or cancelled);
 *   - its cited candidate commit is not an object in any candidate repo;
 *   - its assigned Board profile has had no live session for the stated window.
 * Each cancellation records the exact test that fired in the Board reason.
 * A dry run evaluates every open card and reports the same would-reap set without cancelling.
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { defaultLivenessProbe, readLivenessSources } from "./holder-liveness.ts";
import { runSync } from "./kitlib/run.ts";

export const DEFAULT_WINDOW_HOURS = 24;
export const OPEN_CARD_STATES = ["waiting", "ready", "claimed", "blocked"] as const;
export const TERMINAL_CARD_STATES = ["completed", "failed", "canceled", "cancelled"] as const;
export const TERMINAL_BEAD_STATUSES = ["closed", "cancelled", "canceled"] as const;

export interface BoardCard {
  readonly id: string;
  readonly channel: string;
  readonly text: string;
  readonly state: string;
  readonly assignee: string;
  readonly owner: string;
  readonly by: string;
  readonly labels: Readonly<Record<string, string>>;
}

export interface ReapDecision {
  readonly id: string;
  readonly channel: string;
  readonly state: string;
  readonly assignee: string;
  readonly test: "closed-bead" | "absent-candidate" | "dead-profile" | null;
  readonly action: "cancel" | "keep";
  readonly reason: string;
  readonly cancelled: boolean;
  readonly error?: string;
}

export interface BoardReapError {
  readonly code: string;
  readonly message: string;
  readonly remediation: string;
}

export interface BoardReapResult {
  readonly overall: "OK" | "DRY_RUN" | "FINDINGS" | "UNAVAILABLE";
  readonly dry_run: boolean;
  readonly window_hours: number;
  readonly examined: number;
  readonly would_reap: readonly string[];
  readonly reaped: readonly string[];
  readonly kept: readonly { readonly id: string; readonly reason: string }[];
  readonly decisions: readonly ReapDecision[];
  readonly errors: readonly BoardReapError[];
}

export interface ReapBoardOptions {
  readonly boardUrl: string;
  readonly token: string;
  readonly fetch?: typeof fetch;
  /** Optional Board profile header for writes; omitted writes as the token's principal. */
  readonly asProfile?: string;
  readonly nowMs?: number;
  readonly windowHours: number;
  readonly dryRun: boolean;
  /** Candidate repos for commit-object absence evidence. Empty refuses that test (UNKNOWN, never absent). */
  readonly repos?: readonly string[];
  /** Tracker directories to search for `.beads/beads.db`; defaults to repos. */
  readonly trackers?: readonly string[];
  /** Test seams. Production defaults read git objects, br trackers and seat records. */
  readonly beadStatus?: (bead: string) => Promise<string | null | undefined>;
  readonly candidatePresent?: (sha: string) => boolean | "unknown";
  readonly profileLastSeen?: (profile: string) => number | null;
  readonly limit?: number;
  readonly maxPages?: number;
}

interface FetchReply { readonly status: number; readonly body: unknown }

const CARD_PAGE_SIZE = 100;
const MAX_CARD_PAGES = 100;
const GIT_TIMEOUT_MS = 10_000;
const BR_TIMEOUT_MS = 15_000;
const BOARD_TIMEOUT_MS = 20_000;

function object(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function textValue(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function isValidBoardUrl(value: string): boolean {
  return /^https?:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::[0-9]+)?(?:[/?#]|$)/i.test(value) && URL.canParse(value);
}

function decodeCard(row: unknown): BoardCard | undefined {
  const outer = object(row);
  const message = object(outer?.message ?? outer);
  const task = object(message?.task ?? outer?.task);
  const labelsRaw = object(message?.labels ?? outer?.labels) ?? {};
  const labels: Record<string, string> = {};
  for (const [key, value] of Object.entries(labelsRaw)) if (typeof value === "string") labels[key] = value;
  const id = message?.id ?? outer?.id;
  if (typeof id !== "string" || !/^[1-9][0-9]*$/.test(id) || !task) return undefined;
  const state = textValue(task.state).toLowerCase();
  if (!state || (TERMINAL_CARD_STATES as readonly string[]).includes(state)) return undefined;
  return {
    id,
    channel: textValue(message?.channel ?? outer?.channel),
    text: textValue(message?.text ?? outer?.text),
    state,
    assignee: textValue(task.for ?? outer?.for),
    owner: textValue(task.owner ?? outer?.owner),
    by: textValue(task.by ?? outer?.by),
    labels,
  };
}

function normalizeStatus(value: string): string {
  return value.trim().toLowerCase();
}

/** The profile assigned one of the owner's actors (`<owner>+<profile>`), or a bare profile name. */
export function assignedBoardProfile(forValue: string): string | null {
  const value = forValue.trim();
  if (value === "") return null;
  const plus = value.lastIndexOf("+");
  if (plus >= 0) {
    const profile = value.slice(plus + 1).trim();
    return profile === "" ? null : profile;
  }
  // A bare principal actor such as local:user:josh is the owner, not an assigned profile.
  if (value.includes(":")) return null;
  return value;
}

const BEAD_TOKEN = /\b([A-Za-z][A-Za-z0-9]{1,24}-[A-Za-z0-9][A-Za-z0-9._-]*\d[A-Za-z0-9._-]*)\b/g;
const BEAD_EXPLICIT = /\bbead(?:[_\s-]?id)?\s*(?:[:=#]|is)?\s*([A-Za-z][A-Za-z0-9._-]*\d[A-Za-z0-9._-]*)\b/i;

/** Bead references on a card: explicit labels first, then prose tokens; unknown names stay unproven. */
export function cardBeadRefs(card: BoardCard): string[] {
  const refs: string[] = [];
  const add = (value: unknown) => {
    if (typeof value !== "string") return;
    const trimmed = value.trim();
    if (/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(trimmed) && !refs.includes(trimmed)) refs.push(trimmed);
  };
  add(card.labels.bead);
  add(card.labels.bead_id);
  add(card.labels.beadId);
  if (refs.length > 0) return refs;
  for (const key of ["bead", "bead_id", "beadId"]) {
    const match = new RegExp(`\\b${key}\\s*[:=#]\\s*([A-Za-z][A-Za-z0-9._-]*\\d[A-Za-z0-9._-]*)`, "i").exec(card.text);
    if (match?.[1]) return [match[1]];
  }
  const explicit = BEAD_EXPLICIT.exec(card.text);
  if (explicit?.[1]) return [explicit[1]];
  BEAD_TOKEN.lastIndex = 0;
  for (const match of card.text.matchAll(BEAD_TOKEN)) {
    const value = match[1]!;
    if (!refs.includes(value)) refs.push(value);
  }
  return refs;
}

const HEX_COMMIT = "([0-9a-f]{7,40})(?![0-9a-f])";
const CANDIDATE_PATTERNS = [
  new RegExp(`\\bcandidate(?:\\s+(?:commit|sha))?\\s*(?:[:#=]|is|at)?\\s*${HEX_COMMIT}`, "i"),
  new RegExp(`\\b(?:commit|exact)\\s*(?:[:#=])?\\s*${HEX_COMMIT}`, "i"),
  new RegExp(`\\b(?:at|against(?:\\s+private)?|on)\\s+${HEX_COMMIT}`, "i"),
];

function normalizeCommit(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const valueTrimmed = value.trim().toLowerCase();
  return /^[0-9a-f]{7,40}$/.test(valueTrimmed) ? valueTrimmed : null;
}

/** Candidate commit explicitly labelled on the card or cited in its text. */
export function cardCandidateSha(card: BoardCard): string | null {
  for (const key of ["candidate", "candidate_sha", "candidateSha", "commit", "sha"]) {
    const fromLabel = normalizeCommit(card.labels[key]);
    if (fromLabel) return fromLabel;
  }
  for (const pattern of CANDIDATE_PATTERNS) {
    const match = pattern.exec(card.text);
    const fromText = normalizeCommit(match?.[1]);
    if (fromText) return fromText;
  }
  return null;
}

export function beadIsTerminal(status: string | null | undefined): boolean {
  if (typeof status !== "string") return false;
  return (TERMINAL_BEAD_STATUSES as readonly string[]).includes(normalizeStatus(status));
}

function formatLastSeen(lastSeenMs: number | null): string {
  return lastSeenMs === null ? "never" : new Date(lastSeenMs).toISOString();
}

export interface CardEvidence {
  readonly beadStatus: (bead: string) => Promise<string | null | undefined>;
  readonly candidatePresent: (sha: string) => boolean | "unknown";
  readonly profileLastSeen: (profile: string) => number | null;
  readonly nowMs: number;
  readonly windowHours: number;
  readonly repos: readonly string[];
}

/** Evaluate one open card. Returns a keep reason when no evidence proves it gone. */
export async function evaluateBoardCard(card: BoardCard, evidence: CardEvidence): Promise<Omit<ReapDecision, "cancelled">> {
  const base = { id: card.id, channel: card.channel, state: card.state, assignee: card.assignee };
  if ((TERMINAL_CARD_STATES as readonly string[]).includes(card.state.toLowerCase())) {
    return { ...base, test: null, action: "keep", reason: `task state ${card.state} is terminal` };
  }
  const beadRefs = cardBeadRefs(card);
  for (const bead of beadRefs) {
    const status = await evidence.beadStatus(bead);
    if (beadIsTerminal(status)) {
      return { ...base, test: "closed-bead", action: "cancel", reason: `referenced bead ${bead} is ${normalizeStatus(status!)}` };
    }
  }
  const sha = cardCandidateSha(card);
  if (sha !== null) {
    const present = evidence.candidatePresent(sha);
    if (present === false) {
      const searched = evidence.repos.length ? evidence.repos.join(", ") : "(none)";
      return {
        ...base, test: "absent-candidate", action: "cancel",
        reason: `cited candidate commit ${sha} is not an object in any candidate repo (searched ${evidence.repos.length}: ${searched})`,
      };
    }
  }
  const profile = assignedBoardProfile(card.assignee);
  if (profile !== null) {
    const lastSeen = evidence.profileLastSeen(profile);
    const windowMs = evidence.windowHours * 60 * 60 * 1000;
    if (lastSeen === null || evidence.nowMs - lastSeen > windowMs) {
      return {
        ...base, test: "dead-profile", action: "cancel",
        reason: `assigned profile "${profile}" has no live session for the ${evidence.windowHours} h window (last seen ${formatLastSeen(lastSeen)})`,
      };
    }
  }
  const notes: string[] = [];
  if (beadRefs.length === 0) notes.push("no bead reference");
  else notes.push(`bead ${beadRefs.join(",")} not terminal`);
  if (sha === null) notes.push("no candidate commit");
  else notes.push(`candidate ${sha} present or unproven`);
  if (profile === null) notes.push("no assigned profile");
  else notes.push(`profile ${profile} live within window`);
  return { ...base, test: null, action: "keep", reason: notes.join("; ") };
}

export interface GitCheckResult { readonly status: "present" | "absent" | "unknown"; readonly checked: readonly string[] }

function gitCheck(repo: string, sha: string): number | null {
  try {
    const result = runSync(["git", "-C", repo, "--no-optional-locks", "cat-file", "-e", `${sha}^{commit}`], {
      deadline_s: GIT_TIMEOUT_MS / 1000, max_output_bytes: 8192,
    });
    if (result.timed_out || result.killed) return null;
    return result.rc;
  } catch {
    return null;
  }
}

/** Whether a commit object exists in at least one candidate repo; absent only when all repos answered. */
export function candidateCommitPresence(sha: string, repos: readonly string[]): GitCheckResult {
  if (repos.length === 0) return { status: "unknown", checked: [] };
  let uncertain = false;
  for (const repo of repos) {
    const code = gitCheck(repo, sha);
    if (code === 0) return { status: "present", checked: [repo] };
    if (code === null) uncertain = true;
  }
  return { status: uncertain ? "unknown" : "absent", checked: repos };
}

function brStatus(dbPath: string, bead: string, repo: string): string | null {
  try {
    const result = runSync(["br", "show", bead, "--json", "--db", dbPath, "--no-auto-import", "--no-auto-flush", "--lock-timeout", "5000"], {
      cwd: repo, deadline_s: BR_TIMEOUT_MS / 1000, max_output_bytes: 4 * 1024 * 1024,
    });
    if (result.timed_out || result.killed || result.rc !== 0) return null;
    const doc = JSON.parse(new TextDecoder().decode(result.stdout));
    const row = Array.isArray(doc) ? doc[0] : doc;
    const status = object(row)?.status;
    return typeof status === "string" ? normalizeStatus(status) : null;
  } catch {
    return null;
  }
}

export function readBeadStatus(bead: string, repos: readonly string[], trackers: readonly string[] = repos): Promise<string | null> {
  const roots = trackers.length ? trackers : repos;
  for (const repo of roots) {
    const db = join(repo, ".beads", "beads.db");
    if (!existsSync(db)) continue;
    const status = brStatus(db, bead, repo);
    if (status !== null) return Promise.resolve(status);
  }
  return Promise.resolve(null);
}

function isRealDirectory(path: string): boolean {
  try { return statSync(path).isDirectory(); } catch { return false; }
}

function readSeatIdentity(path: string): { agent: string; updated_at: number | null; session_file: string | null } | null {
  try {
    const doc = object(JSON.parse(readFileSync(path, "utf8")));
    if (!doc || typeof doc.agent !== "string" || doc.agent.trim() === "") return null;
    return {
      agent: doc.agent.trim(),
      updated_at: typeof doc.updated_at === "number" && Number.isFinite(doc.updated_at) ? doc.updated_at : null,
      session_file: typeof doc.session_file === "string" && doc.session_file !== "" ? doc.session_file : null,
    };
  } catch {
    return null;
  }
}

/** Last-seen timestamp of a Board profile from kit seat records and their session journals. */
export function profileLastSeenFromRecords(home: string, env: Readonly<Record<string, string | undefined>>, profile: string): number | null {
  const lower = profile.trim().toLowerCase();
  if (lower === "") return null;
  const stateDir = env.KIT_SEAT_STATE_DIR?.trim() || join(home, ".local", "state", "omp-kit", "seat");
  const recordsDir = join(stateDir, "records");
  let names: string[];
  try { names = readdirSync(recordsDir); } catch { return null; }
  let latest: number | null = null;
  const remember = (value: number | null) => {
    if (value !== null && Number.isFinite(value) && (latest === null || value > latest)) latest = value;
  };
  for (const name of names) {
    if (!name.endsWith(".identity")) continue;
    const identity = readSeatIdentity(join(recordsDir, name));
    if (!identity || identity.agent.toLowerCase() !== lower) continue;
    remember(identity.updated_at);
    if (identity.session_file) {
      try { remember(statSync(identity.session_file).mtimeMs); } catch { /* session journal gone */ }
    }
  }
  return latest;
}

export interface ProfileLivenessOptions {
  readonly home?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly nowMs: number;
  readonly probeLiveSeats?: boolean;
}

/** Production profile last-seen: record/session activity plus live Tern/tmux seats and mail when readable. */
export function makeProfileLastSeen(options: ProfileLivenessOptions): (profile: string) => number | null {
  const env = options.env ?? process.env;
  const home = options.home ?? env.HOME ?? homedir();
  const probe = options.probeLiveSeats !== false;
  let sources: ReturnType<typeof readLivenessSources> | null = null;
  let probed = false;
  return (profile: string) => {
    let latest = profileLastSeenFromRecords(home, env, profile);
    if (probe) {
      if (!probed) { probed = true; try { sources = readLivenessSources(defaultLivenessProbe(env), options.nowMs); } catch { sources = null; } }
      const lower = profile.trim().toLowerCase();
      if (sources?.seats.ok && sources.seats.value.has(lower)) latest = options.nowMs;
      if (sources?.reservations.ok && sources.reservations.value.has(lower)) latest = options.nowMs;
      if (sources?.mail.ok) {
        const at = sources.mail.value.get(lower);
        if (at !== undefined && (latest === null || at > latest)) latest = at;
      }
    }
    return latest;
  };
}

async function boardRequest(
  fetchImpl: typeof fetch, boardUrl: string, token: string, method: string, path: string, profile: string | undefined,
  body?: unknown, query?: Record<string, string>,
): Promise<FetchReply> {
  const target = boardUrl.replace(/\/$/, "") + path;
  if (!isValidBoardUrl(target)) throw new Error("Board URL must be loopback HTTP(S)");
  const url = new URL(target);
  for (const [key, value] of Object.entries(query ?? {})) url.searchParams.set(key, value);
  const headers: Record<string, string> = { authorization: `Bearer ${token}`, accept: "application/json" };
  if (profile !== undefined && profile.trim() !== "") headers["x-board-profile"] = profile;
  if (body !== undefined) headers["content-type"] = "application/json";
  const response = await fetchImpl(url, {
    method, headers, body: body === undefined ? undefined : JSON.stringify(body),
    redirect: "error", signal: AbortSignal.timeout(BOARD_TIMEOUT_MS),
  });
  const text = await response.text();
  let parsed: unknown = text;
  try { parsed = JSON.parse(text); } catch { /* leave text */ }
  return { status: response.status, body: parsed };
}

/** Read every open Board card, following the cursor until the Board's page cap no longer truncates the set. */
export async function fetchOpenBoardCards(options: {
  boardUrl: string; token: string; asProfile?: string; fetch?: typeof fetch; limit?: number; maxPages?: number;
}): Promise<BoardCard[]> {
  const fetchImpl = options.fetch ?? fetch;
  const limit = Math.max(1, Math.min(CARD_PAGE_SIZE, options.limit ?? CARD_PAGE_SIZE));
  const maxPages = options.maxPages ?? MAX_CARD_PAGES;
  const cards: BoardCard[] = [];
  let after: string | undefined;
  for (let page = 0; page < maxPages; page++) {
    const query: Record<string, string> = { state: "open", limit: String(limit) };
    if (after !== undefined) query.after = after;
    const reply = await boardRequest(fetchImpl, options.boardUrl, options.token, "GET", "/tasks", options.asProfile, undefined, query);
    if (reply.status !== 200) throw new Error(`Board task listing returned HTTP ${reply.status}`);
    const body = object(reply.body);
    if (!body || !Array.isArray(body.tasks)) throw new Error("Board task listing returned an invalid envelope");
    const rows: unknown[] = body.tasks;
    for (const row of rows) {
      const card = decodeCard(row);
      if (card) cards.push(card);
    }
    const nextCursor = typeof body.cursor === "string" ? body.cursor : "";
    if (rows.length < limit || nextCursor === "" || nextCursor === after) break;
    after = nextCursor;
  }
  return cards;
}

/** Reap (or dry-run) every open Board card whose work is provably gone. */
export async function reapBoard(options: ReapBoardOptions): Promise<BoardReapResult> {
  const nowMs = options.nowMs ?? Date.now();
  const repos = options.repos ?? [];
  const trackers = options.trackers ?? repos;
  if (!isValidBoardUrl(options.boardUrl)) {
    return {
      overall: "UNAVAILABLE", dry_run: options.dryRun, window_hours: options.windowHours, examined: 0,
      would_reap: [], reaped: [], kept: [], decisions: [],
      errors: [{ code: "BOARD_URL_INVALID", message: "Board URL must be a loopback HTTP(S) URL", remediation: "Pass --url or configure a loopback Board credential." }],
    };
  }
  if (!Number.isFinite(options.windowHours) || options.windowHours <= 0) {
    return {
      overall: "UNAVAILABLE", dry_run: options.dryRun, window_hours: options.windowHours, examined: 0,
      would_reap: [], reaped: [], kept: [], decisions: [],
      errors: [{ code: "WINDOW_INVALID", message: `window hours must be positive, got ${String(options.windowHours)}`, remediation: "Pass --window-hours with a positive number." }],
    };
  }
  const fetchImpl = options.fetch ?? fetch;
  let cards: BoardCard[];
  try {
    cards = await fetchOpenBoardCards({
      boardUrl: options.boardUrl, token: options.token, ...(options.asProfile ? { asProfile: options.asProfile } : {}),
      fetch: fetchImpl, ...(options.limit !== undefined ? { limit: options.limit } : {}),
      ...(options.maxPages !== undefined ? { maxPages: options.maxPages } : {}),
    });
  } catch (error) {
    return {
      overall: "UNAVAILABLE", dry_run: options.dryRun, window_hours: options.windowHours, examined: 0,
      would_reap: [], reaped: [], kept: [], decisions: [],
      errors: [{ code: "BOARD_UNREACHABLE", message: error instanceof Error ? error.message : String(error), remediation: "Check the Board URL and credential; nothing was cancelled." }],
    };
  }
  const beadCache = new Map<string, Promise<string | null | undefined>>();
  const beadStatus = options.beadStatus ?? ((bead: string) => readBeadStatus(bead, repos, trackers));
  const cachedBeadStatus = (bead: string) => {
    let pending = beadCache.get(bead);
    if (!pending) { pending = Promise.resolve(beadStatus(bead)); beadCache.set(bead, pending); }
    return pending;
  };
  const candidateCache = new Map<string, boolean | "unknown">();
  const candidatePresent = options.candidatePresent ?? ((sha: string) => {
    const status = candidateCommitPresence(sha, repos).status;
    return status === "present" ? true : status === "absent" ? false : "unknown";
  });
  const cachedCandidatePresent = (sha: string) => {
    if (!candidateCache.has(sha)) candidateCache.set(sha, candidatePresent(sha));
    return candidateCache.get(sha)!;
  };
  const profileLastSeen = options.profileLastSeen ?? makeProfileLastSeen({ nowMs });
  const evidence: CardEvidence = {
    beadStatus: cachedBeadStatus, candidatePresent: cachedCandidatePresent, profileLastSeen,
    nowMs, windowHours: options.windowHours, repos,
  };
  const decisions: ReapDecision[] = [];
  const errors: BoardReapError[] = [];
  const wouldReap: string[] = [];
  const reaped: string[] = [];
  const kept: { id: string; reason: string }[] = [];
  for (const card of cards) {
    let evaluated: Omit<ReapDecision, "cancelled">;
    try {
      evaluated = await evaluateBoardCard(card, evidence);
    } catch (error) {
      evaluated = {
        id: card.id, channel: card.channel, state: card.state, assignee: card.assignee,
        test: null, action: "keep", reason: `evaluation unreadable: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    if (evaluated.action !== "cancel") {
      decisions.push({ ...evaluated, cancelled: false });
      kept.push({ id: card.id, reason: evaluated.reason });
      continue;
    }
    wouldReap.push(card.id);
    if (options.dryRun) {
      decisions.push({ ...evaluated, cancelled: false });
      continue;
    }
    try {
      const reply = await boardRequest(fetchImpl, options.boardUrl, options.token, "POST", `/tasks/${card.id}/cancel`, options.asProfile, { reason: evaluated.reason });
      if (reply.status === 200) {
        decisions.push({ ...evaluated, cancelled: true });
        reaped.push(card.id);
      } else if (reply.status === 409 && object(object(reply.body)?.error)?.code === "task_finished") {
        decisions.push({ ...evaluated, cancelled: false, reason: `${evaluated.reason}; task was already finished` });
      } else {
        const message = `Board cancel returned HTTP ${reply.status}`;
        decisions.push({ ...evaluated, cancelled: false, error: message, reason: evaluated.reason });
        errors.push({ code: "BOARD_CANCEL_FAILED", message: `card ${card.id}: ${message}`, remediation: "Read the Board reply; the card was not cancelled and the reason was not recorded." });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      decisions.push({ ...evaluated, cancelled: false, error: message, reason: evaluated.reason });
      errors.push({ code: "BOARD_CANCEL_FAILED", message: `card ${card.id}: ${message}`, remediation: "Check Board reachability; the card was not cancelled." });
    }
  }
  const overall = errors.length ? "FINDINGS" : options.dryRun ? "DRY_RUN" : "OK";
  return {
    overall, dry_run: options.dryRun, window_hours: options.windowHours, examined: cards.length,
    would_reap: wouldReap, reaped, kept, decisions, errors,
  };
}

/** Read a Board credential from BOARD_URL/BOARD_TOKEN or local Board config (loopback only). */
export function boardReapClientFromEnv(home: string, env: Readonly<Record<string, string | undefined>>): { url: string; token: string } | null {
  const strip = (u: string) => { let end = u.length; while (end > 0 && u[end - 1] === "/") end--; return u.slice(0, end); };
  if (env.BOARD_URL && env.BOARD_TOKEN) {
    return isValidBoardUrl(env.BOARD_URL) ? { url: strip(env.BOARD_URL), token: env.BOARD_TOKEN } : null;
  }
  const dirs = [
    ...(env.XDG_CONFIG_HOME ? [join(env.XDG_CONFIG_HOME, "board", "local")] : []),
    join(home, ".local", "share", "omp-kit", "board-trial", "xdg", "board", "local"),
    join(home, ".config", "board", "local"),
  ];
  for (const dir of dirs) {
    if (!isRealDirectory(dir)) continue;
    let names: string[];
    try { names = readdirSync(dir).filter((name) => name.endsWith(".json")).sort(); } catch { continue; }
    for (const name of names) {
      try {
        const doc = object(JSON.parse(readFileSync(join(dir, name), "utf8")));
        if (typeof doc?.url === "string" && typeof doc?.token === "string") {
          return isValidBoardUrl(doc.url) ? { url: strip(doc.url), token: doc.token } : null;
        }
      } catch { /* unreadable credential */ }
    }
  }
  return null;
}
