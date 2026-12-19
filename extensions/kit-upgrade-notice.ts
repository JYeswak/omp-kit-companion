/**
 * kit-upgrade-notice (AUTOUPGRADE1 ompkit-v66l.22.1, J-2026-10-18-39 step 1): the seat's own kit extension
 * detects the gap between the installed omp-kit release and the release its process loaded, and injects
 * exactly one notice per release per seat with pi.sendMessage (deliverAs nextTurn when idle, aside when
 * busy): 'omp-kit <installed> is installed; this seat runs <loaded>; upgrade now', plus how to restart.
 * Every seat upgrades now, paused goal or stopped project included (J-2026-11-09-03; PAUSEDRESTART1 retired):
 * the restart keeps an owner-paused goal paused, so upgrading never resumes paused work.
 * Fleet mode (SELFRESTART1 ompkit-v66l.33, J-2026-10-20-08/09; SELFRESTARTBUSY1 ompkit-1ra0d.221): the seat
 * restarts ITSELF from the notice: save work, run the self-restart helper (one command, which records the
 * request and returns at once), then end the turn with no further tool call. A detached watcher waits for
 * the pane's idle prompt and an empty composer, then types omp's own /restart (which replaces the process)
 * and resumes an active goal once (NATIVERESTART1 ompkit-2un74); no sentinel or chief loop is involved
 * (retired by ompkit-1ra0d.37). Parking the tool call instead would hold the turn, so the pane would never
 * idle and the watcher could never send /restart.
 * Fleet mode means the helper is installed (the configured restart command, SELF_RESTART_SCRIPT under home).
 * Stock mode (no helper) names no fleet command: it says how to restart omp.
 *
 * Loaded release: this file ships inside releases/<v>/extensions/, so the module's own path names the
 * loaded release. A checkout path (no /releases/<X.Y.Z>/) reads null and never notices. Installed release:
 * the ~/.local/opt/omp-kit/bin/omp-kit symlink target (../releases/<v>/bin/omp-kit) once no update receipt
 * is pending. A staged activation uses the same link before postcheck and may be rolled back.
 * Sent markers persist per seat under ~/.local/state/omp-kit/ so a restarted seat never repeats a
 * release; memory dedupes within the session. Any failure is fail-open
 * (a notice that cannot be proven is skipped, warned once): blocking the seat on version I/O would be worse
 * than a missed notice, and the sentinel's own start-time comparison still queues the seat.
 */
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, readdirSync, readlinkSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { readUpgradeHold } from "../src/upgrade-hold.ts";
import { isRecord } from "../src/type-guards.ts";
import { kitActivation, loadedKitBundle, publishKitLoad, readKitLoad, retireKitLoad, type KitLoadReceipt } from "../src/kit-load-receipt.ts";
import { seatProfile } from "../src/plugin-release.ts";

export const UPGRADE_NOTICE = "UPGRADE_NOTICE";

/**
 * UPGNOTICESUB1 (ompkit-v66l.30): a `task` sub-agent runs in its own session inside the seat's
 * process. Its session file is nested under the parent session's directory
 * (<...>/agent/sessions/<cwd-slug>/<parent-session>/<subagent>.jsonl), where a seat's own session
 * sits one level higher (<...>/agent/sessions/<cwd-slug>/<stamp>_<uuid>.jsonl). A sub-agent has no
 * seat to reload, so the notice can only abort delegated work: it gets no notice and writes no
 * marker. A path that does not carry the sessions layout is never treated as nested (fail open to
 * today's behaviour).
 */
export function nestedSubagentSession(sessionFile: string | undefined): boolean {
	if (typeof sessionFile !== "string" || sessionFile === "") return false;
	const capped = sessionFile.slice(0, MAX_PATH_LEN).replace(/\\/g, "/");
	const marker = "/agent/sessions/";
	const at = capped.lastIndexOf(marker);
	if (at < 0) return false;
	const rest = capped.slice(at + marker.length);
	const parts = rest.split("/").filter((part) => part !== "");
	return parts.length > 2;
}

/** True when this event belongs to a delegated sub-agent rather than the seat itself. */
export function isSubagentContext(ctx: UpgradeNoticeContext): boolean {
	return ctx.agent?.kind === "sub" || nestedSubagentSession(ctx.sessionManager?.getSessionFile?.());
}

