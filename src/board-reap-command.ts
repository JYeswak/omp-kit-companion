/**
 * BOARDREAP1 (ompkit-0kdw5): the `omp-kit board-reap` command.
 * Dry run by default; `--apply --yes` cancels only cards whose evidence test fired.
 */
import { isAbsolute, join } from "node:path";
import type { CliResult, ParsedCommand } from "./cli.ts";
import type { Command, DataSchema } from "./commands.ts";
import { boardReapClientFromEnv, makeProfileLastSeen, reapBoard } from "./board-reap.ts";
import { discoverFleetRepos } from "./sha.ts";

export const boardReapData: DataSchema = { type: "object", required: ["overall", "dry_run", "examined", "would_reap"], properties: {
  overall: { enum: ["OK", "DRY_RUN", "FINDINGS", "UNAVAILABLE", "NOT_RUN"] },
  dry_run: { type: "boolean" }, window_hours: { type: "number" }, examined: { type: "number" },
  would_reap: { type: "array", items: { type: "string" } }, reaped: { type: "array", items: { type: "string" } },
  kept: { type: "array", items: { type: "object", required: ["id", "reason"], properties: { id: { type: "string" }, reason: { type: "string" } } } },
  decisions: { type: "array", items: { type: "object" } }, errors: { type: "array", items: { type: "object" } },
  text: { type: "string" },
} };

export const BOARD_REAP_COMMAND: Command = {
  name: "board-reap",
  description: "Reap open Board task cards whose work is provably gone: a closed or cancelled referenced bead, a candidate commit absent from every candidate repo, or an assigned profile with no live session for the window. Dry run by default; --apply --yes cancels with the evidence reason recorded.",
  usage: "board-reap [--window-hours N] [--repo PATH]... [--tracker PATH]... [--as PROFILE] [--url URL] [--dry-run | --apply --yes] [--json]",
  flags: [
    { name: "--window-hours", value: "N", description: "Hours without a live session before an assigned profile is dead evidence (default 24)" },
    { name: "--repo", value: "PATH", repeatable: true, description: "Candidate repository for commit-object and bead evidence (repeatable; default discovered fleet repos)" },
    { name: "--tracker", value: "PATH", repeatable: true, description: "Tracker directory holding .beads/beads.db (repeatable; default --repo set)" },
    { name: "--as", value: "PROFILE", description: "Optional Board profile header for cancels; omitted writes as the token's principal" },
    { name: "--url", value: "URL", description: "Loopback Board API URL override" },
    { name: "--dry-run", description: "Report the full would-reap set without cancelling anything (the default)" },
    { name: "--apply", description: "Request guarded cancellation" },
    { name: "--yes", description: "Confirm guarded cancellation in noninteractive mode" },
  ],
  example: "omp-kit board-reap --window-hours 24 --json",
  runnable: false,
  mutation: true,
  dataSchema: boardReapData,
};

function refusal(code: string, message: string, remediation: string): CliResult {
  return { code: 2, data: { overall: "NOT_RUN", dry_run: true, examined: 0, would_reap: [] }, errors: [{ code, message, remediation }], verification: "NOT_RUN" };
}

function repeated(value: string | true | undefined): string[] {
  return typeof value === "string" ? value.split("\n").filter((entry) => entry !== "") : [];
}

export async function boardReapCommand(request: ParsedCommand): Promise<CliResult> {
  const home = process.env.HOME;
  if (!home || !isAbsolute(home))
    return { code: 3, data: { overall: "UNAVAILABLE", dry_run: true, examined: 0, would_reap: [] },
      errors: [{ code: "HOME_UNAVAILABLE", message: "board-reap needs an absolute HOME to discover repos and profile sessions",
        remediation: "Run with an absolute HOME; nothing was cancelled." }], verification: "UNVERIFIED" };
  const windowFlag = request.flags.get("--window-hours");
  const windowHours = typeof windowFlag === "string" && windowFlag !== "" ? Number(windowFlag) : 24;
  if (!Number.isFinite(windowHours) || windowHours <= 0)
    return refusal("WINDOW_INVALID", `--window-hours must be a positive number, got ${String(windowFlag)}`,
      "Pass --window-hours 24; nothing was cancelled.");
  const apply = request.flags.has("--apply");
  if (request.flags.has("--dry-run") && apply)
    return refusal("BOARD_REAP_CONFLICT", "--dry-run and --apply cannot be combined",
      "Pass either --dry-run or --apply --yes; nothing was cancelled.");
  if (apply && !request.flags.has("--yes"))
    return refusal("BOARD_REAP_REQUIRES_YES", "board-reap --apply cancels Board cards",
      "Re-run with --apply --yes, or omit --apply for a dry run; nothing was cancelled.");
  const dryRun = !apply;
  const repoFlag = repeated(request.flags.get("--repo"));
  const badRepo = repoFlag.find((entry) => !isAbsolute(entry));
  if (badRepo)
    return refusal("INVALID_REPO", `--repo needs absolute paths; got ${badRepo}`,
      "Pass --repo /absolute/repo (repeatable); nothing was cancelled.");
  const trackerFlag = repeated(request.flags.get("--tracker"));
  const badTracker = trackerFlag.find((entry) => !isAbsolute(entry));
  if (badTracker)
    return refusal("INVALID_TRACKER", `--tracker needs absolute paths; got ${badTracker}`,
      "Pass --tracker /absolute/repo (repeatable); nothing was cancelled.");
  const repos = repoFlag.length ? repoFlag : discoverFleetRepos(home);
  const trackers = trackerFlag.length ? trackerFlag : repos;
  let client = boardReapClientFromEnv(home, process.env);
  const urlFlag = request.flags.get("--url");
  if (typeof urlFlag === "string" && urlFlag !== "") {
    const token = process.env.BOARD_TOKEN ?? client?.token;
    if (!token)
      return refusal("BOARD_TOKEN_MISSING", "--url was given without a Board token",
        "Set BOARD_TOKEN or use the configured local Board credential; nothing was cancelled.");
    client = { url: urlFlag, token };
  }
  if (!client)
    return { code: 3, data: { overall: "UNAVAILABLE", dry_run: dryRun, examined: 0, would_reap: [] },
      errors: [{ code: "BOARD_CREDENTIAL_UNAVAILABLE", message: "No loopback Board credential was found",
        remediation: "Set BOARD_URL and BOARD_TOKEN or configure a local Board credential; nothing was cancelled." }], verification: "UNVERIFIED" };
  const asProfileFlag = request.flags.get("--as");
  const nowMs = Date.now();
  const result = await reapBoard({
    boardUrl: client.url, token: client.token,
    ...(typeof asProfileFlag === "string" && asProfileFlag !== "" ? { asProfile: asProfileFlag } : {}),
    nowMs, windowHours, dryRun, repos, trackers,
    profileLastSeen: makeProfileLastSeen({ home, env: process.env, nowMs }),
  });
  const text = result.dry_run
    ? `board-reap dry run: examined ${result.examined}, would reap ${result.would_reap.length}${result.would_reap.length ? ` (${result.would_reap.join(", ")})` : ""}; nothing was cancelled`
    : `board-reap: examined ${result.examined}, reaped ${result.reaped.length}${result.reaped.length ? ` (${result.reaped.join(", ")})` : ""}, kept ${result.kept.length}`;
  const code = result.overall === "UNAVAILABLE" ? 3 : result.errors.length ? 1 : 0;
  return {
    code,
    data: { ...result, text },
    ...(result.errors.length ? { errors: result.errors.map((error) => ({ ...error })) } : {}),
    verification: result.errors.length ? "UNVERIFIED" : "PERFORMED",
  };
}
