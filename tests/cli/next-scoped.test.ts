import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { formatNext, pagedList, splitClaimable, next, type Adapters, type Observation } from "../../src/next.ts";
import type { Row } from "../../src/next-stage.ts";
import type { RunResult } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

const build = '- [ ] [a] [build] control: behavior holds `bun test ./control.test.ts` -> rc 0';
const sha = "a".repeat(40);
const digest = "a".repeat(64);
const row = (id: string, fields: Record<string, unknown> = {}): Row => ({
	id, status: "open", assignee: null, labels: ["mission:demo"], external_ref: `demo:${id}`,
	priority: 2, acceptance_criteria: build, updated_at: "2020-01-01T00:00:00Z", ...fields,
});
const known = (value: unknown): Observation => ({ status: "KNOWN", source: "fixture native query", value });

test("splitClaimable: one claimable control passes, planted rows name their reason", () => {
	const good = row("demo-good");
	const assigned = row("demo-assigned", { assignee: "OtherSeat" });
	const rework = row("demo-rework", { labels: ["mission:demo", "rework"] });
	const empty = row("demo-empty", { acceptance_criteria: "" });
	const { claimable, skipped } = splitClaimable([assigned, rework, empty, good]);
	expect(claimable.map(r => r.id)).toEqual(["demo-good"]);
	expect(skipped.map(s => s.id).sort()).toEqual(["demo-assigned", "demo-empty", "demo-rework"]);
	const byId = new Map(skipped.map(s => [s.id, s.reason]));
	expect(byId.get("demo-assigned")).toMatch(/assigned to OtherSeat/);
	expect(byId.get("demo-rework")).toMatch(/rework/);
	expect(byId.get("demo-empty")).toMatch(/acceptance/);
});

test("scoped reads: no unbounded full-tracker list dump, one unlimited ready call", () => {
	const source = readFileSync(join(import.meta.dir, "..", "..", "src", "next.ts"), "utf8");
	expect(source).not.toContain('"list", "--all", "--limit", "0"');
	expect(source).toContain('"--limit", "0"');
	expect(source).toContain("readyList(0)");
	expect(source).toContain('"--brief"');
	expect(source).toContain("MAX_SCOPED_IDS");
	expect(source).toContain("splitClaimable");
	expect(source).toContain("matches 0 beads; showing all ready work");
});

