import { expect, test } from "bun:test";
import { copyFileSync, mkdirSync, readdirSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import type { preflightBead as PreflightBead } from "../../src/preflight.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

// PREFLIGHTGAP1 (ompkit-t7cn7.14): `preflight in-review` promises every check the transition will face, so the
// unticked [build]/[landed] refusal must appear here before the act refuses it. The seam lets the planted run
// point PREFLIGHT_MODULE at the parent's src/preflight.ts.
const { preflightBead }: { preflightBead: typeof PreflightBead } = await import(process.env.PREFLIGHT_MODULE ?? "../../src/preflight.ts");

const TICKED = [
	"- [x] [a] [build] control `bun test a` -> rc 0",
	"- [x] [b] [build] planted `bun test b` -> rc 1",
].join("\n");

/** One in_progress bead, read from a fixture, judged by the real preflight. */
async function inReview(acceptance: string, over: { createdAt?: string; repo?: string } = {}) {
	const bead = {
		id: "kit-1", status: "in_progress", assignee: "Author", labels: [], description: "GOAL: x",
		created_at: over.createdAt ?? "2026-12-05T00:00:00Z",
		updated_at: "2026-12-05T00:00:00Z", acceptance_criteria: acceptance, comments: [],
	};
	const env = await preflightBead("in-review", over.repo ?? process.cwd(), "kit-1", { read: async () => [bead] });
	return {
		all: env.findings,
		unticked: env.findings.filter(f => f.code === "AC_UNTICKED_BUILD_LANDED"),
		ok: env.ok,
	};
}

test("PREFLIGHTGAP1 unticked build boxes block the in-review preflight exactly as the act refuses them", async () => {
	const found = await inReview(TICKED.replace("- [x] [a]", "- [ ] [a]"));
	expect(found.unticked).toHaveLength(1);
	expect(found.unticked[0].blocking).toBe(true);
	expect(found.unticked[0].detail).toContain("item 1");
	expect(found.ok).toBe(false);
});

test("a fully ticked bead reads OK, so the new check does not refuse ordinary work", async () => {
	const found = await inReview(TICKED);
	expect(found.unticked).toEqual([]);
	expect(found.ok).toBe(true);
});

test("live-only boxes left unticked stay OK: the act does not require them", async () => {
	const acceptance = `${TICKED}\n- [ ] [v] [live] live readback after deploy`;
	const found = await inReview(acceptance);
	expect(found.unticked).toEqual([]);
});

test("a bead older than the phase cutover keeps its legacy notice and is not refused", async () => {
	const found = await inReview(TICKED.replace("- [x] [a]", "- [ ] [a]"), { createdAt: "2026-01-01T00:00:00Z" });
	expect(found.unticked).toEqual([]);
	expect(found.all.some((f: { code: string }) => f.code === "AC_PHASE_LEGACY")).toBe(true);
	expect(found.ok).toBe(true);
});

test("LEGACYPHASEPARITY1 legacy untagged and modern untagged follow the same phase producer", async () => {
	const acceptance = "- [ ] historical disk image witness";
	const legacy = await inReview(acceptance, { createdAt: "2026-10-20T04:12:27Z" });
	expect(legacy.all.filter(f => f.blocking)).toEqual([]);
	expect(legacy.all.map(f => f.code)).toContain("AC_PHASE_LEGACY");
	expect(legacy.ok).toBe(true);
	const modern = await inReview(acceptance);
	expect(modern.all.filter(f => f.blocking).map(f => f.code)).toEqual(["AC_PHASE_UNTAGGED"]);
	expect(modern.ok).toBe(false);
	const after = await inReview(`${TICKED}\n- [ ] [v] [after 24h] installed quiet-window observation`);
	expect(after.ok).toBe(true);
});

test.each([
	["missing enforcement", {}],
	["legacy with refusals", { enforced: false, refusals: [["AC_PHASE_UNTAGGED", "item 1"]], notice: "AC_PHASE_LEGACY fixture" }],
	["modern with a legacy notice", { enforced: true, refusals: [], notice: "AC_PHASE_LEGACY fixture" }],
	["malformed refusal tuple", { enforced: true, refusals: [["AC_PHASE_UNTAGGED"]], notice: null }],
])("LEGACYPHASEPARITY1 %s is unjudged, never an admission", async (_case, reply) => {
	const fixture = ownedTmp("invalid-phase-answer");
	try {
		const scripts = join(fixture.path, "scripts");
		mkdirSync(scripts);
		writeFileSync(join(scripts, "ac_phase.py"), `import json\ndef in_review_admission(_bead):\n    return json.loads(${JSON.stringify(JSON.stringify(reply))})\n`);
		const result = await inReview(TICKED, { repo: fixture.path });
		expect(result.all.filter(f => f.blocking).map(f => f.code)).toEqual(["UNJUDGED"]);
		expect(result.ok).toBe(false);
	} finally {
		fixture.cleanup();
	}
});

test("every unticked build box is named, not just the first", async () => {
	const acceptance = "- [ ] [a] [build] one `true` -> rc 0\n- [ ] [b] [landed] two `true` -> rc 0";
	const found = await inReview(acceptance);
	expect(found.unticked).toHaveLength(1);
	expect(found.unticked[0].detail).toContain("item 1");
	expect(found.unticked[0].detail).toContain("item 2");
});

test("ACPHASEPATH1 compiled downstream preflight executes only the exact packaged phase judge without writing", () => {
	const fixture = ownedTmp("compiled-ac-phase");
	try {
		const root = fixture.path;
		const downstream = join(root, "project");
		const stable = join(root, "bin", "omp-kit");
		const release = join(root, "releases", "test");
		const binary = join(release, "bin", "omp-kit");
		const scripts = join(release, "scripts");
		const helper = join(scripts, "ac_phase.py");
		const bundled = resolve(import.meta.dir, "../../scripts/ac_phase.py");
		for (const dir of [downstream, join(root, "bin"), join(release, "bin"), scripts]) mkdirSync(dir, { recursive: true });
		copyFileSync(bundled, helper);
		symlinkSync("../releases/test/bin/omp-kit", stable);
		const entry = join(root, "entry.ts");
		const module = resolve(import.meta.dir, process.env.PREFLIGHT_MODULE ?? "../../src/preflight.ts");
		writeFileSync(entry, `import { preflightBead } from ${JSON.stringify(module)};
const bead = {
	id: "kit-1", status: "in_progress", assignee: "Author", labels: [], comments: [],
	created_at: "2026-12-05T00:00:00Z", updated_at: "2026-12-05T00:00:00Z",
	acceptance_criteria: process.argv[2],
};
const result = await preflightBead("in-review", process.cwd(), bead.id, { read: async () => [bead] });
console.log(JSON.stringify({ ok: result.ok, codes: result.findings.filter(f => f.blocking).map(f => f.code) }));
`);
		const compile = runFixture([process.execPath, "build", "--compile", "--no-compile-autoload-dotenv",
			"--no-compile-autoload-bunfig", "--no-compile-autoload-tsconfig", entry, "--outfile", binary], { cwd: root, floor_s: 30 });
		expect(compile.rc, new TextDecoder().decode(compile.stderr)).toBe(0);
		const invoke = (acceptance = TICKED) => {
			const result = runFixture([stable, acceptance], { cwd: downstream, floor_s: 10 });
			expect(result.rc, new TextDecoder().decode(result.stderr)).toBe(0);
			return JSON.parse(new TextDecoder().decode(result.stdout));
		};
		const allowed = { ok: true, codes: [] };
		const refused = { ok: false, codes: ["UNJUDGED"] };
		expect(invoke()).toEqual(allowed);
		expect(invoke(TICKED.replace("- [x] [a]", "- [ ] [a]"))).toEqual({
			ok: false, codes: ["AC_UNTICKED_BUILD_LANDED"],
		});
		expect(readdirSync(scripts)).toEqual(["ac_phase.py"]);
		const relocated = join(scripts, "phase-judge.py");
		renameSync(helper, relocated);
		expect(invoke()).toEqual(refused);
		symlinkSync("phase-judge.py", helper);
		expect(invoke()).toEqual(allowed);
		const outside = join(root, "ac_phase.py");
		renameSync(relocated, outside);
		expect(invoke()).toEqual(refused);
		symlinkSync("../../../ac_phase.py", relocated);
		expect(invoke()).toEqual(refused);
		mkdirSync(join(downstream, "scripts"));
		copyFileSync(bundled, join(downstream, "scripts", "ac_phase.py"));
		expect(invoke()).toEqual(allowed);
		expect(readdirSync(join(downstream, "scripts"))).toEqual(["ac_phase.py"]);
	} finally {
		fixture.cleanup();
	}
}, fixtureDeadlineS(110) * 1_000);
