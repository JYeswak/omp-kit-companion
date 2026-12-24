// Coverage: src/runtime-contract.ts, src/planning-convert.ts, src/cli.ts
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { runFixture } from "./fixture-process.ts";
import { readPlanningAdmission } from "../../src/planning-convert.ts";
import {
	JOSHUA_DECISIONS_REL,
	LANGUAGE_EXTENSIONS,
	RUNTIME_CONTRACT_SCHEMA,
	checkPathsAgainstContract,
	checkPlanRuntimeContract,
	languageForPath,
	parseRuntimeContractFromPlan,
	patternMatches,
	validateRuntimeContract,
	type RuntimeContract,
	type RuntimeContractCheck,
} from "../../src/runtime-contract.ts";

afterAll(cleanupAllOwnedTmp);

const REPO_ROOT = resolve(import.meta.dir, "../..");
const CLOSET_PLAN = join(import.meta.dir, "../fixtures/runtime-contract/c2612a-plan.md");
const MISSION = "c2612a";

function fenced(contract: unknown): string {
	return "```json\n" + JSON.stringify(contract, null, 2) + "\n```\n";
}

function contract(overrides: Record<string, unknown> = {}): Record<string, unknown> {
	return {
		schema: RUNTIME_CONTRACT_SCHEMA,
		required_language: "rust",
		reason: "the owner requires memory-safe, cancel-correct Rust",
		async_required: true,
		required_runtime: "asupersync",
		unsafe_policy: "forbid-unsafe",
		owner_waiver_ref: null,
		allowed_other_languages: [
			{ language: "python", paths: ["tools/media/**", "tests/**"], reason: "measured media adapters and parity harness" },
		],
		...overrides,
	};
}

