import { createHash } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, readlinkSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { expect, test } from "bun:test";
import { runSync } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
const bunFile = (path: string) => Bun.file(path);
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";
import { nativeTestEnv } from "./apply-policy.helpers.ts";
import { analyzeRegexBudgetOutput, applyPlugin, planPlugin, pluginPackageHash, pluginProfileHashes, pluginReceiptPaths, pluginRowErrors, readPluginReceipt, undoPlugin, type PluginProfile, type PluginRunner, type PluginSnapshot } from "../../src/apply-plugin.ts";
import { createPluginRunner } from "../../src/cli.ts";

const store = "/fixture/releases/0.2.5";
const scratchRoot = join(process.cwd(), "var", "agent-tmp");

function makeStateRoot(label: string): string {
	mkdirSync(scratchRoot, { recursive: true });
	const dir = ownedTmp(`prof1-${label}`, { root: scratchRoot }).path;
	return dir;
}
function filesystemKind(path: string): "ABSENT" | "FILE" | "DIRECTORY" | "SYMLINK" | "OTHER" {
	try {
		const stat = lstatSync(path);
		if (stat.isSymbolicLink()) return "SYMLINK";
		if (stat.isFile()) return "FILE";
		if (stat.isDirectory()) return "DIRECTORY";
		return "OTHER";
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === "ENOENT") return "ABSENT";
		throw error;
	}
}

function runner(): { runner: PluginRunner; calls: string[][]; state: Map<string, PluginSnapshot> } {
	const calls: string[][] = [];
	const state = new Map<string, PluginSnapshot>();
	const initial = (profile: string): PluginSnapshot => ({
		installed: false, target: null, link_path: `/fixture/user-home/${profile}/plugins/node_modules/omp-kit-companion`,
		plugins_dir_hash: "before-tree", lock_hash: "before-lock", disabled_rules: [], link_kind: "ABSENT",
	});
	const snapshot = (profile: string) => state.get(profile) ?? initial(profile);
	return { calls, state, runner: {
		snapshot,
		invoke: (profile, args) => {
			calls.push([profile, ...args]);
			const before = snapshot(profile);
			const action = args[1];
			state.set(profile, action === "link"
				? { ...before, installed: true, target: args[2]!, version: "0.2.5", link_kind: "SYMLINK", plugins_dir_hash: "after-tree", lock_hash: "after-lock" }
				: { ...initial(profile), disabled_rules: before.disabled_rules });
			return { code: 0, stdout: "", stderr: "" };
		},
		setDisabledRules: (profile, rules) => {
			calls.push([profile, "config", "set", "ttsr.disabledRules", JSON.stringify(rules)]);
			state.set(profile, { ...snapshot(profile), disabled_rules: [...rules] });
			return { code: 0, stdout: "", stderr: "" };
		},
	} };
}

test("plans all writable profiles and names DUAL_CONFIG skips", () => {
	const plan = planPlugin(store, [{ name: "default", configFiles: ["config.yml"] }, { name: "codex", configFiles: ["config.yml"] }, { name: "claude", configFiles: ["config.yml", "config.yaml"] }]);
	expect(plan.steps.map(step => step.profile)).toEqual(["default", "codex"]);
	expect(plan.skipped).toEqual([{ profile: "claude", reason: "DUAL_CONFIG" }]);
});

test("applies per-profile links and persists one receipt", () => {
	const fake = runner();
	const stateRoot = makeStateRoot("apply");
	try {
		const receipt = applyPlugin(planPlugin(store, [{ name: "default", configFiles: ["config.yml"] }]), fake.runner, stateRoot);
		expect(receipt.rows[0]).toMatchObject({ profile: "default", status: "APPLIED" });
		expect(fake.calls[0]).toEqual(["default", "plugin", "link", store]);
		const receiptPath = join(stateRoot, `plugin-${receipt.id}.json`);
		expect(existsSync(receiptPath)).toBe(true);
		expect(JSON.parse(readFileSync(receiptPath, "utf8")).schema_version).toBe(1);
	} finally {
		rmSync(stateRoot, { recursive: true, force: true });
	}
});

test("undo restores an absent prior plugin", () => {
	const fake = runner();
	const stateRoot = makeStateRoot("undo-absent");
	try {
		const receipt = applyPlugin(planPlugin(store, [{ name: "default", configFiles: ["config.yml"] }]), fake.runner, stateRoot);
		const rows = undoPlugin(receipt, fake.runner);
		expect(rows).toEqual([{ profile: "default", status: "RESTORED" }]);
		expect(fake.calls).toEqual([["default", "plugin", "link", store], ["default", "plugin", "uninstall", "omp-kit-companion"]]);
	} finally {
		rmSync(stateRoot, { recursive: true, force: true });
	}
});
test("refuses a store nested inside a profile plugin directory", () => {
	expect(() => planPlugin("/fixture/user-home/.omp/plugins/node_modules/omp-kit-companion", [{ name: "default", configFiles: ["config.yml"], pluginDir: "/fixture/user-home/.omp/plugins" }])).toThrow("STORE_INSIDE_PROFILE_PLUGIN_DIR");
});
test("names a profile when postcheck loses its plugin rules", () => {
	const fake = runner();
	const stateRoot = makeStateRoot("postcheck");
	try {
		const receipt = applyPlugin(planPlugin(store, [{ name: "default", configFiles: ["config.yml"] }, { name: "codex", configFiles: ["config.yml"] }]), { ...fake.runner, postcheck: profile => profile === "codex" ? { ok: false, reason: "POSTCHECK_PARTIAL:PLUGIN_RULES_DIR_MISSING" } : { ok: true } }, stateRoot);
		expect(receipt.rows.find(row => row.profile === "default")?.status).toBe("APPLIED");
		expect(receipt.rows.find(row => row.profile === "codex")).toMatchObject({ status: "PARTIAL", reason: "POSTCHECK_PARTIAL:PLUGIN_RULES_DIR_MISSING" });
	} finally {
		rmSync(stateRoot, { recursive: true, force: true });
	}
});
// PLUGINPOSTIMAGE1 (ompkit-upgradeloop-qum98.19.1): one fresh terminal snapshot per profile operation feeds both
// the postcheck and the receipt, so a profile is observed once after its last mutation instead of twice.
function observingRunner(fake: ReturnType<typeof runner>, reads: string[], postcheck?: PluginRunner["postcheck"]): PluginRunner {
	return {
		...fake.runner,
		snapshot: profile => {
			reads.push(profile);
			return fake.runner.snapshot(profile);
		},
		...(postcheck ? { postcheck } : {}),
	};
}
test("PLUGINPOSTIMAGE1: the terminal postcheck and the receipt read one snapshot per linked profile", () => {
	const fake = runner();
	const stateRoot = makeStateRoot("postimage-count");
	const reads: string[] = [];
	const judged: PluginSnapshot[] = [];
	const profiles = Array.from({ length: 24 }, (_, index) => ({ name: index === 0 ? "default" : `p${String(index).padStart(2, "0")}`, configFiles: ["config.yml"] }));
	try {
		const receipt = applyPlugin(planPlugin(store, profiles), observingRunner(fake, reads, (_profile, snapshot) => {
			if (snapshot) judged.push(snapshot);
			return { ok: true };
		}), stateRoot);
		expect(receipt.rows.map(row => row.status)).toEqual(profiles.map(() => "APPLIED"));
		// Initial, recheck and pre-mutation reads plus exactly one terminal read: the receipt adds none.
		expect(reads.length - 3 * profiles.length).toBe(profiles.length);
		// The postcheck judged the very snapshot the receipt persisted, so no mutation can slip between them.
		expect(judged.length).toBe(profiles.length);
		for (const [index, row] of receipt.rows.entries()) expect(judged[index]).toBe(row.after as PluginSnapshot);
		for (const row of receipt.rows) expect(fake.runner.snapshot(row.profile)).toEqual(row.after);
	} finally {
		rmSync(stateRoot, { recursive: true, force: true });
	}
});