test("next: planted assigned, rework and empty-acceptance rows are never offered; control is; reasons printed", async () => {
	const tmp = ownedTmp("next-scoped");
	try {
		const repo = join(tmp.path, "repo");
		mkdirSync(join(repo, "plan"), { recursive: true });
		mkdirSync(join(repo, ".omp"), { recursive: true });
		writeFileSync(join(repo, "plan", "PLAN.md"), "# Work plan\n");
		writeFileSync(join(repo, ".omp", "plan.toml"),
			'[plan]\nname = "demo"\npath = "plan/PLAN.md"\nreviews = "plan/reviews"\nmissions = ["demo"]\nscope_labels = []\n' +
			'[land]\nci_mode = "none"\nland_route = "exact-parent-no-ci"\ndecision_path = "plan/decision.md"\n');
		writeFileSync(join(repo, "plan", "decision.md"), "decision_id: J-2020-01-01-01\n");
		const planSha = new Bun.CryptoHasher("sha256").update(readFileSync(join(repo, "plan", "PLAN.md"))).digest("hex");
		writeFileSync(join(repo, ".omp", "adoption.json"), JSON.stringify({ schema: 1, plan_name: "demo",
			plan_path: "plan/PLAN.md", plan_sha256: planSha, mission: "demo", missions: ["demo"], scope_labels: [],
			legacy_acceptance: true, legacy_rows: 4,
			land: { ci_mode: "none", land_route: "exact-parent-no-ci", decision_path: "plan/decision.md", decision_id: "J-2020-01-01-01" } }));
		const good = row("demo-good", { priority: 0 });
		const rows: Row[] = [good,
			row("demo-assigned", { assignee: "OtherSeat" }),
			row("demo-owner", { labels: ["mission:demo", "owner-decision"], external_ref: "demo:demo-owner" }),
			row("demo-rework", { labels: ["mission:demo", "rework"] }),
			row("demo-empty", { acceptance_criteria: "", external_ref: "demo:demo-empty" })];
		const adapters: Adapters = {
			issues: async () => known(rows),
			ready: async () => known(rows.filter(r => ["demo-good", "demo-assigned", "demo-rework", "demo-empty"].includes(r.id))),
			cycles: async () => known([]),
			blocked: async () => known([]),
			triage: async () => known({ triage: { quick_wins: [], recommendations: rows } }),
			git: async () => known({ ahead: 0, head: sha, parent: sha }),
			changes: async () => known({ paths: [], diffText: "" }),
			acks: async () => known([]),
			scratch: async () => known({ data: { sessions: [] } }),
			pulse: async () => known({}),
			sitrep: async () => known({}),
		};
		const run = async (argv: readonly string[]): Promise<RunResult> => {
			let payload: unknown;
			if (argv[0] === "git") payload = repo;
			else if (argv[0] === "br") payload = [rows.find(r => r.id === argv[2])].filter(Boolean);
			else if (argv.includes("--dry-run")) payload = { data: { overall: "CLEAN", item_findings: [], unparseable_blocks: [], uncovered_what_letters: [], dependency_cycles: [], created_items: [] } };
			else if (argv.includes("--admit")) payload = { data: { admission: { verdict: "PASS", diagnostics: [],
				binding: { receipt_sha256: digest, plan_sha256: planSha, projection: rows.map(r => ({ id: r.id })) } } } };
			else throw Error(`unexpected producer ${argv.join(" ")}`);
			const stdout = new TextEncoder().encode(typeof payload === "string" ? `${payload}\n` : JSON.stringify(payload));
			return { rc: 0, stdout, stderr: new Uint8Array(), timed_out: false, truncated: false, elapsed_s: 0,
				killed: false, total_truncated: false, captured_bytes: stdout.length, streamed_bytes: 0, stream_dropped_bytes: 0, sink_error: null };
		};
		const result = await next({ role: "worker", repo, agent: "DemoSeat", kitVersion: "fixture" },
			adapters, { run, now: () => 1_000_000, scratchRoot: join(tmp.path, "scratch") });
		expect(result.code).toBe(0);
		if (result.code !== 0) throw Error("fixture next failed");
		expect(result.data.next_action?.bead).toBe("demo-good");
		expect(result.data.next_action?.station).toBe("plan-build");
		const warnings = result.warnings.join("\n");
		expect(warnings).toMatch(/skip demo-assigned: assigned to OtherSeat/);
		expect(warnings).toMatch(/skip demo-owner: label owner-decision needs an owner\/human decision/);
		expect(warnings).toMatch(/skip demo-rework: .*rework/);
		expect(warnings).toMatch(/skip demo-empty: .*acceptance/);
		expect(result.data.next_action?.why ?? "").not.toMatch(/demo-assigned|demo-rework|demo-empty/);
	} finally {
		tmp.cleanup();
	}
}, fixtureDeadlineS() * 1000);

