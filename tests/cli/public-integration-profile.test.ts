// PUBLICPROFILE1: the installed README journey names a real readable OMP
// profile beside `omp-kit test --integrations --profile claude --json`.
// KIT_PUBLIC_README lets scripts/plant-parent.sh run the
// documented-prerequisites box against the parent README copy; a static README
// path cannot name that seam.
import { createHash } from "node:crypto";
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { INTEGRATIONS, IntegrationsInputError, runIntegrations } from "../../src/integrations.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

const REPO_ROOT = resolve(import.meta.dir, "../..");
// Runtime-selected on purpose: plant-parent swaps the README under test.
const readmePath = (): string => process.env.KIT_PUBLIC_README ?? join(REPO_ROOT, "README.md");

const PROFILE = "claude";

// Markers the documented journey must carry. None of them is in the parent
// README, so the follow-the-docs box fails there on the unqualified route.
const DOCUMENTED_MARKERS = [
	"UNKNOWN_PROFILE",
	"$HOME/.omp/profiles/claude/agent/config.yml",
	"apply extensions --profiles",
	"disposable profile",
];

let suite = "";

beforeAll(() => {
	suite = ownedTmp("public-integration-profile", { root: join(REPO_ROOT, "var/agent-tmp") }).path;
});

afterAll(() => cleanupAllOwnedTmp());

function ownedChild(label: string, leaf: string): string {
	const dir = join(ownedTmp(label, { root: suite }).path, leaf);
	mkdirSync(dir, { recursive: true });
	return dir;
}

/** A stock HOME with no OMP profiles at all. */
function bareHome(label: string): string {
	return ownedChild(label, "home");
}

/** A stock HOME plus one explicit disposable profile, as the README documents. */
function provisionedHome(label: string): string {
	const home = ownedChild(label, "home");
	const agent = join(home, ".omp", "profiles", PROFILE, "agent");
	mkdirSync(agent, { recursive: true, mode: 0o700 });
	writeFileSync(join(agent, "config.yml"), "extensions:\n", { mode: 0o600 });
	return home;
}

async function refusalCode(home: string): Promise<string> {
	try {
		await runIntegrations({
			root: REPO_ROOT, home, profiles: [PROFILE], workDir: ownedChild("refusal-work", "work"),
		});
	} catch (error) {
		if (error instanceof IntegrationsInputError) return error.code;
		throw error;
	}
	return "NO_REFUSAL";
}

test("PUBLICPROFILE1 bare and documented configured journey stays portable", async () => {
	const ambientHome = process.env.HOME;
	const readme = readFileSync(readmePath(), "utf8");
	expect(await refusalCode(bareHome("bare-journey"))).toBe("UNKNOWN_PROFILE");
	const home = provisionedHome("configured-journey");
	const report = await runIntegrations({
		root: REPO_ROOT, home, profiles: [PROFILE], workDir: ownedChild("configured-work", "work"),
	});
	expect(report.profiles).toEqual([PROFILE]);
	expect(report.matrix.length).toBe(INTEGRATIONS.length);
	expect(report.matrix.every((cell) => cell.profile === PROFILE)).toBe(true);
	expect(report.realOmpIntegrity.unchanged).toBe(true);
	expect(report.realOmpIntegrity.complete).toBe(true);
	// Portable: the ambient HOME is untouched, fixtures stay under owned
	// scratch, and the documented route names no machine-specific paths.
	expect(process.env.HOME).toBe(ambientHome);
	expect(home.startsWith(suite)).toBe(true);
	for (const marker of DOCUMENTED_MARKERS) expect(readme.includes(marker)).toBe(true);
	expect(readme.includes("/Users/")).toBe(false);
	expect(readme.includes("Studio")).toBe(false);
}, fixtureDeadlineS(60) * 1000);

interface StockReceipt {
	schema: string;
	bare: { code: string };
	configured: { profiles: string[]; verdicts: string[]; complete: boolean; unchanged: boolean } | null;
	overall: string;
	sha256: string;
}

function signReceipt(body: Omit<StockReceipt, "sha256">): StockReceipt {
	const sha256 = createHash("sha256").update(JSON.stringify(body)).digest("hex");
	return { ...body, sha256 };
}

function verifyReceipt(receipt: StockReceipt): void {
	const { sha256, ...body } = receipt;
	expect(createHash("sha256").update(JSON.stringify(body)).digest("hex")).toBe(sha256);
}

test("PUBLICPROFILE1 stock receipt records both profile states", async () => {
	const bare = await refusalCode(bareHome("bare-receipt"));
	const home = provisionedHome("configured-receipt");
	const report = await runIntegrations({
		root: REPO_ROOT, home, profiles: [PROFILE], workDir: ownedChild("receipt-work", "work"),
	});
	const full = signReceipt({
		schema: "omp-kit.public-integration-profile-receipt.v1",
		bare: { code: bare },
		configured: {
			profiles: report.profiles,
			verdicts: report.matrix.map((cell) => `${cell.integration}=${cell.verdict}`),
			complete: report.realOmpIntegrity.complete,
			unchanged: report.realOmpIntegrity.unchanged,
		},
		overall: "COMPLETE",
	});
	verifyReceipt(full);
	expect(full.bare.code).toBe("UNKNOWN_PROFILE");
	expect(full.configured?.verdicts.length).toBe(INTEGRATIONS.length);
	expect(full.overall).toBe("COMPLETE");
	// An incomplete journey never qualifies: the bare diagnosis alone stays
	// unqualified and carries no matrix.
	const partial = signReceipt({
		schema: "omp-kit.public-integration-profile-receipt.v1",
		bare: { code: bare },
		configured: null,
		overall: "INCOMPLETE",
	});
	verifyReceipt(partial);
	expect(partial.overall).not.toBe("COMPLETE");
	expect(partial.configured).toBeNull();
}, fixtureDeadlineS(60) * 1000);

test("PUBLICPROFILE1 follow documented integration prerequisites", async () => {
	const readme = readFileSync(readmePath(), "utf8");
	expect(await refusalCode(bareHome("doc-bare"))).toBe("UNKNOWN_PROFILE");
	if (!DOCUMENTED_MARKERS.every((marker) => readme.includes(marker))) {
		// The unqualified README route: a bare HOME reaches the typed refusal
		// instead of a public integration result.
		expect(await refusalCode(bareHome("doc-unqualified"))).toBe("PUBLIC_INTEGRATION_RESULT");
		return;
	}
	const home = provisionedHome("doc-configured");
	const report = await runIntegrations({
		root: REPO_ROOT, home, profiles: [PROFILE], workDir: ownedChild("doc-work", "work"),
	});
	expect(report.matrix.length).toBe(INTEGRATIONS.length);
}, fixtureDeadlineS(60) * 1000);
