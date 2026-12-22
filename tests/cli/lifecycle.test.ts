import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { lifecycleGaps, loadLifecycleManifest, renderLifecycleDoc, validateLifecycleManifest } from "../../src/lifecycle.ts";
import type { LifecycleManifest } from "../../src/lifecycle.ts";
import { LIFECYCLE_FILE_CAP, runLoopClose } from "../../src/loop-close.ts";
import type { LoopCloseBrResult } from "../../src/loop-close.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

const ROOT = resolve(import.meta.dir, "../..");

function shippedManifest(): LifecycleManifest {
	const loaded = loadLifecycleManifest(join(ROOT, "docs", "lifecycle.json"));
	expect(loaded.reason).toBe("ok");
	return loaded.manifest as LifecycleManifest;
}

test("LIFECYCLEMANIFEST1: the shipped manifest validates", () => {
	const manifest = shippedManifest();
	expect(validateLifecycleManifest(manifest, ROOT)).toEqual([]);
	expect(lifecycleGaps(manifest).length).toBeGreaterThan(0);
});

test("LIFECYCLEMANIFEST1: the rendered doc matches the committed docs/lifecycle.md", () => {
	const manifest = shippedManifest();
	expect(renderLifecycleDoc(manifest)).toBe(readFileSync(join(ROOT, "docs", "lifecycle.md"), "utf8"));
});

test("DOCSHARMONY1: the generated lifecycle doc carries the front-matter status doc-status requires", () => {
	// doc-status-check.sh refuses any docs/*.md without `status:` front matter; the generator owns it.
	const rendered = renderLifecycleDoc(shippedManifest());
	expect(rendered.startsWith("---\nstatus: current\n---\n")).toBe(true);
});

test("LIFECYCLEMANIFEST1: a row naming a missing verb fails validation", () => {
	const manifest = shippedManifest();
	const planted = JSON.parse(JSON.stringify(manifest)) as LifecycleManifest;
	planted.rows[0]!.verbs = ["no-such-verb"];
	const findings = validateLifecycleManifest(planted, ROOT);
	expect(findings.some(finding => finding.startsWith("LIFECYCLE_MANIFEST_UNKNOWN_VERB"))).toBe(true);
});

interface FixtureBead { id: string; title: string; labels: string[]; status: string }

function fixtureManifest(): LifecycleManifest {
	const rows = ["discover", "validate", "plan", "build", "verify", "release", "launch", "operate", "measure-value", "revenue", "learn"].map(phase => ({
		phase,
		exit_criterion: `Fixture exit for ${phase}.`,
		verbs: ["land"],
		doc: "doc.md",
		test: "test.ts",
		metric: phase === "launch" ? "UNKNOWN" : "closes_7d",
	}));
	return { version: 1, rows };
}