const fallbackNotice = "mission scope 'demo' matches 0 beads; showing all ready work";
function fallbackRepo(tmp: { path: string }) {
	const repo = join(tmp.path, "repo");
	mkdirSync(join(repo, "plan"), { recursive: true });
	mkdirSync(join(repo, ".omp"), { recursive: true });
	mkdirSync(join(repo, ".beads"), { recursive: true });
	writeFileSync(join(repo, ".beads", "beads.db"), "");
	writeFileSync(join(repo, "plan", "PLAN.md"), "# Work plan\n");
	writeFileSync(join(repo, "plan", "KICKOFF.md"),
		"# What it is\nA tool.\n# Who uses it\nOperators.\n# End state\nOne next action.\n# Constraints\nRead only.\n");
	writeFileSync(join(repo, ".omp", "plan.toml"),
		'[plan]\nname = "demo"\npath = "plan/PLAN.md"\nreviews = "plan/reviews"\nmissions = ["demo"]\nscope_labels = []\n' +
		'[land]\nci_mode = "none"\nland_route = "exact-parent-no-ci"\ndecision_path = "plan/decision.md"\n');
	writeFileSync(join(repo, "plan", "decision.md"), "decision_id: J-2020-01-01-01\n");
	return repo;
}
function fallbackAdapters(rows: Row[]): Adapters {
	return {
		issues: async () => known(rows),
		ready: async () => known(rows),
		cycles: async () => known([]),
		blocked: async () => known([]),
		triage: async () => known({ triage: { quick_wins: [], recommendations: rows } }),
		git: async () => known({ ahead: 0, head: sha, parent: sha }),
		changes: async () => known({ paths: [], diffText: "" }),
		acks: async () => known([]),
		scratch: async () => known({ data: { sessions: [] } }),
		pulse: async () => known({}),
		sitrep: async () => known({}),
	};
}
function fallbackRun(rows: Row[], repo: string) {
	return async (argv: readonly string[]): Promise<RunResult> => {
		let payload: unknown;
		if (String(argv[0]).endsWith("git")) payload = repo;
		else if (String(argv[0]).endsWith("br") && argv[1] === "ready") payload = rows; // one ready list; skips named locally
		else if (String(argv[0]).endsWith("br")) payload = [rows.find(r => r.id === argv[2])].filter(Boolean);
		else throw Error(`unexpected producer ${argv.join(" ")}`);
		const stdout = new TextEncoder().encode(typeof payload === "string" ? `${payload}\n` : JSON.stringify(payload));
		return { rc: 0, stdout, stderr: new Uint8Array(), timed_out: false, truncated: false, elapsed_s: 0,
			killed: false, total_truncated: false, captured_bytes: stdout.length, streamed_bytes: 0, stream_dropped_bytes: 0, sink_error: null };
	};
}

test("next: scope matching nothing falls back to project ready with the exact notice", async () => {
	const tmp = ownedTmp("next-scoped-fallback");
	try {
		const repo = fallbackRepo(tmp);
		const good = row("other-good", { priority: 0, labels: ["mission:other"], external_ref: "other:other-good" });
		const rows: Row[] = [good,
			row("other-assigned", { assignee: "OtherSeat", labels: ["mission:other"], external_ref: "other:other-assigned" }),
			row("other-rework", { labels: ["mission:other", "rework"], external_ref: "other:other-rework" }),
			row("other-empty", { acceptance_criteria: "", labels: ["mission:other"], external_ref: "other:other-empty" })];
		const result = await next({ role: "worker", repo, agent: "DemoSeat", kitVersion: "fixture" },
			fallbackAdapters(rows), { run: fallbackRun(rows, repo), now: () => 1_000_000, scratchRoot: join(tmp.path, "scratch") });
		expect(result.code).toBe(0);
		if (result.code !== 0) throw Error("fixture next failed");
		expect(result.data.next_action?.bead).toBe("other-good");
		expect(result.data.next_action?.station).toBe("claim");
		expect(result.data.worker_action_valid).toBe(true);
		// The emitted command is the native atomic claim witness, not a read.
		expect(result.data.next_action?.commands[0]).toMatch(/update.*other-good.*--claim.*--actor.*DemoSeat.*--if-unchanged/);
		expect(result.warnings).toContain(fallbackNotice);
		const warnings = result.warnings.join("\n");
		// The producer query pre-filters assigned/rework rows server-side,
		// but the audit sample restores their named skip reasons; the
		// empty-acceptance row is skipped by splitClaimable itself.
		expect(warnings).toMatch(/skip other-assigned: assigned to OtherSeat/);
		expect(warnings).toMatch(/skip other-rework: .*rework/);
		expect(warnings).toMatch(/skip other-empty: .*acceptance/);
	} finally {
		tmp.cleanup();
	}
}, fixtureDeadlineS() * 1000);

