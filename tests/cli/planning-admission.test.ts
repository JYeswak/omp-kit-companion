// Coverage: src/planning-convert.ts, src/planning-score.ts, src/cli.ts, src/project-add.ts, src/tern-native.ts
import { afterAll, expect, test } from "bun:test";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupAllOwnedTmp } from "../../src/kitlib/tmp.ts";
import { resolveRealBr } from "../../src/kitlib/readonly-br.ts";
import type { PlanningAdmissionBinding } from "../../src/planning-convert.ts";
import { loadPlanningScoreConfig, scorePlanningSnapshot } from "../../src/planning-score.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { planningFixture, type ApplyPlanItem } from "./planning-convert.helpers.ts";
import { cli, dispatchedPayloads, goalFixture } from "./project-add.helpers.ts";

afterAll(cleanupAllOwnedTmp);
const f = planningFixture();
const nativeTest = resolveRealBr(process.env.PATH).ok ? test : test.skip;
const oracle = 'test "$#" -eq 0\n';
const reviewEvidence = "The inputs and positive/negative oracle were checked independently.\n";
const review = {
	reviewer: "FixtureReviewer", evidence: "review.md", elapsed_minutes: 1, budget_minutes: 3, open_objections: [],
	marginal_value: "The planted defect and the control resolved the last material objection.",
};
type AdmissionResponse = { admission: {
	verdict: "PASS" | "FAIL" | "UNKNOWN";
	binding?: PlanningAdmissionBinding;
	diagnostics: { code: string; slug?: string; target?: string }[];
} };
type FixtureNode = ApplyPlanItem & { inputs?: string[] };
const seed = (slug: string, dependsOn: string[] = [], inputs = dependsOn.map(dep => dep + "/result")): FixtureNode => ({
	slug, existing: "(new)", dependsOn, inputs,
});
function document(nodes: FixtureNode[], delivery: { kind: "independent" } |
	{ kind: "release"; integration: string; release: string; optional: string[] } = { kind: "independent" }): string {
	const blocks = nodes.map(node => f.planSource([node])
		.replace("ACCEPTANCE:", [`OUTPUT: result`, `ORACLE: oracle.sh`, `INPUT: ${node.inputs?.join(", ") || "(none)"}`, "ACCEPTANCE:"].join("\n"))
		.replace("contributes its positive acceptance criterion.", "produces the result: `sh oracle.sh` -> rc 0")
		.replace("is not applied twice.", "refuses unexpected input: `sh oracle.sh --bad` -> rc 1"));
	return `Planning-Review: ${JSON.stringify({ ...review, delivery })}\n\n${blocks.join("\n\n")}`;
}
function seedEvidence(directory: string): void {
	writeFileSync(join(directory, "oracle.sh"), oracle);
	writeFileSync(join(directory, "review.md"), reviewEvidence);
}
function admit(tracker: string, path: string) {
	return f.runCli(["planning", "convert", "--admit", "--plan", path, "--mission", "core8", "--tracker-root", tracker, "--json"]);
}
async function landed(tracker: string, path: string, source: string): Promise<PlanningAdmissionBinding> {
	writeFileSync(path, source);
	const apply = await f.runCli(f.applyArgs(path, tracker));
	expect(apply.exitCode, apply.stdout + apply.stderr).toBe(0);
	const result = await admit(tracker, path);
	expect(result.exitCode, result.stdout + result.stderr).toBe(0);
	const data: AdmissionResponse = JSON.parse(result.stdout).data;
	expect(data.admission.verdict).toBe("PASS");
	expect(data.admission.diagnostics).toEqual([]);
	const binding = data.admission.binding!;
	for (const digest of [binding.plan_sha256, binding.acceptance_sha256, binding.oracle_sha256,
		binding.review_sha256, binding.dag_sha256, binding.receipt_sha256]) {
		expect(digest).toMatch(/^[a-f0-9]{64}$/);
	}
	const ids = f.issueRows(tracker).filter(row => row.external_ref?.startsWith("core8:")).map(row => row.id).sort();
	expect(binding.projection.map(node => node.id).sort()).toEqual(ids);
	return binding;
}

