/** BEADLINTONE1 (ompkit-ey4i2.1): one authoring grammar across create, edits and review admission.
 *
 * Every verdict comes from the installed route: scripts/br-shim.sh -> br-create-guard.py /
 * br-update-lint.py -> bead_lint.py -> scripts/box-lint.ts, against a real native tracker in
 * owned scratch. The fixture description carries the WHAT/WHY and prior-art lines bead-lint
 * requires, so a refusal can only come from the acceptance box under test.
 */
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { run } from "../../src/kitlib/run.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { nativeBr } from "./lib/native-br.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

afterAll(cleanupAllOwnedTmp);
const root = resolve(import.meta.dir, "../..");
const decode = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const PRIOR_ART = "GOAL: fixture bead for a lint test; measured by this test.\nNATIVE: none needed for a fixture.\nEXISTING: none, a fixture.\nDECISION: EXTEND the lint under test; no new tool.\nBEST: none, a fixture.";
const DESCRIPTION = `WHAT: gate a bead edit on the acceptance it would store.\nWHY: a malformed proposal must not reach the tracker or enter review.\n${PRIOR_ART}`;
const CLEAN = "- [ ] [a] [build] the parser keeps tags; planted negative: an untagged line is refused `true` -> rc 0";
const MALFORMED = "- [ ] [a] [build] status open -> in_review is recorded `true` -> rc 0";
/** The box box-lint derives from MALFORMED: the real command first, the obligation's arrow kept as prose. */
const CORRECTED = "- [ ] [a] [build] Replay `true` -> rc 0; status open -> in_review is recorded";

/** A real native tracker plus the installed shim entry, in owned scratch (SHIMHERMETIC1). */
async function fixture() {
	const scratch = ownedTmp("sdlc-bead-lint");
	const tracker = join(scratch.path, "tracker");
	const bin = join(scratch.path, "bin");
	for (const dir of [tracker, bin]) mkdirSync(dir, { recursive: true });
	const backend = nativeBr();
	symlinkSync(backend, join(bin, "br"));
	writeFileSync(join(bin, "am"),
		'#!/bin/sh\ncase "$1:$2" in\n  file_reservations:conflicts) printf "No conflicts detected.\\n" ;;\n  *) exit 9 ;;\nesac\n', { mode: 0o755 });
	const env: Record<string, string> = {
		...process.env as Record<string, string>,
		HOME: scratch.path, TMPDIR: scratch.path,
		XDG_STATE_HOME: join(scratch.path, "state"), XDG_CONFIG_HOME: join(scratch.path, "config"),
		PATH: `${bin}:${process.env.PATH ?? ""}`,
		AGENT_NAME: "SdlcBeadLintFixture", BR_REAL: backend, PYTHONDONTWRITEBYTECODE: "1",
	};
	// B1FIXTUREMARKER1: the hermetic launcher exports OMP_KIT_CASE_CWD so fixtures may resolve their
	// own scope; inherited here it makes br-shim.sh skip the policy this fixture exists to test
	// (br-fixture-scope.py admits --acceptance, not --acceptance-file, so the literal arms passed while
	// the file arm refused on the failing shard). The fixture tests policy, so it must not inherit it.
	delete env.OMP_KIT_CASE_CWD;
	const db = join(tracker, ".beads", "beads.db");
	const call = (argv: string[]) => run(argv, { cwd: tracker, env, deadline_s: fixtureDeadlineS(60), max_output_bytes: 8 << 20 });
	const init = await call([backend, "init", "--prefix", "sl"]);
	if (init.rc !== 0) throw new Error(`native init rc=${String(init.rc)}: ${decode(init.stdout)}${decode(init.stderr)}`);
	const native = (args: string[]) => call([backend, "--db", db, "--no-auto-import", "--no-auto-flush", ...args]);
	const shim = (args: string[]) => call(["sh", join(root, "scripts", "br-shim.sh"), "--db", db, ...args]);
	const row = async (id: string) => {
		const result = await native(["show", id, "--json"]);
		if (result.rc !== 0) throw new Error(`br show ${id} rc=${String(result.rc)}: ${decode(result.stderr)}`);
		const value: unknown = JSON.parse(decode(result.stdout));
		return (Array.isArray(value) ? value[0] : value) as { id: string; status?: string; acceptance_criteria?: string };
	};
	const seed = async (title: string, acceptance: string): Promise<string> => {
		const result = await native(["create", title, "-t", "task", "-l", "fixture", "--description", DESCRIPTION, "--acceptance", acceptance, "--json"]);
		if (result.rc !== 0) throw new Error(`native create rc=${String(result.rc)}: ${decode(result.stderr)}`);
		return (JSON.parse(decode(result.stdout)) as { id: string }).id;
	};
	const count = async (): Promise<number> => {
		const result = await native(["list", "--status", "all", "--json"]);
		if (result.rc !== 0) throw new Error(`br list rc=${String(result.rc)}: ${decode(result.stderr)}`);
		const value: unknown = JSON.parse(decode(result.stdout));
		if (Array.isArray(value)) return value.length;
		if (value !== null && typeof value === "object" && "issues" in value && Array.isArray(value.issues)) return value.issues.length;
		throw new Error("br list returned an unexpected envelope");
	};
	return { scratch, tracker, env, native, shim, row, seed, count };
}