test("next: scope with one bead stays strict and never prints the notice", async () => {
	const tmp = ownedTmp("next-scoped-strict");
	try {
		const repo = fallbackRepo(tmp);
		const planSha = new Bun.CryptoHasher("sha256").update(readFileSync(join(repo, "plan", "PLAN.md"))).digest("hex");
		writeFileSync(join(repo, ".omp", "adoption.json"), JSON.stringify({ schema: 1, plan_name: "demo",
			plan_path: "plan/PLAN.md", plan_sha256: planSha, mission: "demo", missions: ["demo"], scope_labels: [],
			legacy_acceptance: true, legacy_rows: 1,
			land: { ci_mode: "none", land_route: "exact-parent-no-ci", decision_path: "plan/decision.md", decision_id: "J-2020-01-01-01" } }));
		const scoped = row("demo-only", { priority: 0 });
		const rows: Row[] = [scoped,
			row("other-good", { priority: 0, labels: ["mission:other"], external_ref: "other:other-good" })];
		const adapters = fallbackAdapters(rows);
		const run = async (argv: readonly string[]): Promise<RunResult> => {
			let payload: unknown;
			if (String(argv[0]).endsWith("git")) payload = repo;
			else if (String(argv[0]).endsWith("br")) payload = [rows.find(r => r.id === argv[2])].filter(Boolean);
			else if (argv.includes("--dry-run")) payload = { data: { overall: "CLEAN", item_findings: [], unparseable_blocks: [], uncovered_what_letters: [], dependency_cycles: [], created_items: [] } };
			else if (argv.includes("--admit")) payload = { data: { admission: { verdict: "PASS", diagnostics: [],
				binding: { receipt_sha256: digest, plan_sha256: planSha, projection: [{ id: "demo-only" }] } } } };
			else throw Error(`unexpected producer ${argv.join(" ")}`);
			const stdout = new TextEncoder().encode(typeof payload === "string" ? `${payload}\n` : JSON.stringify(payload));
			return { rc: 0, stdout, stderr: new Uint8Array(), timed_out: false, truncated: false, elapsed_s: 0,
				killed: false, total_truncated: false, captured_bytes: stdout.length, streamed_bytes: 0, stream_dropped_bytes: 0, sink_error: null };
		};
		const result = await next({ role: "worker", repo, agent: "DemoSeat", kitVersion: "fixture" },
			adapters, { run, now: () => 1_000_000, scratchRoot: join(tmp.path, "scratch") });
		expect(result.code).toBe(0);
		if (result.code !== 0) throw Error("fixture next failed");
		expect(result.data.next_action?.bead).toBe("demo-only");
		expect(result.data.next_action?.station).toBe("plan-build");
		expect(result.warnings).not.toContain(fallbackNotice);
	} finally {
		tmp.cleanup();
	}
}, fixtureDeadlineS() * 1000);

function runResult(stdoutText: string, rc = 0, stderrText = ""): RunResult {
	const encoder = new TextEncoder();
	const stdout = encoder.encode(stdoutText), stderr = encoder.encode(stderrText);
	return { rc, stdout, stderr, timed_out: false, truncated: false, elapsed_s: 0, killed: false,
		total_truncated: false, captured_bytes: stdout.length, streamed_bytes: 0, stream_dropped_bytes: 0, sink_error: null };
}

test("next: an SG owner hold stays held while an independent eligible task is selected", async () => {
	const tmp = ownedTmp("next-owner-held");
	try {
		const repo = fallbackRepo(tmp);
		const held = row("owner-held", { labels: ["mission:other", "owner-decision"], external_ref: "other:owner-held" });
		const good = row("other-good", { priority: 0, labels: ["mission:other"], external_ref: "other:other-good" });
		const rows: Row[] = [held, good];
		const first = await next({ role: "worker", repo, agent: "DemoSeat", kitVersion: "fixture" },
			fallbackAdapters(rows), { run: fallbackRun(rows, repo), now: () => 1_000_000, scratchRoot: join(tmp.path, "scratch") });
		expect(first.code).toBe(0);
		if (first.code !== 0) throw Error("fixture next failed");
		expect(first.data.next_action?.bead).toBe("other-good");
		expect(first.data.next_action?.commands[0]).toContain("'update' 'other-good'");
		expect(first.data.next_action?.commands[0]).toContain("'--claim'");
		expect(first.data.next_action?.commands[0]).not.toContain("'update' 'owner-held'");
		expect(first.data.worker_action_valid).toBe(true);
		expect(first.warnings.join("\n")).toMatch(/skip owner-held: label owner-decision needs an owner\/human decision/);
		expect(held.status).toBe("open");
		expect(held.assignee ?? null).toBeNull();

		// Interruption/resume: after the selected bead is claimed, a repeated
		// wake must not re-offer it and must still leave the owner hold untouched.
		good.assignee = "DemoSeat"; good.status = "in_progress";
		const resumed = await next({ role: "worker", repo, agent: "DemoSeat", kitVersion: "fixture" },
			fallbackAdapters(rows), { run: fallbackRun(rows, repo), now: () => 1_000_000 + 60_000, scratchRoot: join(tmp.path, "scratch") });
		expect(resumed.code).toBe(0);
		if (resumed.code !== 0) throw Error("resumed next failed");
		expect(resumed.data.next_action?.station).not.toBe("claim");
		expect(resumed.commands.join(" ")).not.toContain("'update' 'other-good'");
		expect(resumed.warnings.join("\n")).toMatch(/skip owner-held: label owner-decision needs an owner\/human decision/);
		expect(resumed.warnings.join("\n")).toMatch(/skip other-good: assigned to DemoSeat/);
	} finally {
		tmp.cleanup();
	}
}, fixtureDeadlineS() * 1000);