nativeTest("W09 admits native independent beads and an n-node producer tree; padding cannot help", async () => {
	const sparseTracker = join(f.scratch, "sparse");
	const treeTracker = join(f.scratch, "tree");
	f.initializeTracker(sparseTracker);
	f.initializeTracker(treeTracker);
	seedEvidence(f.scratch);
	const sparsePlan = join(f.scratch, "sparse.md");
	const sparseNodes = [seed("alpha"), seed("beta"), seed("gamma")];
	const sparse = await landed(sparseTracker, sparsePlan, document(sparseNodes));
	expect(sparse.projection.map(node => node.depends_on)).toEqual([[], [], []]);

	const treePlan = join(f.scratch, "tree.md");
	const treeNodes = [seed("root"), seed("left", ["root"]), seed("right", ["root"]), seed("release", ["left"])];
	const treeSource = document(treeNodes);
	const tree = await landed(treeTracker, treePlan, treeSource);
	const [root, left, right, release] = tree.projection;
	expect([root!.depends_on, left!.depends_on, right!.depends_on, release!.depends_on]).toEqual([[], [root!.id], [root!.id], [left!.id]]);
	expect(release).toMatchObject({ inputs: ["left/result"], outputs: ["result"], oracles: ["oracle.sh"] });
	expect((JSON.parse((await admit(treeTracker, treePlan)).stdout).data as AdmissionResponse).admission.binding).toEqual(tree);
	f.nativeOutput(["dep", "add", release!.id, root!.id], treeTracker);
	const padded = await admit(treeTracker, treePlan);
	expect(padded.exitCode, padded.stdout + padded.stderr).toBe(1);
	expect((JSON.parse(padded.stdout).data as AdmissionResponse).admission).toMatchObject({ verdict: "FAIL", diagnostics: [expect.objectContaining({ code: "PROJECTION_EDGE_MISMATCH", target: release!.id })] });
	writeFileSync(treePlan, treeSource.replace("depends-on: left", "depends-on: left, root"));
	const matchingPadding = await admit(treeTracker, treePlan);
	expect(matchingPadding.exitCode, matchingPadding.stdout + matchingPadding.stderr).toBe(1);
	expect((JSON.parse(matchingPadding.stdout).data as AdmissionResponse).admission).toMatchObject({
		verdict: "FAIL", diagnostics: [{ code: "UNNECESSARY_DEPENDENCY", slug: "release", target: "root" }],
	});
	f.nativeOutput(["dep", "remove", release!.id, root!.id], treeTracker);
	writeFileSync(treePlan, treeSource);
	f.nativeOutput(["dep", "remove", release!.id, left!.id], treeTracker);
	const missingNative = await admit(treeTracker, treePlan);
	expect(missingNative.exitCode, missingNative.stdout + missingNative.stderr).toBe(1);
	expect((JSON.parse(missingNative.stdout).data as AdmissionResponse).admission).toMatchObject({
		verdict: "FAIL", diagnostics: expect.arrayContaining([{ code: "REQUIRED_INPUT_EDGE_MISSING", slug: "release", target: "left/result", line: expect.any(Number), message: expect.any(String) }]),
	});
	f.nativeOutput(["dep", "add", release!.id, left!.id], treeTracker);
	expect((JSON.parse((await admit(treeTracker, treePlan)).stdout).data as AdmissionResponse).admission.binding).toEqual(tree);
}, fixtureDeadlineS(25) * 1000);