/**
 * Regex note (regex-engineering): weakest sufficient engine (one JS RegExp, no `g` flag so no lastIndex
 * state). Both patterns are anchored literals around exclusive classes: digits versus literal dots and
 * slashes, so no span is owned twice and matching is input-linear. Inputs are capped at MAX_PATH_LEN
 * before matching; the 1 MiB adversarial case in the test completes without hanging.
 */
const MAX_PATH_LEN = 4096;
const RELEASES_SEGMENT = /\/releases\/(\d+\.\d+\.\d+)\//;
const INSTALLED_TARGET = /^\.\.\/releases\/(\d+\.\d+\.\d+)\/bin\/omp-kit$/;
/**
 * UPGRADENOTES1 (ompkit-1ra0d.209): anchored section/bullet patterns (same weakest-sufficient
 * discipline: no `g` flag, exclusive classes, one line at a time). A section opens on a line that
 * is exactly `## [X.Y.Z]` plus trailing text; a bullet is a line starting with `- ` and a
 * non-blank first character.
 */
const CHANGELOG_SECTION = /^## \[(\d+\.\d+\.\d+)\][^\n]*$/;
const CHANGELOG_BULLET = /^- [^ \t\n][^\n]*$/;
/** About 40 lines / 6 KB of bullets; the rest folds into the 'and N more' line. */
const MAX_CHANGELOG_LINES = 40;
const MAX_CHANGELOG_BYTES = 6144;

/** The release this process loaded, from the extension's own installed path, or null outside releases/. */
export function loadedRelease(selfPath: string | undefined): string | null {
	if (typeof selfPath !== "string" || selfPath === "") return null;
	const match = RELEASES_SEGMENT.exec(selfPath.slice(0, MAX_PATH_LEN));
	return match?.[1] ?? null;
}

/** The installed release, from the kit bin symlink target, or null for anything else. */
export function installedRelease(linkTarget: string): string | null {
	if (typeof linkTarget !== "string") return null;
	const match = INSTALLED_TARGET.exec(linkTarget.slice(0, MAX_PATH_LEN));
	return match?.[1] ?? null;
}

function parts(version: string): [number, number, number] {
	const [major, minor, patch] = version.split(".").map(Number);
	return [major ?? 0, minor ?? 0, patch ?? 0];
}

/** Numeric X.Y.Z comparison (0.2.7 < 0.2.55: lexicographic string order would lie). Callers pass parsed versions. */
export function compareSemver(a: string, b: string): number {
	const [am, an, ap] = parts(a);
	const [bm, bn, bp] = parts(b);
	return am - bm || an - bn || ap - bp;
}

/** The gap to notice, or null when current, ahead, or either side unknown. */
export function upgradeGap(loaded: string | null, installed: string | null): { installed: string; loaded: string } | null {
	if (loaded === null || installed === null) return null;
	if (compareSemver(installed, loaded) <= 0) return null;
	return { installed, loaded };
}

/** The configured restart command: the fleet's self-restart helper, relative to home. Its presence is fleet mode. */
export const SELF_RESTART_SCRIPT = join(".claude", "skills", "omp-kit-orchestration", "scripts", "self_restart.py");
export const SELF_RESTART_COMMAND = "python3 ~/.claude/skills/omp-kit-orchestration/scripts/self_restart.py";

/**
 * UPGRADENOTES1 (ompkit-1ra0d.209): the installed release's changelog, read through the caller's
 * injectable readFile dep. Undefined (or missing) text means today's exact notice, unchanged.
 */
export interface ChangelogNotes {
	path: string;
	text: string | undefined;
}

/**
 * The `- ` bullets of every `## [X.Y.Z]` section with loaded < X.Y.Z <= installed, newest
 * section first, capped at MAX_CHANGELOG_LINES / MAX_CHANGELOG_BYTES. Returns the taken bullets
 * plus how many were omitted by the cap.
 */
