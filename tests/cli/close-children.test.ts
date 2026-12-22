/**
 * CLOSECHILD1 (ompkit-tz1p6.25): close preflight names active direct parent-child children before
 * verify exports or replays, malformed child evidence stays UNJUDGED, and actual close-capable verify
 * consumes the finding before export, replay, tick, reviewer act or close. Read-only, self-replay,
 * non-author and unticked-box paths keep their behavior; native br remains the authority after the read.
 *
 * The modules under test arrive via PREFLIGHT_MODULE and VERIFY_MODULE so plant-parent can point
 * each at the parent commit's copy and show the acceptance boxes fail without the change.
 */
import { afterAll, beforeAll, expect, jest, test } from "bun:test";
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { resolveRealBr } from "../../src/kitlib/readonly-br.ts";
import { approveFixture, brun, createBead, fakeBr, inReview, installFixtureIdentity, repo, restoreFixtureIdentity, row, tracker, trackerEnv } from "./verify-fixture.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import type { preflightBead as PreflightBead } from "../../src/preflight.ts";
import type { verifyBead as VerifyBead } from "../../src/verify.ts";

// Exception to ts-no-dynamic-import: plant-parent sets this specifier at runtime to the parent module.
const { preflightBead } = await import(process.env.PREFLIGHT_MODULE ?? "../../src/preflight.ts") as { preflightBead: typeof PreflightBead };
const { verifyBead } = await import(process.env.VERIFY_MODULE ?? "../../src/verify.ts") as { verifyBead: typeof VerifyBead };

jest.setTimeout(fixtureDeadlineS(120) * 1_000);
beforeAll(installFixtureIdentity);
afterAll(restoreFixtureIdentity);

const BOX = "- [ ] [a] [build] `sh scripts/t.sh` -> 16 pass 0 fail";
const TICKED = BOX.replace("- [ ]", "- [x]");
const CHILDREN = [
	{ id: "kit-1.1", status: "open", dependency_type: "parent-child" },
	{ id: "kit-1.2", status: "in_review", dependency_type: "parent-child" },
];
const CLOSE_POLICY = [
	"workflow:", "  strict: true", "  statuses: [open, in_progress, in_review, rework, blocked, deferred, closed]", "  transitions:",
	"    initial: [open]", "    open: [in_progress, blocked, deferred, closed]", "    in_progress: [in_review, open, blocked, deferred]",
	"    in_review: [closed, rework]", "    rework: [in_progress, in_review, open]", "    blocked: [open, in_progress]", "    deferred: [open]", "    closed: [open]",
	"  required_fields:", "    \"open -> in_progress\": [acceptance_criteria_present]", "    in_review: [acceptance_criteria_present, transition_comment]",
	"    closed: [acceptance_criteria, transition_comment]", "  gates:", "    \"in_review -> closed\":", "      require_all:",
	"        - min_reviewers: 1", "    \"open -> closed\":", "      require_all:", "        - min_reviewers: 1", "",
].join("\n");

async function approvedVerify(input: Parameters<typeof verifyBead>[0], acceptance: string) {
	if (input.dryRun !== true && input.selfReplay !== true) approveFixture(input.bead, acceptance, input.repo, input.exportSha);
	return verifyBead(input);
}

test("CLOSECHILD1 preflight: one blocking finding names both active direct children before replay", async () => {
	const br = fakeBr({ ...inReview(TICKED), dependencies: [{ id: "kit-9", status: "open", dependency_type: "blocks" }], dependents: CHILDREN });
	const close = await preflightBead("close", br.trackerRepo, "kit-1", { actor: "Peer", env: br.env });
	const blocking = close.findings.filter(f => f.blocking);
	expect(blocking).toHaveLength(1);
	expect(blocking[0]!.code).toBe("PARENT_CHILDREN");
	expect(blocking[0]!.detail).toContain("kit-1.1");
	expect(blocking[0]!.detail).toContain("kit-1.2");
	expect(close.ok).toBe(false);
});

