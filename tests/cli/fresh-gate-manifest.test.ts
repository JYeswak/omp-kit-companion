import { afterAll, expect, test } from "bun:test";
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp";
import { runSync } from "../../src/kitlib/run";
import { AMPLE, MANIFEST_HEADER, affectedArchive, gate, gateFunctions, gateTree, isoDay, root, runFocused, saveFixture } from "./fresh-gate.helpers.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

test("the staged SDK judge resolves imports with only its declared TypeScript files", async () => {
	const listed = runSync(["python3", "-I", "-B", "scripts/suite-metrics.py", "judging-files"], { cwd: root, deadline_s: fixtureDeadlineS(5) });
	expect(listed.rc, Buffer.from(listed.stderr).toString()).toBe(0);
	const staged = ownedTmp("judging-sdk-closure");
	try {
		for (const path of Buffer.from(listed.stdout).toString().trim().split("\n")) {
			if (!path.endsWith(".ts")) continue;
			const target = join(staged.path, path);
			mkdirSync(dirname(target), { recursive: true });
			// Real copies: a symlink could resolve imports through the source checkout and hide an omission.
			copyFileSync(join(root, path), target);
		}
		const resolveSeed = () => Bun.build({
			entrypoints: [join(staged.path, "scripts/seed-sdk-source.ts")], target: "bun", throw: false,
		});
		const intact = await resolveSeed();
		expect(intact.success, intact.logs.map(log => log.message).join("\n")).toBe(true);

		unlinkSync(join(staged.path, "src/kitlib/copy.ts"));
		const missing = await resolveSeed();
		expect(missing.success).toBe(false);
		// RESOLVEMSG1: the pin is "the build fails naming the removed file", not one Bun wording.
		// While copy.ts was absent from JUDGING_FILES the failure read `Could not resolve: ./copy.ts`;
		// now that it is declared and then removed, the same missing import reads
		// `File not found "<staged>/src/kitlib/copy.ts"`. Both name the removed file, so both pass.
		expect(missing.logs.map(log => log.message).join("\n")).toMatch(/(?:Could not resolve:.*\.\/copy\.ts|File not found.*\/copy\.ts)/);
	} finally {
		staged.cleanup();
	}
});

test.skipIf(!AMPLE)("CIGATE1 manifest: a CI-only test is excluded and printed, and the verdict is PARTIAL naming it (needs >= 10 GiB free)", () => {
	const source = readFileSync(gate, "utf8");
	const fx = saveFixture(0, { slots: 8, max_wait_s: 30 });
	try {
		const archive = affectedArchive(fx, 42, 42);
		writeFileSync(join(archive, "tests/cli/live.test.ts"), `import { expect, test } from "bun:test";\nimport { answer } from "../../lib/mod.ts";\ntest("needs a live service", () => { expect(answer()).toBe(0); });\n`);
		const scripts = gateTree(fx, `${MANIFEST_HEADER}tests/cli/live.test.ts\tci-only\tompkit-test.1\t-\tneeds a live service\n`);
		const partial = runFocused(fx, source, archive, "lib/mod.ts", scripts);
		expect(partial.code).toBe(0);
		expect(partial.out).toContain("focused: excluded tests/cli/live.test.ts (ci-only ompkit-test.1: needs a live service); CI runs it");
		expect(partial.out).toContain("FRESH-GATE: VERDICT PARTIAL files=1 ran=1 deferred=tests/cli/live.test.ts: CI runs the deferred files");
		expect(partial.out).not.toContain("VERDICT TESTED");
		// Mutant: no manifest filter runs the CI-only test here, and its live dependency refuses the push.
		const unfiltered = source.replace("\tfocus_tests=$(apply_ci_only $focus_tests) || return $?\n", "");
		expect(unfiltered).not.toBe(source);
		expect(runFocused(fx, unfiltered, archive, "lib/mod.ts", scripts).code).not.toBe(0);
		// Every test reaching changed code CI-only: refused, never a pass that ran nothing.
		const onlyLive = runFocused(fx, source, archive, "lib/mod.ts", gateTree(fx, `${MANIFEST_HEADER}tests/cli/live.test.ts\tci-only\tompkit-test.1\t-\tlive\ntests/cli/mod.test.ts\tci-only\tompkit-test.2\t-\tlive\n`));
		expect(onlyLive.code).toBe(1);
		expect(onlyLive.out).toContain("FRESH-GATE: REFUSED reason=NO_LOCAL_TESTS code=lib/mod.ts ci_only=tests/cli/live.test.ts,tests/cli/mod.test.ts");
	} finally {
		rmSync(fx.dir, { recursive: true, force: true });
	}
}, 120_000);

