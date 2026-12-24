import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

export const RELEASE_DATA = {
	liveScenarios: "tests/live/scenarios.json",
	liveLibrary: "tests/live/lib.mjs",
	liveMockModel: "tests/live/mock-model.mjs",
	integrationScenarios: "tests/live/integrations.json",
	rxWriteEditStream: "scripts/fixtures/rx-write-edit-stream.md",
	rxReferenceConditions: "scripts/fixtures/rx-reference-conditions.json",
	rxManagerReferenceConditions: "scripts/fixtures/rx-manager-reference-conditions.json",
	rxReferenceWire: "scripts/fixtures/rx-reference-wire.txt",
	loopStages: "loop/STAGES.md",
	loopTemplate: "loop/TEMPLATE.md",
} as const;

/**
 * OVNFS-REAPER1: the packaged checkout reaper (its installer and launchd template).
 * package-release.ts ships every entry of this list; the installer copies nothing outside the
 * payload and installs into ~/Library/LaunchAgents, never into a checkout.
 */
export const RELEASE_SERVICE_ASSETS = [
	"scripts/install-ovnfs-reaper.sh",
	"packaging/macos/ai.zeststream.ovnfs-reaper.plist",
] as const;

export const REAP_BATCH_SIZE_DEFAULT = 100;
export const REAP_BATCH_SIZE_MAX = 1000;
/** The one installed Studio-ops reaper label, its packaged assets, and the checkout scope it may run. */
export const REAPER_LABEL = "ai.zeststream.ovnfs-reaper";
export const REAPER_INSTALLER = "scripts/install-ovnfs-reaper.sh";
export const REAPER_PLIST = "packaging/macos/ai.zeststream.ovnfs-reaper.plist";
export const REAPER_SCOPE_ARGV = ["checkouts", "reap", "--apply", "--yes", "--batch-size", String(REAP_BATCH_SIZE_DEFAULT)] as const;
/** Scratch jobs the reaper cutover must leave untouched (the scratch-reaper policy is not this bead's scope). */
export const REAPER_SCRATCH_JOB_PATTERNS = [/^com\.omp-kit\.scratch-reaper$/, /^com\.omp-kit\.omp-watch$/] as const;

export type ReaperInstallPlan = {
	label: string;
	plistPath: string;
	logPath: string;
	stateDir: string;
	workspace: string;
	kitBin: string;
	argv: string[];
	rollbackFiles: string[];
};

/** Where the installed reaper lands: never inside a checkout; the kit binary lives outside too. */
export function planReaperInstall(input: { home: string; xdgStateHome?: string; kitBin: string; workspace: string }): ReaperInstallPlan {
	const stateRootDir = input.xdgStateHome ?? process.env.XDG_STATE_HOME ?? join(input.home, ".local", "state");
	return {
		label: REAPER_LABEL,
		plistPath: join(input.home, "Library", "LaunchAgents", `${REAPER_LABEL}.plist`),
		logPath: join(input.home, "Library", "Logs", "omp-kit", `${REAPER_LABEL}.log`),
		stateDir: join(stateRootDir, "omp-kit"),
		workspace: input.workspace,
		kitBin: input.kitBin,
		argv: [...REAPER_SCOPE_ARGV],
		rollbackFiles: [`${REAPER_LABEL}.plist.bak`, "reaper-stage.json", "scratch-jobs.json"],
	};
}

/** Refuse a rendered plist whose label, argv, scope or schedule is not the one reaper. */
export function reaperPlistRefusal(text: string): string | null {
	if (!text.includes(`<key>Label</key>`) || !text.includes(`<string>${REAPER_LABEL}</string>`)) return "REAPER_PLIST_LABEL";
	const argsBlock = text.slice(text.indexOf("<key>ProgramArguments</key>"));
	const argv: string[] = [...argsBlock.matchAll(/<string>([^<]*)<\/string>/g)].map((match) => match[1] ?? "");
	if (argv.some((word) => word === "scratch" || word === "scratch-reaper")) return "REAPER_SCOPE_SCRATCH";
	const scope = REAPER_SCOPE_ARGV.every((word) => argv.includes(word));
	if (!scope) return "REAPER_SCOPE_CHECKOUT";
	if (argv.includes("service") && argv.includes("install")) return "REAPER_SCOPE_INSTALL";
	if (/<key>KeepAlive<\/key>/.test(text) && /<true\/>/.test(text.slice(text.indexOf("<key>KeepAlive</key>")))) return "REAPER_KEEPALIVE";
	if (!/<key>StartInterval<\/key>/.test(text)) return "REAPER_INTERVAL_MISSING";
	return null;
}