export function selectChangelogBullets(loaded: string, installed: string, text: string): { bullets: string[]; omitted: number } {
	const sections: { version: string; bullets: string[] }[] = [];
	for (const line of text.split("\n")) {
		const heading = CHANGELOG_SECTION.exec(line);
		if (heading?.[1] !== undefined) {
			sections.push({ version: heading[1], bullets: [] });
			continue;
		}
		if (sections.length > 0 && CHANGELOG_BULLET.exec(line) !== null) sections[sections.length - 1]!.bullets.push(line);
	}
	const wanted = sections
		.filter(section => compareSemver(loaded, section.version) < 0 && compareSemver(section.version, installed) <= 0)
		.sort((a, b) => compareSemver(b.version, a.version));
	const all = wanted.flatMap(section => section.bullets);
	const taken: string[] = [];
	let bytes = 0;
	for (const bullet of all) {
		if (taken.length >= MAX_CHANGELOG_LINES || bytes + bullet.length + 1 > MAX_CHANGELOG_BYTES) break;
		taken.push(bullet);
		bytes += bullet.length + 1;
	}
	return { bullets: taken, omitted: all.length - taken.length };
}

/**
 * The notice body: the gap plus the restart steps. Fleet mode: (1) save work, (2) run the self-restart helper,
 * (3) run the printed `keep:` line as the final tool call only when emitted; otherwise end the turn. Stock mode:
 * only how to restart omp to load the release. With the installed release's changelog, both modes append the
 * bullets newer than the seat's release.
 */
export function upgradeNoticeMessage(installed: string, loaded: string, fleet = false, notes?: ChangelogNotes): string {
	const head = `kit-upgrade-notice ${UPGRADE_NOTICE}: omp-kit ${installed} is installed; this seat runs ${loaded}; upgrade now.\n`;
	let body: string;
	if (!fleet) {
		body =
			head +
			`To load the new release, restart omp: save your work, exit omp, then start it again ` +
			`with \`omp --resume\` to continue this session on ${installed}.`;
	} else {
		body =
			head +
			`At your next turn boundary, without starting new work, restart this seat yourself:\n` +
			`1. On omp 18.18.1 or later, running background task agents keep working across the restart. On an older ` +
			`omp, first collect each running agent's result (or message it to wrap up and wait for its report): the ` +
			`helper refuses while one still runs there (REFUSED_LIVE_AGENTS). Then save your work: ` +
			`\`git commit --only -m "<msg>" -- <your reserved paths>\` and publish, or a \`[pending]\` commit.\n` +
			`2. Run the self-restart helper: \`${SELF_RESTART_COMMAND}\` — it records the request and returns at once.\n` +
			`3. If the helper prints a \`keep:\` line, run that printed line as your one final tool call, then end your turn. ` +
			`If it prints no \`keep:\` line, end your turn with no further tool call. A detached watcher sends omp's own ` +
			`\`/restart\` once this pane is idle with an empty composer (same session and launch flags) on omp-kit ` +
			`${installed}, and your goal resumes once if it was active. If no restart happens, read the watcher's log path ` +
			`the helper printed and report it.\n` +
			`A background task subagent is not the seat: ignore this notice and finish your task. Only the seat ` +
			`restarts the seat, and the helper refuses a subagent (REFUSED_SUBAGENT).`;
	}
	if (notes?.text === undefined) return body;
	const { bullets, omitted } = selectChangelogBullets(loaded, installed, notes.text);
	if (bullets.length === 0 && omitted === 0) return body;
	let tail = `\nWhat changed since ${loaded}:\n${bullets.join("\n")}`;
	if (omitted > 0) tail += `\nand ${omitted} more; full notes: ${notes.path}`;
	return body + tail;
}

/**
 * NOTICEGATESLICE1: the kit-plugin link a seat loads from. The default profile lives at `<home>/.omp/plugins`, every named
 * profile at `<home>/.omp/profiles/<name>/plugins` - the same two paths `src/plugin-release.ts` reads, so the notice and
 * doctor cannot disagree about which link belongs to which seat.
 */
export function profilePath(home: string, profile: string): string {
	return join(home, ...(profile === "default" ? [".omp"] : [".omp", "profiles", profile]), "plugins", "node_modules", "omp-kit-companion");
}