test("next: empty claimable set names the exact wait reason", async () => {
	const tmp = ownedTmp("next-empty-wait");
	try {
		const repo = fallbackRepo(tmp);
		const rows: Row[] = [];
		const result = await next({ role: "worker", repo, agent: "DemoSeat", kitVersion: "fixture" },
			fallbackAdapters(rows), { run: fallbackRun(rows, repo), now: () => 1_000_000, scratchRoot: join(tmp.path, "scratch") });
		expect(result.code).toBe(0);
		if (result.code !== 0) throw Error("fixture next failed");
		expect(result.data.next_action?.station).not.toBe("claim");
		expect(result.commands.join(" ")).not.toContain("'update'");
		expect(result.data.worker_action_valid).toBeNull();
		expect(result.warnings).toContain(fallbackNotice);
		expect(result.warnings.join("\n")).toMatch(/no admissible ready work: .* returned 0 rows and named no refused row/);
	} finally {
		tmp.cleanup();
	}
}, fixtureDeadlineS() * 1000);

test("next: failed or partial ready source is UNKNOWN, never a guessed empty wait", async () => {
	const tmp = ownedTmp("next-source-unknown");
	try {
		const repo = fallbackRepo(tmp);
		const good = row("other-good", { priority: 0, labels: ["mission:other"], external_ref: "other:other-good" });
		const rows: Row[] = [good];
		const base = fallbackRun(rows, repo);
		const failed = await next({ role: "worker", repo, agent: "DemoSeat", kitVersion: "fixture" },
			fallbackAdapters(rows), { run: async argv => String(argv[0]).endsWith("br") && argv.includes("ready")
				? runResult("", 1, "fixture ready failure") : base(argv), now: () => 1_000_000, scratchRoot: join(tmp.path, "scratch") });
		expect(failed.code).toBe(3);
		if (failed.code !== 3) throw Error("fixture next did not stop on UNKNOWN producer");
		expect(failed.data.stage).toBe("UNKNOWN");
		expect(failed.data.next_action).toBeNull();
		expect("actions" in failed.data).toBe(false);
		expect(failed.commands).toEqual([]);
		expect(failed.errors[0]?.code).toBe("UNKNOWN");
		expect(failed.errors[0]?.message).toMatch(/ready producer unavailable/);
		expect(failed.warnings.join("\n")).toMatch(/ready producer unavailable/);

		expect(failed.data.stage).toBe("UNKNOWN");
		expect(failed.data.next_action).toBeNull();
		expect("actions" in failed.data).toBe(false);
		expect(failed.commands).toEqual([]);
		expect(failed.errors[0]?.code).toBe("UNKNOWN");
		expect(failed.errors[0]?.message).toMatch(/ready producer unavailable/);
		expect(failed.warnings.join("\n")).toMatch(/ready producer unavailable/);

		const sentence = "ready list may be incomplete; a more urgent job may be hidden";
		// Exactly 50 rows is the old cap: one valid job is offered, with a visible flag.
		// This is also the hidden-more-urgent case: the action is valid but may not be top.
		const many: Row[] = Array.from({ length: 50 }, (_, i) =>
			row(`other-${String(i).padStart(2, "0")}`, { priority: 4, labels: ["mission:other"], external_ref: `other:other-${i}` }));
		const flagged = await next({ role: "worker", repo, agent: "DemoSeat", kitVersion: "fixture" },
			fallbackAdapters(many), { run: fallbackRun(many, repo), now: () => 1_000_000, scratchRoot: join(tmp.path, "scratch") });
		expect(flagged.code).toBe(0);
		if (flagged.code !== 0) throw Error("fixture next did not offer a valid action flagged incomplete");
		expect(flagged.data.ready_list_incomplete).toBe(true);
		expect(flagged.data.next_action?.station).toBe("claim");
		expect(flagged.warnings).toContain(sentence);
		expect(formatNext(flagged.data)).toContain(sentence);

		// Exactly 50 rows with no eligible row is UNKNOWN naming ready, never no work.
		const unclaimable: Row[] = Array.from({ length: 50 }, (_, i) =>
			row(`other-${String(i).padStart(2, "0")}`, { priority: 4, acceptance_criteria: "", labels: ["mission:other"], external_ref: `other:other-${i}` }));
		const none = await next({ role: "worker", repo, agent: "DemoSeat", kitVersion: "fixture" },
			fallbackAdapters(unclaimable), { run: fallbackRun(unclaimable, repo), now: () => 1_000_000, scratchRoot: join(tmp.path, "scratch") });
		expect(none.code).toBe(3);
		if (none.code !== 3) throw Error("fixture next did not stop on incomplete 50-row ready list with no eligible row");
		expect(none.data.stage).toBe("UNKNOWN");
		expect(none.data.next_action).toBeNull();
		expect(none.errors[0]?.message).toMatch(/ready list may be incomplete/i);
		expect(none.errors[0]?.message).toMatch(/ready/);
		expect(none.warnings).toContain(sentence);

		for (const count of [0, 10, 51, 312]) {
			const rowsForCount: Row[] = Array.from({ length: count }, (_, i) =>
				row(`other-${String(i).padStart(3, "0")}`, { priority: i === 0 ? 0 : 4, labels: ["mission:other"], external_ref: `other:other-${i}` }));
			const res = await next({ role: "worker", repo, agent: "DemoSeat", kitVersion: "fixture" },
				fallbackAdapters(rowsForCount), { run: fallbackRun(rowsForCount, repo), now: () => 1_000_000, scratchRoot: join(tmp.path, "scratch") });
			expect(res.data.ready_list_incomplete).toBeUndefined();
			expect(res.warnings).not.toContain(sentence);
		}
	} finally {
		tmp.cleanup();
	}
}, fixtureDeadlineS() * 1000);

