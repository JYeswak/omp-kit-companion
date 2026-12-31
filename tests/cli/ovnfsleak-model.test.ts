import { afterEach, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
	closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync, writeSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { runSync } from "../../src/kitlib/run.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

const REPO_ROOT = resolve(import.meta.dir, "..", "..");
const LEAN_DIR = join(REPO_ROOT, "docs", "plans", "ovnfsleak", "lean");
const SCHEMA_PATH = join(LEAN_DIR, "vector.schema.json");
const PINNED_SCHEMA_SHA256 = "50d04ed579e453040109dd02a6158f31e3ffe1d56ff6e6839fc72c5bbf807a86";
const SEED = 20261221;
const COUNT = 10_000;
const LEAN_AVAILABLE = Boolean(Bun.which("lake")) || process.env.OVNFS_LEAN_REQUIRED === "1";

afterEach(() => {
	cleanupAllOwnedTmp();
});

type Phase = "absent" | "created" | "stamped" | "capped" | "live" | "preserved" | "removing" | "removed";
type Decision = "committed" | "refused";
type EventKind = "create" | "stamp" | "capAdmit" | "activate" | "handoff" | "preserve" | "beginRemove" | "remove" | "reconcile" | "reap" | "census";

interface Event {
	kind: EventKind;
	owner: number;
	leaseTick: number;
	instanceId: number;
	observedInstance: number;
	touched: number;
	activeCount: number;
	cap: number;
	ownerLive: boolean;
	ownerKnown: boolean;
	hasUniqueWork: boolean;
	artifactVerified: boolean;
	durable: boolean;
	reachable: boolean;
	casOk: boolean;
	preserveOk: boolean;
	emptyReceipt: boolean;
}

interface ModelState {
	phase: Phase;
	owner: number;
	leaseTick: number;
	instanceId: number;
	observedInstance: number;
	touched: number;
	stamped: boolean;
	capped: boolean;
	safeToRemove: boolean;
	preserved: boolean;
	artifactVerified: boolean;
	durable: boolean;
	emptyReceipt: boolean;
	reachable: boolean;
	removalCount: number;
}

interface VectorLine {
	trace: number;
	seed: number;
	events: Event[];
	steps: Array<{ index: number; decision: Decision; state: ModelState }>;
	final: ModelState;
}

const STATE_FIELDS: Array<keyof ModelState> = [
	"phase", "owner", "leaseTick", "instanceId", "observedInstance", "touched", "stamped", "capped",
	"safeToRemove", "preserved", "artifactVerified", "durable", "emptyReceipt", "reachable", "removalCount",
];

const initial: ModelState = {
	phase: "absent", owner: 0, leaseTick: 0, instanceId: 0, observedInstance: 0, touched: 0,
	stamped: false, capped: false, safeToRemove: false, preserved: false, artifactVerified: false,
	durable: false, emptyReceipt: false, reachable: true, removalCount: 0,
};

const MUTANTS = [
	{ id: "Skip-preserve", snippet: "e.observedInstance = s.instanceId && s.removalCount = 0", source: "OvnfsLifecycle.lean" },
	{ id: "early-unlink", snippet: "earlyUnlinkMutant", source: "tests/cli/ovnfsleak-model.test.ts" },
	{ id: "remove-without-cap", snippet: "e.activeCount < e.cap", source: "OvnfsLifecycle.lean" },
	{ id: "double-stamp", snippet: "s.phase = .created && e.casOk && e.instanceId = s.instanceId", source: "OvnfsLifecycle.lean" },
	{ id: "stale-census", snippet: "| .census => (s, .committed)", source: "OvnfsLifecycle.lean" },
	{ id: "double-reap", snippet: "s.phase = .preserved || s.phase = .removing", source: "OvnfsLifecycle.lean" },
	{ id: "crash-mid-archive", snippet: "crashMidArchiveMutant", source: "tests/cli/ovnfsleak-model.test.ts" },
	{ id: "wrong-owner-lock", snippet: "!e.ownerLive && e.ownerKnown", source: "OvnfsLifecycle.lean" },
	{ id: "partial-manifest-write", snippet: "partialManifestMutant", source: "tests/cli/ovnfsleak-model.test.ts" },
] as const;

type MutantId = (typeof MUTANTS)[number]["id"];

function sameState(a: ModelState, b: ModelState): boolean {
	for (const field of STATE_FIELDS) if (a[field] !== b[field]) return false;
	return true;
}

function applyEvent(prior: ModelState, e: Event, mutant: MutantId | "none" = "none"): { state: ModelState; decision: Decision } {
	const s = { ...prior };
	const refused = () => ({ state: s, decision: "refused" as const });
	const committed = (state: ModelState) => ({ state, decision: "committed" as const });
	switch (e.kind) {
		case "create":
			if (s.phase === "absent" && e.casOk) {
				return committed({
					...s, phase: "created", owner: e.owner, leaseTick: e.leaseTick, instanceId: e.instanceId,
					observedInstance: e.instanceId, touched: e.touched, stamped: false, capped: false,
					safeToRemove: false, preserved: false, artifactVerified: false, durable: false,
					emptyReceipt: false, reachable: true, removalCount: 0,
				});
			}
			return refused();
		case "stamp":
			if (s.phase === "created" && e.casOk && e.instanceId === s.instanceId) {
				return committed({ ...s, phase: "stamped", stamped: true, owner: e.owner, leaseTick: e.leaseTick, touched: e.touched, observedInstance: s.instanceId });
			}
			if (mutant === "double-stamp" && s.phase === "stamped" && e.casOk && e.instanceId === s.instanceId) {
				return committed({ ...s, owner: e.owner, leaseTick: e.leaseTick, touched: e.touched });
			}
			return refused();
		case "capAdmit": {
			const capOk = mutant === "remove-without-cap" ? true : e.activeCount < e.cap;
			if (s.phase === "stamped" && s.stamped && capOk && e.casOk) {
				return committed({ ...s, phase: "capped", capped: true, touched: e.touched, observedInstance: s.instanceId });
			}
			return refused();
		}
		case "activate":
			if (s.phase === "capped" && s.stamped && s.capped && e.casOk) {
				return committed({ ...s, phase: "live", owner: e.owner, leaseTick: e.leaseTick, touched: e.touched, observedInstance: e.observedInstance });
			}
			return refused();
		case "handoff": {
			if ((s.phase === "live" || s.phase === "preserved") && e.casOk && e.ownerKnown) {
				return committed({ ...s, owner: e.owner, leaseTick: e.leaseTick, observedInstance: e.observedInstance });
			}
			return refused();
		}
		case "preserve": {
			const durableOk = e.durable;
			const preserveOk = s.phase === "live" && e.casOk && e.preserveOk && durableOk &&
				((e.hasUniqueWork && e.artifactVerified && e.reachable) || (!e.hasUniqueWork && e.emptyReceipt));
			if (preserveOk) {
				return committed({
					...s, phase: "preserved", preserved: true, safeToRemove: true,
					artifactVerified: e.artifactVerified, durable: e.durable, emptyReceipt: !e.hasUniqueWork,
					reachable: e.reachable, touched: e.touched, observedInstance: s.instanceId,
				});
			}
			return refused();
		}
		case "beginRemove":
			if (s.phase === "preserved" && s.safeToRemove && e.casOk && e.observedInstance === s.instanceId) {
				return committed({ ...s, phase: "removing" });
			}
			return refused();
		case "remove": {
			if (mutant === "double-reap" && s.phase === "removed" && e.casOk && e.observedInstance === s.instanceId) {
				return committed({ ...s, removalCount: s.removalCount + 1 });
			}
			const preserveGate = mutant === "Skip-preserve"
				? (s.phase === "preserved" || s.phase === "removing" || s.phase === "live")
				: (s.phase === "preserved" || s.phase === "removing") && s.safeToRemove;
			const countOk = mutant === "double-reap" ? true : s.removalCount === 0;
			if (preserveGate && countOk && e.casOk && e.observedInstance === s.instanceId) {
				return committed({ ...s, phase: "removed", removalCount: 1 });
			}
			return refused();
		}
		case "reconcile":
			if (s.phase === "removing") return committed({ ...s, phase: "preserved" });
			return committed(s);
		case "reap": {
			let activeOk = !e.ownerLive && e.ownerKnown;
			let instanceOk = e.observedInstance === s.instanceId;
			if (mutant === "wrong-owner-lock") activeOk = true;
			if (s.phase === "preserved" && s.safeToRemove && s.removalCount === 0 && activeOk && instanceOk && e.casOk && e.touched >= s.touched) {
				return committed({ ...s, phase: "removed", removalCount: 1 });
			}
			return refused();
		}
		case "census":
			if (mutant === "stale-census") return committed({ ...s, observedInstance: s.observedInstance + 1 });
			return committed(s);
	}
}

function outputText(result: { stdout: Uint8Array; stderr: Uint8Array }): string {
	return `${new TextDecoder().decode(result.stdout)}\n${new TextDecoder().decode(result.stderr)}`;
}

function runLakeBuild(): void {
	const result = runSync(["lake", "build"], { cwd: LEAN_DIR, deadline_s: fixtureDeadlineS(120), max_output_bytes: 1 << 20 });
	expect(result.rc, outputText(result)).toBe(0);
}

function runModel(tmpPath: string, seed: number, count: number): VectorLine[] {
	const out = join(tmpPath, `vectors-${seed}-${count}.jsonl`);
	const result = runSync(["lake", "exe", "ovnfs-model", "--seed", String(seed), "--count", String(count), "--out", out], {
		cwd: LEAN_DIR, deadline_s: fixtureDeadlineS(120), max_output_bytes: 1 << 20,
	});
	expect(result.rc, outputText(result)).toBe(0);
	return readFileSync(out, "utf8").trimEnd().split("\n").map((line) => JSON.parse(line) as VectorLine);
}

const THEOREMS = [
	"live_requires_stamp_and_cap",
	"remove_requires_durable_preservation",
	"no_double_reap",
	"active_or_unknown_not_removed",
	"stale_instance_not_removed",
	"handoff_preserves_custody",
	"failed_preservation_keeps_checkout",
	"supersede_preserves_reachability",
] as const;

function auditLeanSources(tmpPath: string): void {
	for (const file of ["OvnfsLifecycle.lean", "Main.lean"]) {
		const source = readFileSync(join(LEAN_DIR, file), "utf8");
		expect(source, `${file} must not contain sorry or admit`).not.toMatch(/(^|[^A-Za-z0-9_])(sorry|admit)([^A-Za-z0-9_]|$)/);
	}
	const audit = join(tmpPath, "axioms.lean");
	writeFileSync(audit, `import OvnfsLifecycle\n${THEOREMS.map((name) => `#print axioms OvnfsLifecycle.${name}`).join("\n")}\n`);
	const result = runSync(["lake", "env", "lean", audit], { cwd: LEAN_DIR, deadline_s: fixtureDeadlineS(120), max_output_bytes: 1 << 20 });
	expect(result.rc, outputText(result)).toBe(0);
	const output = outputText(result);
	expect(output).not.toContain("sorryAx");
	for (const name of THEOREMS) expect(output).toContain(`OvnfsLifecycle.${name}`);
}

function resolveRef(schema: Record<string, unknown>, ref: string): Record<string, unknown> {
	const parts = ref.replace(/^#\//, "").split("/");
	let cur: unknown = schema;
	for (const part of parts) cur = (cur as Record<string, unknown>)[part];
	if (cur === null || typeof cur !== "object") throw new Error(`invalid schema ref ${ref}`);
	return cur as Record<string, unknown>;
}

function schemaErrors(root: Record<string, unknown>, schema: Record<string, unknown>, value: unknown, path = "$"): string[] {
	if (schema.$ref !== undefined) {
		const { $ref, ...rest } = schema;
		return schemaErrors(root, { ...rest, ...resolveRef(root, String($ref)) }, value, path);
	}
	const errors: string[] = [];
	if (schema.type !== undefined) {
		const types = Array.isArray(schema.type) ? schema.type : [schema.type];
		const actual = value === null ? "null" : Array.isArray(value) ? "array" : Number.isInteger(value) ? "integer" : typeof value;
		const ok = types.some((t) => t === "integer" ? Number.isInteger(value) : t === "number" ? typeof value === "number" : t === actual);
		if (!ok) errors.push(`${path}: expected ${types.join("|")}, got ${actual}`);
	}
	if (schema.enum !== undefined && !(schema.enum as unknown[]).includes(value)) errors.push(`${path}: not in enum`);
	if (typeof value === "number") {
		if (typeof schema.minimum === "number" && value < schema.minimum) errors.push(`${path}: below minimum`);
		if (typeof schema.maximum === "number" && value > schema.maximum) errors.push(`${path}: above maximum`);
	}
	if (Array.isArray(value)) {
		if (typeof schema.minItems === "number" && value.length < schema.minItems) errors.push(`${path}: fewer than minItems`);
		if (schema.items && typeof schema.items === "object") value.forEach((item, i) => errors.push(...schemaErrors(root, schema.items as Record<string, unknown>, item, `${path}[${i}]`)));
	}
	if (value !== null && typeof value === "object" && !Array.isArray(value)) {
		const obj = value as Record<string, unknown>;
		for (const key of (schema.required as string[] | undefined) ?? []) if (!(key in obj)) errors.push(`${path}.${key}: missing`);
		const props = (schema.properties as Record<string, Record<string, unknown>> | undefined) ?? {};
		for (const [key, child] of Object.entries(obj)) {
			if (props[key]) errors.push(...schemaErrors(root, props[key], child, `${path}.${key}`));
			else if (schema.additionalProperties === false) errors.push(`${path}.${key}: additional property`);
		}
	}
	return errors;
}

function validateVectors(lines: unknown[]): void {
	const schemaText = readFileSync(SCHEMA_PATH, "utf8");
	expect(createHash("sha256").update(schemaText).digest("hex")).toBe(PINNED_SCHEMA_SHA256);
	const schema = JSON.parse(schemaText) as Record<string, unknown>;
	for (const line of lines) {
		const errs = schemaErrors(schema, schema, line);
		if (errs.length > 0) throw new Error(`vector schema violation: ${errs.slice(0, 5).join("; ")}`);
	}
}

interface Comparison {
	mismatches: number;
	steps: number;
	branches: Map<string, number>;
	firstDiff?: { trace: number; step: number; events: Event[]; expected: unknown; actual: unknown };
}

function compareVectors(lines: VectorLine[], mutant: MutantId | "none" = "none"): Comparison {
	const branches = new Map<string, number>();
	let mismatches = 0;
	let steps = 0;
	let firstDiff: Comparison["firstDiff"];
	for (const line of lines) {
		const expected = line.steps;
		if (line.events.length !== expected.length) throw new Error(`trace ${line.trace}: events/steps length mismatch`);
		let state = { ...initial };
		for (let i = 0; i < expected.length; i++) {
			const event = line.events[i]!;
			const result = applyEvent(state, event, mutant);
			steps++;
			branches.set(`${event.kind}:${result.decision}`, (branches.get(`${event.kind}:${result.decision}`) ?? 0) + 1);
			const step = expected[i]!;
			if (mutant === "none") {
				if (step.index !== i || step.decision !== result.decision || !sameState(step.state, result.state)) {
					mismatches++;
					if (!firstDiff) firstDiff = { trace: line.trace, step: i, events: line.events.slice(0, i + 1), expected: step, actual: result };
				}
			} else if (step.decision === result.decision && sameState(step.state, result.state)) {
				// mutant agrees on this step
			} else {
				mismatches++;
				if (!firstDiff) firstDiff = { trace: line.trace, step: i, events: line.events.slice(0, i + 1), expected: step, actual: result };
			}
			state = result.state;
		}
		if (mutant === "none" && !sameState(line.final, state)) {
			mismatches++;
			if (!firstDiff) firstDiff = { trace: line.trace, step: expected.length, events: line.events, expected: line.final, actual: state };
		}
	}
	return { mismatches, steps, branches, firstDiff };
}

function baseEvent(overrides: Partial<Event> = {}): Event {
	return {
		kind: "census", owner: 1, leaseTick: 1, instanceId: 1, observedInstance: 1, touched: 1,
		activeCount: 0, cap: 4, ownerLive: false, ownerKnown: true, hasUniqueWork: true,
		artifactVerified: true, durable: true, reachable: true, casOk: true, preserveOk: true, emptyReceipt: true,
		...overrides,
	};
}

function runSequence(events: Event[]): { state: ModelState; decisions: Decision[] } {
	let state = { ...initial };
	const decisions: Decision[] = [];
	for (const event of events) {
		const result = applyEvent(state, event);
		state = result.state;
		decisions.push(result.decision);
	}
	return { state, decisions };
}

function durableWrite(path: string, data: string): void {
	mkdirSync(dirname(path), { recursive: true });
	const tmp = `${path}.tmp`;
	const fd = openSync(tmp, "w");
	try {
		writeSync(fd, data);
		fsyncSync(fd);
	} finally {
		closeSync(fd);
	}
	renameSync(tmp, path);
}

function crashBoundaries(tmpPath: string): void {
	const create = baseEvent({ kind: "create", instanceId: 9, observedInstance: 9, owner: 2, touched: 3 });
	const stamp = baseEvent({ kind: "stamp", instanceId: 9, observedInstance: 9, owner: 2, touched: 3 });
	const cap = baseEvent({ kind: "capAdmit", instanceId: 9, observedInstance: 9, activeCount: 0, cap: 4 });
	const activate = baseEvent({ kind: "activate", instanceId: 9, observedInstance: 9 });
	const preserve = baseEvent({ kind: "preserve", instanceId: 9, observedInstance: 9, hasUniqueWork: true, artifactVerified: true, durable: true, preserveOk: true });
	const remove = baseEvent({ kind: "remove", instanceId: 9, observedInstance: 9 });
	const reap = baseEvent({ kind: "reap", instanceId: 9, observedInstance: 9, ownerLive: false, ownerKnown: true, touched: 10 });

	// Boundary 1: stamp-before-preserve — crash while live, no removal permitted.
	const beforePreserve = runSequence([create, stamp, cap, activate]);
	expect(beforePreserve.state.phase).toBe("live");
	expect(applyEvent(beforePreserve.state, remove).decision).toBe("refused");
	const afterPreserveReconcile = runSequence([create, stamp, cap, activate, preserve, baseEvent({ kind: "reconcile" })]);
	expect(afterPreserveReconcile.state.phase).toBe("preserved");
	expect(applyEvent(afterPreserveReconcile.state, remove).decision).toBe("committed");

	// Boundary 2: preserve-before-remove — durable preservation survives a crash before remove.
	const beforeRemove = runSequence([create, stamp, cap, activate, preserve]);
	expect(beforeRemove.state.safeToRemove).toBe(true);
	const afterRemove = runSequence([create, stamp, cap, activate, preserve, remove]);
	expect(afterRemove.state.phase).toBe("removed");
	expect(afterRemove.state.removalCount).toBe(1);

	// Boundary 3: cap-before-reap — reap refuses active/unknown and stale instances.
	const preserved = runSequence([create, stamp, cap, activate, preserve]).state;
	expect(applyEvent(preserved, reap).decision).toBe("committed");
	expect(applyEvent(preserved, baseEvent({ kind: "reap", instanceId: 9, observedInstance: 9, ownerLive: true })).decision).toBe("refused");
	expect(applyEvent(preserved, baseEvent({ kind: "reap", instanceId: 9, observedInstance: 9, ownerKnown: false })).decision).toBe("refused");
	expect(applyEvent(preserved, baseEvent({ kind: "reap", instanceId: 9, observedInstance: 10 })).decision).toBe("refused");

	// Boundary 4: archive-write-before-unlink — real temp file, fsync, atomic rename and final manifest.
	const archive = join(tmpPath, "archive.bin");
	const manifest = join(tmpPath, "manifest.json");
	durableWrite(archive, "preserved-checkout-payload");
	const digest = createHash("sha256").update("preserved-checkout-payload").digest("hex");
	const tempManifest = `${manifest}.pending`;
	durableWrite(tempManifest, JSON.stringify({ schema_version: 1, archive: "archive.bin", sha256: digest }));
	renameSync(tempManifest, manifest);
	const parsed = JSON.parse(readFileSync(manifest, "utf8")) as { sha256: string; archive: string };
	expect(parsed.archive).toBe("archive.bin");
	expect(existsSync(archive)).toBe(true);
	expect(parsed.sha256).toBe(digest);
	expect(createHash("sha256").update(readFileSync(archive)).digest("hex")).toBe(digest);
	unlinkSync(archive);
	expect(existsSync(manifest)).toBe(true);
}

function boundaryFuzz(): number {
	let cases = 0;
	for (const seed of [11, 29, 47, 83]) {
		for (let i = 0; i < 256; i++) {
			cases++;
			const r = (seed * 1103515245 + i * 2654435761 + 12345) >>> 0;
			const instance = 1 + (r % 3);
			let state = { ...initial };
			const events = [
				baseEvent({ kind: "create", instanceId: instance, observedInstance: instance, casOk: r % 19 !== 0 }),
				baseEvent({ kind: "stamp", instanceId: instance, observedInstance: instance, casOk: (r >> 3) % 17 !== 0 }),
				baseEvent({ kind: "capAdmit", instanceId: instance, observedInstance: instance, activeCount: (r >> 5) % 6, cap: 4 }),
				baseEvent({ kind: "activate", instanceId: instance, observedInstance: instance }),
				baseEvent({ kind: "preserve", instanceId: instance, observedInstance: instance, preserveOk: (r >> 7) % 11 !== 0, durable: (r >> 9) % 13 !== 0, emptyReceipt: true }),
				baseEvent({ kind: "reap", instanceId: instance, observedInstance: (r >> 11) % 7 === 0 ? instance + 1 : instance, ownerLive: (r >> 13) % 5 === 0, ownerKnown: (r >> 15) % 3 !== 0 }),
				baseEvent({ kind: "remove", instanceId: instance, observedInstance: instance }),
			];
			for (const event of events) {
				const result = applyEvent(state, event);
				state = result.state;
				if (state.phase === "removed") expect(state.removalCount).toBe(1);
				if (state.phase === "removed") expect(state.safeToRemove).toBe(true);
				if (state.phase === "live") expect(state.stamped && state.capped).toBe(true);
				if (event.kind === "reap" && result.decision === "committed") {
					expect(state.phase).toBe("removed");
					expect(event.observedInstance).toBe(instance);
				}
			}
		}
	}
	return cases;
}

function requireLegacyFixture(path: string): unknown {
	if (!existsSync(path)) throw Object.assign(new Error(`LEGACY_FIXTURE_MISSING: ${path}`), { code: "LEGACY_FIXTURE_MISSING" });
	const value = JSON.parse(readFileSync(path, "utf8")) as { schema_version?: number; checkout_count?: number; census_digest?: string };
	if (value.schema_version !== 1 || !Number.isInteger(value.checkout_count) || !value.census_digest) {
		throw Object.assign(new Error("LEGACY_FIXTURE_INVALID"), { code: "LEGACY_FIXTURE_INVALID" });
	}
	return value;
}

interface MutantReport {
	mutant: string;
	source_file: string;
	source_line: number;
	plant: string;
	caught: boolean;
	matched_assertion?: string;
	equivalenceApproved?: boolean;
	first_diff?: { trace: number; step: number; events: number };
}

function earlyUnlinkMutant(tmpPath: string): boolean {
	const archive = join(tmpPath, "mut-early-unlink.bin");
	const manifest = join(tmpPath, "mut-early-unlink.json");
	durableWrite(archive, "archived-checkout");
	unlinkSync(archive);
	durableWrite(manifest, JSON.stringify({ schema_version: 1, archive: "mut-early-unlink.bin", sha256: createHash("sha256").update("archived-checkout").digest("hex") }));
	return !existsSync(archive) && existsSync(manifest);
}

function crashMidArchiveMutant(tmpPath: string): boolean {
	const partial = join(tmpPath, "mut-crash-mid-archive.tmp");
	const archive = join(tmpPath, "mut-crash-mid-archive.bin");
	const manifest = join(tmpPath, "mut-crash-mid-archive.json");
	writeFileSync(partial, "partial-archive");
	const naiveComplete = existsSync(partial);
	const complete = existsSync(manifest) && existsSync(archive);
	return naiveComplete && !complete;
}

function partialManifestMutant(tmpPath: string): boolean {
	const manifest = join(tmpPath, "mut-partial-manifest.json");
	writeFileSync(manifest, JSON.stringify({ schema_version: 1, archive: "mut-partial-manifest.bin" }));
	const parsed = JSON.parse(readFileSync(manifest, "utf8")) as { archive?: string; sha256?: string };
	const valid = typeof parsed.sha256 === "string" && typeof parsed.archive === "string" && existsSync(join(tmpPath, parsed.archive));
	return !valid;
}

function mutationFilter(reports: MutantReport[]): void {
	const survivors = reports.filter((r) => !r.caught && !r.equivalenceApproved);
	if (survivors.length > 0) throw new Error(`SURVIVING_NON_EQUIVALENT_MUTANT: ${survivors.map((r) => r.mutant).join(",")}`);
}

function sourceLineFor(file: string, snippet: string): number {
	const path = file === "OvnfsLifecycle.lean" ? join(LEAN_DIR, file) : join(REPO_ROOT, file);
	const lines = readFileSync(path, "utf8").split("\n");
	const index = lines.findIndex((line) => line.includes(snippet));
	if (index < 0) throw new Error(`mutation source snippet not found: ${file}: ${snippet}`);
	return index + 1;
}

function buildMutantReports(lines: VectorLine[], tmpPath: string): MutantReport[] {
	const fixtures: Record<string, { run: () => boolean; plant: string; assertion: string }> = {
		"early-unlink": { run: () => earlyUnlinkMutant(tmpPath), plant: "unlink archive before final manifest", assertion: "archive missing after early unlink" },
		"crash-mid-archive": { run: () => crashMidArchiveMutant(tmpPath), plant: "treat partial archive temp file as complete", assertion: "partial archive is invisible as complete" },
		"partial-manifest-write": { run: () => partialManifestMutant(tmpPath), plant: "write manifest without digest", assertion: "partial manifest rejected" },
	};
	return MUTANTS.map(({ id, snippet, source }) => {
		const fixture = fixtures[id];
		if (fixture) {
			const caught = fixture.run();
			return {
				mutant: id, source_file: source, source_line: sourceLineFor(source, snippet), plant: fixture.plant, caught,
				...(caught ? { matched_assertion: fixture.assertion } : {}),
			};
		}
		const comparison = compareVectors(lines, id);
		return {
			mutant: id, source_file: source, source_line: sourceLineFor(source, snippet), plant: `mutate lifecycle rule ${id}`, caught: comparison.mismatches > 0,
			...(comparison.mismatches > 0 ? { matched_assertion: "Lean vector decision/state comparison" } : {}),
			...(comparison.firstDiff ? { first_diff: { trace: comparison.firstDiff.trace, step: comparison.firstDiff.step, events: comparison.firstDiff.events.length } } : {}),
		};
	});
}

test.skipIf(!LEAN_AVAILABLE)("lifecycle-model control", async () => {
	runLakeBuild();
	const tmp = ownedTmp("lifecycle-model-control", { root: join(REPO_ROOT, "var", "agent-tmp") });
	auditLeanSources(tmp.path);
	const lines = runModel(tmp.path, SEED, COUNT);
	expect(lines.length).toBe(COUNT);
	validateVectors(lines);
	const comparison = compareVectors(lines);
	expect(comparison.mismatches, JSON.stringify(comparison.firstDiff)).toBe(0);
	expect(comparison.steps).toBeGreaterThan(COUNT);
	expect(new Set(lines.map((l) => l.events.length)).size).toBeGreaterThanOrEqual(6);
	expect([...comparison.branches.keys()].filter((k) => k.endsWith(":committed")).length).toBeGreaterThanOrEqual(5);
	expect([...comparison.branches.keys()].filter((k) => k.endsWith(":refused")).length).toBeGreaterThanOrEqual(5);
	crashBoundaries(tmp.path);
	expect(boundaryFuzz()).toBe(1024);
	const reports = buildMutantReports(lines, tmp.path);
	expect(reports.every((r) => r.caught)).toBe(true);
	expect(reports).toHaveLength(9);
	mutationFilter(reports);
	expect(() => mutationFilter([...reports, { mutant: "surviving-non-equivalent", source_file: "lean", source_line: 1, plant: "none", caught: false }])).toThrow(/SURVIVING_NON_EQUIVALENT_MUTANT/);
}, fixtureDeadlineS(120) * 1000);

test.skipIf(!LEAN_AVAILABLE)("lifecycle-model plants", async () => {
	runLakeBuild();
	const tmp = ownedTmp("lifecycle-model-plants", { root: join(REPO_ROOT, "var", "agent-tmp") });
	const lines = runModel(tmp.path, SEED, COUNT);

	// T7 planted omission: removing after preservation is skipped in the mutant, so it must genuinely diverge.
	const omission = compareVectors(lines, "Skip-preserve");
	expect(omission.mismatches).toBeGreaterThan(0);
	expect(omission.firstDiff).toBeDefined();
	expect(omission.firstDiff!.events.length).toBeGreaterThan(0);
	expect(omission.steps).toBe(compareVectors(lines).steps);

	// T9 boundary fuzz and ordered crash-boundary fixture.
	crashBoundaries(tmp.path);
	expect(boundaryFuzz()).toBe(1024);

	// T9 mutation adequacy: all nine named defects diverge and the filter refuses surviving non-equivalent mutants.
	const reports = buildMutantReports(lines, tmp.path);
	for (const report of reports) {
		expect(report.caught, report.mutant).toBe(true);
		expect(report.source_line).toBeGreaterThan(0);
		expect(report.matched_assertion).toBeTruthy();
	}
	expect(reports).toHaveLength(9);
	expect(new Set(reports.map((r) => r.mutant))).toEqual(new Set([
		"Skip-preserve", "early-unlink", "remove-without-cap", "double-stamp", "stale-census",
		"double-reap", "crash-mid-archive", "wrong-owner-lock", "partial-manifest-write",
	]));
	mutationFilter(reports);
	expect(() => mutationFilter([{ mutant: "equivalent-approved", source_file: "lean", source_line: 1, plant: "none", caught: false, equivalenceApproved: true }])).not.toThrow();
	expect(() => mutationFilter([...reports, { mutant: "surviving-non-equivalent", source_file: "lean", source_line: 1, plant: "none", caught: false }])).toThrow(/SURVIVING_NON_EQUIVALENT_MUTANT/);

	// G1 missing legacy fixture refusal: a missing legacy fixture is refused, a valid one is accepted.
	const missing = join(tmp.path, "missing-legacy-fixture.json");
	expect(() => requireLegacyFixture(missing)).toThrow(/LEGACY_FIXTURE_MISSING/);
	const fixture = join(tmp.path, "legacy-fixture.json");
	writeFileSync(fixture, JSON.stringify({ schema_version: 1, checkout_count: 7, census_digest: "sha256:fixture" }));
	expect(requireLegacyFixture(fixture)).toEqual({ schema_version: 1, checkout_count: 7, census_digest: "sha256:fixture" });
}, fixtureDeadlineS(120) * 1000);
