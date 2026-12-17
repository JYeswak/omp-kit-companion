import { afterAll, expect, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { run } from "../../src/kitlib/run.ts";
import { nativeBr } from "./lib/native-br.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

afterAll(cleanupAllOwnedTmp);
const ROOT = resolve(import.meta.dir, "../..");
const STAMP = "2026-12-17T00:00:00Z";
const CLEAN_ACCEPTANCE = "- [x] [a] [build] replay `true` -> rc 0; planted: the parent leaves the x missing. `true` -> rc 0";
const CLEAN_EVIDENCE = "planted parent replay:\n(fail) it runs\n 1 pass\n 1 fail\nRan 2 tests across 1 file.";

// The module is runtime-selected (CLEAN_CLOSES_MODULE, see scripts/plant-parent.sh): a planted box points at the
// parent's copy, so the whole suite is bound to that module and the classic "this change does not exist yet" case
// fails there instead of passing on a partial import.
const mod = (await import(process.env.CLEAN_CLOSES_MODULE ?? "../../src/clean-closes.ts")) as CleanClosesModule;

interface CleanClosesModule {
	classifyClose: (bead: Record<string, unknown>, gates: Record<string, unknown>[], comments: Record<string, unknown>[]) => { clean: boolean; clause: string | null };
	namesEvidence: (reason: string) => boolean;
	declaresPlanted: (text: string) => boolean;
	showsPlantedFailure: (text: string) => boolean;
	parseSince: (value: string) => { ms: number; iso: string } | null;
}

async function fixture() {
	const root = ownedTmp("clean-closes-test").path;
	const project = join(root, "project"), bin = join(root, "bin");
	mkdirSync(project); mkdirSync(bin);
	symlinkSync(nativeBr(), join(bin, "br"));
	const env = { ...process.env, PATH: `${bin}:${process.env.PATH ?? ""}`, HOME: root };
	const db = join(project, ".beads/beads.db");
	mkdirSync(join(project, ".beads"), { recursive: true });
	writeFileSync(join(project, ".beads/policy.yaml"), [
		"workflow:",
		"  strict: true",
		"  statuses: [open, in_progress, in_review, rework, blocked, deferred, closed]",
		"  transitions:",
		"    initial: [open]",
		"    open: [in_progress, in_review, blocked, deferred, closed]",
		"    in_progress: [in_review, open, blocked, deferred]",
		"    in_review: [closed, rework, blocked]",
		"    rework: [in_progress, in_review, open]",
		"    blocked: [open, in_progress]",
		"    deferred: [open]",
		"    closed: [open]",
		"  gates:",
		"    \"open -> closed\":",
		"      require_all:",
		"        - min_reviewers: 1",
		"    \"in_review -> closed\":",
		"      require_all:",
		"        - min_reviewers: 1",
		"",
	].join("\n"));
	const br = async (args: string[]) => {
		const result = await run([join(bin, "br"), "--db", db, "--no-auto-import", "--no-auto-flush", ...args], {
			cwd: project, env, deadline_s: fixtureDeadlineS(30), max_output_bytes: 4 << 20,
		});
		expect(result.rc, new TextDecoder().decode(result.stdout) + new TextDecoder().decode(result.stderr)).toBe(0);
		return result;
	};
	await br(["init", "--prefix", "cc", "--actor", "FixtureAuthor"]);
	const record = (id: string, acceptance: string) => ({
		id: `cc-${id}`, title: `fixture ${id}`, description: "WHAT: fixture.\nWHY: fixture.",
		acceptance_criteria: acceptance, status: "open", priority: 2, issue_type: "task",
		created_at: STAMP, updated_at: STAMP, created_by: "FixtureAuthor", labels: ["fixture"],
		dependencies: [], comments: [],
	});
	const original = [
		record("clean", CLEAN_ACCEPTANCE),
		record("noverify", CLEAN_ACCEPTANCE),
		record("unpinned", "- [x] [a] [build] replay `true` -> rc 0"),
		record("vacuous", CLEAN_ACCEPTANCE),
		record("reopened", CLEAN_ACCEPTANCE),
	];
	writeFileSync(join(project, ".beads/issues.jsonl"), original.map((value) => JSON.stringify(value)).join("\n") + "\n");
	await br(["sync", "--import-only", "--actor", "FixtureAuthor"]);
	for (const id of ["clean", "noverify", "unpinned", "vacuous", "reopened"]) {
		await br(["update", `cc-${id}`, "--assignee", "FixtureAuthor", "--actor", "FixtureAuthor", "--json"]);
	}
	const close = (id: string, reason: string) => br(["close", `cc-${id}`, "--reason", reason, "--actor", "FixtureAuthor", "--json"]);
	const gate = (id: string) => br(["gate", "report", `cc-${id}`, "--gate", "min_reviewers", "--provider", "reviewer:VerifyX", "--status", "pass", "--to", "closed", "--actor", "VerifyX", "--json"]);
	const comment = (id: string, text: string) => br(["comments", "add", `cc-${id}`, text, "--actor", "VerifyX", "--json"]);
	const reason = "verified on export 0123456789abcdef0123456789abcdef01234567; replay rc 0";
	for (const id of ["clean", "noverify", "unpinned", "vacuous"]) {
		if (id === "noverify") {
			// The only gate pass is recorded by the assignee: it satisfies the tracker's gate, not independence.
			await br(["gate", "report", `cc-${id}`, "--gate", "min_reviewers", "--provider", "reviewer:FixtureAuthor", "--status", "pass", "--to", "closed", "--actor", "FixtureAuthor", "--json"]);
		} else {
			await gate(id);
		}
		await comment(id, id === "vacuous" ? "planted parent replay: `true` -> rc 1 (the filter matched no test)" : CLEAN_EVIDENCE);
		await close(id, reason);
	}
	await gate("reopened");
	await comment("reopened", CLEAN_EVIDENCE);
	await close("reopened", reason);
	await br(["update", "cc-reopened", "--status", "open", "--actor", "FixtureAuthor", "--json"]);
	const cli = (since: string) => run([process.execPath, join(ROOT, "src/cli.ts"), "beads", "clean-closes", "--project", project, "--since", since, "--json"], {
		cwd: ROOT, env, deadline_s: fixtureDeadlineS(90), max_output_bytes: 8 << 20,
	});
	return { root, project, env, db, br, cli };
}

test("CLEANCLOSE1 control: four closes - one clean, each other bead named under its clause", async () => {
	const f = await fixture();
	const out = await f.cli("2026-12-17");
	expect(out.rc, new TextDecoder().decode(out.stdout) + new TextDecoder().decode(out.stderr)).toBe(0);
	const parsed = JSON.parse(new TextDecoder().decode(out.stdout));
	const data = parsed.data;
	expect(data.overall).toBe("OK");
	expect(data.clean_beads).toEqual(["cc-clean"]);
	expect(data.clean).toBe(1);
	expect(data.buckets["no-verifier"]).toEqual(["cc-noverify"]);
	expect(data.buckets["unpinned"]).toEqual(["cc-unpinned"]);
	expect(data.buckets["vacuous"]).toEqual(["cc-vacuous"]);
	expect(data.buckets["reopened"]).toEqual(["cc-reopened"]);
}, fixtureDeadlineS(120) * 1000);

test("CLEANCLOSE1 vacuous: a planted filter that matched no test is VACUOUS, never clean", async () => {
	const bead = { id: "x", status: "closed", close_reason: "export 0123456789abcdef0123456789abcdef01234567", assignee: "Author", acceptance_criteria: CLEAN_ACCEPTANCE };
	const gates = [{ gate: "min_reviewers", provider: "reviewer:VerifyX", passed: true, recorded_by: "VerifyX" }];
	// The filter matched nothing: non-zero exit without any `(fail)` line, or a zero-test summary.
	expect(mod.classifyClose(bead, gates, [{ text: "bun test -t x -> rc 1 (no tests matched)" }])).toEqual({ clean: false, clause: "vacuous" });
	expect(mod.classifyClose(bead, gates, [{ text: "(fail) it\n 0 pass\n 0 fail" }])).toEqual({ clean: false, clause: "vacuous" });
	expect(mod.classifyClose(bead, gates, [{ text: CLEAN_EVIDENCE }])).toEqual({ clean: true, clause: null });
	// Boundary: a 39-hex near-miss is not an export sha; a real 40-hex one is.
	expect(mod.namesEvidence("export 0123456789abcdef0123456789abcdef0123456")).toBe(false);
	expect(mod.namesEvidence("export 0123456789abcdef0123456789abcdef01234567")).toBe(true);
	expect(mod.declaresPlanted("- [x] [a] [build] control only, no plant declared")).toBe(false);
	expect(mod.showsPlantedFailure("(fail) only one line")).toBe(false);
	expect(mod.parseSince("2026-12-17")).toEqual({ ms: Date.parse("2026-12-17T00:00:00Z"), iso: "2026-12-17T00:00:00.000Z" });
	expect(mod.parseSince("not a date")).toBeNull();
}, fixtureDeadlineS(60) * 1000);

test("CLEANCLOSE1 reads the export: a stale issues.jsonl cannot inflate the count", async () => {
	const f = await fixture();
	// A checked-in JSONL with an extra clean-looking closed bead must not be read as the source.
	const stale = {
		id: "cc-stale", title: "stale jsonl clean bead", description: "", acceptance_criteria: CLEAN_ACCEPTANCE,
		status: "closed", priority: 2, issue_type: "task", created_at: STAMP, updated_at: STAMP,
		created_by: "FixtureAuthor", labels: [], dependencies: [], closed_at: STAMP,
		close_reason: "export 0123456789abcdef0123456789abcdef01234567 rc 0", assignee: "Author", comments: [],
	};
	writeFileSync(join(f.project, ".beads/issues.jsonl"), `${JSON.stringify(stale)}\n`);
	const out = await f.cli("2026-12-17");
	expect(out.rc, new TextDecoder().decode(out.stdout) + new TextDecoder().decode(out.stderr)).toBe(0);
	const data = JSON.parse(new TextDecoder().decode(out.stdout)).data;
	expect(data.clean_beads).toEqual(["cc-clean"]);
	expect(data.clean).toBe(1);
}, fixtureDeadlineS(120) * 1000);
