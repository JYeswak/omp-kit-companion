import { expect, test } from "bun:test";
import type { FullTestReport } from "../../src/full-test-runner.ts";
import type { Finding } from "../../src/diagnostics.ts";
import type { FastTestReport } from "../../src/test-runner.ts";

type TestVerdictModule = {
	bundledTestVerdict: (report: FastTestReport | FullTestReport) => {
		overall: "PASS" | "FAIL" | "BLOCKED" | "UNVERIFIED";
		unprovable: Array<{ component: string; status: "UNVERIFIED" | "NOT_RUN"; reason: string }>;
		diagnostic_blockers: string[];
	};
	releaseAcceptsTestVerdict: (value: unknown) => { ok: boolean; reason?: string };
};
const verdictModulePath = process.env.TEST_VERDICT_MODULE ?? "../../src/test-verdict.ts";
// Runtime-selected module seam for scripts/plant-parent.sh: the parent has no test-verdict module.
const verdictModule = await import(verdictModulePath) as TestVerdictModule;
const { bundledTestVerdict, releaseAcceptsTestVerdict } = verdictModule;

function finding(component: string, status: Finding["status"], reason = `${component} is ${status}`): Finding {
	return { component, status, reason, recommended_action: "none" };
}

function diagnostics(overrides: Partial<Record<keyof FastTestReport["diagnostics"], Finding>> = {}): FastTestReport["diagnostics"] {
	return {
		kit: finding("kit", "OK"),
		manifest: finding("manifest", "OK"),
		omp: finding("omp", "OK"),
		installed_rules: finding("installed_rules", "OK"),
		project_rules: finding("project_rules", "OK"),
		effective_profile: finding("effective_profile", "UNVERIFIED", "On-disk settings cannot prove OMP effective values, runtime overlays or activation"),
		...overrides,
	};
}

function fastReport(status: FastTestReport["status"], rows = diagnostics()): FastTestReport {
	return { status, exitCode: status === "PASS" ? 0 : status === "FAIL" ? 1 : 3, diagnostics: rows } as unknown as FastTestReport;
}

function fullReport(status: FullTestReport["status"], rows = diagnostics()): FullTestReport {
	return { status, exitCode: status === "PASS" ? 0 : status === "FAIL" ? 1 : 3, fast: fastReport("PASS", rows) } as unknown as FullTestReport;
}

test("VERDICTOVERALL1 control: full report with only effective_profile unprovable reports PASS and lists it", () => {
	const verdict = bundledTestVerdict(fullReport("PASS"));
	expect(verdict.overall).toBe("PASS");
	expect(verdict.diagnostic_blockers).toEqual([]);
	expect(verdict.unprovable).toEqual([{
		component: "effective_profile",
		status: "UNVERIFIED",
		reason: "On-disk settings cannot prove OMP effective values, runtime overlays or activation",
	}]);
	expect(bundledTestVerdict(fastReport("PASS")).overall).toBe("PASS");
	expect(releaseAcceptsTestVerdict({
		overall: verdict.overall,
		unprovable: verdict.unprovable,
	})).toEqual({ ok: true });
});

test("VERDICTOVERALL1 control: unknown diagnostic blocks PASS and is not listed as unprovable", () => {
	const verdict = bundledTestVerdict(fullReport("PASS", diagnostics({
		project_rules: finding("project_rules", "UNVERIFIED", "No project was selected for shadow inspection"),
	})));
	expect(verdict.overall).toBe("UNVERIFIED");
	expect(verdict.unprovable.map((entry) => entry.component)).toEqual(["effective_profile"]);
	expect(verdict.diagnostic_blockers).toEqual(["project_rules:UNVERIFIED"]);
	expect(releaseAcceptsTestVerdict({ overall: verdict.overall, unprovable: verdict.unprovable }).ok).toBe(false);
});

test("VERDICTOVERALL1 control: producer failure stays FAIL and never lists the failing producer as unprovable", () => {
	const failed = bundledTestVerdict(fullReport("FAIL", diagnostics({
		kit: finding("kit", "FAIL", "ttsr-harness --gate-json producer exited 1"),
	})));
	expect(failed.overall).toBe("FAIL");
	expect(failed.unprovable.map((entry) => entry.component)).toEqual(["effective_profile"]);
	expect(failed.diagnostic_blockers).toContain("kit:FAIL");
	expect(releaseAcceptsTestVerdict({ overall: failed.overall, unprovable: failed.unprovable }).ok).toBe(false);
	expect(bundledTestVerdict(fastReport("PASS", diagnostics({
		kit: finding("kit", "FAIL", "producer failed"),
	})))).toMatchObject({ overall: "UNVERIFIED", diagnostic_blockers: ["kit:FAIL"] });
});

test("VERDICTOVERALL1 control: release reader accepts known unprovable set and refuses unknown or malformed ones", () => {
	const known = ["effective_profile"].map((component) => ({ component, status: "UNVERIFIED", reason: "on-disk settings cannot prove effective values" }));
	expect(releaseAcceptsTestVerdict({ overall: "PASS", unprovable: known })).toEqual({ ok: true });
	expect(releaseAcceptsTestVerdict({ overall: "PASS", unprovable: [] })).toEqual({ ok: true });
	expect(releaseAcceptsTestVerdict({ overall: "PASS", unprovable: [{ component: "project_rules", status: "UNVERIFIED", reason: "no project" }] }))
		.toMatchObject({ ok: false, reason: expect.stringContaining("unknown unprovable") });
	expect(releaseAcceptsTestVerdict({ overall: "PASS" })).toMatchObject({ ok: false, reason: expect.stringContaining("no unprovable set") });
	expect(releaseAcceptsTestVerdict({ overall: "PASS", unprovable: [{ component: "effective_profile", status: "UNVERIFIED", reason: "" }] }))
		.toMatchObject({ ok: false, reason: expect.stringContaining("no reason") });
	expect(releaseAcceptsTestVerdict({ overall: "PASS", unprovable: [{ component: "effective_profile", status: "FAIL", reason: "bad" }] }))
		.toMatchObject({ ok: false, reason: expect.stringContaining("invalid status") });
	expect(releaseAcceptsTestVerdict({ overall: "PASS", unprovable: [{ component: "constructor", status: "UNVERIFIED", reason: "prototype" }] }))
		.toMatchObject({ ok: false, reason: expect.stringContaining("unknown unprovable") });
	expect(releaseAcceptsTestVerdict({ overall: "FAIL", unprovable: known }).ok).toBe(false);
});