test("next: hidden P0 behind silently capped 50-row ready response is flagged", async () => {
	const tmp = ownedTmp("next-hidden-p0");
	try {
		const repo = fallbackRepo(tmp);
		const hiddenP0 = row("hidden-p0", { priority: 0, labels: ["mission:other"], external_ref: "other:other-hidden-p0" });
		const visibleP4: Row[] = Array.from({ length: 50 }, (_, i) =>
			row(`visible-${String(i).padStart(2, "0")}`, { priority: 4, labels: ["mission:other"], external_ref: `other:other-visible-${i}` }));
		const allRows = [hiddenP0, ...visibleP4];
		expect(allRows).toHaveLength(51);
		// Tracker/issues know all 51; only the ready producer silently returns 50.
		const hiddenAdapters = { ...fallbackAdapters(allRows), ready: async () => known(visibleP4) };
		const result = await next({ role: "worker", repo, agent: "DemoSeat", kitVersion: "fixture" },
			hiddenAdapters, { run: fallbackRun(visibleP4, repo), now: () => 1_000_000, scratchRoot: join(tmp.path, "scratch") });
		expect(result.code).toBe(0);
		if (result.code !== 0) throw Error("fixture next did not offer a valid visible job under a hidden P0 cap");
		expect(result.data.ready_list_incomplete).toBe(true);
		expect(result.data.next_action?.station).toBe("claim");
		expect(result.data.next_action?.bead).toMatch(/^visible-/);
		const sentence = "ready list may be incomplete; a more urgent job may be hidden";
		expect(result.warnings).toContain(sentence);
		expect(formatNext(result.data)).toContain(sentence);
	} finally {
		tmp.cleanup();
	}
}, fixtureDeadlineS() * 1000);