/** Refuse an argv that reaches scratch jobs or omits the checkout scope. */
export function reaperArgvRefusal(argv: readonly string[]): string | null {
	if (argv.some((word) => word === "scratch" || word === "scratch-reaper")) return "REAPER_SCOPE_SCRATCH";
	if (argv[0] !== "checkouts" || argv[1] !== "reap") return "REAPER_SCOPE_CHECKOUT";
	for (const required of ["--apply", "--yes", "--batch-size"]) if (!argv.includes(required)) return "REAPER_SCOPE_CHECKOUT";
	if (!argv.some((word) => /^\d+$/.test(word) && Number(word) >= 1 && Number(word) <= REAP_BATCH_SIZE_MAX)) return "REAPER_SCOPE_BATCH";
	return null;
}

/**
 * One label only (F16): any other installed reaper label beside ours is a duplicate service and
 * refuses cutover. Scratch job labels are reported and left alone, never removed.
 */
export function reaperLabelScan(installedLabels: readonly string[]): { duplicates: string[]; scratchKept: string[]; ours: string[] } {
	const reaperLike = installedLabels.filter((label) => /(?:^|\.)ovnfs-reaper$/.test(label));
	const duplicates = reaperLike.filter((label) => label !== REAPER_LABEL);
	const ours = reaperLike.filter((label) => label === REAPER_LABEL);
	const scratchKept = installedLabels.filter((label) => REAPER_SCRATCH_JOB_PATTERNS.some((pattern) => pattern.test(label)));
	return { duplicates, scratchKept, ours };
}

/**
 * Installed job labels this host's LaunchAgents carry: the plist filename for a reaper job and the
 * `<key>Label</key>` of any plist naming one. Read-only; a missing directory is zero labels.
 */
export function scanInstalledReaperLabels(home: string): string[] {
	const dir = join(home, "Library", "LaunchAgents");
	let names: string[];
	try {
		names = readdirSync(dir);
	} catch {
		return [];
	}
	const labels = new Set<string>();
	for (const name of names) {
		if (!name.endsWith(".plist")) continue;
		const base = name.slice(0, -".plist".length);
		if (/(?:^|\.)ovnfs-reaper$/.test(base)) labels.add(base);
		let text = "";
		try {
			text = readFileSync(join(dir, name), "utf8");
		} catch {
			continue;
		}
		for (const match of text.matchAll(/<key>Label<\/key>\s*<string>([^<]+)<\/string>/g)) {
			const label = match[1] ?? "";
			if (/(?:^|\.)(?:ovnfs-reaper|scratch-reaper)$/.test(label) || label === "com.omp-kit.omp-watch") labels.add(label);
		}
	}
	return [...labels].sort();
}

/** The plist files an installer stages before cutover; a changed staged byte refuses cutover. */
export function reaperStageRefusal(staged: { label: string; plistSha256: string; argv: string[]; source: string } | null, expected: { plistSha256: string; argv: readonly string[]; source: string }): string | null {
	if (staged === null) return "REAPER_STAGE_MISSING";
	if (staged.label !== REAPER_LABEL) return "REAPER_STAGE_LABEL";
	if (staged.plistSha256 !== expected.plistSha256) return "REAPER_STAGE_BYTES";
	if (staged.source !== expected.source) return "REAPER_STAGE_SOURCE";
	if (staged.argv.length !== expected.argv.length || staged.argv.some((word, i) => word !== expected.argv[i])) return "REAPER_STAGE_ARGV";
	return null;
}

export const RELEASE_DATA_FILES = Object.values(RELEASE_DATA);
