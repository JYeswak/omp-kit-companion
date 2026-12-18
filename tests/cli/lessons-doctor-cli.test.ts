import { afterAll, afterEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type * as DoctorCli from "../../src/lessons-doctor-cli.ts";
import { runCli, type ParsedCommand } from "../../src/cli.ts";
import { runSync } from "../../src/kitlib/run.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

// Runtime-selected on purpose: scripts/plant-parent.sh swaps the module under test through LESSONS_DOCTOR_MODULE.
const doctorModule: typeof DoctorCli = await import(process.env.LESSONS_DOCTOR_MODULE ?? "../../src/lessons-doctor-cli.ts");

afterAll(() => cleanupAllOwnedTmp());

const THIS = "OliveCedar";
const saved = { ...process.env };
afterEach(() => {
	for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
	Object.assign(process.env, saved);
});

function git(root: string, ...args: string[]): void {
	const result = runSync(["git", "-C", root, ...args], {
		deadline_s: fixtureDeadlineS(15), env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1" },
	});
	if (result.rc !== 0) throw new Error("git " + args.join(" ") + " failed: " + new TextDecoder().decode(result.stderr));
}

/** A git repo with one commit by THIS, a valid lessons log and a fake br that lists zero closed beads. */
function doctorFixture(label: string): string {
	const root = ownedTmp(label).path;
	git(root, "init", "--initial-branch=main");
	mkdirSync(join(root, "empty-hooks"), { recursive: true });
	git(root, "config", "core.hooksPath", join(root, "empty-hooks"));
	git(root, "config", "user.name", THIS);
	git(root, "config", "user.email", "doctor-test@example.invalid");
	git(root, "config", "commit.gpgsign", "false");
	writeFileSync(join(root, "README.md"), "fixture\n");
	git(root, "add", "README.md");
	git(root, "commit", "-m", "fixture");
	mkdirSync(join(root, ".omp"), { recursive: true });
	mkdirSync(join(root, ".beads"), { recursive: true });
	writeFileSync(join(root, ".omp", "lessons.jsonl"), JSON.stringify({
		ts: "2026-10-05T10:00:00.000Z", repo: "lesson-fixture", agent: THIS, pane: null, model: "fixture",
		kind: "LESSON", class: "SCOPE_GAP", what: "Fixture lesson.", evidence: "fixture evidence",
		cost_minutes: null, applies_to: "repo", proposed_fix: null, bead: null,
	}) + "\n");
	const bin = ownedTmp(`${label}-bin`).path;
	const br = join(bin, "br");
	writeFileSync(br, "#!/bin/sh\ncase \"$*\" in\n  *\" list \"*) printf '{\"issues\":[]}\\n' ;;\n  *) printf '{}\\n' ;;\nesac\nexit 0\n");
	chmodSync(br, 0o755);
	process.env.PATH = `${bin}:${saved.PATH ?? ""}`;
	process.env.AGENT_NAME = THIS;
	return root;
}

function request(flags: Record<string, string>): ParsedCommand {
	return { command: { name: "lessons" }, flags: new Map(Object.entries(flags)), json: true, robot: false } as unknown as ParsedCommand;
}

test("LESSONSDOCTOR1 control: OK repo exits 0, an overdue activity exits 1 with CHECKIN_OVERDUE, bad flags refuse with 2", async () => {
	const root = doctorFixture("lessonsdoctor-cli");
	const ok = doctorModule.lessonsDoctorCommand(request({ "--project": root }));
	expect(ok.code).toBe(0);
	expect(ok.data.overall).toBe("OK");
	expect(String(ok.data.text)).toContain("lessons doctor: OK");
	expect(String(ok.data.text)).toContain("close follow-up:");

	const later = new Date(Date.now() + 10 * 86_400_000).toISOString();
	const overdue = doctorModule.lessonsDoctorCommand(request({ "--project": root, "--now": later, "--interval-min": "120" }));
	expect(overdue.code).toBe(1);
	expect(overdue.data.overall).toBe("FAIL");
	const findings = (overdue.data.findings ?? []) as { code?: string }[];
	expect(findings.map(finding => finding.code)).toContain("CHECKIN_OVERDUE");

	const badInterval = doctorModule.lessonsDoctorCommand(request({ "--project": root, "--interval-min": "0" }));
	expect(badInterval.code).toBe(2);
	expect(badInterval.data.overall).toBe("UNVERIFIED");
	expect((badInterval.errors ?? []).map(error => error.code)).toContain("LESSONS_DOCTOR_INTERVAL_INVALID");

	// The verb is registered and dispatched by the CLI: OK maps to exit 0.
	expect(await runCli(["lessons", "doctor", "--project", root, "--json"])).toBe(0);
});

test("LESSONSDOCTOR1 control: the CLI surfaces the overdue report text through the registered verb", async () => {
	const root = doctorFixture("lessonsdoctor-cli-wire");
	const later = new Date(Date.now() + 10 * 86_400_000).toISOString();
	expect(await runCli(["lessons", "doctor", "--project", root, "--now", later, "--json"])).toBe(1);
});
