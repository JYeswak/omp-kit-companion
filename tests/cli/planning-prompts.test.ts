import { afterAll, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { parsePinnedPrompts, PLAN_PLACEHOLDER, sha256Hex } from "../../src/planning-prompt.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";
afterAll(cleanupAllOwnedTmp);
// Each case starts a real CLI process; a loaded Mac needs more than bun's 5 s default.
setDefaultTimeout(fixtureDeadlineS(120) * 1_000);

const root = resolve(import.meta.dir, "../..");
const scratchRoot = join(root, "var", "agent-tmp");
mkdirSync(scratchRoot, { recursive: true });
const scratch = ownedTmp("planning-prompts-test", { root: scratchRoot }).path;
// A HOME with no ~/.claude: the verb must read only the kit's own tree.
const home = join(scratch, "home");
mkdirSync(home, { recursive: true });

const defaultPrompts = join(root, "skills", "jeff-planning-enhanced", "references", "prompts.md");
// PLANNING_PROMPTS_FILE lets tests/scripts/planning-prompts-plant.sh point the pin check at a planted copy.
const promptsFile = process.env.PLANNING_PROMPTS_FILE ? resolve(process.env.PLANNING_PROMPTS_FILE) : defaultPrompts;

// The pins as the sheet states them: changing a prompt means changing these and the recorded lines together.
const SHEET_SHA256 = {
	blend: "027becdf1193245dbdc90e08a665d049086b8b065a2dd1955bc0cadf1118ea10",
	refine: "4996cb2431b32d17a30f671d462d3224fd0b169237f65811ae682f34bb00bfba",
	polish: "f199ef3124788ef97554f2561ddc1a00a32105e8616f7ad08f7c1884f74194c0",
};

function cli(args: string[], env: Record<string, string | undefined> = {}) {
	const result = runFixture([process.execPath, "src/cli.ts", ...args], {
		cwd: root, floor_s: 60,
		env: { HOME: home, PATH: process.env.PATH, ...env },
	});
	return { rc: result.rc, stdout: new TextDecoder().decode(result.stdout), stderr: new TextDecoder().decode(result.stderr) };
}
function json(args: string[], env?: Record<string, string | undefined>) {
	const out = cli([...args, "--json"], env);
	return { ...out, body: JSON.parse(out.stdout) as { ok: boolean; data: Record<string, any>; errors: { code: string; remediation: string }[] } };
}

const prompts = parsePinnedPrompts(readFileSync(promptsFile, "utf8"));

test("plandag recipe resolves kit modules and imports the conveyor predicates", () => {
	const skill = process.env.PLANDAG_SKILL ?? join(root, "skills", "jeff-planning-enhanced", "SKILL.md");
	const markdown = readFileSync(skill, "utf8");
	const fence = markdown.split("```sh\n").find(block => block.split("\n```", 1)[0]!.includes("await import(`${kit}/src/bead-pipeline.ts`)"));
	if (!fence) throw new Error("step 2 has no executable conveyor checker");
	const lines = fence.split("\n```", 1)[0]!.split("\n");
	const command = lines.findIndex(line => line.includes("| bun -e '"));
	const imports = lines.filter(line => line.includes("await import("));
	const install = join(scratch, "plandag-installed");
	const bin = join(install, "bin");
	mkdirSync(bin, { recursive: true });
	// Exercise the source-bearing install layout without building a CLI; the
	// recipe resolves the command but never invokes it on this branch.
	writeFileSync(join(bin, "omp-kit"), "#!/bin/sh\nexit 99\n", { mode: 0o755 });
	symlinkSync(join(root, "src"), join(install, "src"));
	symlinkSync(join(root, "scripts"), join(install, "scripts"));
	const probe = [
		'const kit = process.argv[1];',
		...imports,
		'if (![resolveRealBr, judgeItem, readBeadFields, admissibility, acceptanceUncoveredAtParent].every(fn => typeof fn === "function")) throw Error("conveyor exports unavailable");',
		'console.log("conveyor imports usable");',
	].join("\n");
	const check = runFixture(["sh", "-c", [...lines.slice(0, command), 'bun -e "$1" "$KIT"'].join("\n"), "plandag-probe", probe], {
		cwd: root, floor_s: 10,
		env: { HOME: home, KIT: undefined, PATH: `${bin}:${process.env.PATH ?? ""}` },
	});
	const decode = new TextDecoder();
	expect({ rc: check.rc, out: decode.decode(check.stdout), err: decode.decode(check.stderr) }).toEqual({
		rc: 0,
		out: "conveyor imports usable\n",
		err: "",
	});
});

test("recorded sha256 of every pinned prompt matches its fenced bytes", () => {
	expect([...prompts.keys()].sort()).toEqual(["blend", "polish", "refine"]);
	for (const [name, prompt] of prompts) expect({ name, sha256: sha256Hex(prompt.text) }).toEqual({ name, sha256: prompt.recorded });
});

test("the recorded pins are the sheet's, not just self-consistent", () => {
	for (const name of ["blend", "refine", "polish"] as const) expect({ name, recorded: prompts.get(name)?.recorded }).toEqual({ name, recorded: SHEET_SHA256[name] });
});

test("shipped prompt files hold no machine path and no ~/.claude reference", () => {
	for (const file of [defaultPrompts, join(root, "src", "planning-prompt.ts")]) {
		const text = readFileSync(file, "utf8");
		expect({ file, hit: /\/Users\/|~\/\.claude/.exec(text)?.[0] }).toEqual({ file, hit: undefined });
	}
});

test("fleet addendum sits after the pinned polish fence, never inside a pinned prompt", () => {
	const markdown = readFileSync(defaultPrompts, "utf8");
	const polish = parsePinnedPrompts(markdown).get("polish")!;
	expect(polish.addendum).toContain("acceptance field");
	for (const [name, prompt] of parsePinnedPrompts(markdown)) {
		expect({ name, pinnedHasAddendum: prompt.text.includes("acceptance field") || prompt.text.includes("fleet") }).toEqual({ name, pinnedHasAddendum: false });
		if (name !== "polish") expect(prompt.addendum).toBeUndefined();
	}
	expect(markdown.indexOf(polish.addendum!)).toBeGreaterThan(markdown.indexOf(polish.text));
});

test("no skill text cites a file the kit does not ship", () => {
	const skills = join(root, "skills");
	const hits: string[] = [];
	for (const entry of readdirSync(skills, { withFileTypes: true })) {
		if (!entry.isDirectory()) continue;
		for (const file of readdirSync(join(skills, entry.name), { recursive: true }) as string[]) {
			if (!/\.(md|sh|ts|json|toml)$/.test(file)) continue;
			const text = readFileSync(join(skills, entry.name, file), "utf8");
			const hit = /plan_check|plan_gen|planning-workflow\/references/.exec(text)?.[0];
			if (hit) hits.push(`${entry.name}/${file}: ${hit}`);
		}
	}
	expect(hits).toEqual([]);
});

test("planning prompt refine --plan returns the pinned prompt with the plan embedded, from the kit root", () => {
	const plan = join(scratch, "PLAN_demo.md");
	writeFileSync(plan, "# Demo plan\n\nGoal: ship the thing.\n");
	const run = json(["planning", "prompt", "refine", "--plan", plan]);
	expect(run.rc).toBe(0);
	const pinned = prompts.get("refine")!;
	expect(run.body.data.sha256).toBe(pinned.recorded);
	expect(run.body.data.prompt).toBe(pinned.text.replace(PLAN_PLACEHOLDER, "# Demo plan\n\nGoal: ship the thing."));
	expect(run.body.data.prompt_sha256).toBe(sha256Hex(run.body.data.prompt));
	expect(run.body.data.prompt).not.toContain(PLAN_PLACEHOLDER);
	expect(existsSync(join(home, ".claude"))).toBe(false);
	const text = cli(["planning", "prompt", "refine", "--plan", plan]);
	expect(text.stdout).toBe(`${run.body.data.prompt}\n`);
});

test("planning prompt polish prints the pinned prompt; --fleet appends the addendum after a blank line", () => {
	const plain = json(["planning", "prompt", "polish"]);
	expect(plain.body.data.prompt).toBe(prompts.get("polish")!.text);
	expect(plain.body.data.sha256).toBe(prompts.get("polish")!.recorded);
	const fleet = json(["planning", "prompt", "polish", "--fleet"]);
	expect(fleet.body.data.prompt).toBe(`${prompts.get("polish")!.text}\n\n${prompts.get("polish")!.addendum}`);
	expect(fleet.body.data.sha256).toBe(prompts.get("polish")!.recorded);
	expect(fleet.body.data.prompt_sha256).not.toBe(plain.body.data.prompt_sha256);
});

test("planning prompt blend appends each competing plan after the pinned prompt", () => {
	const a = join(scratch, "plan-a.md"), b = join(scratch, "plan-b.md");
	writeFileSync(a, "Plan A body\n");
	writeFileSync(b, "Plan B body\n");
	const run = json(["planning", "prompt", "blend", "--competing", a, "--competing", b]);
	expect(run.rc).toBe(0);
	expect(run.body.data.prompt).toBe(`${prompts.get("blend")!.text}\n\n=== Competing plan 1: plan-a.md ===\nPlan A body\n\n=== Competing plan 2: plan-b.md ===\nPlan B body`);
	expect(run.body.data.competing).toHaveLength(2);
});

test("refusals exit 2 with a remedy and print no prompt", () => {
	const missing = join(scratch, "absent.md");
	const existing = join(scratch, "already.txt");
	writeFileSync(existing, "keep me\n");
	const cases: [string[], string][] = [
		[["refine"], "PLAN_REQUIRED"],
		[["refine", "--plan", missing], "PLAN_UNREADABLE"],
		[["polish", "--plan", missing], "PLAN_UNREADABLE"],
		[["blend"], "COMPETING_PLANS_REQUIRED"],
		[["blend", "--competing", missing], "PLAN_UNREADABLE"],
		[["polish", "--out", existing], "OUT_EXISTS"],
		[["refine", "--plan", existing, "--fleet"], "INVALID_FLAG"],
		[["polish", "--competing", existing], "INVALID_FLAG"],
		[["nonsense"], "INVALID_VALUE"],
	];
	for (const [args, code] of cases) {
		const run = cli(["planning", "prompt", ...args]);
		expect({ args, rc: run.rc, stdout: run.stdout, code: run.stderr.split(":", 1)[0], remedy: run.stderr.split("\n").filter(Boolean).length >= 2 })
			.toEqual({ args, rc: 2, stdout: "", code, remedy: true });
	}
	expect(readFileSync(existing, "utf8")).toBe("keep me\n");
});

test("--out writes the prompt to a new file and never overwrites", () => {
	const out = join(scratch, "polish.txt");
	const first = cli(["planning", "prompt", "polish", "--out", out]);
	expect(first.rc).toBe(0);
	expect(readFileSync(out, "utf8")).toBe(`${prompts.get("polish")!.text}\n`);
	expect(cli(["planning", "prompt", "polish", "--out", out]).rc).toBe(2);
});

test("a prompt that drifted from its recorded sha256 is refused, not printed", () => {
	const tampered = join(scratch, "tampered.md");
	const markdown = readFileSync(defaultPrompts, "utf8");
	expect(markdown).toContain("Carefully review this entire plan");
	writeFileSync(tampered, markdown.replace("Carefully review this entire plan", "Carefully skim this entire plan"));
	const plan = join(scratch, "PLAN_drift.md");
	writeFileSync(plan, "plan\n");
	const run = cli(["planning", "prompt", "refine", "--plan", plan], { PLANNING_PROMPTS_FILE: tampered });
	expect(run.rc).toBe(1);
	expect(run.stdout).toBe("");
	expect(run.stderr).toContain("PROMPT_PIN_MISMATCH");
	// the untouched prompts in the same file still print
	expect(cli(["planning", "prompt", "polish"], { PLANNING_PROMPTS_FILE: tampered }).rc).toBe(0);
});