test("CIGATE1 manifest: hermeticity rows expire within 14 days; an expired row runs; malformed rows refuse", () => {
	const source = readFileSync(gate, "utf8");
	const fx = saveFixture(0, { slots: 8, max_wait_s: 30 });
	try {
		const probe = join(fx.dir, "manifest-probe.sh");
		writeFileSync(probe, `${gateFunctions(source, ["apply_ci_only"])}apply_ci_only tests/cli/a.test.ts tests/cli/b.test.ts\n`);
		const filter = (manifest: string) => {
			const scripts = gateTree(fx, manifest);
			const result = runSync(["sh", probe], { deadline_s: 30, env: { ...process.env, SCRIPT_DIR: scripts, WORK: fx.env.WORK } });
			return { code: result.rc ?? 1, kept: Buffer.from(result.stdout).toString().split("\n").filter(Boolean), err: Buffer.from(result.stderr).toString() };
		};
		const live = filter(`${MANIFEST_HEADER}tests/cli/a.test.ts\thermeticity\tompkit-test.3\t${isoDay(13)}\tHOME race\n`);
		expect(live.code).toBe(0);
		expect(live.kept).toEqual(["tests/cli/b.test.ts"]);
		const expired = filter(`${MANIFEST_HEADER}tests/cli/a.test.ts\thermeticity\tompkit-test.3\t${isoDay(-1)}\tHOME race\n`);
		expect(expired.kept).toEqual(["tests/cli/a.test.ts", "tests/cli/b.test.ts"]);
		expect(expired.err).toContain(`ci-only manifest row for tests/cli/a.test.ts (ompkit-test.3) EXPIRED ${isoDay(-1)}; it runs`);
		for (const [manifest, why] of [
			[`${MANIFEST_HEADER}tests/cli/a.test.ts\thermeticity\tompkit-test.3\t${isoDay(30)}\tHOME race\n`, "a hermeticity row expires by"],
			[`${MANIFEST_HEADER}tests/cli/a.test.ts\thermeticity\tompkit-test.3\t-\tHOME race\n`, "a hermeticity row expires by"],
			[`${MANIFEST_HEADER}tests/cli/a.test.ts\tci-only\t\t-\tno bead\n`, "needs 5 non-empty tab-separated fields"],
			[`${MANIFEST_HEADER}tests/cli/a.test.ts\tskip\tompkit-test.3\t-\twhy\n`, "kind is ci-only or hermeticity"],
			["tests/cli/a.test.ts\tci-only\tompkit-test.3\t-\tno header\n", "line 1 is not the header"],
		] as const) {
			const bad = filter(manifest);
			expect(bad.code).toBe(3);
			expect(bad.kept).toEqual([]);
			expect(bad.err).toContain("FRESH-GATE: REFUSED reason=CI_ONLY_MANIFEST_INVALID");
			expect(bad.err).toContain(why);
		}
	} finally {
		rmSync(fx.dir, { recursive: true, force: true });
	}
});

test("CIGATE1 manifest: the checked-in manifest is valid and names only existing tests", () => {
	const manifest = readFileSync(join(root, "scripts/gate-ci-only.tsv"), "utf8").trim().split("\n");
	expect(manifest[0]).toBe("path\tkind\tbead\texpires\treason");
	for (const row of manifest.slice(1)) {
		const [path, kind, bead, expires, reason] = row.split("\t");
		expect(existsSync(join(root, path as string))).toBe(true);
		expect(["ci-only", "hermeticity"]).toContain(kind as string);
		expect(bead).toStartWith("ompkit-");
		expect(reason?.length ?? 0).toBeGreaterThan(10);
		if (kind === "ci-only") expect(expires).toBe("-");
	}
	const liveReservation = manifest.slice(1).map((row) => row.split("\t"))
		.find(([path]) => path === "tests/fleet-guard/reservations.live.test.ts");
	expect(liveReservation?.[1]).toBe("ci-only");
	expect(liveReservation?.[3]).toBe("-");
	expect(liveReservation?.[4]).toContain("owner=SilverCondor");
	expect(liveReservation?.[4]).toContain("Agent Mail");
});

