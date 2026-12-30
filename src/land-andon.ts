import { existsSync, readdirSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { previewText } from "../extensions/secret-output-guard.ts";
import { run as kitlibRun, type RunResult } from "./kitlib/run.ts";
import { releaseRoot } from "./paths.ts";
import { git } from "./land.ts";

type MainRoleVerdictRead =
	| { status: "PASS" }
	| { status: "UNKNOWN"; detail: string }
	| { status: "FAIL"; first_red: string; bead: string | null; files: string[] };

const FIXES_RED_BEAD = /^[a-z][a-z0-9]*-[a-z0-9]+(?:\.[a-z0-9]+)*$/;

function landKitRoot(): string | null {
	const helperScript = (root: string) => existsSync(join(root, "scripts", "full-suite-verdict-store.py"))
		&& existsSync(join(root, "scripts", "land-main-verdict.py"));
	const sourceRoot = resolve(import.meta.dir, "..");
	if (helperScript(sourceRoot)) return sourceRoot;
	try {
		const root = releaseRoot(process.execPath);
		return helperScript(root) ? root : null;
	} catch {
		return null;
	}
}

/** Read the latest valid stored main-role verdict for the hosted main tree. Missing, pending or unreadable evidence is UNKNOWN. */
async function readMainRoleVerdict(repo: string, base: string): Promise<MainRoleVerdictRead> {
	const treeRead = git(repo, ["rev-parse", "--verify", `${base}^{tree}`]);
	const tree = treeRead.out.trim();
	if (treeRead.code !== 0 || treeRead.interrupted || !/^[0-9a-f]{40,64}$/.test(tree))
		return { status: "UNKNOWN", detail: "hosted main tree unreadable" };
	const override = process.env.FULL_SUITE_VERDICT_CACHE_DIR;
	if (override !== undefined && override.trim() !== "") {
		const directory = isAbsolute(override) ? resolve(override) : resolve(process.cwd(), override);
		let entries: string[];
		try { entries = readdirSync(directory); }
		catch { return { status: "UNKNOWN", detail: "verdict store directory absent" }; }
		if (!entries.some((name) => name.startsWith(`${tree}.main.`) && name.endsWith(".json")))
			return { status: "UNKNOWN", detail: "no stored main-role verdict for hosted main" };
	}
	const root = landKitRoot();
	if (root === null) return { status: "UNKNOWN", detail: "verdict store helper unavailable" };
	const childEnv: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (value !== undefined) childEnv[key] = value;
	let run: RunResult;
	try {
		run = await kitlibRun(["python3", "-B", "scripts/land-main-verdict.py", repo, base, tree, root], {
			cwd: root, env: childEnv, deadline_s: 30, max_output_bytes: 1 << 20, max_total_bytes: 2 << 20,
		});
	} catch (error) {
		return { status: "UNKNOWN", detail: error instanceof Error ? error.message : String(error) };
	}
	if (run.timed_out || run.killed || run.truncated || run.total_truncated || run.rc !== 0)
		return { status: "UNKNOWN", detail: previewText(new TextDecoder().decode(run.stderr).trim() || `verdict reader exited ${String(run.rc)}`, 200) };
	let parsed: unknown;
	try { parsed = JSON.parse(new TextDecoder().decode(run.stdout)); }
	catch { return { status: "UNKNOWN", detail: "verdict reader returned invalid JSON" }; }
	if (typeof parsed !== "object" || parsed === null || !("status" in parsed))
		return { status: "UNKNOWN", detail: "verdict reader response incomplete" };
	const value = parsed as { status?: unknown; detail?: unknown; first_red?: unknown; bead?: unknown; files?: unknown };
	if (value.status === "PASS") return { status: "PASS" };
	if (value.status === "FAIL" && typeof value.first_red === "string" && Array.isArray(value.files) && value.files.every((file) => typeof file === "string"))
		return { status: "FAIL", first_red: value.first_red, bead: typeof value.bead === "string" ? value.bead : null, files: value.files as string[] };
	return { status: "UNKNOWN", detail: typeof value.detail === "string" ? value.detail : "main-role verdict not readable" };
}

function messagesCarryFixesRed(repo: string, commits: string[]): boolean {
	for (const commit of commits) {
		const body = git(repo, ["show", "-s", "--format=%B", commit]);
		if (body.code !== 0 || body.interrupted) continue;
		for (const line of body.out.split("\n"))
			if (line.startsWith("Fixes-Red:") && FIXES_RED_BEAD.test(line.slice("Fixes-Red:".length).trim())) return true;
	}
	return false;
}

export type LandAndonRefusal = { code: "LAND_MAIN_RED"; message: string; remedy: string };

/** ANDON1/J-2026-12-04-13: a repo with a recorded red main-role verdict stops product lands; a Fixes-Red repair passes. */
export async function landAndonGuard(
	repo: string, base: string, reviewedBase: string | undefined, reviewedTip: string | undefined, candidate: string,
): Promise<LandAndonRefusal | null> {
	const andonCommits = reviewedTip !== undefined
		? (() => {
			const listed = git(repo, ["rev-list", `${reviewedBase}..${reviewedTip}`]);
			const rows = listed.code === 0 && !listed.interrupted ? listed.out.split("\n").map((line) => line.trim()).filter(Boolean) : [];
			return rows.length > 0 ? rows : [candidate];
		})()
		: [candidate];
	const andonVerdict = await readMainRoleVerdict(repo, base);
	if (andonVerdict.status === "FAIL" && !messagesCarryFixesRed(repo, andonCommits))
		return { code: "LAND_MAIN_RED",
			message: `Hosted main ${base.slice(0, 12)} has a failing main-role verdict: failing file ${andonVerdict.files.join(", ") || "(none recorded)"}; red commit ${andonVerdict.first_red}; bead ${andonVerdict.bead ?? "none"}. Product land is refused while hosted main is red.`,
			remedy: "Land a repair whose commit message carries `Fixes-Red: <bead-id>`, or land after hosted main turns green; nothing was created or published." };
	if (andonVerdict.status === "UNKNOWN")
		console.error(`omp-kit land: UNKNOWN main-role verdict for hosted main ${base.slice(0, 12)} (${andonVerdict.detail}); proceeding.`);
	return null;
}