test("CLOSECHILD1 preflight controls: leaf, all-terminal children and non-child incoming edges stay eligible", async () => {
	const cases: [string, Record<string, unknown>][] = [
		["leaf", { ...inReview(TICKED), dependents: null }],
		["all-terminal", { ...inReview(TICKED), dependents: [
			{ id: "kit-1.1", status: "closed", dependency_type: "parent-child" },
			{ id: "kit-1.2", status: "tombstone", dependency_type: "parent-child" },
		] }],
		["non-child incoming edge", { ...inReview(TICKED), dependencies: [{ id: "kit-9", status: "open", dependency_type: "blocks" }],
			dependents: [
				{ id: "kit-2", status: "open", dependency_type: "related" },
				{ id: "kit-3", status: "open", dependency_type: "blocks" },
			] }],
	];
	for (const [label, bead] of cases) {
		const br = fakeBr(bead);
		const close = await preflightBead("close", br.trackerRepo, "kit-1", { actor: "Peer", env: br.env });
		expect(close.findings.filter(f => f.blocking).map(f => f.code), label).toEqual([]);
		expect(close.ok, label).toBe(true);
	}
});

test("CLOSECHILD1 preflight malformed child evidence is unjudged and blocks", async () => {
	const cases: [string, unknown][] = [
		["dependents not a list", "open"],
		["entry not an object", [null]],
		["no dependency type", [{ id: "kit-1.1", status: "open" }]],
		["no child id", [{ status: "open", dependency_type: "parent-child" }]],
		["no child status", [{ id: "kit-1.1", dependency_type: "parent-child" }]],
		["numeric child status", [{ id: "kit-1.1", status: 7, dependency_type: "parent-child" }]],
	];
	for (const [label, dependents] of cases) {
		const br = fakeBr({ ...inReview(TICKED), dependents });
		const close = await preflightBead("close", br.trackerRepo, "kit-1", { actor: "Peer", env: br.env });
		const unjudged = close.findings.filter(f => f.code === "UNJUDGED");
		expect(unjudged, label).toHaveLength(1);
		expect(unjudged[0]!.blocking, label).toBe(true);
		expect(close.ok, label).toBe(false);
	}
});

test("CLOSECHILD1 verify control: two active direct children refuse before export, replay or any tracker act", async () => {
	const { dir, sha } = await repo("closechildren-verify-parent");
	const br = fakeBr({ ...inReview(BOX), dependents: CHILDREN });
	const res = await approvedVerify({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: br.env, trackerRepo: br.trackerRepo, family: "same (bun)" }, BOX);
	expect(res.ok).toBe(false);
	expect(res.code).toBe("PENDING");
	expect(res.replays).toEqual([]);
	expect(res.acts).toEqual([]);
	expect(br.acts()).toEqual([]);
	expect(br.state().status).toBe("in_review");
	expect(br.state().acceptance_criteria).toBe(BOX);
	expect(res.log).toContain("PARENT_CHILDREN");
	expect(res.log).toContain("kit-1.1");
	expect(res.log).toContain("kit-1.2");
	expect(res.log).not.toContain("exported ");
});

