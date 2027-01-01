/**
 * PATHSEXT1 (ompkit-z576h): a builder that steps outside its declared paths may
 * ask for an extension (`EXTEND: <path>` in its findings) and a reviewer may
 * grant it with its own EXTEND lines, so the extra paths are reserved and land
 * with the diff. Gate and release-control files are never extendable, a fifth
 * extra path caps, a held extra path defers holding nothing, and an APPROVE
 * that grants nothing is incomplete.
 *
 * The module under test is loaded through PIPELINE_MODULE so the planted box
 * can point this same test at the parent commit's src/bead-pipeline.ts, which
 * has none of these exports.
 */
import { expect, test } from "bun:test";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { highRiskPatterns } from "../../src/high-risk-review.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";

import type * as PipelineModule from "../../src/bead-pipeline.ts";

// Runtime-selected on purpose: the planted box sets PIPELINE_MODULE to the parent commit's bead-pipeline.ts, which a
// static import cannot express (other pipeline tests read the same seam).
const mod = (await import(process.env["PIPELINE_MODULE"] ?? "../../src/bead-pipeline.ts")) as typeof PipelineModule;
function refusalCode(error: unknown): string | null {
	if (error === null || typeof error !== "object") return null;
	if (!("code" in error)) return null;
	const code: unknown = error.code;
	return typeof code === "string" ? code : null;
}