nativeTest("W09 refuses named graph and evidence defects before tracker or dispatch effects", async () => {
	const seat = await goalFixture();
	// RIPSEND1: deliverToTernSeat writes with `tern send <block> paste/keys` and
	// proves from the session journal, never polling `tern inspect`. The shared
	// fixture's fake tern adopts a goal only after four later inspects (the old
	// poll-observation shape) and logs dispatches only on the retired `ctl` path;
	// teach this test's stub to log the send and adopt the goal on keys Enter.
	const ternStub = join(seat.bin, "tern");
	const stub = readFileSync(ternStub, "utf8");
	const pasteNeedle = 'if (args[2] === "paste") {\n\t\tconst payload = args.slice(3).join(" ");';
	const keysNeedle = 'if (args[2] === "keys") { process.exit(0); }';
	expect(stub).toContain(pasteNeedle);
	expect(stub).toContain(keysNeedle);
	const goalPaste = `${pasteNeedle}\n\t\tif (payload.startsWith("/goal set ")) {\n\t\t\tif (!fs.existsSync(file)) {\n\t\t\t\tconst header = JSON.stringify({ type: "session", version: 3, id: "s1-" + block, cwd: repo }) + "\\n";\n\t\t\t\tconst init = JSON.stringify({ type: "message", id: "m1", parentId: null, message: { role: "assistant", content: [{ type: "text", text: "ready" }], stopReason: "stop" } }) + "\\n";\n\t\t\t\tfs.writeFileSync(file, header + init);\n\t\t\t}\n\t\t\tfs.appendFileSync(dir + "/dispatched.log", JSON.stringify(payload) + "\\n");\n\t\t\tfs.writeFileSync(stageFile(block), JSON.stringify({ payload, file, adopted: false, createdAt: count() }));\n\t\t\tprocess.exit(0);\n\t\t}`;
	const keysAdopt = `if (args[2] === "keys") {\n\t\tconst staged = (() => { try { return JSON.parse(fs.readFileSync(stageFile(block), "utf8")); } catch { return null; } })();\n\t\tif (staged !== null && !staged.adopted && staged.payload.startsWith("/goal set ")) {\n\t\t\tconst lines = fs.readFileSync(file, "utf8").split("\\n").filter((line) => line.trim() !== "");\n\t\t\tlet parent = "m1";\n\t\t\ttry { const tip = JSON.parse(lines[lines.length - 1]); if (tip !== null && typeof tip === "object" && typeof tip.id === "string" && tip.id !== "") parent = tip.id; } catch {}\n\t\t\tconst objective = staged.payload.slice("/goal set ".length).trim();\n\t\t\tconst stamp = "goal-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8);\n\t\t\tconst entry = { type: "mode_change", id: "g-" + stamp, parentId: parent, mode: "goal", data: { goal: { id: stamp, objective, status: "active" } } };\n\t\t\tfs.appendFileSync(file, JSON.stringify(entry) + "\\n");\n\t\t\tstaged.adopted = true;\n\t\t\tfs.writeFileSync(stageFile(block), JSON.stringify(staged));\n\t\t}\n\t\tprocess.exit(0);\n\t}`;
	writeFileSync(ternStub, stub.replace(pasteNeedle, goalPaste).replace(keysNeedle, keysAdopt));
	try {
		// The CLI uses actual br against the fixture DB. Only the Tern transport is simulated.
		f.initializeTracker(seat.repo);
		seedEvidence(seat.repo);
		const path = join(seat.repo, "PLAN_core8.md");
		const producer = seed("producer");
		const consumer = seed("consumer", ["producer"]);
		const unrelated = seed("unrelated");
		const baseline = document([producer, consumer, unrelated]);
		const binding = await landed(seat.repo, path, baseline);
		const trackerBefore = f.issueRows(seat.repo);
		const dbFile = join(seat.repo, ".beads", "beads.db");
		const dbBefore = readFileSync(dbFile);
		const journal = seat.sessionFile(seat.directorBlock);
		const journalBefore = readFileSync(journal);
		const sendsBefore = dispatchedPayloads(seat);
		const pending = join(seat.stateRoot, "..", "tern-pending");
		const pendingBefore = existsSync(pending) ? readdirSync(pending).sort() : [];
		const goalArgs = ["project", "goal", "skillgrowth", "--set", "Deliver the reviewed graph", "--plan-path", path,
			"--mission", "core8", "--tracker-root", seat.repo, "--apply", "--yes", "--json"];
		const approved = ["--admission-receipt", binding.receipt_sha256];
		const refuseGoal = async (code: string, extra: string[] = approved, defect?: string) => {
			const result = await cli(seat, [...goalArgs, ...extra]);
			expect(result.code, result.out + result.err).toBe(2);
			const error = JSON.parse(result.out).errors[0];
			expect(error.code).toBe(code);
			if (defect) expect(error.message).toContain(defect);
			expect(dispatchedPayloads(seat)).toEqual(sendsBefore);
			expect(readFileSync(journal)).toEqual(journalBefore);
			expect(existsSync(pending) ? readdirSync(pending).sort() : []).toEqual(pendingBefore);
		};
		await refuseGoal("PLAN_ADMISSION_RECEIPT_REQUIRED", []);

		// This has the same native tracker, long descriptions and nonblank original boxes.
		// In build-stage diagnostic mode all applicable metrics can pass while a producer edge is absent from the plan.
		const config = loadPlanningScoreConfig(f.repoRoot, f.scratch, f.scratch);
		const snapshot = { repoPath: seat.repo, trackerPath: seat.repo, mission: "core8", planPath: path,
			planExists: true, repoCommits: [{ sha: "code", subject: "feat: implementation", timestamp: 100, changedPaths: ["src/product.ts"] }],
			trackerCommits: [], nowEpochSeconds: 101, stage: "build",
			beads: trackerBefore.filter(row => row.external_ref?.startsWith("core8:")).map(row => ({
				...row, description: row.description + " Inspect `src/product.ts`." + " reviewed fixture detail".repeat(20),
			})),
			ci: { mode: "local", check: "bun test", branchHeadSha: "code", localReceipts: [{ sha: "code", exit_code: 0, time: new Date(101_000).toISOString() }] },
		};
		const diagnostic = scorePlanningSnapshot(snapshot, config.tuning);
		expect(diagnostic).toMatchObject({ status: "PASS", weighted_score: 100 });

		const missingEdge = document([producer, { ...consumer, dependsOn: ["unrelated"] }, unrelated]);
		const cases = [
			[document([seed("producer", ["consumer"]), consumer, unrelated]), "DEPENDENCY_CYCLE", { slug: "producer" }],
			[document([producer, { ...consumer, dependsOn: ["producer", "missing-node"] }, unrelated]), "DANGLING_DEPENDENCY", { slug: "consumer", target: "missing-node" }],
			[document([producer, consumer, unrelated, producer]), "DUPLICATE_IDENTIFIER", { slug: "producer" }],
			[missingEdge, "REQUIRED_INPUT_EDGE_MISSING", { slug: "consumer", target: "producer/result" }],
			[baseline.replace("ACCEPTANCE:\n- [a] producer produces the result: `sh oracle.sh` -> rc 0\n- [a] Planted negative: producer refuses unexpected input: `sh oracle.sh --bad` -> rc 1", "ACCEPTANCE:"), "ACCEPTANCE_MISSING", { slug: "producer" }],
			[baseline.replace("existing: (new)", "existing: nonexistent-native-id"), "FOREIGN_TARGET", { slug: "producer", target: "nonexistent-native-id" }],
			[baseline.replace("INPUT: producer/result", "INPUT: producer/not-produced"), "REQUIRED_INPUT_UNRESOLVED", { slug: "consumer", target: "producer/not-produced" }],
			[baseline.replace('"open_objections":[]', '"open_objections":["rollback unchecked"]'), "REVIEW_OBJECTIONS_OPEN", {}],
			[baseline.replace('"elapsed_minutes":1', '"elapsed_minutes":4'), "REVIEW_BUDGET_EXCEEDED", {}],
			[baseline.replace('"evidence":"review.md"', '"evidence":"missing-review.md"'), "REVIEW_EVIDENCE_UNREADABLE", { target: "missing-review.md" }],
		] as const;
		for (const [index, [source, code, context]] of cases.entries()) {
			writeFileSync(path, source);
			const result = await admit(seat.repo, path);
			expect(result.exitCode, result.stdout + result.stderr).toBe(1);
			const data: AdmissionResponse = JSON.parse(result.stdout).data;
			expect(data.admission, code).toMatchObject({ verdict: "FAIL", diagnostics: expect.arrayContaining([expect.objectContaining({ code, ...context })]) });
			expect(data.admission.binding).toBeUndefined();
			if (index < 5) await refuseGoal("PLAN_ADMISSION_REJECTED", approved, code);
		}
		writeFileSync(path, baseline);
		writeFileSync(join(seat.repo, "review.md"), reviewEvidence + "Amended review.\n");
		await refuseGoal("PLAN_ADMISSION_STALE");
		writeFileSync(join(seat.repo, "review.md"), reviewEvidence);
		expect(f.issueRows(seat.repo)).toEqual(trackerBefore);
		expect(readFileSync(dbFile)).toEqual(dbBefore);

		// The fourth inspect follows project-goal's three initial state reads and starts delivery observation.
		const tern = seat.env.TERN_CTL_BIN!;
		const observer = readFileSync(tern, "utf8");
		const inspectCount = Number(readFileSync(join(seat.dir, "tern-state", "inspect-count"), "utf8"));
		const oraclePath = join(seat.repo, "oracle.sh");
		const drift = oracle + "# Changed during native observation\n";
		// RIPSEND1: the retired pane-lock helper is gone (native delivery takes no locks);
		// this is only a unique probe path for the inspect-count hook below.
		const lock = join(seat.stateRoot, "probe-lock", `tern-${seat.directorBlock}`);
		const inject = "fs.writeFileSync(stateFile, String(n));";
		expect(observer).toContain(inject);
		writeFileSync(tern, observer.replace(inject, `${inject}\nif (n === ${inspectCount + 4} && !fs.existsSync(${JSON.stringify(lock)})) fs.writeFileSync(${JSON.stringify(oraclePath)}, ${JSON.stringify(drift)});`));
		await refuseGoal("PLAN_ADMISSION_STALE");
		expect(readFileSync(oraclePath, "utf8")).toBe(drift);
		writeFileSync(tern, observer);
		writeFileSync(oraclePath, oracle);
		const healthy = await cli(seat, [...goalArgs, ...approved]);
		expect(healthy.code, healthy.out + healthy.err).toBe(0);
		expect(JSON.parse(healthy.out).data).toMatchObject({ action: "APPLIED", admission: binding });
		const objective = `Deliver the reviewed graph\n[Planning admission core8 ${binding.receipt_sha256}]`;
		expect(dispatchedPayloads(seat)).toEqual([...sendsBefore, `/goal set ${objective}`]);
		expect(readFileSync(journal, "utf8")).toContain(JSON.stringify(objective));
	} finally {
		seat.killDecoys();
		seat.mail.server.stop(true);
	}
}, fixtureDeadlineS(30) * 1000);

