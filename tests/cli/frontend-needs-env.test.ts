import { describe, expect, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { run } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

// Dynamic import only for the planted-negative box: scripts/plant-parent.sh sets
// this env var to the parent copy of check.mjs (no stderr classification).
const modPath = process.env.GATENEEDSENV_CHECK_MODULE ?? "../../skills/frontend-foundations/scripts/check.mjs";
const { checkFrontend } = await import(modPath);

const REF = resolve(import.meta.dir, "../../skills/frontend-foundations/references/foundations.md");

const beat = (n: number) => ({
	finding: `finding ${n}: the verified share rose from 3% to 75%`,
	evidence: `PLAN_btp.md field score, value ${n}`,
	turningPoint: `the owner said "story before pixels"`,
	cost: "two weeks of building the wrong hero",
	visual: "a stepper across July to December that changes the verified share",
});

function shim(dir: string, name: string, body: string): string {
	const path = join(dir, "venv", "bin", name);
	mkdirSync(join(dir, "venv", "bin"), { recursive: true });
	writeFileSync(path, `#!/bin/sh\n${body}\nexit 1\n`);
	chmodSync(path, 0o755);
	return path;
}

function decisions(overrides: Record<string, { argv: string[] }>): Record<string, unknown> {
	const timeoutMs = Math.ceil(fixtureDeadlineS(10) * 1000);
	const foundations: Record<string, unknown> = {};
	for (let n = 0; n <= 29; n++) {
		const id = `F${n}`;
		const override = overrides[id];
		foundations[id] = {
			choice: "default",
			verifier: { argv: override ? override.argv : [process.execPath, "-e", "process.exit(0)"], timeoutMs },
		};
	}
	return {
		buildDir: "dist",
		questionsNotAsked: [{ question: "What would the owner ask that F0-F29 do not?", answer: "not relevant: NEEDS_ENV fixture" }],
		story: {
			thesis: "Who checked the work went from a guess to 75% of changes.",
			beats: [beat(1), beat(2), beat(3)],
		},
		foundations,
	};
}

async function runCheck(dir: string, doc: unknown): Promise<{ status: number; err: string; out: string }> {
	mkdirSync(join(dir, "dist"), { recursive: true });
	// HEADLINECHECK1: a served page carries one passing headline, so the fixture's
	// findings are its own; without one the headline check adds a finding the
	// assertions below do not expect.
	writeFileSync(join(dir, "dist", "index.html"), "<!doctype html><title>needs-env</title><h1>The build shipped the proof, and the gate kept it.</h1><main>ok</main>");
	writeFileSync(join(dir, "frontend.foundations.json"), JSON.stringify(doc));
	const out: string[] = [];
	const err: string[] = [];
	const flags = new Map<string, string>([["--in", "frontend.foundations.json"], ["--foundations", REF]]);
	const status = await checkFrontend(flags, {
		cwd: dir,
		reference: REF,
		run,
		out: (t: string) => out.push(t),
		err: (t: string) => err.push(t),
	});
	return { status, err: err.join("\n"), out: out.join("\n") };
}

describe("GATENEEDSENV1 verifier import failures are NEEDS_ENV, not site defects", () => {
	test("GATENEEDSENV1 an import failure reports NEEDS_ENV naming interpreter and argv, not a foundation failure", async () => {
		const dir = ownedTmp("frontend-needs-env-import").path;
		const moduleShim = shim(dir, "python", [
			"printf '%s\\n' 'Traceback (most recent call last):' '  File \"probe.py\", line 4, in <module>' '    import lxml' \"ModuleNotFoundError: No module named 'lxml'\" >&2",
		].join("\n"));
		const importShim = shim(dir, "python-import", [
			"printf '%s\\n' 'Traceback (most recent call last):' '  File \"probe.py\", line 2, in <module>' \"ImportError: cannot import name 'PIL' from 'PIL'\" >&2",
		].join("\n"));
		const doc = decisions({
			F2: { argv: [moduleShim, "probe.py"] },
			F3: { argv: [importShim, "probe.py"] },
		});
		const r = await runCheck(dir, doc);
		expect(r.status).toBe(1);
		expect(r.err).toContain("NEEDS_ENV");
		expect(r.err).toContain(`F2: NEEDS_ENV interpreter ${moduleShim} argv ${moduleShim} probe.py`);
		expect(r.err).toContain("ModuleNotFoundError");
		expect(r.err).toContain(`F3: NEEDS_ENV interpreter ${importShim} argv ${importShim} probe.py`);
		expect(r.err).toContain("ImportError");
		expect(r.err).not.toContain("verifier failed");
		expect(r.err).toContain("0 finding(s)");
		expect(r.err).toContain("2 NEEDS_ENV");
	}, fixtureDeadlineS(120) * 1000);

	test("GATENEEDSENV1 a real site failure still reports a site finding with its exit status", async () => {
		const dir = ownedTmp("frontend-needs-env-site").path;
		const siteShim = shim(dir, "site", "printf '%s\\n' 'FAIL: hero image missing alt text' >&2");
		const lateShim = shim(dir, "python-late", [
			"printf '%s\\n' 'Traceback (most recent call last):' '  File \"probe.py\", line 1, in <module>' '  File \"probe.py\", line 2, in <module>' '  File \"probe.py\", line 3, in <module>' '  File \"probe.py\", line 4, in <module>' '  File \"probe.py\", line 5, in <module>' '  File \"probe.py\", line 6, in <module>' '  File \"probe.py\", line 7, in <module>' '  File \"probe.py\", line 8, in <module>' '  File \"probe.py\", line 9, in <module>' \"ModuleNotFoundError: No module named 'lxml'\" >&2",
		].join("\n"));
		const exit3Shim = shim(dir, "exit3", "exit 3");
		const doc = decisions({
			F2: { argv: [siteShim, "probe.py"] },
			F3: { argv: [lateShim, "probe.py"] },
			F4: { argv: [exit3Shim, "probe.py"] },
		});
		const r = await runCheck(dir, doc);
		expect(r.status).toBe(1);
		expect(r.err).not.toContain("NEEDS_ENV");
		expect(r.err).toContain("F2: verifier failed (exit 1");
		expect(r.err).toContain("F3: verifier failed (exit 1");
		expect(r.err).toContain("F4: verifier failed (exit 3");
		expect(r.err).toContain("3 finding(s)");
	}, fixtureDeadlineS(120) * 1000);
});