test("PLUGINPOSTIMAGE1: an unchanged profile feeds its one terminal snapshot to the postcheck and the receipt", () => {
	const fake = runner();
	const stateRoot = makeStateRoot("postimage-unchanged");
	const before = { ...fake.runner.snapshot("default"), installed: true, target: resolve(store), link_kind: "SYMLINK" as const };
	const reads: string[] = [];
	const observed: PluginSnapshot[] = [];
	fake.state.set("default", before);
	const constant = observingRunner(fake, reads);
	const plan = planPlugin(store, [{ name: "default", configFiles: ["config.yml"] }], new Map([["default", before]]));
	try {
		expect(plan.steps[0]?.action).toBe("UNCHANGED");
		const receipt = applyPlugin(plan, { ...constant, postcheck: (_profile, snapshot) => {
			if (snapshot) observed.push(snapshot);
			return { ok: snapshot?.target === before.target };
		} }, stateRoot);
		expect(receipt.rows[0]).toMatchObject({ profile: "default", status: "UNCHANGED", after: before });
		// PLUGINREADBATCH1: no mutation is coming; the fresh current read is the terminal postimage.
		expect(reads).toEqual(["default"]);
		expect(observed).toEqual([before]);
		expect(fake.calls).toEqual([]);
	} finally {
		rmSync(stateRoot, { recursive: true, force: true });
	}
});

test("PLUGINREADBATCH1: unchanged profiles read once and stale lock, wrong link and changed policy still refuse", () => {
	const fake = runner();
	const stateRoot = makeStateRoot("pluginreadbatch");
	const profiles = Array.from({ length: 24 }, (_, index) => ({ name: index === 0 ? "default" : `p${String(index).padStart(2, "0")}`, configFiles: ["config.yml"] }));
	const snapshots = new Map<string, PluginSnapshot>();
	for (const profile of profiles) {
		const snapshot = { ...fake.runner.snapshot(profile.name), installed: true, target: resolve(store), link_kind: "SYMLINK" as const, plugins_dir_hash: "tree", lock_hash: "lock", disabled_rules: [] };
		fake.state.set(profile.name, snapshot);
		snapshots.set(profile.name, { ...snapshot });
	}
	const reads: string[] = [];
	const observed: PluginSnapshot[] = [];
	const wrapped = observingRunner(fake, reads, (_profile, snapshot) => {
		if (snapshot) observed.push(snapshot);
		return { ok: true };
	});
	try {
		const plan = planPlugin(store, profiles, snapshots);
		expect(plan.steps.every(step => step.action === "UNCHANGED")).toBe(true);
		const receipt = applyPlugin(plan, wrapped, stateRoot);
		expect(receipt.rows.map(row => row.status)).toEqual(profiles.map(() => "UNCHANGED"));
		// One fresh current read per eligible profile; the pre-mutation recheck and second terminal read are gone.
		expect(reads.length).toBe(profiles.length);
		for (const [index, row] of receipt.rows.entries()) expect(observed[index]).toBe(row.after as PluginSnapshot);
		for (const row of receipt.rows) expect(fake.state.get(row.profile)).toEqual(row.after as PluginSnapshot);

		const planted = (mutate: (state: PluginSnapshot) => void) => {
			const local = runner();
			const name = "default";
			const snapshot = { ...local.runner.snapshot(name), installed: true, target: resolve(store), link_kind: "SYMLINK" as const, plugins_dir_hash: "tree", lock_hash: "lock", disabled_rules: [] };
			local.state.set(name, snapshot);
			const planOne = planPlugin(store, [{ name, configFiles: ["config.yml"] }], new Map([[name, { ...snapshot }]]));
			mutate(local.state.get(name)!);
			return applyPlugin(planOne, local.runner, stateRoot).rows[0];
		};
		expect(planted(state => { state.lock_hash = "changed-lock"; })).toMatchObject({ status: "REFUSED", reason: "FRESH_PLAN" });
		expect(planted(state => { state.target = "/fixture/releases/0.0.9"; })).toMatchObject({ status: "REFUSED", reason: "FRESH_PLAN" });
		expect(planted(state => { state.disabled_rules = ["ttsr.disabledRules"]; })).toMatchObject({ status: "REFUSED", reason: "FRESH_PLAN" });
	} finally {
		rmSync(stateRoot, { recursive: true, force: true });
	}
});

test("PLUGINPOSTIMAGE1 planted: a wrong link after the link is PARTIAL on that postimage and refuses undo", () => {
	const stateRoot = makeStateRoot("postimage-wrong-link");
	const profile = "default", pluginDir = join(stateRoot, "plugins");
	mkdirSync(join(pluginDir, "node_modules"), { recursive: true });
	const linkPath = join(pluginDir, "node_modules", "omp-kit-companion");
	const before: PluginSnapshot = { installed: false, target: null, link_path: linkPath, plugins_dir_hash: null, lock_hash: null };
	let linked = false;
	const observing = (): PluginSnapshot => {
		const hashes = pluginProfileHashes(pluginDir);
		if (!linked) return { ...before, ...hashes, link_kind: "ABSENT", lock_kind: "ABSENT", plugin_dir_present: true, node_modules_present: true, disabled_rules: [] };
		return { ...before, ...hashes, installed: true, target: "/fixture/releases/0.2.4", link_kind: "SYMLINK",
			link_target_text: "/fixture/releases/0.2.4", plugin_dir_present: true, node_modules_present: true, disabled_rules: [] };
	};
	const writes: string[] = [];
	const runnerWithWrongLink: PluginRunner = {
		snapshot: observing,
		invoke: (name, args) => {
			writes.push([name, ...args].join(" "));
			linked = true;
			symlinkSync("/fixture/releases/0.2.4", linkPath, "dir");
			return { code: 0, stdout: "", stderr: "" };
		},
		postcheck: (name, snapshot) => {
			const observed = snapshot ?? observing();
			return observed.snapshot_issue === undefined && observed.installed && observed.target === store
				? { ok: true }
				: { ok: false, reason: "POSTCHECK_PARTIAL:PLUGIN_PACKAGE_MISMATCH" };
		},
	};
	try {
		const plan = planPlugin(store, [{ name: profile, configFiles: ["config.yml"], pluginDir }], new Map([[profile, observing()]]));
		expect(plan.steps[0]?.action).toBe("LINK");
		const receipt = applyPlugin(plan, runnerWithWrongLink, stateRoot);
		const row = receipt.rows[0];
		// Planted negative: the terminal postimage saw the wrong link, so this is PARTIAL, never APPLIED.
		expect(row).toMatchObject({ profile, status: "PARTIAL", reason: "POSTCHECK_PARTIAL:PLUGIN_PACKAGE_MISMATCH" });
		expect(row?.after?.target).toBe("/fixture/releases/0.2.4");
		expect(writes).toEqual([`${profile} plugin link ${store}`]);
		// The receipt's postimage is the observed wrong link: undo re-reads it, agrees it is unchanged, and refuses
		// to restore over a link it cannot prove it wrote.
		let reads = 0;
		const undoing: PluginRunner = { ...runnerWithWrongLink, snapshot: name => { reads++; return observing(); } };
		expect(undoPlugin(receipt, undoing, stateRoot)).toEqual([{ profile, status: "REFUSED", reason: "PLUGIN_UNDO_LINK_POSTIMAGE_MISMATCH" }]);
		expect(reads).toBe(2);
		expect(linked).toBe(true);
	} finally {
		rmSync(stateRoot, { recursive: true, force: true });
	}
});