/** The corrected box a refusal printed, or "" when the refusal carries none. */
const correctedShape = (stderr: string): string =>
	(stderr.match(/corrected shape: (.*)$/m)?.[1] ?? "").replace(/: this create would add.*$/, "").trim();

/** The `id` of a native br JSON record; the tracker's own answer, never an unchecked cast at each read. */
function createdId(stdout: string): string {
	const value: unknown = JSON.parse(stdout);
	if (value !== null && typeof value === "object" && "id" in value && typeof value.id === "string") return value.id;
	throw new Error("native create returned no id");
}

test("B1-invalid planted: a malformed proposed edit or review transition is refused, names the box and leaves the tracker unchanged", async () => {
	const f = await fixture();
	const target = await f.seed("Malformed proposal target", CLEAN);
	const refusedEdit = await f.shim(["update", target, "--acceptance", MALFORMED]);
	expect(refusedEdit.rc).toBe(4);
	const editErr = decode(refusedEdit.stderr);
	expect(editErr).toContain("LINT_REFUSED");
	expect(editErr).toContain("box 1");
	expect(editErr).toContain("corrected shape:");
	expect((await f.row(target)).acceptance_criteria).toBe(CLEAN);

	const legacy = await f.seed("Legacy malformed review target", MALFORMED);
	const refusedReview = await f.shim(["update", legacy, "--status", "in_review"]);
	expect(refusedReview.rc).toBe(4);
	expect(decode(refusedReview.stderr)).toContain("REFUSED_NOT_REPLAYABLE");
	expect((await f.row(legacy)).status).not.toBe("in_review");
}, fixtureDeadlineS(120) * 1000);

test("B1-valid control: a valid acceptance file and the equivalent literal store identical bytes, and a conforming repair is admitted", async () => {
	const f = await fixture();
	const acceptanceFile = join(f.tracker, "acceptance.md");
	const descriptionFile = join(f.tracker, "description.md");
	const bytes = `${CLEAN}\n`;
	writeFileSync(acceptanceFile, bytes);
	writeFileSync(descriptionFile, DESCRIPTION);

	const fromFile = await f.shim(["create", "Acceptance file bead", "-t", "task", "-l", "fixture",
		"--description-file", descriptionFile, "--acceptance-file", acceptanceFile, "--json"]);
	expect({ rc: fromFile.rc, err: decode(fromFile.stderr).includes("LINT_REFUSED") }).toEqual({ rc: 0, err: false });
	const fileId = createdId(decode(fromFile.stdout));
	expect((await f.row(fileId)).acceptance_criteria).toBe(bytes);

	const fromLiteral = await f.shim(["create", "Acceptance literal bead", "-t", "task", "-l", "fixture",
		"--description-file", descriptionFile, "--acceptance", bytes, "--json"]);
	expect({ rc: fromLiteral.rc, err: decode(fromLiteral.stderr).includes("LINT_REFUSED") }).toEqual({ rc: 0, err: false });
	const literalId = createdId(decode(fromLiteral.stdout));
	expect((await f.row(literalId)).acceptance_criteria).toBe(bytes);

	const broken = await f.seed("Conforming repair target", MALFORMED);
	const repaired = await f.shim(["update", broken, "--acceptance", CLEAN]);
	expect({ rc: repaired.rc, err: decode(repaired.stderr).includes("LINT_REFUSED") }).toEqual({ rc: 0, err: false });
	expect((await f.row(broken)).acceptance_criteria).toBe(CLEAN);
}, fixtureDeadlineS(120) * 1000);

test("B1-hint planted: a malformed file and literal refuse with the same corrected box, and that box passes the shell-safe dry-run without mutating", async () => {
	const f = await fixture();
	const descriptionFile = join(f.tracker, "description.md");
	const malformedFile = join(f.tracker, "malformed.md");
	const correctedFile = join(f.tracker, "corrected.md");
	writeFileSync(descriptionFile, DESCRIPTION);
	writeFileSync(malformedFile, `${MALFORMED}\n`);
	writeFileSync(correctedFile, `${CORRECTED}\n`);

	const fromFile = await f.shim(["create", "Malformed file bead", "-t", "task", "-l", "fixture",
		"--description-file", descriptionFile, "--acceptance-file", malformedFile, "--json"]);
	expect(fromFile.rc).toBe(4);
	const fromLiteral = await f.shim(["create", "Malformed literal bead", "-t", "task", "-l", "fixture",
		"--description-file", descriptionFile, "--acceptance", MALFORMED, "--json"]);
	expect(fromLiteral.rc).toBe(4);
	expect(correctedShape(decode(fromFile.stderr))).toBe(CORRECTED);
	expect(correctedShape(decode(fromLiteral.stderr))).toBe(CORRECTED);
	// Shell-safe: the box itself holds no single quote, so a single-quoted literal carries it unchanged.
	expect(CORRECTED).not.toContain("'");

	const before = await f.count();
	const dryRun = await f.shim(["create", "Corrected dry-run bead", "-t", "task", "-l", "fixture",
		"--description-file", descriptionFile, "--acceptance-file", correctedFile, "--dry-run", "--json"]);
	expect({ rc: dryRun.rc, err: decode(dryRun.stderr).includes("LINT_REFUSED") }).toEqual({ rc: 0, err: false });
	expect(await f.count()).toBe(before);
}, fixtureDeadlineS(120) * 1000);
