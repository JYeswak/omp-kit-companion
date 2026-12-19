// WIPCLAIM1 (ompkit-md565, 2026-12-16): claim admission refused any second in-progress bead — the check fired at
// `n > 0` — so a seat holding one bead could not pick up a second disjoint piece of work. The chief decision
// (AGENTS.md rule 9, make it impossible in code) is a limit of three enforced at claim time, read from the
// project's policy so each project can set it, with the chief tick's WIP_OVER page as the backstop only.
// WIPLIMIT1 (ompkit-5kon1, J-2026-12-04-10) raises the default to five, one per background lane; the policy and
// override controls below are unchanged, and the boundary tests pin the new default from both sides.
import { expect, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type * as PreflightModule from "../../src/preflight.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";

// Runtime-selected so the planted box can point at the parent commit's preflight module.
const { preflightBead } = (await import(process.env["PREFLIGHT_MODULE"] ?? "../../src/preflight.ts")) as typeof PreflightModule;

const base = ownedTmp("wipclaim-test").path;

/** A fake tracker: `show` answers the target bead, `list` answers the seat's held beads from a fixture file. */
function fakeTracker(name: string, held: string[], target?: { status: string; assignee: string | null }): { repo: string; env: Record<string, string> } {
	const bin = join(base, `bin-${name}`);
	mkdirSync(bin, { recursive: true });
	const bead = { id: "kit-new", status: target?.status ?? "open", assignee: target?.assignee ?? null, updated_at: "2026-12-16T00:00:00Z", labels: [], acceptance_criteria: "- [ ] [a] [build] x\n" };
	const rows = JSON.stringify(held.map((id) => ({ id })));
	writeFileSync(join(bin, "br"), `#!/bin/sh\ncase "$1" in\n\tshow) printf '%s' '${JSON.stringify([bead])}' ;;\n\tlist) printf '%s' '${rows}' ;;\n\t*) exit 0 ;;\nesac\n`);
	chmodSync(join(bin, "br"), 0o755);
	const repo = join(base, `repo-${name}`);
	mkdirSync(join(repo, ".beads"), { recursive: true });
	const config = join(base, `fleet-${name}.json`);
	writeFileSync(config, JSON.stringify({ sessions: [] }));
	return { repo, env: { PATH: `${bin}:${process.env["PATH"] ?? ""}`, BEADS_DB: "", BEADS_DIR: "", OMP_KIT_FLEET_WATCH_CONFIG: config } };
}

const codes = (findings: { code: string; blocking?: boolean }[]): string[] => findings.filter(f => f.blocking !== false).map(f => f.code).sort();

test("WIPLIMIT1 control: the sixth claim is refused and names the five the seat holds", async () => {
	// Original WIPCLAIM1 assertion pinned the retired default of 3 (fourth refused); the defect this
	// guards is unchanged: one claim past the limit is refused, with the held beads and the limit named.
	const { repo, env } = fakeTracker("sixth", ["kit-7", "kit-8", "kit-9", "kit-10", "kit-11"]);
	const out = await preflightBead("claim", repo, "kit-new", { actor: "Holder", env });
	expect(codes(out.findings)).toContain("SEAT_BUSY");
	const busy = out.findings.find(f => f.code === "SEAT_BUSY");
	expect(busy?.detail).toContain("kit-7, kit-8, kit-9, kit-10, kit-11");
	expect(busy?.detail).toContain("limit 5");
});

test("WIPLIMIT1 control: four held beads leave room, so the fifth claim is admitted", async () => {
	const { repo, env } = fakeTracker("room", ["kit-7", "kit-8", "kit-9", "kit-10"]);
	const out = await preflightBead("claim", repo, "kit-new", { actor: "Holder", env });
	expect(codes(out.findings)).not.toContain("SEAT_BUSY");
});

test("WIPCLAIM1 control: the limit comes from the project policy when it sets one", async () => {
	const { repo, env } = fakeTracker("policy", ["kit-7", "kit-8"]);
	writeFileSync(join(repo, ".beads", "policy.yaml"), "issue_prefix: kit\nwip_limit: 2\n");
	const out = await preflightBead("claim", repo, "kit-new", { actor: "Holder", env });
	const busy = out.findings.find(f => f.code === "SEAT_BUSY");
	expect(busy?.detail).toContain("limit 2");
	// One bead is under a limit of two: admitted.
	const under = fakeTracker("policy-under", ["kit-7"]);
	writeFileSync(join(under.repo, ".beads", "policy.yaml"), "wip_limit: 2\n");
	const ok = await preflightBead("claim", under.repo, "kit-new", { actor: "Holder", env: under.env });
	expect(codes(ok.findings)).not.toContain("SEAT_BUSY");
});

test("WIPCLAIM1 control: OMP_KIT_WIP_LIMIT overrides the policy for a deliberate, recorded exception", async () => {
	const { repo, env } = fakeTracker("override", ["kit-7"]);
	const out = await preflightBead("claim", repo, "kit-new", { actor: "Holder", env: { ...env, OMP_KIT_WIP_LIMIT: "1" } });
	expect(codes(out.findings)).toContain("SEAT_BUSY");
});
test("WIPCOVER1: reclaiming the seat's own bead at the limit does not trip SEAT_BUSY", async () => {
	// The real `br list --assignee <actor> --status in_progress` includes an in_progress target
	// assigned to the actor (measured 2026-12-16 on ompkit-y1yss itself). Counting the target as a
	// new holding would refuse the reclaim - the exact case the md565 pitfalls forbid.
	const { repo, env } = fakeTracker("reclaim", ["kit-7", "kit-8", "kit-new"], { status: "in_progress", assignee: "Holder" });
	const out = await preflightBead("claim", repo, "kit-new", { actor: "Holder", env });
	expect(codes(out.findings)).not.toContain("SEAT_BUSY");
	expect(codes(out.findings)).toContain("NOT_OPEN");
});

test("WIPCOVER1: close at the limit is unaffected by the WIP check", async () => {
	const { repo, env } = fakeTracker("close", ["kit-7", "kit-8", "kit-new"], { status: "in_progress", assignee: "Holder" });
	const out = await preflightBead("close", repo, "kit-new", { actor: "Holder", env });
	expect(codes(out.findings)).not.toContain("SEAT_BUSY");
});