function ledgerRepo(rows: Record<string, unknown>[]): string {
	const root = ownedTmp("runtime-contract-ledger").path;
	mkdirSync(join(root, "decisions"), { recursive: true });
	writeFileSync(join(root, JOSHUA_DECISIONS_REL), rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
	return root;
}

test("the real c2612a-closet plan is refused at plan conversion", () => {
	const source = readFileSync(CLOSET_PLAN, "utf8");
	const check = checkPlanRuntimeContract(source, { repoRoot: REPO_ROOT, mission: MISSION, strict: true });
	expect(check.status).toBe("missing");
	expect(check.contract).toBeNull();
	expect(check.issues.map((entry) => entry.code)).toContain("RUNTIME_CONTRACT_MISSING");
	expect(check.issues[0]!.fix).toContain(RUNTIME_CONTRACT_SCHEMA);
	expect(check.issues[0]!.fix).toContain('"required_language": "rust"');
});

test("the real c2612a-closet plan is refused by the convert command before any bead is made", () => {
	const scratch = ownedTmp("runtime-contract-convert").path;
	const result = runFixture([process.execPath, join(REPO_ROOT, "src/cli.ts"), "planning", "convert", "--plan", CLOSET_PLAN, "--mission", MISSION, "--dry-run", "--db", join(scratch, "db"), "--json"], {
		cwd: REPO_ROOT,
		env: { ...process.env, TMPDIR: scratch, TMP: scratch, TEMP: scratch },
		label: "runtime-contract-convert",
	});
	expect(result.rc).toBe(1);
	const report = JSON.parse(new TextDecoder().decode(result.stdout)) as { data: { overall: string; item_findings: { code: string }[] } };
	expect(report.data.overall).toBe("REFUSED");
	expect(report.data.item_findings[0]!.code).toBe("RUNTIME_CONTRACT_MISSING");
});

test("a Rust/asupersync foundations block parses and validates, including under foundations", () => {
	const direct = checkPlanRuntimeContract(fenced(contract()), { repoRoot: REPO_ROOT, mission: MISSION, strict: true });
	expect(direct.status).toBe("valid");
	expect(direct.block_sha256).toMatch(/^[a-f0-9]{64}$/);
	expect(direct.block_line).toBe(1);
	expect(direct.contract?.required_runtime).toBe("asupersync");
	const nested = checkPlanRuntimeContract(fenced({ foundations: contract() }), { repoRoot: REPO_ROOT, mission: MISSION, strict: true });
	expect(nested.status).toBe("valid");
	expect(parseRuntimeContractFromPlan(fenced(contract()))?.raw.required_language).toBe("rust");
});

test("a missing language line or reason is a refusal, never an unspecified default", () => {
	const missingLanguage = validateRuntimeContract(contract({ required_language: undefined }), { repoRoot: REPO_ROOT, mission: MISSION });
	expect(missingLanguage.status).toBe("invalid");
	expect(missingLanguage.issues.map((entry) => entry.code)).toContain("RUNTIME_CONTRACT_LANGUAGE_MISSING");
	const missingReason = validateRuntimeContract(contract({ reason: "" }), { repoRoot: REPO_ROOT, mission: MISSION });
	expect(missingReason.issues.map((entry) => entry.code)).toContain("RUNTIME_CONTRACT_REASON_MISSING");
});

test("a non-Rust language needs a Joshua decision id recorded in the ledger and naming this project", () => {
	const missingWaiver = validateRuntimeContract(contract({ required_language: "python", allowed_other_languages: [] }), { repoRoot: REPO_ROOT, mission: MISSION });
	expect(missingWaiver.issues.map((entry) => entry.code)).toContain("RUNTIME_CONTRACT_EXCEPTION_INVALID");
	const recorded = ledgerRepo([{ id: "J-2026-12-19-73", text: "c2612a uses Rust with asupersync unless exempted" }]);
	const accepted = validateRuntimeContract(contract({ required_language: "python", owner_waiver_ref: "J-2026-12-19-73", allowed_other_languages: [] }), { repoRoot: recorded, mission: MISSION });
	expect(accepted.status).toBe("valid");
	expect(accepted.warnings.join(" ")).toContain("J-2026-12-19-73");
	const absent = ledgerRepo([{ id: "J-2026-12-19-74", text: "c2612a uses Rust" }]);
	const notRecorded = validateRuntimeContract(contract({ required_language: "python", owner_waiver_ref: "J-2026-12-19-73", allowed_other_languages: [] }), { repoRoot: absent, mission: MISSION });
	expect(notRecorded.issues.map((entry) => entry.code)).toContain("RUNTIME_CONTRACT_EXCEPTION_NOT_IN_LEDGER");
	const unscoped = ledgerRepo([{ id: "J-2026-12-19-73", text: "another project may use Python" }]);
	const wrongScope = validateRuntimeContract(contract({ required_language: "python", owner_waiver_ref: "J-2026-12-19-73", allowed_other_languages: [] }), { repoRoot: unscoped, mission: MISSION });
	expect(wrongScope.issues.map((entry) => entry.code)).toContain("RUNTIME_CONTRACT_EXCEPTION_UNSCOPED");
	const malformed = validateRuntimeContract(contract({ required_language: "python", owner_waiver_ref: "because I said so", allowed_other_languages: [] }), { repoRoot: REPO_ROOT, mission: MISSION });
	expect(malformed.issues.map((entry) => entry.code)).toContain("RUNTIME_CONTRACT_EXCEPTION_INVALID");
	const standing = ledgerRepo([{ decision_id: "J-2026-12-14-22", decision: "standing: every project uses Rust with asupersync" }]);
	const standingAccepted = validateRuntimeContract(contract({ required_language: "python", owner_waiver_ref: "J-2026-12-14-22", allowed_other_languages: [] }), { repoRoot: standing, mission: MISSION });
	expect(standingAccepted.status).toBe("valid");
});

test("async is an explicit yes/no: true demands asupersync and false records no async", () => {
	const missing = validateRuntimeContract(contract({ async_required: undefined }), { repoRoot: REPO_ROOT, mission: MISSION });
	expect(missing.issues.map((entry) => entry.code)).toContain("RUNTIME_CONTRACT_ASYNC_MISSING");
	const wrongRuntime = validateRuntimeContract(contract({ required_runtime: "tokio" }), { repoRoot: REPO_ROOT, mission: MISSION });
	expect(wrongRuntime.issues.map((entry) => entry.code)).toContain("RUNTIME_CONTRACT_RUNTIME_REQUIRED");
	const synchronous = validateRuntimeContract(contract({ async_required: false, required_runtime: "none" }), { repoRoot: REPO_ROOT, mission: MISSION });
	expect(synchronous.status).toBe("valid");
	const contradiction = validateRuntimeContract(contract({ async_required: false }), { repoRoot: REPO_ROOT, mission: MISSION });
	expect(contradiction.issues.map((entry) => entry.code)).toContain("RUNTIME_CONTRACT_RUNTIME_CONTRADICTION");
});

test("allowed other languages are table-known, relative, reasoned and not the required language", () => {
	const unknown = validateRuntimeContract(contract({ allowed_other_languages: [{ language: "cobol", paths: ["tools/**"], reason: "x" }] }), { repoRoot: REPO_ROOT, mission: MISSION });
	expect(unknown.issues.map((entry) => entry.code)).toContain("RUNTIME_CONTRACT_ALLOWED_LANGUAGE_INVALID");
	const absolute = validateRuntimeContract(contract({ allowed_other_languages: [{ language: "python", paths: ["/etc/**"], reason: "x" }] }), { repoRoot: REPO_ROOT, mission: MISSION });
	expect(absolute.issues.map((entry) => entry.code)).toContain("RUNTIME_CONTRACT_ALLOWED_PATH_INVALID");
	const escaping = validateRuntimeContract(contract({ allowed_other_languages: [{ language: "python", paths: ["tools/../../**"], reason: "x" }] }), { repoRoot: REPO_ROOT, mission: MISSION });
	expect(escaping.issues.map((entry) => entry.code)).toContain("RUNTIME_CONTRACT_ALLOWED_PATH_INVALID");
	const noReason = validateRuntimeContract(contract({ allowed_other_languages: [{ language: "python", paths: ["tools/**"], reason: "" }] }), { repoRoot: REPO_ROOT, mission: MISSION });
	expect(noReason.issues.map((entry) => entry.code)).toContain("RUNTIME_CONTRACT_ALLOWED_REASON_MISSING");
	const redundant = validateRuntimeContract(contract({ allowed_other_languages: [{ language: "rust", paths: ["tools/**"], reason: "x" }] }), { repoRoot: REPO_ROOT, mission: MISSION });
	expect(redundant.issues.map((entry) => entry.code)).toContain("RUNTIME_CONTRACT_ALLOWED_LANGUAGE_REDUNDANT");
});

test("the shared matcher accepts the required language and allowed paths, and refuses others with the exact fix line", () => {
	const checked = checkPlanRuntimeContract(fenced(contract()), { repoRoot: REPO_ROOT, mission: MISSION, strict: true });
	const runtime = checked.contract as RuntimeContract;
	const allowed = checkPathsAgainstContract(runtime, ["crates/core/src/lib.rs", "tools/media/adapter.py", "tests/parity/run.py", "README.md"]);
	expect(allowed.violations).toEqual([]);
	const refused = checkPathsAgainstContract(runtime, ["tools/house.py", "web/app.ts"]);
	expect(refused.violations.map((entry) => entry.path)).toEqual(["tools/house.py", "web/app.ts"]);
	expect(refused.violations[0]!.fix).toContain("BLOCKED:runtime-contract");
	expect(refused.violations[0]!.fix).toContain("tools/house.py");
	expect(refused.violations[0]!.fix).toContain('"language": "python"');
	expect(refused.violations[0]!.fix).toContain('"paths": ["tools/**"]');
});

test("the matcher budget is one second and an over-budget check is typed, not silent", () => {
	const runtime = validateRuntimeContract(contract(), { repoRoot: REPO_ROOT, mission: MISSION }).contract as RuntimeContract;
	let reads = 0;
	const clock = () => (reads++ === 0 ? 0 : 2000);
	const over = checkPathsAgainstContract(runtime, ["src/lib.rs"], { now: clock });
	expect(over.budget_exceeded).toBe(true);
	let ticks = 0;
	const fastClock = () => (ticks++ === 0 ? 0 : 1);
	const within = checkPathsAgainstContract(runtime, ["src/lib.rs"], { now: fastClock });
	expect(within.budget_exceeded).toBe(false);
});

test("plan admission refuses an invalid runtime contract with its issues", () => {
	const scratch = ownedTmp("runtime-contract-admit-invalid").path;
	const planPath = join(scratch, "PLAN.md");
	writeFileSync(planPath, fenced(contract({ required_language: "" })));
	const result = readPlanningAdmission({ planPath, mission: "admitmission", trackerRoot: join(scratch, "tracker"), allowedRoot: scratch, actor: "AdmitActor" });
	expect(result.verdict).toBe("FAIL");
	expect(result.diagnostics.map((entry) => entry.code)).toContain("RUNTIME_CONTRACT_LANGUAGE_MISSING");
});

test("plan admission records the transition warning when the runtime contract is missing", () => {
	const scratch = ownedTmp("runtime-contract-admit-missing").path;
	const planPath = join(scratch, "PLAN.md");
	writeFileSync(planPath, "```text\n### admit-task — Admission fixture\n type: task   priority: 1\n labels: plan:admitmission, mission:admitmission\n depends-on: (none)\n existing: (new)\n discovered-from: runtime-contract-test\n WHAT: (a) admit-task is used for the admission warning.\n WHY: The admission path must record the transition warning.\n OUTPUT: result\n ORACLE: oracle.sh\n INPUT: (none)\n ACCEPTANCE:\n - [a] control: `sh oracle.sh` -> rc 0\n - [a] Planted negative: `sh oracle.sh bad` -> rc 1\n NO-CLAIM: test fixture only.\n```\n");
	const result = readPlanningAdmission({ planPath, mission: "admitmission", trackerRoot: join(scratch, "tracker"), allowedRoot: scratch, actor: "AdmitActor" });
	expect(result.verdict).toBe("FAIL");
	expect(result.diagnostics.map((entry) => entry.code)).toContain("RUNTIME_CONTRACT_TRANSITION");
});

test("one shared extension table drives language detection and path patterns", () => {
	expect(languageForPath("crates/core/src/lib.rs")).toBe("rust");
	expect(languageForPath("tools/house.py")).toBe("python");
	expect(languageForPath("web/ui.tsx")).toBe("typescript");
	expect(languageForPath("docs/README.md")).toBeNull();
	expect(LANGUAGE_EXTENSIONS.rust).toEqual([".rs"]);
	expect(patternMatches("tools/media/**", "tools/media/deep/adapter.py")).toBe(true);
	expect(patternMatches("tools/media/**", "tools/other/adapter.py")).toBe(false);
	expect(patternMatches("tests/*.py", "tests/one.py")).toBe(true);
	expect(patternMatches("tests/*.py", "tests/deep/one.py")).toBe(false);
});
