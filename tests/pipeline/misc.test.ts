/** Portability, spawn wiring, acceptance parsing, budget units. */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildRoleSpawnArgv, CHECKOUT_NAME_MAX, checkoutName, parseAcceptanceBoxes, PIPELINE_SERVE_LABEL, renderPipelineServeService, resolveBudgets, roleOverlayYaml } from "../../src/bead-pipeline.ts";
import { KNOWN_JOBS, renderLaunchdPlist } from "../../src/service.ts";

const ROOT = resolve(import.meta.dir, "..", "..");

test("shipped pipeline files carry no machine-specific paths", () => {
	for (const file of ["src/bead-pipeline.ts", "prompts/pipeline-builder@v1.md", "prompts/pipeline-reviewer@v1.md", "prompts/pipeline-verifier@v1.md"]) {
		const text = readFileSync(resolve(ROOT, file), "utf8");
		expect(text).not.toMatch(/\/Users\//);
		expect(text).not.toMatch(/~\/.claude/);
		expect(text).not.toMatch(/~\/.agents/);
	}
});

test("role spawn is a one-shot omp -p over a prompt file with agent wiring", () => {
	const argv = buildRoleSpawnArgv({
		ompBin: "omp", promptFile: "/tmp/prompt.md", overlayFile: "/tmp/overlay.yml", // tempsafe: inert argv fixture, never created on disk
		cwd: "/tmp/w", model: "prov/model", label: "seat-builder", timeoutS: 600, // tempsafe: inert argv fixture, never created on disk
	});
	expect(argv.slice(0, 3)).toEqual(["omp", "-p", "--mode"]);
	expect(argv).toContain("--agent-name");
	expect(argv).toContain("seat-builder");
	expect(argv).toContain("--model");
	expect(argv).toContain("@/tmp/prompt.md");
	expect(argv).toContain("--config");
	expect(argv.join(" ")).not.toMatch(/--loop/);
	const overlay = roleOverlayYaml();
	expect(overlay).toMatch(/continuationModes: \[\]/);
});

test("house-form acceptance parses labels, stated outcomes, roles and live by verify's grammar", () => {
	const { boxes, live, unreplayable } = parseAcceptanceBoxes("- [ ] [a] [build] first: it runs: `bun test ./tests/x` -> rc 0\n- [ ] [b] [build] control: it passes: `true` -> rc 0\n- [ ] [c] [build] planted: it fails: `false` -> rc 3\n");
	expect(live).toBe(false);
	expect(unreplayable).toEqual([]);
	expect(boxes).toEqual([
		{ label: "a", cmd: "bun test ./tests/x", expected: "rc 0", body: "first: it runs: `bun test ./tests/x` -> rc 0" },
		{ label: "b", cmd: "true", expected: "rc 0", role: "control", body: "control: it passes: `true` -> rc 0" },
		{ label: "c", cmd: "false", expected: "rc 3", role: "planted", body: "planted: it fails: `false` -> rc 3" },
	]);
});
test("house checkbox form parses real Kit bead lines; prose lines are unreplayable and [live] boxes set live", () => {
	// Acceptance lines sampled read-only from the live tracker, with each bare relative bun test
	// path corrected to its accepted ./ form (br show ompkit-6mv1e / ompkit-hjqsz).
	const mv1e = "- [x] [a] [build] Plant refused naming the member and control commits: `bun test ./tests/cli/land-hookchain-provision.test.ts` -> 7 pass 0 fail\n- [ ] [b] [build] The same planted commit is refused in a fresh CFS checkout: `git commit --allow-empty -m \"no bead here\"` -> rc 1\n- [x] [c] [build] A checkout whose source hooks cannot be found refuses with a named code, never exit 0: `bun test ./tests/cli/land-hookchain-provision.test.ts` -> 7 pass 0 fail\n- [ ] [d] [live] Exact-parent land publishes and the live repeat passes: `omp-kit land --exact-parent CANDIDATE --apply --yes` -> rc 0";
	expect(parseAcceptanceBoxes(mv1e)).toEqual({
		boxes: [
			{ label: "a", cmd: "bun test ./tests/cli/land-hookchain-provision.test.ts", expected: "7 pass 0 fail", body: "Plant refused naming the member and control commits: `bun test ./tests/cli/land-hookchain-provision.test.ts` -> 7 pass 0 fail" },
			{ label: "b", cmd: "git commit --allow-empty -m \"no bead here\"", expected: "rc 1", body: "The same planted commit is refused in a fresh CFS checkout: `git commit --allow-empty -m \"no bead here\"` -> rc 1" },
			{ label: "c", cmd: "bun test ./tests/cli/land-hookchain-provision.test.ts", expected: "7 pass 0 fail", body: "A checkout whose source hooks cannot be found refuses with a named code, never exit 0: `bun test ./tests/cli/land-hookchain-provision.test.ts` -> 7 pass 0 fail" },
		],
		live: true,
		unreplayable: [],
	});
	const hjqsz = "- [ ] [a] [build] Two commits landed in quick succession both get a stored verdict (no superseded-head drop); a FAIL verdict produces one Board post mentioning the landing author with the failing file; no Agent Mail call remains. Planted: the old drop-superseded logic makes the two-commit test fail.\n- [ ] [b] [build] release-local refuses to start a suite: with no stored PASS for the selected SHA it reports NOT_QUALIFIED and exits without running one.\n- [ ] [c] [live] After install, the next real Kit land gets a stored main-role verdict within 2 h and, if red, a Board mention to its author.";
	expect(parseAcceptanceBoxes(hjqsz)).toEqual({ boxes: [], live: true, unreplayable: ["[a] no-command", "[b] no-command"] });
});
test("budgets are unbounded unless configured, and refuse typos", () => {
	const budgets = resolveBudgets({}, {});
	expect(budgets).toEqual({ builder: null, reviewer: null, verifier: null });
	expect(resolveBudgets({}, { PIPELINE_BUILDER_MAX_TOKENS: "50" }).builder).toBe(50);
	expect(resolveBudgets({ reviewerMaxTokens: 7 }, {}).reviewer).toBe(7);
	let code = "";
	try {
		resolveBudgets({}, { PIPELINE_VERIFIER_MAX_TOKENS: "lots" });
	} catch (error) {
		if (error instanceof Error && "code" in error) code = String((error as { code: unknown }).code);
	}
	expect(code).toBe("INVALID_BUDGET");
});

test("checkout names stay within the ovnfs truncation limit and stay distinct", () => {
	expect(checkoutName("kit-1", "build", 1)).toBe("w1-kit-1-build-1");
	const long = checkoutName("ompkit-abcdefghijklmnopqrstuvwxyz.0123456789", "verify", 12);
	expect(long.length).toBeLessThanOrEqual(CHECKOUT_NAME_MAX);
	expect(long).toBe(checkoutName("ompkit-abcdefghijklmnopqrstuvwxyz.0123456789", "verify", 12));
	expect(checkoutName("ompkit-abcdefghijklmnopqrstuvwxyz.0123456789", "build", 12)).not.toBe(long);
	expect(checkoutName("ompkit-abcdefghijklmnopqrstuvwxyz.0123456789", "verify", 13)).not.toBe(long);
	for (const role of ["build", "replay", "verify"] as const) {
		expect(checkoutName("kit-1", role, 1).length).toBeLessThanOrEqual(CHECKOUT_NAME_MAX);
	}
});

test("pipeline-serve service entry is installed disabled and never bootstrapped", () => {
	const render = renderPipelineServeService({
		kitLauncher: "omp-kit", repo: "/r", resultDir: "/var/pipeline",
		seat: "Seat", lead: "Lead", maxConcurrent: 5, intervalS: 300, path: "/usr/bin:/bin",
	});
	expect(render.label).toBe(PIPELINE_SERVE_LABEL);
	expect(render.launchdPlist).toContain("<key>Disabled</key>");
	expect(render.launchdPlist).toContain("<true/>");
	expect(render.programArguments).toContain("serve");
	expect(render.programArguments).toContain("--once");
	expect(render.programArguments).not.toContain("--post");
	expect(render.install.macos).toEqual(["omp-kit service install pipeline-serve --apply --yes"]);
	expect(render.guidance).toMatch(/service install pipeline-serve/);
	expect(render.guidance).not.toMatch(/never installs/);
	const job = KNOWN_JOBS["pipeline-serve"];
	expect(job).toBeDefined();
	expect(job?.label).toBe(PIPELINE_SERVE_LABEL);
	expect(job?.kind).toBe("interval");
	expect(job?.intervalSeconds).toBe(3600);
	expect(job?.runAtLoad).toBe(false);
	expect(job?.commandConfigKey).toBe("pipelineServe");
	expect(job?.lockedRun).toBe(true);
	expect(job?.installDisabled).toBe(true);
});

test("pipeline-serve renders an hourly StartInterval so a 1057.5 s pass is not ticked over", () => {
	const job = { ...KNOWN_JOBS["pipeline-serve"]!, program: { argv: ["/bin/true"], cwd: "/r" } };
	const text = renderLaunchdPlist("/r", job, "/r/omp-kit", null).text;
	expect(text).toContain("<key>StartInterval</key>\n\t<integer>3600</integer>");
	expect(text).toContain("<key>Disabled</key>");
});