test("plugin profile hashes cover the OMP link and registry files, not unrelated cache entries", () => {
	const scratchRoot = join(process.cwd(), "var", "agent-tmp");
	mkdirSync(scratchRoot, { recursive: true });
	const dir = ownedTmp("plugin-hash-test", { root: scratchRoot }).path;
	const plugins = join(dir, "plugins");
	mkdirSync(plugins);
	const linkPath = join(plugins, "node_modules", "omp-kit-companion");
	const runtimeConfig = join(plugins, "installed_plugins.json");
	const lock = join(plugins, "omp-plugins.lock.json");
	mkdirSync(join(plugins, "node_modules"), { recursive: true });
	symlinkSync("/fixture/releases/old", linkPath, "dir");
	writeFileSync(runtimeConfig, "{}\n");
	writeFileSync(lock, "{}\n");
	try {
		const before = pluginProfileHashes(plugins);
		expect(before.plugins_dir_hash).toMatch(/^[0-9a-f]{64}$/);
		expect(before.lock_hash).toMatch(/^[0-9a-f]{64}$/);
		expect(pluginProfileHashes(plugins)).toEqual(before);

		mkdirSync(join(plugins, "cache"));
		writeFileSync(join(plugins, "cache", "entry"), "unrelated");
		expect(pluginProfileHashes(plugins)).toEqual(before);

		rmSync(linkPath);
		symlinkSync("/fixture/releases/new", linkPath, "dir");
		const changedLink = pluginProfileHashes(plugins);
		expect(changedLink.plugins_dir_hash).not.toBe(before.plugins_dir_hash);
		expect(changedLink.lock_hash).toBe(before.lock_hash);

		writeFileSync(runtimeConfig, "{\"plugins\":[]}\n");
		const changedRuntime = pluginProfileHashes(plugins);
		expect(changedRuntime.plugins_dir_hash).not.toBe(changedLink.plugins_dir_hash);
		expect(changedRuntime.lock_hash).toBe(before.lock_hash);

		writeFileSync(lock, "{\"plugins\":[]}\n");
		const changedLock = pluginProfileHashes(plugins);
		expect(changedLock.plugins_dir_hash).not.toBe(changedRuntime.plugins_dir_hash);
		expect(changedLock.lock_hash).not.toBe(before.lock_hash);

		const absent = pluginProfileHashes(join(dir, "absent"));
		expect(absent.plugins_dir_hash).toMatch(/^[0-9a-f]{64}$/);
		expect(absent.lock_hash).toMatch(/^[0-9a-f]{64}$/);
		expect(pluginProfileHashes(join(dir, "absent"))).toEqual(absent);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
test("plugin package identity covers its manifest, rules, and extensions", () => {
	const stateRoot = makeStateRoot("package-hash");
	try {
		const packageDir = join(stateRoot, "package");
		mkdirSync(join(packageDir, "rules"), { recursive: true });
		mkdirSync(join(packageDir, "extensions"));
		writeFileSync(join(packageDir, "package.json"), "{\"name\":\"omp-kit-companion\"}\n");
		writeFileSync(join(packageDir, "rules", "rule.md"), "first\n");
		writeFileSync(join(packageDir, "extensions", "guard.ts"), "export default {};\n");
		const initial = pluginPackageHash(packageDir);
		expect(initial).toMatch(/^[0-9a-f]{64}$/);
		writeFileSync(join(packageDir, "README.md"), "not loaded by OMP\n");
		expect(pluginPackageHash(packageDir)).toBe(initial);
		writeFileSync(join(packageDir, "rules", "rule.md"), "changed\n");
		expect(pluginPackageHash(packageDir)).not.toBe(initial);
	} finally {
		rmSync(stateRoot, { recursive: true, force: true });
	}
});
const budgetReport = (status: "PASS" | "FAIL", stream: { complete: boolean; total_ms: number; budget_ms: number; by_rule: Array<{ rule: string; condition_index: number; ms: number }> }, measurements: Array<Record<string, unknown>>, lint_violations: Array<Record<string, unknown>> = []) =>
	`REGEX-BUDGET: ${status}\nJSON_REPORT=${JSON.stringify({
		status, engine: { bun: "1.4.0", omp_source: "/omp/src" }, load_average_before: [], load_average_after: [],
		rules_loaded: 2, conditions_measured: measurements.length,
		stream: { ...stream, file: "/fixture/stream", wire_bytes: 16, chunk_bytes: 16, deltas: 1 },
		measurements, lint_violations, gate_elapsed_ms: 1,
	})}\n`;

test("regex-budget output identifies failing rules and binds the exclusions to report bytes", () => {
	const output = budgetReport("FAIL", { complete: false, total_ms: 250, budget_ms: 500,
		by_rule: [{ rule: "rule-b", condition_index: 0, ms: 250 }] }, [
		{ rule: "rule-a", condition_index: 0, status: "TIMEOUT", literal: "needle", samples: [],
			failures: [{ code: "NEAR_MISS_TIMEOUT", message: "timeout" }] },
		{ rule: "rule-b", condition_index: 0, status: "MEASURED", literal: "needle", samples: [], stream_ms: 250, failures: [] },
	]);
	const result = analyzeRegexBudgetOutput(output);
	expect(result).toMatchObject({ status: "FAIL", excluded_rules: ["rule-a"], stream_total_ms: 250, stream_budget_ms: 500 });
	expect(result.report_sha256).toBe(createHash("sha256").update(output).digest("hex"));
});

test("regex-budget output attributes aggregate stream overage to measured contributors", () => {
	const result = analyzeRegexBudgetOutput(budgetReport("FAIL", { complete: true, total_ms: 550, budget_ms: 500,
		by_rule: [{ rule: "rule-a", condition_index: 0, ms: 300 }, { rule: "rule-b", condition_index: 0, ms: 250 }] }, [
		{ rule: "rule-a", condition_index: 0, status: "MEASURED", literal: "needle", samples: [], stream_ms: 300, failures: [] },
		{ rule: "rule-b", condition_index: 0, status: "MEASURED", literal: "needle", samples: [], stream_ms: 250, failures: [] },
	]));
	expect(result.excluded_rules).toEqual(["rule-a"]);
});

test("regex-budget output rejects missing reports and passes with no exclusions", () => {
	expect(() => analyzeRegexBudgetOutput("REGEX-BUDGET: PASS\n")).toThrow("REGEX_BUDGET_REPORT_MISSING");
	const result = analyzeRegexBudgetOutput(budgetReport("PASS", { complete: true, total_ms: 400, budget_ms: 500,
		by_rule: [{ rule: "rule-a", condition_index: 0, ms: 200 }, { rule: "rule-b", condition_index: 0, ms: 200 }] }, [
		{ rule: "rule-a", condition_index: 0, status: "MEASURED", literal: "needle", samples: [], stream_ms: 200, failures: [] },
		{ rule: "rule-b", condition_index: 0, status: "MEASURED", literal: "needle", samples: [], stream_ms: 200, failures: [] },
	]));
	expect(result.excluded_rules).toEqual([]);
});

// Captured from `bun scripts/regex-budget.ts` on the shipped kit rules (v0.2.15): 50 conditions, 25 of them
// file-scoped and therefore untimed on the Bash stream. Per-sample timings were dropped and the OMP source and
// stream file paths replaced with placeholders; every field the analyzer reads is as the tool emitted it.
const realReport = readFileSync(join(import.meta.dir, "../fixtures/regex-budget/kit-0.2.15-pass.out"), "utf8");
type RealMeasurement = { rule: string; condition_index: number; stream_ms?: unknown };
type RealReport = { stream: { complete: boolean; total_ms: number; by_rule: Array<{ rule: string; condition_index: number; ms: number }> }; measurements: RealMeasurement[] };
const tamperedRealReport = (edit: (report: RealReport) => void): string => {
	const line = realReport.split("\n").find(entry => entry.startsWith("JSON_REPORT="));
	if (!line) throw new Error("fixture JSON_REPORT missing");
	// The fixture is the tool's own output; the first test pins the fields these edits rely on.
	const report = JSON.parse(line.slice("JSON_REPORT=".length)) as RealReport;
	edit(report);
	return "JSON_REPORT=" + JSON.stringify(report) + "\n";
};

test("regex-budget output from the real tool passes when file-scoped conditions carry no stream timing", () => {
	const parsed = JSON.parse(tamperedRealReport(() => {}).slice("JSON_REPORT=".length)) as RealReport;
	expect(parsed.measurements.length).toBe(50);
	expect(parsed.measurements.filter(item => item.stream_ms === undefined).length).toBe(25);
	expect(parsed.stream.complete).toBe(true);
	expect(parsed.stream.by_rule.length).toBe(25);
	expect(analyzeRegexBudgetOutput(realReport)).toMatchObject({ status: "PASS", excluded_rules: [], stream_budget_ms: 500 });
});

test("regex-budget output still rejects a Bash-timed condition missing from by_rule or a malformed timing", () => {
	// Drop one timed (Bash-scoped) condition from by_rule while keeping total_ms consistent with the rest.
	expect(() => analyzeRegexBudgetOutput(tamperedRealReport(report => {
		const dropped = report.stream.by_rule.pop();
		if (!dropped) throw new Error("fixture by_rule empty");
		report.stream.total_ms -= dropped.ms;
	}))).toThrow("REGEX_BUDGET_REPORT_INVALID");
	// Listing one timed condition twice in place of another cannot stand in for it.
	expect(() => analyzeRegexBudgetOutput(tamperedRealReport(report => {
		const [first, second] = report.stream.by_rule;
		if (!first || !second) throw new Error("fixture by_rule too short");
		report.stream.by_rule[1] = { ...first };
		report.stream.total_ms += first.ms - second.ms;
	}))).toThrow("REGEX_BUDGET_REPORT_INVALID");
	const timed = (report: RealReport): RealMeasurement => {
		const found = report.measurements.find(item => item.stream_ms !== undefined);
		if (!found) throw new Error("fixture has no timed condition");
		return found;
	};
	for (const bad of ["5", -1, null]) {
		expect(() => analyzeRegexBudgetOutput(tamperedRealReport(report => { timed(report).stream_ms = bad; })))
			.toThrow("REGEX_BUDGET_REPORT_INVALID");
	}
});
test("runtime budget exclusions affect named profiles only and preserve user-disabled rules", () => {
	const output = budgetReport("FAIL", { complete: true, total_ms: 250, budget_ms: 500,
		by_rule: [{ rule: "rule-a", condition_index: 0, ms: 250 }] }, [
		{ rule: "rule-a", condition_index: 0, status: "TIMEOUT", literal: "needle", samples: [],
			stream_ms: 250, failures: [{ code: "NEAR_MISS_TIMEOUT", message: "timeout" }] },
	]);
	const budget = analyzeRegexBudgetOutput(output);
	const fake = runner();
	const defaultBefore = { ...fake.runner.snapshot("default"), installed: true, target: "/fixture/default-kit",
		version: "0.2.5", link_kind: "DIRECTORY" as const, package_hash: "same-content", disabled_rules: ["default-rule"] };
	const namedBefore = { ...fake.runner.snapshot("codex"), disabled_rules: ["user-rule"] };
	fake.state.set("default", defaultBefore);
	fake.state.set("codex", namedBefore);
	const plan = planPlugin(store, [
		{ name: "default", configFiles: ["config.yml"], pluginDir: "/fixture/default/plugins" },
		{ name: "codex", configFiles: ["config.yml"], pluginDir: "/fixture/codex/plugins" },
	], new Map([["default", defaultBefore], ["codex", namedBefore]]), {
		regex_budget: budget, store_version: "0.2.5", package_hash: "same-content", available_rules: ["rule-a"],
	});
	expect(plan.steps.map(step => [step.profile, step.action])).toEqual([["default", "UNCHANGED"], ["codex", "LINK"]]);
	expect(plan.steps[0]?.disabled_rules_after).toBeUndefined();
	expect(plan.steps[1]?.disabled_rules_after).toEqual(["user-rule", "rule-a"]);
	expect(plan.regex_budget?.report_sha256).toBe(budget.report_sha256);
});
test("same version with different package contents is not treated as loaded", () => {
	const before = { ...runner().runner.snapshot("default"), installed: true, target: "/fixture/old-kit",
		version: "0.2.5", package_hash: "old-content", link_kind: "DIRECTORY" as const };
	const plan = planPlugin(store, [{ name: "default", configFiles: ["config.yml"] }],
		new Map([["default", before]]), { store_version: "0.2.5", package_hash: "new-content" });
	expect(plan.steps[0]?.action).toBe("LINK");
	expect(plan.steps[0]?.refusal_reason).toBeUndefined();
});
test("a symlink to an older release with identical rules and extensions is relinked to the store", () => {
	const before = { ...runner().runner.snapshot("default"), installed: true, target: "/fixture/releases/0.2.19",
		version: "0.2.15", package_hash: "same-content", link_kind: "SYMLINK" as const };
	const plan = planPlugin(store, [{ name: "default", configFiles: ["config.yml"] }],
		new Map([["default", before]]), { store_version: "0.2.15", package_hash: "same-content" });
	expect(plan.steps[0]?.action).toBe("LINK");
	expect(plan.steps[0]?.refusal_reason).toBeUndefined();
});
test("a symlink already pointing at the store is unchanged", () => {
	const before = { ...runner().runner.snapshot("default"), installed: true, target: resolve(store),
		version: "0.2.15", package_hash: "same-content", link_kind: "SYMLINK" as const };
	const plan = planPlugin(store, [{ name: "default", configFiles: ["config.yml"] }],
		new Map([["default", before]]), { store_version: "0.2.15", package_hash: "same-content" });
	expect(plan.steps[0]?.action).toBe("UNCHANGED");
});

test("receipt undo restores runtime exclusions and refuses changed postimages", () => {
	const stateRoot = makeStateRoot("policy-undo");
	try {
		const output = budgetReport("FAIL", { complete: true, total_ms: 250, budget_ms: 500,
			by_rule: [{ rule: "rule-a", condition_index: 0, ms: 250 }] }, [
			{ rule: "rule-a", condition_index: 0, status: "TIMEOUT", literal: "needle", samples: [],
				stream_ms: 250, failures: [{ code: "NEAR_MISS_TIMEOUT", message: "timeout" }] },
		]);
		const budget = analyzeRegexBudgetOutput(output);
		const fake = runner();
		const before = { ...fake.runner.snapshot("codex"), disabled_rules: ["user-rule"] };
		fake.state.set("codex", before);
		const receipt = applyPlugin(planPlugin(store, [{ name: "codex", configFiles: ["config.yml"], pluginDir: "/fixture/codex/plugins" }],
			new Map([["codex", before]]), { regex_budget: budget, available_rules: ["rule-a"] }), fake.runner, stateRoot, output);
		expect(receipt.regex_budget?.report_sha256).toBe(budget.report_sha256);
		expect(receipt.regex_budget_report_file).toBe(`plugin-${receipt.id}.regex-budget.out`);
		expect(readFileSync(join(stateRoot, receipt.regex_budget_report_file!), "utf8")).toBe(output);
		expect(receipt.rows[0]).toMatchObject({ profile: "codex", status: "APPLIED", after: { disabled_rules: ["user-rule", "rule-a"] } });
		expect(undoPlugin(receipt, fake.runner)).toEqual([{ profile: "codex", status: "RESTORED" }]);
		expect(fake.runner.snapshot("codex")).toEqual(before);
		expect(fake.calls).toContainEqual(["codex", "config", "set", "ttsr.disabledRules", "[\"user-rule\",\"rule-a\"]"]);
		expect(fake.calls).toContainEqual(["codex", "config", "set", "ttsr.disabledRules", "[\"user-rule\"]"]);

		const secondReceipt = applyPlugin(planPlugin(store, [{ name: "default", configFiles: ["config.yml"] }]), fake.runner, stateRoot);
		const postimage = fake.runner.snapshot("default");
		fake.state.set("default", { ...postimage, lock_hash: "concurrent-change" });
		expect(undoPlugin(secondReceipt, fake.runner)).toEqual([{ profile: "default", status: "REFUSED", reason: "POSTIMAGE_CHANGED" }]);
	} finally {
		rmSync(stateRoot, { recursive: true, force: true });
	}
});
test("budgeted apply requires the exact captured report before mutation", () => {
	const stateRoot = makeStateRoot("budget-report-required");
	try {
		const output = budgetReport("FAIL", { complete: true, total_ms: 250, budget_ms: 500,
			by_rule: [{ rule: "rule-a", condition_index: 0, ms: 250 }] }, [
			{ rule: "rule-a", condition_index: 0, status: "TIMEOUT", literal: "needle", samples: [],
				stream_ms: 250, failures: [{ code: "NEAR_MISS_TIMEOUT", message: "timeout" }] },
		]);
		const budget = analyzeRegexBudgetOutput(output);
		const fake = runner();
		const before = fake.runner.snapshot("codex");
		const plan = planPlugin(store, [{ name: "codex", configFiles: ["config.yml"], pluginDir: "/fixture/codex/plugins" }],
			new Map([["codex", before]]), { regex_budget: budget, available_rules: ["rule-a"] });
		expect(() => applyPlugin(plan, fake.runner, stateRoot)).toThrow("REGEX_BUDGET_REPORT_OUTPUT_REQUIRED");
		expect(() => applyPlugin(plan, fake.runner, stateRoot, `${output}\nchanged`)).toThrow("REGEX_BUDGET_PLAN_REPORT_MISMATCH");
		expect(fake.calls).toEqual([]);
	} finally {
		rmSync(stateRoot, { recursive: true, force: true });
	}
});
test("filesystem undo restores plugin config and lock while ignoring a >512 MiB cache", () => {
	const stateRoot = makeStateRoot("filesystem-undo");
	try {
		const storePath = join(stateRoot, "store");
		mkdirSync(join(storePath, "rules"), { recursive: true });
		mkdirSync(join(storePath, "extensions"));
		writeFileSync(join(storePath, "package.json"), "{\"name\":\"omp-kit-companion\",\"version\":\"0.2.5\"}\n");
		writeFileSync(join(storePath, "rules", "rule.md"), "rule\n");
		const packageHash = pluginPackageHash(storePath);

		for (const initialLock of [null, "{\"plugins\":[\"other\"]}\n"] as const) {
			const profile = initialLock ? "codex-lock" : "default";
			const pluginDir = join(stateRoot, profile, "plugins");
			const nodeModulesDir = join(pluginDir, "node_modules");
			const linkPath = join(nodeModulesDir, "omp-kit-companion");
			const runtimeConfig = join(pluginDir, "installed_plugins.json");
			const lockPath = join(pluginDir, "omp-plugins.lock.json");
			let cachePath: string | undefined;
			if (initialLock) {
				mkdirSync(nodeModulesDir, { recursive: true });
				writeFileSync(runtimeConfig, "{\"plugins\":[\"other\"]}\n");
				writeFileSync(lockPath, initialLock);
			} else {
				cachePath = join(pluginDir, "cache", "large.bin");
				mkdirSync(join(pluginDir, "cache"), { recursive: true });
				writeFileSync(cachePath, "");
				truncateSync(cachePath, 512 * 1024 * 1024 + 1);
			}

			const snapshot = (): PluginSnapshot => {
				const hashes = pluginProfileHashes(pluginDir);
				const linkKind = filesystemKind(linkPath);
				const target = linkKind === "SYMLINK" ? resolve(readlinkSync(linkPath)) : null;
				const lockKind = filesystemKind(lockPath);
				return {
					installed: linkKind === "SYMLINK" || linkKind === "DIRECTORY",
					target,
					link_path: linkPath,
					...hashes,
					package_hash: target ? pluginPackageHash(target) : null,
					link_target_text: linkKind === "SYMLINK" ? readlinkSync(linkPath) : null,
					version: target ? "0.2.5" : null,
					link_kind: linkKind,
					lock_kind: lockKind === "ABSENT" || lockKind === "FILE" || lockKind === "SYMLINK" ? lockKind : "OTHER",
					plugin_dir_present: filesystemKind(pluginDir) === "DIRECTORY",
					node_modules_present: filesystemKind(nodeModulesDir) === "DIRECTORY",
					disabled_rules: [],
				};
			};
			const testRunner: PluginRunner = {
				snapshot,
				invoke: (_name, args) => {
					const target = args.at(-1);
					if (target === undefined) throw new Error("plugin link target missing");
					mkdirSync(nodeModulesDir, { recursive: true });
					symlinkSync(target, linkPath, "dir");
					writeFileSync(runtimeConfig, "{\"plugins\":[\"omp-kit-companion\"]}\n");
					writeFileSync(lockPath, "{\"plugins\":[\"omp-kit-companion\"]}\n");
					return { code: 0, stdout: "", stderr: "" };
				},
				postcheck: () => ({ ok: true }),
			};
			const before = snapshot();
			const receipt = applyPlugin(planPlugin(storePath, [{ name: profile, configFiles: ["config.yml"], pluginDir }],
				new Map([[profile, before]]), { package_hash: packageHash }), testRunner, stateRoot);
			expect(receipt.rows[0]).toMatchObject({
				status: "APPLIED",
				backup: { lock_state: initialLock ? "FILE" : "ABSENT", runtime_config_state: initialLock ? "FILE" : "ABSENT" },
			});
			expect(undoPlugin(receipt, testRunner, stateRoot)).toEqual([{ profile, status: "RESTORED" }]);
			const restored = snapshot();
			expect(restored.plugins_dir_hash).toBe(before.plugins_dir_hash);
			expect(restored.lock_hash).toBe(before.lock_hash);
			expect(restored.lock_kind).toBe(before.lock_kind);
			expect(restored.plugin_dir_present).toBe(before.plugin_dir_present);
			expect(restored.node_modules_present).toBe(before.node_modules_present);
			if (initialLock) {
				expect(readFileSync(lockPath, "utf8")).toBe(initialLock);
				expect(readFileSync(runtimeConfig, "utf8")).toBe("{\"plugins\":[\"other\"]}\n");
			} else {
				if (cachePath === undefined) throw new Error("cache fixture missing");
				expect(statSync(cachePath).size).toBe(512 * 1024 * 1024 + 1);
			}
		}
	} finally {
		rmSync(stateRoot, { recursive: true, force: true });
	}
});

test("undo refuses tampering of the plugin link, runtime config, or lock", () => {
	for (const tamper of ["symlink", "runtime-config", "lock"] as const) {
		const stateRoot = makeStateRoot(`mutation-tamper-${tamper}`);
		try {
			const makePackage = (path: string) => {
				mkdirSync(join(path, "rules"), { recursive: true });
				mkdirSync(join(path, "extensions"));
				writeFileSync(join(path, "package.json"), "{\"name\":\"omp-kit-companion\",\"version\":\"0.2.5\"}\n");
				writeFileSync(join(path, "rules", "rule.md"), "rule\n");
				writeFileSync(join(path, "extensions", "guard.ts"), "export default {};\n");
			};
			const storePath = join(stateRoot, "store");
			const tamperedStore = join(stateRoot, "tampered-store");
			makePackage(storePath);
			makePackage(tamperedStore);
			const pluginDir = join(stateRoot, "home", "plugins");
			const nodeModulesDir = join(pluginDir, "node_modules");
			const linkPath = join(nodeModulesDir, "omp-kit-companion");
			const runtimeConfig = join(pluginDir, "installed_plugins.json");
			const lockPath = join(pluginDir, "omp-plugins.lock.json");
			mkdirSync(nodeModulesDir, { recursive: true });
			writeFileSync(runtimeConfig, "{\"plugins\":[]}\n");
			writeFileSync(lockPath, "{\"plugins\":[]}\n");

			const snapshot = (): PluginSnapshot => {
				const linkKind = filesystemKind(linkPath);
				const target = linkKind === "SYMLINK" ? resolve(readlinkSync(linkPath)) : null;
				const lockKind = filesystemKind(lockPath);
				return {
					installed: linkKind === "SYMLINK" || linkKind === "DIRECTORY",
					target,
					link_path: linkPath,
					...pluginProfileHashes(pluginDir),
					package_hash: target ? pluginPackageHash(target) : null,
					link_target_text: linkKind === "SYMLINK" ? readlinkSync(linkPath) : null,
					version: target ? "0.2.5" : null,
					link_kind: linkKind,
					lock_kind: lockKind === "ABSENT" || lockKind === "FILE" || lockKind === "SYMLINK" ? lockKind : "OTHER",
					plugin_dir_present: filesystemKind(pluginDir) === "DIRECTORY",
					node_modules_present: filesystemKind(nodeModulesDir) === "DIRECTORY",
					disabled_rules: [],
				};
			};
			const runner: PluginRunner = {
				snapshot,
				invoke: (_profile, args) => {
					const target = args.at(-1);
					if (target === undefined) throw new Error("plugin link target missing");
					symlinkSync(target, linkPath, "dir");
					writeFileSync(runtimeConfig, "{\"plugins\":[\"omp-kit-companion\"]}\n");
					writeFileSync(lockPath, "{\"plugins\":[\"omp-kit-companion\"]}\n");
					return { code: 0, stdout: "", stderr: "" };
				},
				postcheck: () => ({ ok: true }),
			};
			const before = snapshot();
			const receipt = applyPlugin(
				planPlugin(storePath, [{ name: "default", configFiles: ["config.yml"], pluginDir }],
					new Map([["default", before]]), { package_hash: pluginPackageHash(storePath) }),
				runner,
				stateRoot,
			);
			expect(receipt.rows[0]?.status).toBe("APPLIED");

			if (tamper === "symlink") {
				rmSync(linkPath);
				symlinkSync(tamperedStore, linkPath, "dir");
			} else if (tamper === "runtime-config") writeFileSync(runtimeConfig, "{\"plugins\":[\"tampered\"]}\n");
			else writeFileSync(lockPath, "{\"plugins\":[\"tampered\"]}\n");

			expect(undoPlugin(receipt, runner, stateRoot)).toEqual([
				{ profile: "default", status: "REFUSED", reason: "POSTIMAGE_CHANGED" },
			]);
			if (tamper === "symlink") expect(readlinkSync(linkPath)).toBe(tamperedStore);
			else if (tamper === "runtime-config") expect(readFileSync(runtimeConfig, "utf8")).toBe("{\"plugins\":[\"tampered\"]}\n");
			else expect(readFileSync(lockPath, "utf8")).toBe("{\"plugins\":[\"tampered\"]}\n");
		} finally {
			rmSync(stateRoot, { recursive: true, force: true });
		}
	}
});
test("directory-backed default plugin is replaced with an exact reversible backup", () => {
	const stateRoot = makeStateRoot("directory-undo");
	try {
		const storePath = join(stateRoot, "store");
		mkdirSync(join(storePath, "rules"), { recursive: true });
		mkdirSync(join(storePath, "extensions"));
		writeFileSync(join(storePath, "package.json"), "{\"name\":\"omp-kit-companion\",\"version\":\"0.2.5\"}\n");
		writeFileSync(join(storePath, "rules", "new.md"), "new rule\n");
		writeFileSync(join(storePath, "extensions", "guard.ts"), "export default {};\n");

		const profile = "default";
		const pluginDir = join(stateRoot, "home", "plugins");
		const nodeModulesDir = join(pluginDir, "node_modules");
		const linkPath = join(nodeModulesDir, "omp-kit-companion");
		const lockPath = join(pluginDir, "omp-plugins.lock.json");
		mkdirSync(join(linkPath, "rules"), { recursive: true });
		mkdirSync(join(linkPath, "extensions"));
		writeFileSync(join(linkPath, "package.json"), "{\"name\":\"omp-kit-companion\",\"version\":\"0.2.5\"}\n");
		writeFileSync(join(linkPath, "rules", "old.md"), "old rule\n");
		writeFileSync(join(linkPath, "extensions", "guard.ts"), "export default {};\n");
		const originalLock = "{\"plugins\":{\"other\":{\"version\":\"1\"}}}\n";
		writeFileSync(lockPath, originalLock);

		const snapshot = (): PluginSnapshot => {
			const hashes = pluginProfileHashes(pluginDir);
			const linkKind = filesystemKind(linkPath);
			const target = linkKind === "SYMLINK" ? resolve(readlinkSync(linkPath)) : null;
			const packageRoot = target ?? (linkKind === "DIRECTORY" ? linkPath : null);
			const lockKind = filesystemKind(lockPath);
			return {
				installed: packageRoot !== null,
				target,
				link_path: linkPath,
				...hashes,
				package_hash: packageRoot ? pluginPackageHash(packageRoot) : null,
				link_target_text: linkKind === "SYMLINK" ? readlinkSync(linkPath) : null,
				version: packageRoot ? JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8")).version : null,
				link_kind: linkKind,
				lock_kind: lockKind === "ABSENT" || lockKind === "FILE" || lockKind === "SYMLINK" ? lockKind : "OTHER",
				plugin_dir_present: filesystemKind(pluginDir) === "DIRECTORY",
				node_modules_present: filesystemKind(nodeModulesDir) === "DIRECTORY",
				disabled_rules: [],
			};
		};
		const runnerWithFilesystem: PluginRunner = {
			snapshot,
			invoke: (_name, args) => {
				rmSync(linkPath, { recursive: true, force: true });
				symlinkSync(args.at(-1)!, linkPath, "dir");
				writeFileSync(lockPath, "{\"plugins\":{\"omp-kit-companion\":{\"version\":\"0.2.5\"}}}\n");
				return { code: 0, stdout: "", stderr: "" };
			},
			postcheck: () => ({ ok: true }),
		};
		const before = snapshot();
		const storePackageHash = pluginPackageHash(storePath);
		const plan = planPlugin(storePath, [{ name: profile, configFiles: ["config.yml"], pluginDir }],
			new Map([[profile, before]]), { package_hash: storePackageHash });
		expect(plan.steps[0]?.action).toBe("LINK");
		const receipt = applyPlugin(plan, runnerWithFilesystem, stateRoot);
		expect(receipt.rows[0]).toMatchObject({
			status: "APPLIED",
			backup: { package_state: "DIRECTORY", lock_state: "FILE" },
		});
		expect(undoPlugin(receipt, runnerWithFilesystem, stateRoot)).toEqual([{ profile, status: "RESTORED" }]);
		const restored = snapshot();
		expect(restored.plugins_dir_hash).toBe(before.plugins_dir_hash);
		expect(restored.lock_hash).toBe(before.lock_hash);
		expect(restored.package_hash).toBe(before.package_hash);
		expect(restored.link_kind).toBe("DIRECTORY");
		expect(readFileSync(join(linkPath, "rules", "old.md"), "utf8")).toBe("old rule\n");
		expect(readFileSync(lockPath, "utf8")).toBe(originalLock);
	} finally {
		rmSync(stateRoot, { recursive: true, force: true });
	}
});

test("planted: receipt candidates include the top-level write location", () => {
	const stateRoot = makeStateRoot("receipt-paths");
	try {
		writeFileSync(join(stateRoot, "plugin-abc.json"), "{}\n");
		mkdirSync(join(stateRoot, "receipts"), { recursive: true });
		writeFileSync(join(stateRoot, "receipts", "plugin-legacy.json"), "{}\n");
		writeFileSync(join(stateRoot, "other.json"), "{}\n");
		const found = pluginReceiptPaths(stateRoot);
		expect(found).toContain(join(stateRoot, "plugin-abc.json"));
		expect(found).toContain(join(stateRoot, "receipts", "plugin-legacy.json"));
		expect(found.some((path) => path.endsWith("other.json"))).toBe(false);
	} finally {
		rmSync(stateRoot, { recursive: true, force: true });
	}
});

test("ompkit-fp72.29: pre-apply incomplete snapshot refuses with the specific cause, not a generic label", () => {
	const fake = runner();
	const stateRoot = makeStateRoot("fp72-29-pre");
	const issue = "PLUGIN_SNAPSHOT_INCOMPLETE:/fixture/user-home/.omp/plugins";
	fake.state.set("default", { installed: true, target: "/fixture/releases/0.2.25", link_path: "/fixture/user-home/default/plugins/node_modules/omp-kit-companion", plugins_dir_hash: null, lock_hash: null, link_kind: "SYMLINK", snapshot_issue: issue });
	try {
		const receipt = applyPlugin(planPlugin(store, [{ name: "default", configFiles: ["config.yml"] }]), fake.runner, stateRoot);
		expect(receipt.rows[0]).toMatchObject({ profile: "default", status: "REFUSED" });
		expect(receipt.rows[0]?.reason).toContain("PLUGIN_SNAPSHOT_INCOMPLETE");
		expect(fake.calls).toEqual([]);
	} finally {
		rmSync(stateRoot, { recursive: true, force: true });
	}
});

test("ompkit-fp72.29: post-mutation incomplete snapshot is PARTIAL with the specific cause, never success", () => {
	const fake = runner();
	const stateRoot = makeStateRoot("fp72-29-post");
	const issue = "PLUGIN_SNAPSHOT_INCOMPLETE:/fixture/user-home/.omp/plugins";
	let linked = false;
	const invoking: PluginRunner = {
		...fake.runner,
		snapshot: (profile: string) => {
			const clean = fake.runner.snapshot(profile);
			return linked ? { ...clean, plugins_dir_hash: null, lock_hash: null, snapshot_issue: issue } : clean;
		},
		invoke: (profile, args) => {
			const result = fake.runner.invoke(profile, args);
			linked = true;
			return result;
		},
	};
	try {
		const receipt = applyPlugin(planPlugin(store, [{ name: "default", configFiles: ["config.yml"] }]), invoking, stateRoot);
		expect(receipt.rows[0]?.status).toBe("PARTIAL");
		expect(receipt.rows[0]?.reason).toContain("PLUGIN_SNAPSHOT_INCOMPLETE");
	} finally {
		rmSync(stateRoot, { recursive: true, force: true });
	}
});

test("ompkit-fp72.29: failed rows project to CLI errors entries naming profile and cause", () => {
	const rows: PluginReceipt["rows"] = [
		{ profile: "default", status: "PARTIAL", before: null, after: null, reason: "PLUGIN_SNAPSHOT_INCOMPLETE:/fixture/user-home/.omp/plugins" },
		{ profile: "codex", status: "APPLIED", before: null, after: null },
	];
	const errors = pluginRowErrors(rows);
	expect(errors.length).toBe(1);
	expect(errors[0]?.code).toContain("PLUGIN_SNAPSHOT_INCOMPLETE");
	expect(errors[0]?.message).toContain("default");
});

test("OUTSIDERDOCS2: a bare plugin plan on a HOME with no named profiles selects the default profile", () => {
	const owned = ownedTmp("prof1-bare-plan", { root: scratchRoot });
	try {
		const home = join(owned.path, "home"), project = join(owned.path, "project");
		mkdirSync(project, { recursive: true });
		const cli = join(import.meta.dir, "../../src/cli.ts");
		const result = runFixture([process.execPath, cli, "apply", "plugin", "--plan", "--json"],
			{ cwd: project, env: nativeTestEnv(home), floor_s: 30 });
		const envelope = JSON.parse(Buffer.from(result.stdout).toString()) as {
			errors?: { code: string }[]; data?: { steps?: { profile: string }[]; skipped?: { profile: string }[] };
		};
		// Planted negative: the unfixed command refuses the README's own bare form with INVALID_PROFILES.
		expect((envelope.errors ?? []).map(error => error.code)).not.toContain("INVALID_PROFILES");
		const mentioned = [...(envelope.data?.steps ?? []), ...(envelope.data?.skipped ?? [])].map(step => step.profile);
		expect(mentioned).toEqual(["default"]);
	} finally {
		rmSync(owned.path, { recursive: true, force: true });
	}
}, fixtureDeadlineS() * 1000);

test("OUTSIDERDOCS2: a bare plugin plan with named profiles refuses instead of planning them all", () => {
	const owned = ownedTmp("prof1-bare-named", { root: scratchRoot });
	try {
		const home = join(owned.path, "home"), project = join(owned.path, "project");
		mkdirSync(join(home, ".omp", "profiles", "work", "agent"), { recursive: true });
		mkdirSync(project, { recursive: true });
		const cli = join(import.meta.dir, "../../src/cli.ts");
		const result = runFixture([process.execPath, cli, "apply", "plugin", "--plan", "--json"],
			{ cwd: project, env: nativeTestEnv(home), floor_s: 30 });
		const envelope = JSON.parse(Buffer.from(result.stdout).toString()) as {
			errors?: { code: string; message: string; remediation: string }[];
		};
		expect(result.rc).toBe(2);
		expect(envelope.errors?.[0]).toMatchObject({ code: "INVALID_PROFILES" });
		expect(envelope.errors?.[0]?.remediation).toContain("--profiles all");
	} finally {
		rmSync(owned.path, { recursive: true, force: true });
	}
}, fixtureDeadlineS() * 1000);

test("OUTSIDERDOCS2: a bare plugin plan with an unreadable profile listing refuses", () => {
	const owned = ownedTmp("prof1-bare-broken", { root: scratchRoot });
	try {
		const home = join(owned.path, "home"), project = join(owned.path, "project");
		mkdirSync(join(home, ".omp"), { recursive: true });
		writeFileSync(join(home, ".omp", "profiles"), "not a directory");
		mkdirSync(project, { recursive: true });
		const cli = join(import.meta.dir, "../../src/cli.ts");
		const result = runFixture([process.execPath, cli, "apply", "plugin", "--plan", "--json"],
			{ cwd: project, env: nativeTestEnv(home), floor_s: 30 });
		const envelope = JSON.parse(Buffer.from(result.stdout).toString()) as {
			errors?: { code: string; message: string }[];
		};
		expect(result.rc).toBe(2);
		expect(envelope.errors?.[0]).toMatchObject({ code: "INVALID_PROFILES", message: "Named OMP profile listing failed" });
	} finally {
		rmSync(owned.path, { recursive: true, force: true });
	}
}, fixtureDeadlineS() * 1000);

// PLUGINPOSTIMAGE1 (ompkit-upgradeloop-qum98.19.1): the real runner's postcheck judges the snapshot the caller took,
// so the receipt neither launches a second `omp plugin list` / `omp config get` pair nor replays the postcheck.
// The compiled kit is the omp stand-in: `plugin list` / `config get` are unknown commands, so it logs each launch
// and answers them from the environment without touching a real profile.
function countingOmp(compiled: string): string {
	return [
		"#!/bin/sh",
		'if [ "$1" = --profile ]; then PROFILE=$2; shift 2; else PROFILE=default; fi',
		'printf \'%s %s\n\' "$PROFILE" "$*" >> "$OMP_CALL_LOG"',
		'case "$PROFILE" in default) DIR="$HOME/.omp/plugins" ;; *) DIR="$HOME/.omp/profiles/$PROFILE/plugins" ;; esac',
		'if [ "$1" = plugin ] && [ "$2" = list ]; then',
		'\tif [ -e "$DIR/node_modules/omp-kit-companion" ]; then printf \'{"npm":[{"name":"omp-kit-companion","path":"%s"}],"marketplace":[]}\n\' "$DIR/node_modules/omp-kit-companion"; else printf \'{"npm":[],"marketplace":[]}\n\'; fi',
		'\texit 0',
		'fi',
		'if [ "$1" = plugin ] && [ "$2" = link ]; then',
		'\tln -s "$3" "$DIR/node_modules/omp-kit-companion"',
		'\texit 0',
		'fi',
		'if [ "$1" = config ] && [ "$2" = get ]; then',
		'\tprintf \'{"key":"ttsr.disabledRules","value":[]}\n\'',
		'\texit 0',
		'fi',
		`exec "${compiled}" "$@"`,
		"",
	].join("\n");
}
let compiledKit: string | undefined;
function compileKit(dir: string): string {
	if (compiledKit) return compiledKit;
	const result = runSync([process.execPath, "build", "--compile", "--no-compile-autoload-dotenv",
		"--no-compile-autoload-bunfig", "--no-compile-autoload-tsconfig", join(import.meta.dir, "../../src/cli.ts"),
		`--outfile=${join(dir, "omp-kit-cli")}`], { deadline_s: fixtureDeadlineS(120) });
	if (result.rc !== 0) throw new Error(`kit compile failed: ${Buffer.from(result.stderr).toString()}`);
	compiledKit = join(dir, "omp-kit-cli");
	return compiledKit;
}
function postimageFixture(label: string, names: readonly string[]): { owned: ReturnType<typeof ownedTmp>; home: string; target: string; stateRoot: string; log: string; previous: Record<string, string | undefined> } {
	const owned = ownedTmp(label, { root: scratchRoot });
	const home = join(owned.path, "home"), target = join(owned.path, "release");
	const compiled = compileKit(owned.path);
	for (const dir of [join(target, "rules"), join(target, "extensions"), join(owned.path, "tmp"), join(home, "bin")]) mkdirSync(dir, { recursive: true });
	writeFileSync(join(target, "package.json"), "{\"name\":\"omp-kit-companion\",\"version\":\"0.2.5\"}\n");
	const plugins = names.map(name => name === "default" ? join(home, ".omp", "plugins") : join(home, ".omp", "profiles", name, "plugins"));
	for (const pluginDir of plugins) mkdirSync(join(pluginDir, "node_modules"), { recursive: true });
	const launcher = join(home, "bin", "omp");
	writeFileSync(launcher, countingOmp(compiled), { mode: 0o755 });
	// PATH lets every read launch the stand-in; its `exec` line reaches the compiled kit by absolute path.
	const previous = { PATH: process.env.PATH, TMPDIR: process.env.TMPDIR, OMP_CALL_LOG: process.env.OMP_CALL_LOG, FAKE_PLUGIN_TARGET: process.env.FAKE_PLUGIN_TARGET };
	process.env.PATH = [join(home, "bin"), dirname(process.execPath), "/usr/bin", "/bin"].join(":");
	process.env.TMPDIR = join(owned.path, "tmp");
	process.env.OMP_CALL_LOG = join(owned.path, "calls.log");
	process.env.FAKE_PLUGIN_TARGET = target;
	return { owned, home, target, stateRoot: join(home, ".local", "state", "omp-kit"), log: join(owned.path, "calls.log"), previous };
}
function restoreEnv(previous: Record<string, string | undefined>): void {
	for (const [key, value] of Object.entries(previous)) {
		if (value === undefined) delete process.env[key];
		else process.env[key] = value;
	}
}
function countCalls(log: string): { list: number; get: number } {
	const lines = readFileSync(log, "utf8").trim().split("\n").filter(Boolean);
	return { list: lines.filter(line => line.endsWith(" plugin list --json")).length,
		get: lines.filter(line => line.endsWith(" config get ttsr.disabledRules --json")).length };
}
test("PLUGINPOSTIMAGE1 planted: a postimage that cannot be verified still fails the receipt when the postcheck passes", () => {
	const fake = runner();
	const stateRoot = makeStateRoot("postimage-unverified");
	const issue = "PLUGIN_SNAPSHOT_INCOMPLETE:/fixture/user-home/default/plugins";
	let linked = false;
	const runnerWithBadPostimage: PluginRunner = {
		...fake.runner,
		snapshot: profile => {
			const clean = fake.runner.snapshot(profile);
			return linked ? { ...clean, plugins_dir_hash: null, lock_hash: null, snapshot_issue: issue } : clean;
		},
		invoke: (profile, args) => {
			const result = fake.runner.invoke(profile, args);
			linked = true;
			return result;
		},
		postcheck: () => ({ ok: true }),
	};
	try {
		const receipt = applyPlugin(planPlugin(store, [{ name: "default", configFiles: ["config.yml"] }]), runnerWithBadPostimage, stateRoot);
		expect(receipt.rows[0]).toMatchObject({ profile: "default", status: "PARTIAL", reason: issue });
	} finally {
		rmSync(stateRoot, { recursive: true, force: true });
	}
});

test("PLUGINPOSTIMAGE1: a mutation after the postimage is detected by undo, which reads the receipt's postimage", () => {
	const fake = runner();
	const stateRoot = makeStateRoot("postimage-drift");
	const reads: string[] = [];
	try {
		const receipt = applyPlugin(planPlugin(store, [{ name: "default", configFiles: ["config.yml"] }]), observingRunner(fake, reads, () => ({ ok: true })), stateRoot);
		const postimage = receipt.rows[0]?.after;
		expect(postimage).toBeDefined();
		// Plant the mutation the postimage would have hidden: the state now differs from what the postcheck judged.
		fake.state.set("default", { ...(postimage as PluginSnapshot), lock_hash: "mutated-after-postimage" });
		expect(undoPlugin(receipt, fake.runner)).toEqual([{ profile: "default", status: "REFUSED", reason: "POSTIMAGE_CHANGED" }]);
	} finally {
		rmSync(stateRoot, { recursive: true, force: true });
	}
});

test("PLUGINPOSTIMAGE1: the real runner launches one plugin list and one config get per profile", () => {
	const f = postimageFixture("prof1-postimage-native", ["default"]);
	try {
		const pluginDir = join(f.home, ".omp", "plugins");
		const runner = createPluginRunner(join(f.home, "bin", "omp"), f.home,
			[{ name: "default", configFiles: ["config.yml"], pluginDir }], f.target, pluginPackageHash(f.target));
		const plan = planPlugin(f.target, [{ name: "default", configFiles: ["config.yml"], pluginDir }],
			new Map([["default", runner.snapshot("default")]]));
		expect(plan.steps[0]?.action).toBe("LINK");
		const receipt = applyPlugin(plan, runner, f.stateRoot);
		expect(receipt.rows[0]).toMatchObject({ profile: "default", status: "APPLIED", after: { target: resolve(f.target), version: "0.2.5" } });
		// Initial, recheck and pre-mutation snapshots, then the one terminal snapshot shared with the receipt.
		// Planted negative: a receipt that re-observed would launch five pairs.
		expect(countCalls(f.log)).toEqual({ list: 4, get: 4 });
	} finally {
		restoreEnv(f.previous);
		f.owned.cleanup();
	}
}, fixtureDeadlineS(60) * 1000);

test("PLUGINPOSTIMAGE1: 24 profiles cost 4 read pairs each, not 5", () => {
	const names = Array.from({ length: 24 }, (_, index) => index === 0 ? "default" : `p${String(index).padStart(2, "0")}`);
	const f = postimageFixture("prof1-postimage-native-n", names);
	try {
		const profiles = names.map(name => ({ name, configFiles: ["config.yml"],
			pluginDir: name === "default" ? join(f.home, ".omp", "plugins") : join(f.home, ".omp", "profiles", name, "plugins") }));
		const runner = createPluginRunner(join(f.home, "bin", "omp"), f.home, profiles, f.target, pluginPackageHash(f.target));
		const plan = planPlugin(f.target, profiles, new Map(profiles.map(profile => [profile.name, runner.snapshot(profile.name)])));
		const receipt = applyPlugin(plan, runner, f.stateRoot);
		expect(receipt.rows.map(row => row.status)).toEqual(names.map(() => "APPLIED"));
		expect(countCalls(f.log)).toEqual({ list: 4 * names.length, get: 4 * names.length });
	} finally {
		restoreEnv(f.previous);
		f.owned.cleanup();
	}
}, fixtureDeadlineS(120) * 1000);