/**
 * NOTICEGATESLICE1: the release a kit plugin link points at. The link is `<...>/releases/<version>`, so the version is
 * normally the target's basename; an absolute link that resolves elsewhere is read from the target's package.json, the
 * same rules `src/plugin-release.ts` applies, so the notice needs no GitHub read to answer a local question. Both reads
 * are injectable: `readlink` is the seam the kit symlink already uses and `read` is the same file seam as the changelog.
 * A link whose version cannot be established returns null, and the caller withholds the notice rather than guessing.
 */
export function pluginLinkVersion(target: string, read: (path: string) => string | undefined): string | null {
	const name = basename(target);
	if (/^\d+\.\d+\.\d+$/.test(name)) return name;
	// A relative target whose basename is not a version must not resolve against this process's cwd: that would read an
	// unrelated package.json, or none, and suppress the notice for good. A bare release name is all the version signal the
	// notice needs, and anything else it cannot vouch for is answered by the caller withholding the notice.
	if (!isAbsolute(target)) return null;
	const text = read(join(target, "package.json"));
	if (text === undefined) return null;
	try {
		const parsed: unknown = JSON.parse(text);
		if (!isRecord(parsed)) return null;
		const version = parsed.version;
		return typeof version === "string" && /^\d+\.\d+\.\d+$/.test(version) ? version : null;
	} catch { return null; }
}

/**
 * UPDATECLOSE1 (ompkit-2pkp1): the kit release evidence one seat row carries. `linked` is the profile's plugin link,
 * `loaded` the release the seat's own process proved it loaded, `active` the release the stable kit binary activates.
 * A link or a process timestamp is not load: only a receipt that still binds this journal and live incarnation is
 * loaded, so an absent, retired or prior-incarnation receipt is UNKNOWN and never CURRENT. Read-only.
 */
export interface SeatKitRelease {
	profile: string;
	linked: string | null;
	loaded: string | null;
	active: string | null;
	verdict: "CURRENT" | "STALE" | "UNKNOWN";
	reason: string | null;
	pid: number | null;
	activationId: string | null;
	/** The owned restart path a STALE seat needs; null when no restart is implied. */
	restart: string | null;
}

/** The fleet's owned restart for a stale seat: never a raw kill (J-2026-10-18-11). */
export const SEAT_KIT_RESTART = "restart this seat through the owned restart path (fleet-restart: respawn_seat --interrupt --reload --resume-goal), never a raw kill";

const KIT_RELEASE_TARGET = /\/releases\/(\d+\.\d+\.\d+)\/bin\/omp-kit$/;
const KIT_LOAD_RECEIPT = /^kit-load\.(\d{1,9})\.json$/;
const KIT_LOAD_RECEIPT_MAX_BYTES = 8192;
const KIT_LOAD_RECEIPTS_MAX = 512;

/** The release the stable kit binary activates; null when the link is absent or names no release. */
export function activeKitRelease(home: string, readlink: (path: string) => string = readlinkSync): string | null {
	try {
		return KIT_RELEASE_TARGET.exec(readlink(join(home, ".local", "opt", "omp-kit", "bin", "omp-kit")))?.[1] ?? null;
	} catch {
		return null;
	}
}

/** Pids whose receipt names this journal. A routing hint only: readKitLoad still decides whether the receipt binds. */
function kitLoadPids(home: string, journal: string): number[] {
	let names: string[];
	try {
		names = readdirSync(join(home, ".local", "state", "omp-kit", "composer"));
	} catch {
		return [];
	}
	let wanted: string;
	try {
		wanted = realpathSync(journal);
	} catch {
		return [];
	}
	const pids: number[] = [];
	for (const name of names.slice(0, KIT_LOAD_RECEIPTS_MAX)) {
		const pid = KIT_LOAD_RECEIPT.exec(name)?.[1];
		if (pid === undefined) continue;
		try {
			const path = join(home, ".local", "state", "omp-kit", "composer", name);
			const stat = lstatSync(path);
			if (!stat.isFile() || stat.size === 0 || stat.size > KIT_LOAD_RECEIPT_MAX_BYTES) continue;
			const row: unknown = JSON.parse(readFileSync(path, "utf8"));
			if (isRecord(row) && row.pid === Number(pid) && row.sessionFile === wanted) pids.push(Number(pid));
		} catch { /* an unreadable receipt binds nothing; readKitLoad refuses it too */ }
	}
	return pids;
}

