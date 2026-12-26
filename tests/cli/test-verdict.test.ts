import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { chmodSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { diagnose } from "../../src/diagnostics.ts";
import { join } from "node:path";
import type { FullTestReport } from "../../src/full-test-runner.ts";
import type { Finding } from "../../src/diagnostics.ts";
import { judgeKitPostcheck, runKitPostcheck } from "../../src/kit-update.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import type { FastTestReport } from "../../src/test-runner.ts";
import type { TestNotJudged, TestVerdict } from "../../src/test-verdict.ts";

type TestVerdictModule = {
	bundledTestVerdict: (report: FastTestReport | FullTestReport, options?: { postcheck?: boolean }) => {
		overall: "PASS" | "FAIL" | "BLOCKED" | "UNVERIFIED";
		unprovable: Array<{ component: string; status: "UNVERIFIED" | "NOT_RUN"; reason: string }>;
		diagnostic_blockers: string[];
		not_judged?: TestNotJudged[];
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
	const noProject = bundledTestVerdict(fastReport("PASS", diagnostics({
		project_rules: finding("project_rules", "UNVERIFIED", "No project was selected for shadow inspection"),
	})));
	expect(noProject.overall).toBe("PASS");
	expect(noProject.unprovable.map((entry) => entry.component)).toEqual(["effective_profile", "project_rules"]);
	const unsafeProject = bundledTestVerdict(fullReport("PASS", diagnostics({
		project_rules: finding("project_rules", "UNVERIFIED", "Selected project is missing; shadows were not inspected"),
	})));
	expect(unsafeProject.overall).toBe("UNVERIFIED");
	expect(unsafeProject.diagnostic_blockers).toEqual(["project_rules:UNVERIFIED"]);
});

test("VERDICTOVERALL1 control: unknown diagnostic blocks PASS and is not listed as unprovable", () => {
	const verdict = bundledTestVerdict(fullReport("PASS", diagnostics({
		installed_rules: finding("installed_rules", "UNVERIFIED", "Installed rule hashes were not verified"),
	})));
	expect(verdict.overall).toBe("UNVERIFIED");
	expect(verdict.unprovable.map((entry) => entry.component)).toEqual(["effective_profile"]);
	expect(verdict.diagnostic_blockers).toEqual(["installed_rules:UNVERIFIED"]);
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
	expect(releaseAcceptsTestVerdict({ overall: "PASS", unprovable: [{ component: "installed_rules", status: "UNVERIFIED", reason: "not inspected" }] }))
		.toMatchObject({ ok: false, reason: expect.stringContaining("unknown unprovable") });
	expect(releaseAcceptsTestVerdict({ overall: "PASS" })).toMatchObject({ ok: false, reason: expect.stringContaining("no unprovable set") });
	expect(releaseAcceptsTestVerdict({ overall: "PASS", unprovable: [{ component: "effective_profile", status: "UNVERIFIED", reason: "" }] }))
		.toMatchObject({ ok: false, reason: expect.stringContaining("no reason") });
	expect(releaseAcceptsTestVerdict({ overall: "PASS", unprovable: [{ component: "effective_profile", status: "FAIL", reason: "bad" }] }))
		.toMatchObject({ ok: false, reason: expect.stringContaining("invalid status") });
	expect(releaseAcceptsTestVerdict({ overall: "PASS", unprovable: [{ component: "constructor", status: "UNVERIFIED", reason: "prototype" }] }))
		.toMatchObject({ ok: false, reason: expect.stringContaining("unknown unprovable") });
	expect(releaseAcceptsTestVerdict({ overall: "PASS", unprovable: [{ component: "project_rules", status: "UNVERIFIED", reason: "No project was selected for shadow inspection" }] }))
		.toEqual({ ok: true });
	expect(releaseAcceptsTestVerdict({ overall: "PASS", unprovable: [{ component: "project_rules", status: "UNVERIFIED", reason: "Selected project is missing; shadows were not inspected" }] }))
		.toMatchObject({ ok: false, reason: expect.stringContaining("no-project reason") });
	expect(releaseAcceptsTestVerdict({ overall: "FAIL", unprovable: known }).ok).toBe(false);
});

test("VERDICTOVERALL1 postcheck: PASS requires matching overall PASS and known unprovable set", async () => {
	const owned = ownedTmp("verdict-postcheck");
	try {
		const executablePath = join(owned.path, "candidate");
		const report = {
			status: "PASS", exitCode: 0, failures: [],
			fast: { status: "PASS", proofs: { G1_registration: { status: "PASS" }, G2_payload: { status: "PASS" }, G3_quiet_prefix: { status: "PASS" } } },
			props: {},
			stages: { manifest: { status: "PASS" } },
			proofs: { G4_live: { status: "PASS" } },
			snapshots: { home: { changed_paths: [] }, project: { changed_paths: [] } },
			omp_version: "1.2.3",
		};
		const candidate = (data: unknown) => {
			writeFileSync(executablePath, `#!/bin/sh\nprintf '%s\\n' '${JSON.stringify({ data }).replaceAll("'", "'\\''")}'\nexit 0\n`);
			chmodSync(executablePath, 0o755);
		};
		const invocation = { executablePath, home: owned.path, stateRoot: join(owned.path, "state") };
		candidate({ overall: "UNVERIFIED", diagnostic_blockers: ["project_rules:UNVERIFIED"], test: report });
		await expect(runKitPostcheck(invocation)).rejects.toThrow("KIT_POSTCHECK_REPORT_INVALID");
		candidate({ overall: "PASS", unprovable: [{ component: "effective_profile", status: "UNVERIFIED", reason: "on-disk settings" }], test: report });
		expect(await runKitPostcheck(invocation)).toEqual(report);
		candidate({ overall: "PASS", unprovable: [{ component: "installed_rules", status: "UNVERIFIED", reason: "not inspected" }], test: report });
		await expect(runKitPostcheck(invocation)).rejects.toThrow("KIT_POSTCHECK_REPORT_INVALID");
	} finally {
		owned.cleanup();
	}
});

// POSTCHECKRULES1: signed journey 51934929346 and its local replay failed 0.2.227 -> 0.2.228 with
// KIT_POSTCHECK_REPORT_INVALID cause verdict.overall: before relink a real home holds the previous
// release's rules (some byte-identical, some edited by the user), so installed_rules is DEGRADED,
// overall UNVERIFIED, and the installed 0.2.227 judge refuses it. runKitPostcheck here is that judge:
// src/kit-update.ts is byte-identical to v0.2.227, and an updater always runs its own installed copy.
test("POSTCHECKRULES1: the 0.2.227 judge accepts a postcheck whose only finding is pre-relink rule drift, named not judged", async () => {
	const owned = ownedTmp("verdict-postcheck-rules");
	try {
		const executablePath = join(owned.path, "candidate");
		const invocation = { executablePath, home: owned.path, stateRoot: join(owned.path, "state") };
		const serve = (verdict: TestVerdict, report: FullTestReport) => {
			const test = { ...report, failures: report.status === "PASS" ? [] : ["manifest"],
				fast: { ...report.fast, proofs: { G1_registration: { status: "PASS" }, G2_payload: { status: "PASS" }, G3_quiet_prefix: { status: "PASS" } } },
				stages: { manifest: { status: report.status === "PASS" ? "PASS" : "FAIL" } }, proofs: { G4_live: { status: "PASS" } },
				snapshots: { home: { changed_paths: [] }, project: { changed_paths: [] } }, omp_version: "1.2.3" };
			const data = { overall: verdict.overall, unprovable: verdict.unprovable,
				...(verdict.diagnostic_blockers.length ? { diagnostic_blockers: verdict.diagnostic_blockers } : {}),
				...(verdict.not_judged?.length ? { not_judged: verdict.not_judged } : {}), test };
			writeFileSync(executablePath, `#!/bin/sh\nprintf '%s\\n' '${JSON.stringify({ data }).replaceAll("'", "'\\''")}'\nexit ${report.exitCode}\n`);
			chmodSync(executablePath, 0o755);
		};
		const drift = { ...finding("installed_rules", "DEGRADED", "Installed rule bytes differ from the release"),
			evidence: { drifted: ["kit-no-gh-poll"], missing: ["kit-test-skip"], matching: ["bash-capped-git-status"], unsafe: [], owned: [], ownershipDrift: [], ownership: "UNVERIFIED", expected: 3 } };
		const passing = fullReport("PASS", diagnostics({ installed_rules: drift }));

		const postcheck = bundledTestVerdict(passing, { postcheck: true });
		expect(postcheck.overall).toBe("PASS");
		expect(postcheck.diagnostic_blockers).toEqual([]);
		expect(postcheck.not_judged).toEqual([{ component: "installed_rules", status: "DEGRADED",
			reason: "not judged before relink: Installed rule bytes differ from the release; the update applies the release's rules after this check and lists kept edits under manifest.skipped" }]);
		serve(postcheck, passing);
		expect((await runKitPostcheck(invocation)).status).toBe("PASS");

		// Control, the journey's failure: outside the postcheck profile the drift still blocks, and the judge refuses it.
		const plain = bundledTestVerdict(passing);
		expect(plain.overall).toBe("UNVERIFIED");
		expect(plain.diagnostic_blockers).toEqual(["installed_rules:DEGRADED"]);
		expect(plain.not_judged).toBeUndefined();
		serve(plain, passing);
		await expect(runKitPostcheck(invocation)).rejects.toThrow("KIT_POSTCHECK_REPORT_INVALID");

		// An unsafe rule path is still judged in the postcheck and refused.
		const unsafe = { ...drift, reason: "Installed rule path is unsafe or unreadable", evidence: { ...drift.evidence, unsafe: ["kit-no-verify"] } };
		const unsafeVerdict = bundledTestVerdict(fullReport("PASS", diagnostics({ installed_rules: unsafe })), { postcheck: true });
		expect(unsafeVerdict.diagnostic_blockers).toEqual(["installed_rules:DEGRADED"]);
		serve(unsafeVerdict, fullReport("PASS", diagnostics({ installed_rules: unsafe })));
		await expect(runKitPostcheck(invocation)).rejects.toThrow("KIT_POSTCHECK_REPORT_INVALID");

		// A broken release is still not accepted by the update: its FAIL report is read, then judged FAILED.
		const broken = fullReport("FAIL", diagnostics({ installed_rules: drift }));
		const brokenVerdict = bundledTestVerdict(broken, { postcheck: true });
		expect(brokenVerdict.overall).toBe("FAIL");
		serve(brokenVerdict, broken);
		const brokenReport = await runKitPostcheck(invocation);
		expect(judgeKitPostcheck(brokenReport, { identityKnown: true, changed: false }).status).not.toBe("PASS");
	} finally {
		owned.cleanup();
	}
});

// The judge under test is selectable so the same test can run against the v0.2.227 tag's own
// src/kit-update.ts (`KIT_UPDATE_MODULE=<export>/src/kit-update.ts`); the default is the in-tree copy.
// Runtime-selected on purpose: a static import cannot point at the tag export.
type KitUpdateJudge = { runKitPostcheck: typeof runKitPostcheck };
const judgeModule = await import(process.env.KIT_UPDATE_MODULE ?? "../../src/kit-update.ts") as KitUpdateJudge;

// POSTCHECKRULES1, a real-shaped home (PR 1707 review): ~/.agents/rules holds the previous release's
// rules (one byte-identical, one stale, one edited, one new rule missing) and two OMP profiles link
// the plugin to the previous release. Before relink the producer reports installed_rules from the
// plugin links (source profile_plugins), every rule STALE or MISSING.
test("POSTCHECKRULES1: a home with edited rules and two profile plugin links to the previous release passes the 0.2.227 judge", async () => {
	const owned = ownedTmp("verdict-postcheck-home");
	try {
		const release = (dir: string, version: string, rules: Record<string, string>) => {
			mkdirSync(join(dir, "rules"), { recursive: true });
			mkdirSync(join(dir, "retired"));
			mkdirSync(join(dir, "extensions"));
			writeFileSync(join(dir, "package.json"), JSON.stringify({ name: "omp-kit-companion", version }));
			for (const [name, text] of Object.entries(rules)) writeFileSync(join(dir, "rules", `${name}.md`), text);
			writeFileSync(join(dir, "MANIFEST.tsv"), `name\tsha256\tclass\tpack\n${Object.entries(rules).map(([name, text]) => `${name}\t${createHash("sha256").update(text).digest("hex")}\ttripwire\tabc1234`).join("\n")}\n`);
		};
		const previous = join(owned.path, "releases", "0.2.227");
		const root = join(owned.path, "releases", "0.2.228");
		release(previous, "0.2.227", { "rule-a": "# A v1\n", "rule-b": "# B\n", "rule-c": "# C v1\n" });
		release(root, "0.2.228", { "rule-a": "# A v2\n", "rule-b": "# B\n", "rule-c": "# C v2\n", "rule-d": "# D\n" });
		const home = join(owned.path, "home");
		mkdirSync(join(home, ".agents", "rules"), { recursive: true });
		writeFileSync(join(home, ".agents", "rules", "rule-a.md"), "# A v1\n");
		writeFileSync(join(home, ".agents", "rules", "rule-b.md"), "# B\n");
		writeFileSync(join(home, ".agents", "rules", "rule-c.md"), "# C v1, edited here\n");
		const link = (segments: string[]) => {
			const dir = join(home, ".omp", ...segments, "plugins", "node_modules");
			mkdirSync(dir, { recursive: true });
			symlinkSync(previous, join(dir, "omp-kit-companion"));
		};
		link([]);
		mkdirSync(join(home, ".omp", "profiles", "claude", "agent"), { recursive: true });
		link(["profiles", "claude"]);

		const installed = (await diagnose({ root, home, scope: "installed_rules" })).find(row => row.component === "installed_rules")!;
		expect(installed.status).toBe("DEGRADED");
		expect(installed.evidence?.source).toBe("profile_plugins");
		expect(installed.reason).toContain("plugin version 0.2.227 differs from release 0.2.228");

		const executablePath = join(owned.path, "candidate");
		const invocation = { executablePath, home, stateRoot: join(owned.path, "state") };
		const serve = (verdict: TestVerdict) => {
			const report = fullReport("PASS", diagnostics({ installed_rules: installed }));
			const test = { ...report, failures: [], fast: { ...report.fast, proofs: { G1_registration: { status: "PASS" }, G2_payload: { status: "PASS" }, G3_quiet_prefix: { status: "PASS" } } },
				stages: { manifest: { status: "PASS" } }, proofs: { G4_live: { status: "PASS" } },
				snapshots: { home: { changed_paths: [] }, project: { changed_paths: [] } }, omp_version: "1.2.3" };
			const data = { overall: verdict.overall, unprovable: verdict.unprovable,
				...(verdict.diagnostic_blockers.length ? { diagnostic_blockers: verdict.diagnostic_blockers } : {}),
				...(verdict.not_judged?.length ? { not_judged: verdict.not_judged } : {}), test };
			writeFileSync(executablePath, `#!/bin/sh\nprintf '%s\\n' '${JSON.stringify({ data }).replaceAll("'", "'\\''")}'\nexit 0\n`);
			chmodSync(executablePath, 0o755);
		};
		const report = fullReport("PASS", diagnostics({ installed_rules: installed }));

		const postcheck = bundledTestVerdict(report, { postcheck: true });
		expect(postcheck.overall).toBe("PASS");
		expect(postcheck.not_judged?.map(row => row.component)).toEqual(["installed_rules"]);
		serve(postcheck);
		expect((await judgeModule.runKitPostcheck(invocation)).status).toBe("PASS");

		// Control: the same home without the fold is the failure every profiled home hit.
		serve(bundledTestVerdict(report));
		await expect(judgeModule.runKitPostcheck(invocation)).rejects.toThrow("KIT_POSTCHECK_REPORT_INVALID");

		// An unreadable plugin version stays judged: the claude profile's link loses its package.json.
		const unreadable = join(owned.path, "releases", "unreadable");
		release(unreadable, "0.2.227", { "rule-a": "# A v1\n", "rule-b": "# B\n", "rule-c": "# C v1\n" });
		writeFileSync(join(unreadable, "package.json"), "{}");
		const claudeLink = join(home, ".omp", "profiles", "claude", "plugins", "node_modules", "omp-kit-companion");
		rmSync(claudeLink);
		symlinkSync(unreadable, claudeLink);
		const uncertain = (await diagnose({ root, home, scope: "installed_rules" })).find(row => row.component === "installed_rules")!;
		expect(uncertain.status).toBe("DEGRADED");
		const held = bundledTestVerdict(fullReport("PASS", diagnostics({ installed_rules: uncertain })), { postcheck: true });
		expect(held.overall).toBe("UNVERIFIED");
		expect(held.diagnostic_blockers).toEqual(["installed_rules:DEGRADED"]);
	} finally {
		owned.cleanup();
	}
});