test("LIFECYCLEGAPCHECK1: --gap exits 1 with LIFECYCLE_GAP_OPEN while the facet is missing and 0 once it is filled", () => {
	const root = ownedTmp("lifecycle-gap-check").path;
	try {
		mkdirSync(join(root, "docs"), { recursive: true });
		writeFileSync(join(root, "doc.md"), "fixture doc");
		writeFileSync(join(root, "test.ts"), "fixture test");
		const planted = fixtureManifest();
		planted.rows.find(row => row.phase === "verify")!.doc = null;
		writeFileSync(join(root, "docs", "lifecycle.json"), JSON.stringify(planted));
		const script = join(ROOT, "scripts", "lifecycle-check.ts");
		const gapCheck = (gap: string) => runFixture([process.execPath, script, "--root", root, "--gap", gap], { cwd: root });
		// Planted negative: verify's doc is missing, so its gap stays open and the close is rejected.
		const open = gapCheck("verify:doc");
		expect(open.rc).toBe(1);
		expect(Buffer.from(open.stderr).toString()).toContain("LIFECYCLE_GAP_OPEN: phase verify");
		// Control: a filled facet on the same manifest reads closed.
		const closed = gapCheck("plan:doc");
		expect(closed.rc).toBe(0);
		expect(Buffer.from(closed.stderr).toString()).toContain("LIFECYCLE_GAP_CLOSED: phase plan has its doc");
		// A facet name outside verbs/doc/test/metric is a usage error, never a silent pass.
		expect(gapCheck("verify:docs").rc).toBe(2);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
}, fixtureDeadlineS() * 1000);

test("LIFECYCLEMANIFEST1: a loop-close run files one lifecycle gap bead and a second run files none", async () => {
	const root = ownedTmp("lifecycle-test").path;
	mkdirSync(join(root, "docs"), { recursive: true });
	writeFileSync(join(root, "docs", "lifecycle.json"), JSON.stringify(fixtureManifest()));
	writeFileSync(join(root, "doc.md"), "fixture doc");
	writeFileSync(join(root, "test.ts"), "fixture test");
	const calls: string[][] = [];
	const beads: FixtureBead[] = [];
	let seq = 0;
	const runBr = async (argv: string[]): Promise<LoopCloseBrResult> => {
		calls.push(argv);
		if (argv[0] === "create") {
			seq += 1;
			const id = `lifecycle-test.${seq}`;
			const flag = argv.indexOf("-l");
			const labels = flag >= 0 ? String(argv[flag + 1] ?? "").split(",") : [];
			beads.push({ id, title: String(argv[1] ?? ""), labels, status: "open" });
			return { rc: 0, stdout: JSON.stringify({ id }), stderr: "" };
		}
		if (argv[0] === "list") return { rc: 0, stdout: JSON.stringify({ issues: beads }), stderr: "" };
		return { rc: 0, stdout: "{}", stderr: "" };
	};
	const deps = {
		ledgerPath: join(root, "missing-ledger.jsonl"),
		statePath: join(root, "kit-state", "loop-close.json"),
		home: root, repo: root, actor: "lifecycle-test",
		nowMs: Date.parse("2026-11-12T00:00:00Z"),
		runBr,
		readServiceStatus: async () => [],
		listLiveReadbacks: async () => [],
		runLiveReadback: async () => ({ ok: true }),
	};

	const first = await runLoopClose(deps);
	expect(first.lifecycleFiled).toHaveLength(1);
	expect(first.lifecycleUpdated).toEqual([]);
	const creates = calls.filter(argv => argv[0] === "create");
	expect(creates).toHaveLength(1);
	const label = String(creates[0]![creates[0]!.indexOf("-l") + 1] ?? "");
	expect(label).toContain("lifecycle:launch:metric");

	const second = await runLoopClose(deps);
	expect(calls.filter(argv => argv[0] === "create")).toHaveLength(1);
	expect(second.lifecycleFiled).toEqual([]);
	expect(second.lifecycleUpdated).toEqual(first.lifecycleFiled);
});

test("LIFECYCLEMANIFEST1: the shipped manifest files at most 5 gap beads per run and completes across runs", async () => {
	const manifest = shippedManifest();
	const gaps = lifecycleGaps(manifest);
	// More gaps than one run may file, so the cap and the drain across runs are both exercised.
	expect(gaps.length).toBeGreaterThan(LIFECYCLE_FILE_CAP);
	const root = ownedTmp("lifecycle-burst-test").path;
	const calls: string[][] = [];
	const beads: FixtureBead[] = [];
	let seq = 0;
	const runBr = async (argv: string[]): Promise<LoopCloseBrResult> => {
		calls.push(argv);
		if (argv[0] === "create") {
			seq += 1;
			const id = `lifecycle-burst.${seq}`;
			const flag = argv.indexOf("-l");
			const labels = flag >= 0 ? String(argv[flag + 1] ?? "").split(",") : [];
			beads.push({ id, title: String(argv[1] ?? ""), labels, status: "open" });
			return { rc: 0, stdout: JSON.stringify({ id }), stderr: "" };
		}
		if (argv[0] === "list") return { rc: 0, stdout: JSON.stringify({ issues: beads }), stderr: "" };
		return { rc: 0, stdout: "{}", stderr: "" };
	};
	const deps = {
		ledgerPath: join(root, "missing-ledger.jsonl"),
		statePath: join(root, "kit-state", "loop-close.json"),
		home: root, repo: ROOT, actor: "lifecycle-burst-test",
		nowMs: Date.parse("2026-11-12T00:00:00Z"),
		runBr,
		readServiceStatus: async () => [],
		listLiveReadbacks: async () => [],
		runLiveReadback: async () => ({ ok: true }),
	};
	const titles: string[] = [];
	const seen = new Set<string>();
	let runs = 0;
	for (;;) {
		const result = await runLoopClose(deps);
		runs += 1;
		expect(result.lifecycleFiled.length).toBeLessThanOrEqual(LIFECYCLE_FILE_CAP);
		for (const id of result.lifecycleFiled) seen.add(id);
		if (runs === 1) {
			expect(result.lifecycleFiled).toHaveLength(LIFECYCLE_FILE_CAP);
			for (const id of result.lifecycleFiled) {
				const bead = beads.find(candidate => candidate.id === id);
				titles.push(bead?.title ?? "");
			}
		}
		if (result.lifecycleFiled.length === 0) break;
		if (runs > 10) throw new Error("burst cap never drains the shipped gaps");
	}
	expect(seen.size).toBe(gaps.length);
	// The first run files the first CAP gaps in manifest order.
	expect(titles).toEqual(gaps.slice(0, LIFECYCLE_FILE_CAP).map(gap => `LIFECYCLE: ${gap.phase} missing ${gap.facet}`));
});

// Shared by every lifecycle gap bead (LIFECYCLE_GAP=PHASE:FACET); LIFECYCLE_MANIFEST points at the manifest under test
// (scripts/plant-parent.sh sets it to the parent's copy). Without LIFECYCLE_GAP the test has no gap to check and skips.
test.skipIf(process.env.LIFECYCLE_GAP === undefined)("LIFECYCLEGAPFILLED1: the named lifecycle gap is filled in the manifest under test", () => {
	const gap = process.env.LIFECYCLE_GAP ?? "";
	const split = gap.lastIndexOf(":");
	const phase = split > 0 ? gap.slice(0, split) : "";
	const facet = split > 0 ? gap.slice(split + 1) : "";
	expect(["verbs", "doc", "test", "metric"]).toContain(facet);
	expect(phase).not.toBe("");
	const loaded = loadLifecycleManifest(process.env.LIFECYCLE_MANIFEST ?? join(ROOT, "docs", "lifecycle.json"));
	expect(loaded.reason).toBe("ok");
	const manifest = loaded.manifest as LifecycleManifest;
	expect(validateLifecycleManifest(manifest, ROOT)).toEqual([]);
	const row = manifest.rows.find(candidate => candidate.phase === phase);
	expect(row).toBeDefined();
	expect(lifecycleGaps(manifest).some(open => open.phase === phase && open.facet === facet)).toBe(false);
	if (facet === "metric") {
		expect(row!.metric).not.toBe("UNKNOWN");
		expect(typeof row!.note === "string" && row!.note.trim() !== "").toBe(true);
	}
});

// OPSMAP1: the version 2 manifest fixture (ompkit-0oxx27.1). Both tests load the module under test
// dynamically: LIFECYCLE_MODULE names the planted parent copy when scripts/plant-parent.sh runs them.
function opsmapV2Manifest(): LifecycleManifest {
	const links: Record<string, { to: string; via: string[] }> = {
		discover: { to: "validate", via: ["intake"] },
		validate: { to: "plan", via: [] },
		plan: { to: "build", via: ["planning convert"] },
		build: { to: "verify", via: ["land"] },
		verify: { to: "release", via: ["verify"] },
		release: { to: "launch", via: ["scripts/release-local.sh"] },
		launch: { to: "operate", via: ["milestone launch"] },
		operate: { to: "measure-value", via: ["value"] },
		"measure-value": { to: "revenue", via: [] },
		revenue: { to: "learn", via: [] },
		learn: { to: "discover", via: ["mine", "lessons add"] },
	};
	const base = fixtureManifest();
	return {
		version: 2,
		rows: base.rows.map(row => ({ ...row, links: [links[row.phase]!] })),
		speeds: [
			{ name: "land_tip_elapsed", source: "git-dir:omp-kit/land-tip-events.jsonl", field: "elapsed_ms", unit: "ms" },
			{ name: "conveyor_end_states", source: "dir:var/pipeline", field: "state", unit: "count" },
		],
		breaks: [
			{ class: "BLOCKED:plan-gate", phase: "plan" },
			{ class: "BLOCKED:needs-spec", phase: "plan" },
			{ class: "BLOCKED:admit:preflight", phase: "plan" },
			{ class: "BLOCKED:packet-over-budget", phase: "plan" },
			{ class: "BLOCKED:pr-open", phase: "build" },
			{ class: "BLOCKED:ROLE_NO_RESULT", phase: "build" },
			{ class: "BLOCKED:ROLE_TIMEOUT", phase: "build" },
			{ class: "BLOCKED:SECOND_REVIEW_STALE", phase: "build" },
			{ class: "BLOCKED:replay-fail", phase: "build" },
			{ class: "BLOCKED:replay-checkout", phase: "build" },
			{ class: "PARKED:pr-ci-red", phase: "build" },
			{ class: "BLOCKED:pr-ci-unavailable", phase: "build" },
			{ class: "CANCELLED:operator", phase: "build" },
			{ class: "BLOCKED:land--15", phase: "build" },
			{ class: "BLOCKED:reviewer-gate", phase: "build" },
			{ class: "BLOCKED:BUILDER_NOT_DONE", phase: "build" },
			{ class: "BLOCKED:CANDIDATE_ESCAPES_PATHS", phase: "build" },
			{ class: "BLOCKED:CANDIDATE_NOT_DESCENDANT", phase: "build" },
			{ class: "BLOCKED:pr-land-unverified", phase: "build" },
			{ class: "BLOCKED:verify-refused", phase: "verify" },
			{ class: "BLOCKED:boxes-open", phase: "verify" },
		],
	};
}

function opsmapClone(manifest: LifecycleManifest): LifecycleManifest {
	return JSON.parse(JSON.stringify(manifest)) as LifecycleManifest;
}

async function opsmapValidate(manifest: unknown, root: string): Promise<string[]> {
	const modulePath = process.env.LIFECYCLE_MODULE ?? resolve(import.meta.dir, "../../src/lifecycle.ts");
	const lifecycle = (await import(modulePath)) as typeof import("../../src/lifecycle.ts");
	return lifecycle.validateLifecycleManifest(manifest, root);
}

test("OPSMAP1 manifest v2 links", async () => {
	const root = ownedTmp("opsmap-manifest-links").path;
	try {
		mkdirSync(join(root, "scripts"), { recursive: true });
		writeFileSync(join(root, "doc.md"), "fixture doc");
		writeFileSync(join(root, "test.ts"), "fixture test");
		writeFileSync(join(root, "scripts", "release-local.sh"), "#!/bin/sh\nexit 0\n");
		const manifest = opsmapV2Manifest();
		expect(await opsmapValidate(manifest, root)).toEqual([]);

		const unknownTo = opsmapClone(manifest);
		unknownTo.rows[0]!.links![0]!.to = "nowhere";
		const unknownToFindings = await opsmapValidate(unknownTo, root);
		expect(unknownToFindings.length).toBe(1);
		expect(unknownToFindings[0]!.startsWith("LIFECYCLE_LINK_UNKNOWN_PHASE:")).toBe(true);

		const missing = opsmapClone(manifest);
		delete missing.rows[0]!.links;
		const missingFindings = await opsmapValidate(missing, root);
		expect(missingFindings.length).toBe(1);
		expect(missingFindings[0]!.startsWith("LIFECYCLE_LINK_MISSING:")).toBe(true);

		const unresolved = opsmapClone(manifest);
		unresolved.rows[0]!.links![0]!.via = ["no-such-via"];
		const unresolvedFindings = await opsmapValidate(unresolved, root);
		expect(unresolvedFindings.length).toBe(1);
		expect(unresolvedFindings[0]!.startsWith("LIFECYCLE_LINK_VIA_UNRESOLVED:")).toBe(true);

		const future = opsmapClone(manifest);
		future.version = 3 as 1 | 2;
		const futureFindings = await opsmapValidate(future, root);
		expect(futureFindings.length).toBe(1);
		expect(futureFindings[0]!.startsWith("LIFECYCLE_MANIFEST_VERSION:")).toBe(true);

		const legacy = opsmapClone(manifest);
		legacy.version = 1;
		for (const row of legacy.rows) delete row.links;
		delete legacy.speeds;
		delete legacy.breaks;
		expect(await opsmapValidate(legacy, root)).toEqual([]);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("OPSMAP1 manifest v2 facets", async () => {
	const root = ownedTmp("opsmap-manifest-facets").path;
	try {
		mkdirSync(join(root, "scripts"), { recursive: true });
		writeFileSync(join(root, "doc.md"), "fixture doc");
		writeFileSync(join(root, "test.ts"), "fixture test");
		writeFileSync(join(root, "scripts", "release-local.sh"), "#!/bin/sh\nexit 0\n");
		const manifest = opsmapV2Manifest();
		expect(await opsmapValidate(manifest, root)).toEqual([]);

		const speedsMissing = opsmapClone(manifest);
		delete speedsMissing.speeds;
		const speedsMissingFindings = await opsmapValidate(speedsMissing, root);
		expect(speedsMissingFindings.length).toBe(1);
		expect(speedsMissingFindings[0]!.startsWith("LIFECYCLE_SPEEDS_MISSING:")).toBe(true);

		const emptyUnit = opsmapClone(manifest);
		emptyUnit.speeds![0]!.unit = "";
		const emptyUnitFindings = await opsmapValidate(emptyUnit, root);
		expect(emptyUnitFindings.length).toBe(1);
		expect(emptyUnitFindings[0]!.startsWith("LIFECYCLE_SPEEDS_INVALID:")).toBe(true);

		const duplicateName = opsmapClone(manifest);
		duplicateName.speeds![1]!.name = duplicateName.speeds![0]!.name;
		const duplicateFindings = await opsmapValidate(duplicateName, root);
		expect(duplicateFindings.length).toBe(1);
		expect(duplicateFindings[0]!.startsWith("LIFECYCLE_SPEEDS_INVALID:")).toBe(true);

		const breaksMissing = opsmapClone(manifest);
		delete breaksMissing.breaks;
		const breaksMissingFindings = await opsmapValidate(breaksMissing, root);
		expect(breaksMissingFindings.length).toBe(1);
		expect(breaksMissingFindings[0]!.startsWith("LIFECYCLE_BREAKS_MISSING:")).toBe(true);

		const unknownPhase = opsmapClone(manifest);
		unknownPhase.breaks![0]!.phase = "nowhere";
		const unknownPhaseFindings = await opsmapValidate(unknownPhase, root);
		expect(unknownPhaseFindings.length).toBe(1);
		expect(unknownPhaseFindings[0]!.startsWith("LIFECYCLE_BREAKS_UNKNOWN_PHASE:")).toBe(true);

		const missingClass = opsmapClone(manifest);
		Reflect.deleteProperty(missingClass.breaks![0]!, "class");
		const missingClassFindings = await opsmapValidate(missingClass, root);
		expect(missingClassFindings.length).toBe(1);
		expect(missingClassFindings[0]!.startsWith("LIFECYCLE_BREAKS_INVALID:")).toBe(true);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