/** The receipt that still binds this seat's journal and live process incarnation, or null. */
export function loadedKitReceipt(home: string, journal: string): KitLoadReceipt | null {
	for (const pid of kitLoadPids(home, journal)) {
		const receipt = readKitLoad(home, pid, journal);
		if (receipt !== null) return receipt;
	}
	return null;
}

/** One seat's kit release evidence. `journal` is the seat's own session file; null when the pane has none. */
export function seatKitRelease(home: string, journal: string | null): SeatKitRelease {
	const profile = journal === null ? "default" : seatProfile(journal);
	const active = activeKitRelease(home);
	let linked: string | null = null;
	try {
		linked = pluginLinkVersion(readlinkSync(profilePath(home, profile)), defaultReadFile);
	} catch { /* no link for this profile: reported as no linked release */ }
	const receipt = journal === null ? null : loadedKitReceipt(home, journal);
	const base = { profile, linked, loaded: receipt?.version ?? null, active, pid: receipt?.pid ?? null, activationId: receipt?.activationId ?? null };
	if (active === null) return { ...base, verdict: "UNKNOWN", reason: "the stable kit binary names no release", restart: null };
	if (receipt === null) return { ...base, verdict: "UNKNOWN", reason: "no current kit activation receipt binds this seat's journal and process", restart: null };
	if (receipt.version !== active) return { ...base, verdict: "STALE", reason: `loaded ${receipt.version}, active ${active}`, restart: SEAT_KIT_RESTART };
	if (linked !== active) return { ...base, verdict: "STALE", reason: `profile ${profile} links ${linked ?? "no release"}, active ${active}`, restart: SEAT_KIT_RESTART };
	return { ...base, verdict: "CURRENT", reason: null, restart: null };
}

/** Filesystem-safe per-seat marker key: session ids carry slashes, so they hash. */
export function sessionKey(session: string): string {
	return createHash("sha256").update(session, "utf8").digest("hex").slice(0, 16);
}

export interface UpgradeNoticeApi {
	on(event: "session_start" | "session_switch" | "session_shutdown" | "tool_execution_end",
		handler: (event: unknown, ctx: UpgradeNoticeContext) => unknown): void;
	sendMessage(
		message: { customType: string; content: string; display: boolean; details?: { behavior: string } },
		options?: { deliverAs?: "nextTurn" | "aside" },
	): void;
}

export interface UpgradeNoticeContext {
	cwd?: string;
	ui?: { notify(message: string, type?: "info" | "warning" | "error"): void };
	sessionManager?: { getSessionId?: () => string | undefined; getSessionFile?: () => string | undefined; getEntries?: () => readonly unknown[] };
	agent?: { kind: "main" | "sub" };
	mode?: string;
	isIdle?: () => boolean;
}

export interface UpgradeNoticeDeps {
	/** Override import.meta.url (tests; production reads its own installed path). */
	selfPath?: string;
	/** Override homedir (tests). */
	home?: string;
	/** Override the session id (tests). */
	session?: string;
	/** Override TTY detection (tests). Production reads process.stdout.isTTY: a headless
	print-mode run has piped stdio and must never receive the notice (v66l.22.2 rework:
	it has no idle semantics, so the save-and-end-idle instruction only kills work). */
	isTTY?: boolean;
	/** Seams for the two filesystem reads and the marker write (tests inject fakes). */
	readlink?: (path: string) => string;
	readFile?: (path: string) => string | undefined;
	writeFile?: (path: string, content: string) => void;
	/** Seam for fleet-mode detection: true when the path is a regular file (tests inject fakes). */
	isFile?: (path: string) => boolean;
	/** Override the seat's own command line for profile resolution (tests); production reads process.argv. */
	seatArgs?: string;
	/** Process-local duplicate suppression (tests can reset this between session events). */
	sentMemory?: Set<string>;
}

function defaultIsFile(path: string): boolean {
	try {
		return statSync(path).isFile();
	} catch {
		return false;
	}
}

function defaultReadFile(path: string): string | undefined {
	try {
		return readFileSync(path, "utf8");
	} catch {
		return undefined;
	}
}

