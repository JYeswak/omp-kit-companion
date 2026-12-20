import { positiveInteger, type EndStatePut } from "./planning-end-state.ts";
import { splitPlanLines } from "./planning-source.ts";

export const PLAN_BACKOUT_METRIC = "plan_backout";
const RATE_MODEL = { design: "two independent proportions, equal arms, normal approximation (Cohen's h)", alpha: 0.05, power: 0.8 };
const TWO_SIDED_Z_975 = 1.959963984540054;
const Z_80 = 0.8416212335729143;

const FIELDS = {
	measurement: ["metric", "source", "baseline", "threshold", "sample per arm", "decision"],
	milestone: ["kill criterion"],
	change: ["off switch", "rollback trigger", "rollback command", "rollback check"],
} as const;
type Kind = keyof typeof FIELDS;
type Entry = { kind: Kind; name: string; line: number; fields: Map<string, string> };
type Finding = {
	code: string; line: number | null; message: string;
	minimum_per_arm?: number; declared_per_arm?: number;
};

const HEADING = /^ {0,3}#{1,6}[ \t]+/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const PLACEHOLDER = /^(?:[-—]|n\/a|none|not applicable|tbd|todo|pending|later)?$/i;
const PERCENT = /^(\d+(?:\.\d+)?)%$/;
const CODE_COMMAND = /^`([^`]+)`/;
const SEPARATOR = " -> ";
const GUIDE = {
	measurement: "Declare a Hypothesis:, Target:, or Success measure: heading with Metric, Source (`command` -> observed %), Baseline %, Threshold %, Sample per arm, and Decision fields.",
	milestone: "Declare a Milestone: heading with a Kill criterion field.",
	change: "Declare a Risky change: heading with Off switch, Rollback trigger, Rollback command (`command`), and Rollback check (`command` -> rc N) fields.",
};

function kindForLabel(label: string): Kind | undefined {
	switch (label) {
		case "hypothesis": case "target": case "success measure": case "falsifier": return "measurement";
		case "milestone": return "milestone";
		case "change": case "risky change": case "behavior change": case "behaviour change": return "change";
	}
}

function namedValue(text: string): [label: string, value: string] {
	const colon = text.indexOf(":");
	return colon === -1 ? ["", ""] : [text.slice(0, colon).trim(), text.slice(colon + 1).trim()];
}

function* visibleLines(source: string): Generator<{ raw: string; line: number }> {
	let fence = "";
	let comment = false;
	const lines = splitPlanLines(source);
	for (let index = 0; index < lines.length; index++) {
		const raw = lines[index]!;
		if (!comment) {
			const marker = FENCE.exec(raw);
			if (marker) {
				if (!fence) fence = marker[1]!;
				else if (marker[1]!.startsWith(fence) && !raw.slice(marker[0].length).trim()) fence = "";
				continue;
			}
		}
		if (fence) continue;
		let visible = "";
		let start = 0;
		while (start < raw.length) {
			const delimiter = comment ? "-->" : "<!--";
			const end = raw.indexOf(delimiter, start);
			if (!comment) visible += raw.slice(start, end < 0 ? undefined : end);
			if (end < 0) break;
			comment = !comment;
			start = end + delimiter.length;
		}
		yield { raw: visible, line: index + 1 };
	}
}

function rate(text: string): number | undefined {
	const value = Number(PERCENT.exec(text)?.[1]);
	return value > 0 && value < 100 ? value / 100 : undefined;
}

function command(text: string): { value: string; suffix: string } | undefined {
	const match = CODE_COMMAND.exec(text);
	const value = match?.[1]?.trim();
	if (!value || !match || PLACEHOLDER.test(value) || /^[#;|&<>]/.test(value) || /<[A-Za-z_][A-Za-z_0-9.-]*>/.test(value)) return;
	return { value, suffix: text.slice(match[0].length) };
}

function observedOutput(suffix: string | undefined): string {
	return suffix?.startsWith(SEPARATOR) ? suffix.slice(SEPARATOR.length).trim() : "";
}

function insufficientPower(entry: Entry, baseline: number, threshold: number, sample: number): Finding | undefined {
	// Equal-arm normal approximation on the variance-stabilized proportion scale.
	const effect = 2 * (Math.asin(Math.sqrt(threshold)) - Math.asin(Math.sqrt(baseline)));
	const minimum = Math.ceil(2 * ((TWO_SIDED_Z_975 + Z_80) / effect) ** 2);
	if (sample >= minimum) return;
	const representable = Number.isSafeInteger(minimum);
	return {
		code: "PLAN_FALSIFIER_UNDERPOWERED", line: entry.line,
		message: `${entry.name}: insufficient power; ${sample} per arm, need ${representable ? minimum : "more than the supported sample range"} per arm (80% power, two-sided α=0.05).`,
		...(representable ? { minimum_per_arm: minimum } : {}), declared_per_arm: sample,
	};
}

function checkMeasurement(entry: Entry, findings: Finding[]): void {
	const { fields, line, name } = entry;
	const baseline = rate(fields.get("baseline") ?? "");
	const threshold = rate(fields.get("threshold") ?? "");
	const sampleText = fields.get("sample per arm") ?? "";
	const sample = /^\d+$/.test(sampleText) ? Number(sampleText) : NaN;
	if (baseline === undefined || threshold === undefined || baseline === threshold || !positiveInteger(sample)) {
		if (["baseline", "threshold", "sample per arm"].every((key) => fields.has(key)))
			findings.push({ code: "PLAN_FALSIFIER_DESIGN_INVALID", line, message: `${name}: use distinct Baseline and Threshold percentages strictly between 0% and 100% and a positive integer Sample per arm.` });
	} else {
		const finding = insufficientPower(entry, baseline, threshold, sample);
		if (finding) findings.push(finding);
	}
	const source = command(fields.get("source") ?? "");
	const observed = rate(observedOutput(source?.suffix));
	if (fields.has("source") && (observed === undefined || observed !== baseline)) {
		findings.push({ code: "PLAN_FALSIFIER_SOURCE_INVALID", line, message: `${name}: give Source as \`command\` -> observed %, with the observed numeric output matching Baseline.` });
	}
}

