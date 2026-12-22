import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { run as runCommand } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

const entry = resolve(import.meta.dir, "../../src/cli.ts");

const issues = {
	issues: [
		{ id: "fx-loose", status: "open", labels: ["goal:alpha"], dependency_count: 0, dependent_count: 0 },
		{ id: "fx-stale", status: "open", labels: ["goal:alpha"], assignee: "Alice", dependency_count: 1, dependent_count: 0 },
		{ id: "fx-busy", status: "in_progress", labels: ["goal:alpha"], assignee: "Carol", dependency_count: 1, dependent_count: 0 },
		{ id: "fx-held", status: "open", labels: ["goal:beta"], assignee: "Dave", dependency_count: 1, dependent_count: 0 },
	],
};
const holds = { ok: true, data: { holds: [{ holder: "Dave", path: "src/x.ts", until: 9_999_999_999_999, exclusive: true }] } };
const triage = {
	triage: {
		recommendations: [
			{ id: "fx-loose", status: "open", labels: ["goal:alpha"] },
			{ id: "fx-busy", status: "in_progress", labels: ["goal:beta"] },
		],
	},
};

function shim(dir: string, name: string, matcher: string, payload: unknown): void {
	const path = join(dir, name);
	writeFileSync(path, `#!/bin/sh\ncase "$*" in\n *"${matcher}"*) printf '%s' '${JSON.stringify(payload)}' ;;\n *) exit 1 ;;\nesac\n`);
	chmodSync(path, 0o755);
}

test("graph hygiene CLI reports loose beads, stale assignments and picks per goal", async () => {
	const scratch = ownedTmp("graph-hygiene-cli");
	try {
		const root = scratch.path;
		const repo = join(root, "repo");
		const bin = join(root, "bin");
		mkdirSync(repo, { recursive: true });
		mkdirSync(bin, { recursive: true });
		shim(bin, "br", " list ", issues);
		shim(bin, "omp-kit", "reservations", holds);
		shim(bin, "bv", "robot-triage", triage);
		const result = await runCommand([process.execPath, entry, "graph", "hygiene", "--repo", repo, "--json"], {
			cwd: root,
			deadline_s: fixtureDeadlineS(60),
			env: {
				...process.env,
				HOME: root,
				PATH: `${bin}:/usr/bin:/bin`,
				XDG_CONFIG_HOME: join(root, "xdg-config"),
				XDG_STATE_HOME: join(root, "xdg-state"),
				XDG_DATA_HOME: join(root, "xdg-data"),
				XDG_CACHE_HOME: join(root, "xdg-cache"),
				AGENT_NAME: "AmberHeron",
			},
		});
		const stdout = Buffer.from(result.stdout).toString();
		expect(result.rc).toBe(0);
		const envelope = JSON.parse(stdout) as { data: { goals: unknown[]; summary: Record<string, number>; warnings: string[] } };
		expect(envelope.data.goals).toEqual([
			{ goal: "alpha", open: 2, loose: ["fx-loose"], stale: [{ id: "fx-stale", assignee: "Alice" }], pick: { id: "fx-loose", status: "open", claimable: true } },
			{ goal: "beta", open: 1, loose: [], stale: [], pick: { id: "fx-busy", status: "in_progress", claimable: false } },
		]);
		expect(envelope.data.summary).toEqual({ goals: 2, loose: 1, stale: 1, unclaimable_picks: 1 });
		expect(envelope.data.warnings).toEqual([]);
	} finally {
		scratch.cleanup();
	}
});