test("CLOSECHILD1 verify controls: leaf unticked boxes replay, tick and close; dry-run and self-replay stay read-only", async () => {
	const { dir, sha } = await repo("closechildren-verify-leaf");
	const leaf = fakeBr(inReview(BOX));
	const closed = await approvedVerify({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: leaf.env, trackerRepo: leaf.trackerRepo, family: "same (bun)" }, BOX);
	expect(closed.code, closed.log).toBe("CLOSED");
	expect(closed.replays.map(r => r.pass)).toEqual([true]);
	expect(leaf.state().status).toBe("closed");
	expect(leaf.state().acceptance_criteria).toBe(TICKED);
	expect(leaf.acts().some(act => act.startsWith("close kit-1 "))).toBe(true);

	const br = fakeBr({ ...inReview(BOX), assignee: "Author", dependents: CHILDREN });
	const dry = await verifyBead({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Peer", env: br.env, trackerRepo: br.trackerRepo, family: "same (bun)", dryRun: true });
	expect(dry.code, dry.log).toBe("DRY_RUN");
	expect(dry.replays.map(r => r.pass)).toEqual([true]);
	expect(br.acts()).toEqual([]);
	expect(br.state().status).toBe("in_review");
	expect(br.state().acceptance_criteria).toBe(BOX);
	const self = await verifyBead({ bead: "kit-1", exportSha: sha, repo: dir, actor: "Author", env: br.env, trackerRepo: br.trackerRepo, family: "same (bun)", selfReplay: true });
	expect(self.code, self.log).toBe("SELF_REPLAY");
	expect(self.replays.map(r => r.pass)).toEqual([true]);
	expect(br.acts()).toEqual([]);
	expect(br.state().status).toBe("in_review");
	expect(br.state().acceptance_criteria).toBe(BOX);
}, fixtureDeadlineS(120) * 1_000);

test("CLOSECHILD1 verify native authority: a child active after the preflight read is still refused by br after replay", async () => {
	const scratch = ownedTmp("close-children-native");
	try {
		const code = await repo("closechildren-verify-native");
		const t = await tracker(scratch.path, "closechildren-native");
		writeFileSync(join(t.dir, ".beads", "policy.yaml"), CLOSE_POLICY);
		const env = trackerEnv(t);
		const id = await createBead(t, "closechildren parent", ["--description", "WHAT: closechildren native fixture.\n\nWHY: native br stays authoritative after the preflight read.", "--acceptance-criteria", BOX, "--assignee", "Author"]);
		for (const args of [
			["update", id, "--status", "in_progress", "--actor", "Author"],
			["update", id, "--status", "in_review", "--transition-comment", "fixture ready", "--actor", "Author"],
		]) {
			const r = await brun(args, t.dir, env);
			if (r.rc !== 0) throw new Error(`${args.slice(0, 3).join(" ")} -> ${r.rc}: ${r.out}`);
		}
		// Capture the parent before its child exists: this stale view answers the preflight read only.
		const stale = (await brun(["show", id, "--json", "--no-auto-import", "--no-auto-flush"], t.dir, env)).out;
		await createBead(t, "closechildren active child", ["--parent", id, "--assignee", "Author"]);
		const real = resolveRealBr(process.env.PATH);
		if (!real.ok) throw new Error(real.reason);
		const bin = join(scratch.path, "bin");
		mkdirSync(bin, { recursive: true });
		const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;
		const marker = join(scratch.path, "preflight-read");
		const staleFile = join(scratch.path, "stale.json");
		writeFileSync(staleFile, stale);
		const wrapper = join(bin, "br");
		writeFileSync(wrapper, [
			"#!/bin/sh",
			`if [ "$1" = "show" ] && [ "$2" = ${quote(id)} ] && [ ! -e ${quote(marker)} ]; then`,
			`  touch ${quote(marker)}`,
			`  exec cat ${quote(staleFile)}`,
			"fi",
			`exec ${quote(real.path)} "$@"`,
			"",
		].join("\n"));
		chmodSync(wrapper, 0o755);
		approveFixture(id, BOX, code.dir, code.sha);
		const res = await verifyBead({ bead: id, exportSha: code.sha, repo: code.dir, actor: "Peer", env: { ...env, PATH: `${bin}:${env.PATH ?? ""}` }, trackerRepo: t.dir, family: "same (bun)" });
		expect(existsSync(marker)).toBe(true);
		expect(res.replays.map(r => r.pass), res.log).toEqual([true]);
		expect(res.code, res.log).toBe("ACT_FAILED");
		expect(res.acts.some(act => act[0] === "br" && act[1] === "close" && act[2] === id)).toBe(true);
		const refused = await row(t, id);
		expect(refused.status).toBe("in_review");
		expect(refused.acceptance_criteria).toBe(BOX);
		expect(res.log.toLowerCase()).toContain("child");
	} finally {
		scratch.cleanup();
	}
}, fixtureDeadlineS(120) * 1_000);