nativeTest("W09 stamps required native integration and release paths and refuses a vacuous negative", async () => {
	const tracker = join(f.scratch, "release-journey");
	f.initializeTracker(tracker);
	seedEvidence(f.scratch);
	const path = join(f.scratch, "release-journey.md");
	const nodes = [seed("build"), seed("integration", ["build"]), seed("release", ["integration"]), seed("maintenance")];
	const delivery = { kind: "release" as const, integration: "integration", release: "release", optional: ["maintenance"] };
	const valid = document(nodes, delivery);
	const binding = await landed(tracker, path, valid);
	const [build, integration, release, maintenance] = binding.projection;
	expect(binding.delivery).toEqual({ kind: "release", integration_id: integration!.id, release_id: release!.id,
		required_ids: [build!.id, integration!.id, release!.id].sort(), optional_ids: [maintenance!.id] });
	const assertRefused = async (code: string, context: Record<string, string>) => {
		const before = f.issueRows(tracker);
		const result = await admit(tracker, path);
		expect(result.exitCode, result.stdout + result.stderr).toBe(1);
		const data: AdmissionResponse = JSON.parse(result.stdout).data;
		expect(data.admission, code).toMatchObject({ verdict: "FAIL", diagnostics: expect.arrayContaining([expect.objectContaining({ code, ...context })]) });
		expect(data.admission.binding).toBeUndefined();
		expect(f.issueRows(tracker)).toEqual(before);
	};
	// Same landed graph; removing maintenance's optional disposition makes it a required orphan.
	writeFileSync(path, document(nodes, { ...delivery, optional: [] }));
	await assertRefused("DELIVERY_REQUIRED_UNREACHABLE", { slug: "maintenance", target: maintenance!.id });
	writeFileSync(path, document(nodes, { ...delivery, integration: "build", optional: ["maintenance"] }));
	await assertRefused("DELIVERY_REQUIRED_UNREACHABLE", { slug: "integration", target: integration!.id });
	writeFileSync(path, document(nodes, { ...delivery, optional: ["maintenance", "build"] }));
	await assertRefused("DELIVERY_OPTIONAL_BLOCKS", { slug: "build", target: build!.id });

	// Match the native acceptance exactly so the comparison to the tracker cannot mask the defect.
	const original = String(f.showNativeIssue(tracker, build!.id).acceptance_criteria);
	const negative = "`sh oracle.sh --bad` -> rc 1";
	const duplicate = "`sh   'oracle.sh'` -> exit 0: Only the wording changed";
	f.nativeOutput(["update", build!.id, "--acceptance-criteria", original.replace(negative, duplicate)], tracker);
	writeFileSync(path, valid.replace(negative, duplicate));
	await assertRefused("VACUOUS_PLANTED_NEGATIVE", { slug: "build", target: "a" });

	f.nativeOutput(["update", build!.id, "--acceptance-criteria", original], tracker);
	writeFileSync(path, valid);
	const restored = await admit(tracker, path);
	expect(restored.exitCode, restored.stdout + restored.stderr).toBe(0);
	expect((JSON.parse(restored.stdout).data as AdmissionResponse).admission.binding).toEqual(binding);
}, fixtureDeadlineS(25) * 1000);

