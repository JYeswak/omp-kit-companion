// SIBLINGTEST1 (ompkit-8rteu): a gate-script or extension change selects its covering test, so
// the push gate judges it instead of reporting SELECTION GAP. A path with no covering test
// still selects nothing and the ledger reports the gap rather than passing it unjudged.
import { expect, test } from "bun:test";
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { selectAffected } from "../../scripts/affected-tests.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { runSync } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

const ROOT = join(import.meta.dir, "..", "..");
const SCRIPT = join(ROOT, "scripts", "fresh-gate-ledger.py");
const text = (value: unknown): string =>
	typeof value === "string" ? value : Buffer.from(value as Uint8Array).toString("utf8");

function tree(files: Record<string, string>): string {
	const dir = ownedTmp("fresh-gate-selection");
	for (const [path, body] of Object.entries(files)) {
		mkdirSync(dirname(join(dir.path, path)), { recursive: true });
		writeFileSync(join(dir.path, path), body);
	}
	return dir.path;
}

test("a changed extension or gate script derives its sibling test; a path with no sibling selects none", () => {
	const dir = tree({
		"extensions/kit-seat-identity.ts": "export const seat = 1;\n",
		"extensions/kit-seat-identity.test.ts": "export {};\n",
		"scripts/check-push-identity.sh": "#!/bin/sh\nexit 0\n",
		"tests/cli/push-identity-startup.test.ts": "export {};\n",
		"scripts/no-sibling.sh": "#!/bin/sh\nexit 0\n",
	});
	try {
		expect(selectAffected(dir, ["extensions/kit-seat-identity.ts"]).tests).toEqual(["extensions/kit-seat-identity.test.ts"]);
		expect(selectAffected(dir, ["scripts/check-push-identity.sh"]).tests).toEqual(["tests/cli/push-identity-startup.test.ts"]);
		expect(selectAffected(dir, ["scripts/no-sibling.sh"]).tests).toEqual([]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("the repo selector maps both gate-script and extension changes to their covering tests", () => {
	const selection = selectAffected(ROOT, ["scripts/check-push-identity.sh", "extensions/kit-seat-identity.ts"]);
	expect(selection.tests).toContain("tests/cli/push-identity-startup.test.ts");
	expect(selection.tests).toContain("extensions/kit-seat-identity.test.ts");
});

test("planted negative: a changed script with no sibling test reports a selection gap", () => {
	const dir = tree({
		"scripts/no-sibling.sh": "#!/bin/sh\nexit 0\n",
	});
	try {
		const selection = selectAffected(dir, ["scripts/no-sibling.sh"]);
		expect(selection.tests).toEqual([]);

		mkdirSync(join(dir, "work"), { recursive: true });
		mkdirSync(join(dir, "scripts"), { recursive: true });
		const writer = join(dir, "scripts", "fresh-gate-ledger.py");
		copyFileSync(SCRIPT, writer);
		const metrics = join(dir, "metrics.json");
		const declared = join(dir, "declared.txt");
		const phases = join(dir, "phases.jsonl");
		writeFileSync(metrics, "[]");
		writeFileSync(declared, "");
		writeFileSync(phases, "");
		const result = runSync(["python3", "-I", "scripts/fresh-gate-ledger.py"], {
			cwd: dir,
			deadline_s: fixtureDeadlineS(),
			env: {
				...process.env,
				METRICS: metrics, DECLARED: declared, LEDGER: join(dir, "runs.jsonl"), GATE_PHASES: phases,
				WORKDIR: join(dir, "work"), RUN_COMMIT: "a".repeat(40), RUN_BASE: "b".repeat(40),
				RUN_CHANGED: "scripts/no-sibling.sh\n", RUN_FILES: "0", RUN_TESTS: "0", RUN_RC: "0",
				JUDGE: writer, JUDGE_ID: "", START_MS: "1", LOAD_START: "[0,0,0]", WORKER_COUNT: "1",
				FULL_SUITE_TREE_FILE: "",
			},
		});
		expect(result.rc).toBe(0);
		expect(text(result.stderr)).toContain("SELECTION GAP");
		const rows = readFileSync(join(dir, "runs.jsonl"), "utf8").trim().split("\n").filter(Boolean);
		const entry = JSON.parse(rows[0] ?? "{}") as { selection?: { gap?: boolean } };
		expect(entry.selection?.gap).toBe(true);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