test("next: stale or wrong action is rejected after readback, not emitted", async () => {
	const tmp = ownedTmp("next-stale-action");
	try {
		const repo = fallbackRepo(tmp);
		const good = row("other-good", { priority: 0, labels: ["mission:other"], external_ref: "other:other-good" });
		const rows: Row[] = [good];
		const base = fallbackRun(rows, repo);
		const moved = { ...good, assignee: "OtherSeat", status: "in_progress" };
		const res = await next({ role: "worker", repo, agent: "DemoSeat", kitVersion: "fixture" },
			fallbackAdapters(rows), { run: async argv => {
				if (String(argv[0]).endsWith("br") && argv[1] === "show") return runResult(JSON.stringify([moved]));
				return base(argv);
			}, now: () => 1_000_000, scratchRoot: join(tmp.path, "scratch") });
		expect(res.code).toBe(0);
		if (res.code !== 0) throw Error("fixture next failed");
		expect(res.data.next_action?.station).not.toBe("claim");
		expect(res.commands.join(" ")).not.toContain("'update' 'other-good'");
		expect(res.warnings.join("\n")).toMatch(/changed or lost native readiness during readback/);
		expect(res.warnings.join("\n")).not.toMatch(/'update' 'other-good'/);
	} finally {
		tmp.cleanup();
	}
}, fixtureDeadlineS() * 1000);

test("pagedList: missing/non-boolean has_more or malformed row refuses", () => {
	const good = row("demo-row");
	expect(pagedList(JSON.stringify({ issues: [good], has_more: false }))).toEqual({ rows: [good], hasMore: false });
	expect(pagedList(JSON.stringify({ issues: [good], has_more: true }))).toEqual({ rows: [good], hasMore: true });
	expect(() => pagedList(JSON.stringify({ issues: [good] }))).toThrow(/has_more/);
	expect(() => pagedList(JSON.stringify({ issues: [good], has_more: "false" }))).toThrow(/has_more/);
	expect(() => pagedList(JSON.stringify([good]))).toThrow(/has_more|incomplete/);
	expect(() => pagedList(JSON.stringify({ issues: [{ id: "bad-row" }], has_more: false }))).toThrow(/malformed/);
});

test("next: malformed row in a full raw ready page is UNKNOWN, not complete 49", async () => {
	const tmp = ownedTmp("next-partial-malformed");
	try {
		const repo = fallbackRepo(tmp);
		const rows: Row[] = Array.from({ length: 49 }, (_, i) =>
			row(`other-${String(i).padStart(2, "0")}`, { priority: i, labels: ["mission:other"], external_ref: `other:other-${i}` }));
		const base = fallbackRun(rows, repo);
		const malformed = { id: "malformed-row", labels: ["mission:other"] };
		const result = await next({ role: "worker", repo, agent: "DemoSeat", kitVersion: "fixture" },
			fallbackAdapters(rows), { run: async argv => {
				if (String(argv[0]).endsWith("br") && argv[1] === "ready")
					return runResult(JSON.stringify([...rows, malformed]));
				return base(argv);
			}, now: () => 1_000_000, scratchRoot: join(tmp.path, "scratch") });
		expect(result.code).toBe(3);
		if (result.code !== 3) throw Error("fixture next did not stop on malformed ready row");
		expect(result.data.stage).toBe("UNKNOWN");
		expect(result.data.next_action).toBeNull();
		expect("actions" in result.data).toBe(false);
		expect(result.commands).toEqual([]);
		expect(result.errors[0]?.code).toBe("UNKNOWN");
		expect(result.errors[0]?.message).toMatch(/malformed native row/);
		expect(result.warnings.join("\n")).toMatch(/malformed native row/);
		expect(result.warnings.join("\n")).not.toMatch(/no admissible ready work/);
	} finally {
		tmp.cleanup();
	}
}, fixtureDeadlineS() * 1000);