nativeTest("W09 graph receipts neither execute acceptance nor claim behavioral proof", async () => {
	const tracker = join(f.scratch, "declared-only");
	f.initializeTracker(tracker);
	writeFileSync(join(tracker, "review.md"), reviewEvidence);
	const marker = join(tracker, "oracle-executed");
	writeFileSync(join(tracker, "oracle.sh"), `touch ${JSON.stringify(marker)}\nexit 0\n`);
	const source = document([seed("restore")])
		.replace("`sh oracle.sh` -> rc 0", "`sh oracle.sh control` -> rc 0")
		.replace("`sh oracle.sh --bad` -> rc 1", "`sh oracle.sh defect` -> rc 0");
	const path = join(tracker, "declared-only.md");
	const binding = await landed(tracker, path, source);
	expect(binding.proof).toEqual({
		kind: "native-graph-and-revision-binding", acceptance: "declared-not-executed",
		requirement_mapping: "not-established", review_authority: "not-authenticated", dispatch_authority: "not-established",
	});
	const human = await f.runCli(["planning", "convert", "--admit", "--plan", path, "--mission", "core8", "--tracker-root", tracker]);
	expect(human.exitCode, human.stdout + human.stderr).toBe(0);
	expect(human.stdout).toContain("Acceptance and oracle commands were not executed.");
	expect(human.stdout).toContain("does not establish requirement coverage, authenticate review, or authorize dispatch or release");
	expect(existsSync(marker)).toBe(false);
}, fixtureDeadlineS(15) * 1000);
