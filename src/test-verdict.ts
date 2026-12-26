import type { Finding } from "./diagnostics.ts";
import type { FullTestReport } from "./full-test-runner.ts";
import type { FastTestReport } from "./test-runner.ts";

/**
 * VERDICTOVERALL1 (ompkit-avw7e): read-only diagnostics that no on-disk
 * inspection can ever prove for the current machine/install. They stay
 * listed beside the test verdict instead of poisoning overall PASS.
 */
export const KNOWN_UNPROVABLE_DIAGNOSTICS: Readonly<Record<string, string>> = Object.freeze({
	effective_profile: "On-disk settings cannot prove OMP effective values, runtime overlays or activation",
	project_rules: "Project shadows are not inspected when no project is selected",
});

export type TestUnprovable = {
	component: string;
	status: "UNVERIFIED" | "NOT_RUN";
	reason: string;
};

export type TestVerdictOverall = "PASS" | "FAIL" | "BLOCKED" | "UNVERIFIED";

/** A finding the kit-update postcheck reports but does not judge, with the words saying why. */
export type TestNotJudged = {
	component: string;
	status: Finding["status"];
	reason: string;
};

export type TestVerdict = {
	overall: TestVerdictOverall;
	unprovable: TestUnprovable[];
	diagnostic_blockers: string[];
	/** Postcheck profile only; absent otherwise. Installed releases ignore this field. */
	not_judged?: TestNotJudged[];
};

/**
 * POSTCHECKRULES1: the kit-update postcheck runs the new release before `update` applies its rules
 * (applyActivationManifest), so the installed rule bytes still belong to the previous release or to
 * the user. Their drift is reported, not judged; a failed rule apply after it fails the update, and
 * `omp-kit test` and `doctor` judge the rules. An unsafe or unreadable rule path, or an unsafe
 * ownership record, still blocks the postcheck. In a home with profile plugin links the finding
 * comes from the links instead (source profile_plugins): before relink they still point at the
 * previous release, so its rules are STALE or MISSING; an unreadable link, rule or inventory stays
 * judged.
 */
function isPreApplyRuleDrift(component: string, finding: Finding): boolean {
	if (component !== "installed_rules" || finding.status !== "DEGRADED") return false;
	const evidence = finding.evidence;
	if (evidence?.source === "profile_plugins") {
		const profiles = evidence.profiles;
		return (evidence.inventory_issue ?? null) === null && Array.isArray(profiles)
			&& profiles.every(row => row !== null && typeof row === "object" && "status" in row
				&& (row.status === "ON" || row.status === "STALE" || row.status === "MISSING"));
	}
	const unsafe = evidence?.unsafe;
	return Array.isArray(unsafe) && unsafe.length === 0 && evidence?.ownership !== "UNSAFE_RECORD";
}

type BundledTestReport = FastTestReport | FullTestReport;

function isDeclaredUnprovable(component: string, finding: Finding): boolean {
	if (!Object.hasOwn(KNOWN_UNPROVABLE_DIAGNOSTICS, component)
		|| (finding.status !== "UNVERIFIED" && finding.status !== "NOT_RUN")) return false;
	// project_rules is unprovable only when no project was selected; an unsafe or unreadable selected project is a blocker.
	return component !== "project_rules" || finding.reason.startsWith("No project was selected");
}

/**
 * Fold the report status and its diagnostic findings into the public test
 * verdict. Producers and judged diagnostics still decide FAIL/UNVERIFIED;
 * only declared unprovable diagnostics are listed separately and cannot block
 * a PASS on their own.
 */
export function bundledTestVerdict(report: BundledTestReport, options: { postcheck?: boolean } = {}): TestVerdict {
	const diagnostics = "fast" in report ? report.fast.diagnostics : report.diagnostics;
	const all = Object.entries(diagnostics);
	const notJudged = options.postcheck ? all.filter(([component, finding]) => isPreApplyRuleDrift(component, finding)) : [];
	const entries = all.filter(([component]) => !notJudged.some(([skipped]) => skipped === component));
	const unprovable = entries
		.filter(([component, finding]) => isDeclaredUnprovable(component, finding))
		.map(([component, finding]) => ({
			component,
			status: finding.status as TestUnprovable["status"],
			reason: finding.reason?.trim() || KNOWN_UNPROVABLE_DIAGNOSTICS[component] || `${component} is unprovable`,
		}))
		.sort((left, right) => left.component.localeCompare(right.component));
	const blockers = entries
		.filter(([component, finding]) => finding.status !== "OK" && !isDeclaredUnprovable(component, finding))
		.map(([component, finding]) => `${component}:${finding.status}`)
		.sort();

	let overall: TestVerdictOverall;
	if (report.status === "FAIL") overall = "FAIL";
	else if (report.status === "BLOCKED") overall = "BLOCKED";
	else if (report.status !== "PASS" || blockers.length > 0) overall = "UNVERIFIED";
	else overall = "PASS";

	if (!options.postcheck) return { overall, unprovable, diagnostic_blockers: blockers };
	const not_judged = notJudged.map(([component, finding]) => ({
		component,
		status: finding.status,
		reason: `not judged before relink: ${finding.reason}; the update applies the release's rules after this check and lists kept edits under manifest.skipped`,
	}));
	return { overall, unprovable, diagnostic_blockers: blockers, not_judged };
}

/**
 * Release-side reader for a serialized test envelope's data. A PASS is usable
 * only with an explicit unprovable set whose members are all known and carry
 * reasons; an unknown or malformed member refuses the verdict.
 */
export function releaseAcceptsTestVerdict(value: unknown): { ok: boolean; reason?: string } {
	if (value === null || typeof value !== "object" || Array.isArray(value)) {
		return { ok: false, reason: "test verdict is not an object" };
	}
	const data = value as Record<string, unknown>;
	if (data.overall !== "PASS") {
		return { ok: false, reason: `test verdict overall is ${String(data.overall ?? "absent")}, not PASS` };
	}
	if (!Array.isArray(data.unprovable)) {
		return { ok: false, reason: "test verdict has no unprovable set" };
	}
	const unknown: string[] = [];
	for (const entry of data.unprovable) {
		if (entry === null || typeof entry !== "object" || Array.isArray(entry)) {
			return { ok: false, reason: "unprovable entry is not an object" };
		}
		const row = entry as Record<string, unknown>;
		const component = row.component;
		if (typeof component !== "string" || !component.trim()) {
			return { ok: false, reason: "unprovable entry has no component" };
		}
		if (row.status !== "UNVERIFIED" && row.status !== "NOT_RUN") {
			return { ok: false, reason: `unprovable ${component} has invalid status` };
		}
		if (typeof row.reason !== "string" || !row.reason.trim()) {
			return { ok: false, reason: `unprovable ${component} has no reason` };
		}
		if (!Object.hasOwn(KNOWN_UNPROVABLE_DIAGNOSTICS, component)) unknown.push(component);
		else if (component === "project_rules" && !row.reason.startsWith("No project was selected")) {
			return { ok: false, reason: "unprovable project_rules requires the no-project reason" };
		}
	}
	if (unknown.length > 0) {
		return { ok: false, reason: `unknown unprovable diagnostic(s): ${unknown.sort().join(", ")}` };
	}
	return { ok: true };
}