function defaultWriteFile(path: string, content: string): void {
	mkdirSync(dirname(path), { recursive: true });
	writeFileSync(path, content, { mode: 0o600 });
}

function readSentReleases(path: string, deps: UpgradeNoticeDeps): string[] {
	const raw = (deps.readFile ?? defaultReadFile)(path);
	if (raw === undefined) return [];
	try {
		const parsed: unknown = JSON.parse(raw);
		return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
	} catch {
		return [];
	}
}


function createNoticeCheck(pi: UpgradeNoticeApi, deps: UpgradeNoticeDeps, home: string) {
	const sentMemory = deps.sentMemory ?? new Set<string>();
	let warned = false;
	let firstSession: string | undefined;
	return (_event: unknown, ctx: UpgradeNoticeContext) => {
		try {
			// UPGNOTICESUB1: a delegated sub-agent gets no notice and writes no marker.
			if (isSubagentContext(ctx)) return;
			const session = deps.session ?? ctx.sessionManager?.getSessionId?.();
			if (session === undefined || session === "unknown-session") return;
			if (firstSession === undefined) firstSession = session;
			if (session !== firstSession) return;
			const loaded = loadedRelease(deps.selfPath ?? import.meta.url);
			if (loaded === null) return;
			const link = join(home, ".local", "opt", "omp-kit", "bin", "omp-kit");
			const readlink = deps.readlink ?? readlinkSync;
			let target: string;
			try {
				target = readlink(link);
			} catch {
				return; // no kit symlink: nothing installed to compare, never notice
			}
			const gap = upgradeGap(loaded, installedRelease(target));
			if (gap === null || sentMemory.has(gap.installed)) return;
			const tty = deps.isTTY ?? process.stdout?.isTTY === true;
			if (!tty) return; // headless print-mode run: no idle semantics, never notice, never consume the one-notice marker
			const file = join(home, ".local", "state", "omp-kit", `upgrade-notice-${sessionKey(session)}.json`);
			const sent = readSentReleases(file, deps);
			if (sent.includes(gap.installed)) {
				sentMemory.add(gap.installed);
				return; // an earlier session already noticed this release: never repeated
			}
			// UPGRADENOTES1 (ompkit-1ra0d.209): the installed release's changelog, read through the
			// injectable readFile dep. A missing or unreadable file reads undefined and keeps
			// today's exact notice.
			const changelogPath = join(home, ".local", "opt", "omp-kit", "releases", gap.installed, "CHANGELOG.md");
			const notes: ChangelogNotes = { path: changelogPath, text: (deps.readFile ?? defaultReadFile)(changelogPath) };
			const stateHome = join(home, ".local", "state");
			const xdg = deps.home === undefined ? process.env.XDG_STATE_HOME ?? stateHome : stateHome;
			if (!isAbsolute(xdg) || resolve(xdg) !== xdg) return;
			// UPGRADEHOLD1: a fleet hold sends no notice and consumes no marker.
			if (readUpgradeHold(join(stateHome, "omp-kit")).held || (xdg !== stateHome && readUpgradeHold(join(xdg, "omp-kit")).held)) return;
			// A scheduled or manual update writes its receipt before switching the link and
			// clears it only after reconciliation or restoration. Re-read the link after the
			// receipt check: a compensating update may have finished since the first read.
			const pending = "kit-update.pending.json";
			if (lstatSync(join(stateHome, "omp-kit", pending), { throwIfNoEntry: false }) !== undefined ||
				(xdg !== stateHome && lstatSync(join(xdg, "omp-kit", pending), { throwIfNoEntry: false }) !== undefined) ||
				readlink(link) !== target) return;
			// NOTICEGATESLICE1 (ompkit-v66l.22.4.2): a seat whose OWN profile still links an older kit would be told to restart
			// onto a release it does not load, so it restarts, loads nothing new, and repeats. Read-only: the gate never
			// relinks and never restarts; the relink is what has to happen first, and until it does this sends no notice and
			// consumes no marker. The link that gates is the seat's OWN, not the shared default's: a seat launched with
			// `--profile X` or `--restore .../.omp/profiles/X/...` loads that profile's link, so a stale profile link
			// withholds the notice and a current profile link lets it through even when the default link is stale.
			// The rule is deliberately narrower than "a link must exist": a seat with no kit-plugin link has nothing to wait
			// for, and suppressing there would silence the notice on installs that never used one - which the suite's real-home
			// fixture demonstrates. Only a link that EXISTS and resolves to a different release is the class this gates, and a
			// link whose version cannot be established suppresses too, because then the seat's next load cannot be vouched for.
			// WHICH link is the seat's own: a seat running under `--profile X` (or from .../.omp/profiles/X/...) loads THAT
			// profile's link, not the shared default's, so gating on the default alone would both silence a correctly relinked
			// profile seat and let a stale profile seat restart onto nothing - the original bug, still live. The profile and
			// the link path are both derived the way src/plugin-release.ts derives them, so the two surfaces agree on which
			// seat is which.
			const readFileDep = deps.readFile ?? defaultReadFile;
			// The profile is read from the running process's own arguments, the way src/plugin-release.ts reads each seat's
			// command line, with the module path as the second form so a seat started without --profile is still identified.
			const profile = seatProfile(deps.seatArgs ?? `${process.argv.join(" ")} ${deps.selfPath ?? import.meta.url}`);
			const seatLink = profilePath(home, profile);
			let seatTarget: string | null = null;
			try { seatTarget = readlink(seatLink); } catch { seatTarget = null; }
			if (seatTarget !== null && pluginLinkVersion(seatTarget, readFileDep) !== gap.installed) return;
			pi.sendMessage(
				{
					customType: "kit-upgrade-notice",
					content: upgradeNoticeMessage(gap.installed, gap.loaded, (deps.isFile ?? defaultIsFile)(join(home, SELF_RESTART_SCRIPT)), notes),
					display: true,
					details: { behavior: UPGRADE_NOTICE },
				},
				// Idle: append to context now. Busy (mid-turn): inject at the next step boundary.
				{ deliverAs: ctx.isIdle?.() === false ? "aside" : "nextTurn" },
			);
			sentMemory.add(gap.installed);
			(deps.writeFile ?? defaultWriteFile)(file, JSON.stringify([...sent, gap.installed]));
		} catch (error) {
			if (!warned) {
				warned = true;
				ctx.ui?.notify(
					`kit-upgrade-notice: check failed (${error instanceof Error ? error.message : String(error)}); notice skipped.`,
					"warning",
				);
			}
		}
	};
}