test("next: ready envelope missing boolean has_more is UNKNOWN, never selection or empty wait", async () => {
	const tmp = ownedTmp("next-partial-envelope");
	try {
		const repo = fallbackRepo(tmp);
		const rows: Row[] = [row("other-good", { priority: 0, labels: ["mission:other"], external_ref: "other:other-good" })];
		const base = fallbackRun(rows, repo);
		const result = await next({ role: "worker", repo, agent: "DemoSeat", kitVersion: "fixture" },
			fallbackAdapters(rows), { run: async argv => {
				if (String(argv[0]).endsWith("br") && argv[1] === "ready")
					return runResult(JSON.stringify({ issues: rows }));
				return base(argv);
			}, now: () => 1_000_000, scratchRoot: join(tmp.path, "scratch") });
		expect(result.code).toBe(3);
		if (result.code !== 3) throw Error("fixture next did not stop on incomplete ready envelope");
		expect(result.data.stage).toBe("UNKNOWN");
		expect(result.data.next_action).toBeNull();
		expect("actions" in result.data).toBe(false);
		expect(result.commands).toEqual([]);
		expect(result.errors[0]?.code).toBe("UNKNOWN");
		expect(result.errors[0]?.message).toMatch(/has_more must be boolean/);
		expect(result.warnings.join("\n")).toMatch(/has_more must be boolean/);
		expect(result.warnings.join("\n")).not.toMatch(/no admissible ready work/);
	} finally {
		tmp.cleanup();
	}
}, fixtureDeadlineS() * 1000);

test("next: explicit has_more false terminal marker selects the eligible row", async () => {
	const tmp = ownedTmp("next-terminal-marker");
	try {
		const repo = fallbackRepo(tmp);
		const rows: Row[] = [row("other-good", { priority: 0, labels: ["mission:other"], external_ref: "other:other-good" })];
		const base = fallbackRun(rows, repo);
		const result = await next({ role: "worker", repo, agent: "DemoSeat", kitVersion: "fixture" },
			fallbackAdapters(rows), { run: async argv => {
				if (String(argv[0]).endsWith("br") && argv[1] === "ready")
					return runResult(JSON.stringify({ issues: rows, has_more: false }));
				return base(argv);
			}, now: () => 1_000_000, scratchRoot: join(tmp.path, "scratch") });
		expect(result.code).toBe(0);
		if (result.code !== 0) throw Error("fixture next failed");
		expect(result.data.next_action?.bead).toBe("other-good");
		expect(result.data.worker_action_valid).toBe(true);
		expect(result.data.next_action?.commands[0]).toContain("'--claim'");
	} finally {
		tmp.cleanup();
	}
}, fixtureDeadlineS() * 1000);

test("next: explicit has_more true continuation is UNKNOWN, never selection", async () => {
	const tmp = ownedTmp("next-continuation");
	try {
		const repo = fallbackRepo(tmp);
		const rows: Row[] = [row("other-good", { priority: 0, labels: ["mission:other"], external_ref: "other:other-good" })];
		const base = fallbackRun(rows, repo);
		const result = await next({ role: "worker", repo, agent: "DemoSeat", kitVersion: "fixture" },
			fallbackAdapters(rows), { run: async argv => {
				if (String(argv[0]).endsWith("br") && argv[1] === "ready")
					return runResult(JSON.stringify({ issues: rows, has_more: true }));
				return base(argv);
			}, now: () => 1_000_000, scratchRoot: join(tmp.path, "scratch") });
		expect(result.code).toBe(3);
		if (result.code !== 3) throw Error("fixture next did not stop on continuation");
		expect(result.data.stage).toBe("UNKNOWN");
		expect(result.data.next_action).toBeNull();
		expect("actions" in result.data).toBe(false);
		expect(result.commands).toEqual([]);
		expect(result.errors[0]?.code).toBe("UNKNOWN");
		expect(result.errors[0]?.message).toMatch(/has_more is true|partial native response/);
		expect(result.warnings.join("\n")).toMatch(/has_more is true|partial native response/);
		expect(result.warnings.join("\n")).not.toMatch(/no admissible ready work/);
	} finally {
		tmp.cleanup();
	}
}, fixtureDeadlineS() * 1000);