/** The live JUDGING_FILES declaration from scripts/suite-metrics.py, without executing it. */
function readJudgingFiles(): string[] {
	const source = readFileSync(fileURLToPath(new URL("../../scripts/suite-metrics.py", import.meta.url)), "utf8");
	const block = source.match(/JUDGING_FILES\s*=\s*\(([\s\S]*?)\n\)/);
	if (block === null) throw new Error("JUDGING_FILES block not found in scripts/suite-metrics.py");
	const paths = block[1]!
		.split("\n")
		.filter((line) => !line.trim().startsWith("#"))
		.flatMap((line) => [...line.matchAll(/"([^"\n]*)"/g)].map((match) => match[1]!));
	if (paths.length === 0) throw new Error("JUDGING_FILES parsed to no entries");
	return paths;
}



test("extension control: an approved out-of-paths edit lands with the extra path recorded", () => {
	const owned = ["src/feat.txt"];
	const outside = ["src/feat.txt", "src/extra-ctl.ts"].filter((p) => !owned.includes(p));
	// The builder names every outside path in its findings.
	const { extra } = mod.resolveExtensionRequest(outside, mod.parseExtensionPaths(["touched src/extra-ctl.ts for the new flag\nEXTEND: src/extra-ctl.ts"]));
	expect(extra).toEqual(["src/extra-ctl.ts"]);
	// The reviewer grants it with its own EXTEND line: the path joins the run.
	const granted = mod.reviewExtensionOutcome({ verdict: "APPROVE", requested: extra, findings: ["looks good\nEXTEND: src/extra-ctl.ts"], noFindingsReason: "" });
	if (!("extra" in granted)) throw new Error("expected the APPROVE to grant the extension");
	const paths = [...owned];
	for (const p of granted.extra) if (!paths.includes(p)) paths.push(p);
	expect(paths).toContain("src/extra-ctl.ts");
});

test("extension reject: a reviewer REWORK of the extension reworks with reason, never BLOCKED", () => {
	const requested = ["src/extra-reject.ts"];
	for (const findings of [["the extra file needs a test\nEXTEND: src/extra-reject.ts"], ["needs a test"], []]) {
		let outcome: { rework: string } | { extra: string[] };
		try {
			outcome = mod.reviewExtensionOutcome({ verdict: "REWORK", requested, findings, noFindingsReason: "no-findings fallback" });
		} catch (error) {
			const message = error instanceof Error ? error.message : String(error);
			throw new Error(`REWORK threw ${message}; a REWORK is never BLOCKED`);
		}
		if (!("rework" in outcome)) throw new Error("expected a rework outcome");
		expect(outcome.rework.length).toBeGreaterThan(0);
	}
	// The empty-findings REWORK carries the fallback reason, never a refusal.
	const empty = mod.reviewExtensionOutcome({ verdict: "REWORK", requested, findings: [], noFindingsReason: "no-findings fallback" });
	if (!("rework" in empty)) throw new Error("expected a rework outcome");
	expect(empty.rework).toBe("no-findings fallback");
});

test("affected-tests selector protects both script and src paths", () => {
	const toml = readFileSync(fileURLToPath(new URL("../../config/high-risk-paths.toml", import.meta.url)), "utf8");
	const { gates, authority } = highRiskPatterns(toml);
	for (const path of ["scripts/affected-tests.ts", "src/affected-tests.ts"]) {
		expect(mod.PROTECTED_EXTENSION_PATTERNS).toContain(path);
		expect([...gates, ...authority]).toContain(path);
		let code: string | null = null;
		try {
			mod.resolveExtensionRequest([path], mod.parseExtensionPaths([`EXTEND: ${path}`]));
		} catch (error) {
			code = refusalCode(error);
		}
		expect(code).toBe("CANDIDATE_ESCAPES_PATHS");
	}
	const prepush = readFileSync(fileURLToPath(new URL("../../scripts/pre-push-gate.sh", import.meta.url)), "utf8");
	expect(prepush).toContain("src/affected-tests\\.ts");
	for (const file of ["src/land.ts", "src/land-reparent.ts", "src/pr.ts"])
		expect(readFileSync(fileURLToPath(new URL(`../../${file}`, import.meta.url)), "utf8")).toContain("src/affected-tests.ts");
});

test("extension protected: gate and release-control paths still escape", () => {
	// The committed high-risk list is exactly what no extension may cover.
	const toml = readFileSync(fileURLToPath(new URL("../../config/high-risk-paths.toml", import.meta.url)), "utf8");
	const { gates, authority } = highRiskPatterns(toml);
	expect([...mod.PROTECTED_EXTENSION_PATTERNS].sort()).toEqual([...gates, ...authority].sort());
	const judging = readJudgingFiles();
	expect(judging).toContain("scripts/fresh-gate.sh");
	expect(judging).toContain("scripts/suite-metrics.py");
	for (const gatePattern of ["scripts/fresh-gate.sh", "scripts/commit-preflight.*", "scripts/check-commit-*", "scripts/check-staged-*"]) {
		expect(mod.PROTECTED_EXTENSION_PATTERNS).toContain(gatePattern);
	}
	// Fresh-gate, every JUDGING_FILES member, the gate-only manifest and release-control files
	// escape even when both the builder and the reviewer name them.
	for (const protectedPath of [...judging, "scripts/gate-ci-only.tsv", "scripts/commit-preflight.sh", "scripts/check-commit-footprint.sh", "scripts/check-staged-imports.sh", "src/land.ts"]) {
		let code: string | null = null;
		try {
			mod.resolveExtensionRequest([protectedPath], [`EXTEND: ${protectedPath}`, protectedPath].flatMap((line) => mod.parseExtensionPaths([line])));
		} catch (error) {
			code = refusalCode(error);
		}
		expect(code).toBe("CANDIDATE_ESCAPES_PATHS");
		expect(mod.isProtectedExtensionPath(protectedPath)).toBe(true);
	}
	expect(mod.isProtectedExtensionPath("src/extra-ok.ts")).toBe(false);
});

test("extension cap: a fifth extra path ends CANDIDATE_EXTENSION_OVER_CAP", () => {
	const four = ["src/e1.ts", "src/e2.ts", "src/e3.ts", "src/e4.ts"];
	expect(mod.resolveExtensionRequest(four, four).extra).toEqual(four);
	const five = [...four, "src/e5.ts"];
	let code: string | null = null;
	try {
		mod.resolveExtensionRequest(five, five);
	} catch (error) {
		code = refusalCode(error);
	}
	expect(code).toBe("CANDIDATE_EXTENSION_OVER_CAP");
});

test("extension defer: a held extra path defers, holding nothing", async () => {
	// A Board shim whose reserve always refuses with another holder's conflict.
	const bindir = ownedTmp("paths-extend-kit").path;
	const kit = join(bindir, "omp-kit");
	writeFileSync(kit, "#!/bin/sh\nif [ \"$1\" = \"release\" ]; then exit 0; fi\necho \"RESERVATION_CONFLICT: src/extra-defer.ts is held by TestSeat-builder-other\" >&2\nexit 1\n");
	chmodSync(kit, 0o755);
	// A partial ledger is enough here: moveReservation only touches the reservation,
	// seat, repo, bead and events fields.
	const ledger = {
		reservation: { paths: [] as string[], released: true, holder: "seat" },
		seat: "seat",
		repo: bindir,
		bead: "ompkit-z576h",
		events: [] as string[],
	} as unknown as PipelineModule.PipelineLedger;
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
	env["PIPELINE_KIT"] = "omp-kit";
	env["PATH"] = `${bindir}:${process.env["PATH"] ?? "/usr/bin:/bin"}`;
	let persisted = 0;
	let caught: unknown = null;
	try {
		await mod.moveReservation(ledger, env, "seat", ["src/extra-defer.ts"], 10, () => {
			persisted += 1;
		}, "RESERVING");
	} catch (error) {
		caught = error;
	}
	// The refusal names another holder, so the run defers instead of ending terminal ...
	expect(caught instanceof mod.PipelineDeferral).toBe(true);
	const deferral: unknown = caught instanceof mod.PipelineDeferral ? caught.deferral : null;
	expect(deferral !== null && typeof deferral === "object" && "code" in deferral && deferral.code === "reservation").toBe(true);
	// ... holding nothing confirmed: the pending record is unconfirmed, and the
	// shim granted nothing (its reserve never succeeds).
	expect(ledger.reservation.pending).toBe(true);
	expect(ledger.reservation.released).toBe(false);
	expect(persisted).toBeGreaterThan(0);
});

test("extension incomplete: an APPROVE naming no EXTEND line ends REVIEWER_EXTENSION_INCOMPLETE", () => {
	for (const findings of [[], ["looks good, ship it"]]) {
		let code: string | null = null;
		try {
			mod.reviewExtensionOutcome({ verdict: "APPROVE", requested: ["src/extra-inc.ts"], findings, noFindingsReason: "" });
		} catch (error) {
			code = refusalCode(error);
		}
		expect(code).toBe("REVIEWER_EXTENSION_INCOMPLETE");
	}
});