function checkChange(entry: Entry, findings: Finding[]): void {
	const { fields, line, name } = entry;
	const rollback = command(fields.get("rollback command") ?? "");
	if (fields.has("rollback command") && (!rollback || rollback.suffix)) {
		findings.push({ code: "PLAN_ROLLBACK_INVALID", line, message: `${name}: specify the exact rollback command as inline code, without placeholders.` });
	}
	const check = command(fields.get("rollback check") ?? "");
	const rc = /^rc (\d{1,3})$/.exec(observedOutput(check?.suffix))?.[1];
	if (fields.has("rollback check") && (!check || check.value === rollback?.value || rc === undefined || Number(rc) > 255)) {
		findings.push({ code: "PLAN_ROLLBACK_CHECK_INVALID", line, message: `${name}: name a separate rollback check as \`command\` -> rc N that exercises or verifies the backout.` });
	}
}

function checkEntry(entry: Entry, findings: Finding[]): void {
	const { fields, kind, line, name } = entry;
	const missing = FIELDS[kind].filter((field) => PLACEHOLDER.test(fields.get(field) ?? ""));
	if (missing.length) {
		const code = kind === "change" ? "PLAN_ROLLBACK_MISSING" : kind === "milestone" ? "PLAN_KILL_CRITERION_MISSING" : "PLAN_FALSIFIER_MISSING";
		findings.push({ code, line, message: `${name}: missing ${missing.join(", ")}.` });
	}
	if (kind === "measurement") checkMeasurement(entry, findings);
	if (kind === "change") checkChange(entry, findings);
}

function checkBackout(source: string): Finding[] {
	const findings: Finding[] = [];
	const kinds = new Set<Kind>();
	let entry: Entry | undefined;
	for (const { raw, line } of visibleLines(source)) {
		const heading = HEADING.exec(raw);
		if (heading && entry) { checkEntry(entry, findings); entry = undefined; }
		const text = heading ? raw.slice(heading[0].length) : raw.trim().replace(/^[-+*][ \t]+/, "");
		const [label, value] = namedValue(text);
		const kind = heading ? kindForLabel(label.toLowerCase()) : undefined;
		if (kind) {
			if (PLACEHOLDER.test(value)) {
				findings.push({ code: "PLAN_BACKOUT_NAME_REQUIRED", line, message: `Name the ${label.toLowerCase()} after the colon.` });
			} else {
				kinds.add(kind);
				entry = { kind, name: value, line, fields: new Map() };
			}
			continue;
		}
		if (/^F\d+$/i.test(label)) {
			// Compact F-number declarations still get a power diagnosis where the
			// proposed per-arm sample and percentage-point transition are legible.
			const sample = /\b(\d+) [A-Za-z]+ per arm\b/i.exec(value)?.[1];
			const lift = /\b(\d+(?:\.\d+)?%)[ \t]+(?:→|->|to)[ \t]+(\d+(?:\.\d+)?%)/i.exec(value);
			const fields = new Map<string, string>();
			if (sample !== undefined) fields.set("sample per arm", sample);
			if (lift) { fields.set("baseline", lift[1]!); fields.set("threshold", lift[2]!); }
			checkEntry({ kind: "measurement", name: label, line, fields }, findings);
			continue;
		}
		const key = label.toLowerCase();
		if (!entry || !(FIELDS[entry.kind] as readonly string[]).includes(key)) continue;
		if (entry.fields.has(key)) {
			findings.push({ code: "PLAN_BACKOUT_FIELD_DUPLICATE", line, message: `${entry.name}: declare ${label} only once.` });
		} else entry.fields.set(key, value);
	}
	if (entry) checkEntry(entry, findings);
	for (const kind of ["measurement", "milestone", "change"] as const) {
		if (!kinds.has(kind)) findings.push({ code: "PLAN_BACKOUT_SECTION_MISSING", line: null, message: GUIDE[kind] });
	}
	return findings;
}

export function scorePlanBackout(planText: string | null | undefined, stage: string | undefined, put: EndStatePut): void {
	if (planText === undefined) return;
	if (stage === "build") {
		put(PLAN_BACKOUT_METRIC, null, true, "NOT_APPLICABLE", { stage });
		return;
	}
	if (planText === null) {
		put(PLAN_BACKOUT_METRIC, null, true, "UNKNOWN", { reason: "plan text unavailable" });
		return;
	}
	const findings = checkBackout(planText);
	const pass = findings.length === 0;
	put(PLAN_BACKOUT_METRIC, pass, true, pass ? "PASS" : "FAIL", {
		findings, sample_model: RATE_MODEL, proof: "Checks declarations and sample math; replay the source and rollback rehearsal separately. Scoring never runs plan commands.",
	});
}

export function planBackoutLines(evidence: Record<string, unknown> | undefined): string[] {
	const findings = evidence?.findings as Finding[] | undefined;
	return findings?.map(({ line, code, message }) => `  ${line === null ? "" : `line ${line}: `}${code}: ${message}`) ?? [];
}