function closureList(dir: string, entries: readonly string[], name = "JUDGING_FILES"): string {
	const path = join(dir, `${name}.py`);
	writeFileSync(path, `${name} = (\n${entries.map((entry) => `    ${JSON.stringify(entry)},`).join("\n")}\n)\n`);
	return path;
}
function judgingEntries(): string[] {
	const listed = runSync(["python3", "-I", "-B", "scripts/suite-metrics.py", "judging-files"], { cwd: root, deadline_s: fixtureDeadlineS(5) });
	expect(listed.rc, Buffer.from(listed.stderr).toString()).toBe(0);
	return Buffer.from(listed.stdout).toString().trim().split("\n");
}
function runClosure(args: string[]) {
	return runFixture(["python3", "-B", "scripts/check-list-closure.py", ...args], { cwd: root, floor_s: 5 });
}

test("LISTCLOSURE1 the judged closure is closed over every transitive local reference", () => {
	const result = runClosure(["--root", root, "--list", "scripts/suite-metrics.py", "--var", "JUDGING_FILES"]);
	const err = Buffer.from(result.stderr).toString();
	expect(result.rc, err).toBe(0);
	expect(err).toBe("");
});

test("LISTCLOSURE1 removing the phase-log entry fails naming its user and list", () => {
	const scratch = ownedTmp("list-closure-phase-log");
	try {
		const entries = judgingEntries().filter((entry) => entry !== "scripts/fresh-gate-phase-log.sh");
		const list = closureList(scratch.path, entries);
		const result = runClosure(["--root", root, "--list", list, "--var", "JUDGING_FILES", "--list-name", "JUDGING_FILES"]);
		expect(result.rc).toBe(1);
		expect(Buffer.from(result.stderr).toString().trim()).toBe("file scripts/fresh-gate-phase-log.sh is used by scripts/fresh-gate.sh but missing in list JUDGING_FILES");
	} finally {
		scratch.cleanup();
	}
});

test("LISTCLOSURE1 removing the copy.ts entry fails through the TypeScript import chain", () => {
	const scratch = ownedTmp("list-closure-copy");
	try {
		const entries = judgingEntries().filter((entry) => entry !== "src/kitlib/copy.ts");
		const list = closureList(scratch.path, entries);
		const result = runClosure(["--root", root, "--list", list, "--var", "JUDGING_FILES", "--list-name", "JUDGING_FILES"]);
		expect(result.rc).toBe(1);
		expect(Buffer.from(result.stderr).toString().trim().split("\n")).toContain("file src/kitlib/copy.ts is used by src/kitlib/tmp.ts but missing in list JUDGING_FILES");
	} finally {
		scratch.cleanup();
	}
});

test("LISTCLOSURE1 a python list missing full_suite_sweep.py fails, a complete list passes, and unreadable input refuses", () => {
	const scratch = ownedTmp("list-closure-python");
	try {
		mkdirSync(join(scratch.path, "scripts"));
		writeFileSync(join(scratch.path, "scripts/full_suite_sweep.py"), "VALUE = 1\n");
		writeFileSync(join(scratch.path, "scripts/sweep_entry.py"), "import full_suite_sweep\n\nprint(full_suite_sweep.VALUE)\n");
		writeFileSync(join(scratch.path, "sweep-list.py"), 'JUDGING_FILES = ("scripts/sweep_entry.py",)\n');
		const red = runClosure(["--root", scratch.path, "--list", "sweep-list.py", "--var", "JUDGING_FILES", "--list-name", "sweep-list.py:JUDGING_FILES"]);
		expect(red.rc).toBe(1);
		expect(Buffer.from(red.stderr).toString().trim()).toBe("file scripts/full_suite_sweep.py is used by scripts/sweep_entry.py but missing in list sweep-list.py:JUDGING_FILES");
		writeFileSync(join(scratch.path, "sweep-list-complete.py"), 'JUDGING_FILES = ("scripts/sweep_entry.py", "scripts/full_suite_sweep.py")\n');
		const green = runClosure(["--root", scratch.path, "--list", "sweep-list-complete.py", "--var", "JUDGING_FILES"]);
		expect(green.rc, Buffer.from(green.stderr).toString()).toBe(0);
		const refused = runClosure(["--root", scratch.path, "--list", "missing-list.py", "--var", "JUDGING_FILES"]);
		expect(refused.rc).toBe(2);
	} finally {
		scratch.cleanup();
	}
});
afterAll(() => cleanupAllOwnedTmp());