export default async function kitUpgradeNotice(pi: UpgradeNoticeApi, deps: UpgradeNoticeDeps = {}): Promise<void> {
	const home = deps.home ?? homedir();
	const check = createNoticeCheck(pi, deps, home);
	const bundle = loadedKitBundle(home, deps.selfPath ?? import.meta.url);
	let wroteActivation: string | null = null;
	const publishActivation = (ctx: UpgradeNoticeContext) => {
		if (bundle === null || wroteActivation || ctx.agent?.kind === "sub" || (ctx.mode !== "tui" && ctx.mode !== "rpc")) return;
		try {
			const journal = ctx.sessionManager?.getSessionFile?.();
			const entries = ctx.sessionManager?.getEntries?.();
			if (!journal || entries === undefined) return;
			const activation = kitActivation(entries);
			if (activation !== null && publishKitLoad(home, journal, activation, bundle)) wroteActivation = activation.activationId;
		} catch { /* Do not block startup on an unavailable diagnostic. */ }
	};
	const resetActivation = () => {
		if (wroteActivation !== null) retireKitLoad(home, wroteActivation);
		wroteActivation = null;
	};
	// Notice suppression does not affect activation proof. An initially unsaved journal
	// can become durable on the first tool turn; keep trying only until one receipt is written.
	const checkAndPublish = (event: unknown, ctx: UpgradeNoticeContext) => {
		publishActivation(ctx);
		check(event, ctx);
	};
	pi.on("session_start", checkAndPublish);
	pi.on("session_switch", (_event, ctx) => {
		resetActivation();
		publishActivation(ctx);
	});
	pi.on("session_shutdown", resetActivation);
	pi.on("tool_execution_end", checkAndPublish);
}
