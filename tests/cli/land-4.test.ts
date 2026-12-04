// Affected-test source dependencies: src/land.ts
import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { LAND_DEFAULT_TIMEOUT_MS, command, expectLandSchema, git, remoteHead, responseCode, scratch } from "./private-index-land.helpers.ts";
import { exactParentRun, exactParentSetup, expectUnpublished, writeExactParentGate } from "./land-exact-parent.helpers.ts";

setDefaultTimeout(Math.max(LAND_DEFAULT_TIMEOUT_MS, Math.round(fixtureDeadlineS(90) * 1000)));

test("LANDSIBLING1 exact-parent publishes the reviewed commit while local main keeps two unpushed commits", () => {
	const setup = exactParentSetup();
	const mainBefore = git(setup.work, ["rev-parse", "main"]).trim();
	expect(mainBefore).toBe(setup.held[1]!);
	const run = exactParentRun(setup, setup.reviewed);
	expect(run.status, JSON.stringify(run.body)).toBe(0);
	expectLandSchema(run.body.data);
	const data = run.body.data as {
		overall: string; candidate_sha: string; pushed_sha: string; base: string; paths: string[];
		exact_parent: { candidate: string; base: string; checkout: string; checkout_removed: boolean };
		local_reconcile: { state: string; applied: boolean };
	};
	expect(data.overall).toBe("PUSHED");
	expect(data.pushed_sha).toBe(setup.reviewed);
	expect(data.base).toBe(setup.base);
	expect(data.paths).toEqual(["reviewed.txt"]);
	expect(remoteHead(setup.work)).toBe(setup.reviewed);
	expect(git(setup.bare, ["rev-parse", "refs/heads/main"]).trim()).toBe(setup.reviewed);
	// The held commits never left this machine and stay on local main, unchanged and unpublished.
	for (const held of setup.held) {
		expectUnpublished(setup, held);
		git(setup.work, ["merge-base", "--is-ancestor", held, "main"]);
	}
	// Local main now also holds the published commit, by a merge that leaves the held commits where they were.
	git(setup.work, ["merge-base", "--is-ancestor", setup.reviewed, "main"]);
	expect(data.local_reconcile).toMatchObject({ state: "MERGED", applied: true });
	const unpublished = git(setup.work, ["rev-list", "origin/main..main"]).trim().split("\n");
	expect(unpublished).toEqual(expect.arrayContaining(setup.held));
	// The private checkout was created for exactly this commit and removed afterwards.
	const name = `exact-parent-${setup.reviewed.slice(0, 12)}`;
	expect(data.exact_parent).toEqual({ candidate: setup.reviewed, base: setup.base, checkout: name, checkout_removed: true });
	expect(readFileSync(setup.calls, "utf8").trim().split("\n")).toEqual([`new --name ${name} --rev ${setup.reviewed}`, `rm ${name}`]);
	expect(existsSync(join(setup.copyRoot, name))).toBe(false);
});

test("LANDSIBLING1 exact-parent refuses a commit whose parent is not the remote tip and creates nothing", () => {
	const setup = exactParentSetup();
	// A peer advances origin after the reviewed commit was built, so its parent is no longer the tip.
	const peer = join(scratch, `exact-parent-peer-${globalThis.fixtureNumber++}`);
	git(scratch, ["clone", "--no-hardlinks", "--branch", "main", setup.bare, peer]);
	git(peer, ["config", "user.name", "peer"]);
	git(peer, ["config", "user.email", "peer@example.invalid"]);
	writeFileSync(join(peer, "peer-advance.txt"), "peer advance\n");
	git(peer, ["add", "--", "peer-advance.txt"]);
	git(peer, ["commit", "-m", "peer advance [test]"]);
	git(peer, ["push", "origin", "HEAD:refs/heads/main"]);
	const tip = remoteHead(setup.work);
	expect(tip).not.toBe(setup.base);
	const run = exactParentRun(setup, setup.reviewed);
	expect(run.status, JSON.stringify(run.body)).not.toBe(0);
	expect(responseCode(run.body)).toBe("LAND_EXACT_PARENT_NOT_TIP");
	expect((run.body.data as { overall: string }).overall).toBe("REFUSED");
	expect(remoteHead(setup.work)).toBe(tip);
	expectUnpublished(setup, setup.reviewed);
	expect(readFileSync(setup.calls, "utf8")).toBe("");
	expect(git(setup.work, ["rev-parse", "main"]).trim()).toBe(setup.held[1]!);
});

test("ATLASLANDRACE1 exact-parent refuses an origin advance during qualification", () => {
	const setup = exactParentSetup();
	// Give both repositories a disjoint peer object, without moving either main.
	git(setup.work, ["switch", "-q", "-c", "peer", setup.base]);
	writeFileSync(join(setup.work, "peer.txt"), "peer work\n");
	git(setup.work, ["add", "peer.txt"]);
	git(setup.work, ["commit", "-m", "independent peer commit [test]"]);
	const peer = git(setup.work, ["rev-parse", "HEAD"]).trim();
	git(setup.work, ["switch", "-q", "main"]);
	git(setup.bare, ["fetch", "--no-tags", setup.work, "refs/heads/peer"]);
	const draft = join(setup.work, "draft.txt");
	writeFileSync(draft, "unsaved local work\n");
	// Advance only the disposable origin, after the initial parent check.
	writeExactParentGate(setup.work, [
		`git -C ${JSON.stringify(setup.bare)} update-ref refs/heads/main ${peer} ${setup.base} || exit 1`,
		`printf 'FRESH-GATE: GREEN commit=%s\\n' "$2"`,
	].join("\n"));
	const run = exactParentRun(setup, setup.reviewed);
	expect(run.status).not.toBe(0);
	expect(responseCode(run.body)).toBe("LAND_EXACT_PARENT_CHANGED");
	expect(run.body.data).toMatchObject({ overall: "REFUSED", candidate_sha: setup.reviewed, pushed_sha: null });
	expect(remoteHead(setup.work)).toBe(peer);
	expectUnpublished(setup, setup.reviewed);
	for (const held of setup.held) expectUnpublished(setup, held);
	expect(git(setup.work, ["rev-parse", "main"]).trim()).toBe(setup.held[1]!);
	expect(readFileSync(draft, "utf8")).toBe("unsaved local work\n");
});

test("LANDSIBLING1 exact-parent refuses flags that would change the published commit and an unknown commit", () => {
	const setup = exactParentSetup();
	const withMessage = command(setup.work, ["--exact-parent", setup.reviewed, "--message", "feat(land): other [test]", "--apply", "--yes"], setup.hold, { amDir: setup.fakeBin, gitEnv: setup.env });
	expect(responseCode(withMessage.body)).toBe("LAND_EXACT_PARENT_EXCLUSIVE");
	const unknown = exactParentRun(setup, "0".repeat(40));
	expect(responseCode(unknown.body)).toBe("LAND_EXACT_PARENT_UNKNOWN");
	expect(remoteHead(setup.work)).toBe(setup.base);
	expect(readFileSync(setup.calls, "utf8")).toBe("");
});

test("LANDSIBLING1 exact-parent runs scripts/fresh-gate.sh on the exact candidate first: RED refuses and creates nothing, GREEN publishes", () => {
	const setup = exactParentSetup();
	const gateLog = join(scratch, `exact-parent-gate-${globalThis.fixtureNumber++}.log`);
	const writeGate = (body: string) => writeExactParentGate(setup.work, body, gateLog);
	// Planted negative: the repository's gate is RED for the candidate (exit 1), so nothing is created or published.
	writeGate(`printf 'FRESH-GATE: RED: affected tests did not pass (exit 1); the push is refused\\n'\nexit 1`);
	const red = exactParentRun(setup, setup.reviewed);
	expect(red.status, JSON.stringify(red.body)).not.toBe(0);
	expect(responseCode(red.body)).toBe("LAND_PUBLICATION_REFUSED");
	expect(JSON.stringify(red.body)).toContain("did not pass scripts/fresh-gate.sh: FRESH-GATE: RED: affected tests did not pass");
	expect((red.body.data as { overall: string }).overall).toBe("REFUSED");
	expect(remoteHead(setup.work)).toBe(setup.base);
	expectUnpublished(setup, setup.reviewed);
	expect(readFileSync(setup.calls, "utf8")).toBe("");
	expect(git(setup.work, ["rev-parse", "main"]).trim()).toBe(setup.held[1]!);
	// A GREEN line for another commit, or GREEN text with a non-zero exit, is not a pass either.
	writeGate(`printf 'FRESH-GATE: GREEN commit=%s\\n' "${"0".repeat(40)}"`);
	expect(responseCode(exactParentRun(setup, setup.reviewed).body)).toBe("LAND_PUBLICATION_REFUSED");
	writeGate(`printf 'FRESH-GATE: GREEN commit=%s\\n' "$2"\nexit 1`);
	expect(responseCode(exactParentRun(setup, setup.reviewed).body)).toBe("LAND_PUBLICATION_REFUSED");
	expect(remoteHead(setup.work)).toBe(setup.base);
	// Control: the gate reads GREEN for exactly the candidate, so land publishes it.
	writeGate(`printf 'FRESH-GATE: GREEN commit=%s\\n' "$2"`);
	const green = exactParentRun(setup, setup.reviewed);
	expect(green.status, JSON.stringify(green.body)).toBe(0);
	expect((green.body.data as { overall: string }).overall).toBe("PUSHED");
	expect(remoteHead(setup.work)).toBe(setup.reviewed);
	// The gate ran on the exact sha with the verified parent as its base (arguments: --commit SHA --base PARENT) every time.
	for (const line of readFileSync(gateLog, "utf8").trim().split("\n")) expect(line).toBe(`--commit ${setup.reviewed} --base ${setup.base}`);
});

test("LANDSIBLING1 exact-parent refuses a candidate whose gate outlives its deadline before creating the checkout or pushing", () => {
	const setup = exactParentSetup();
	// The stand-in gate sleeps far past the 2 s deadline; the push never starts because the gate never answered GREEN.
	writeExactParentGate(setup.work, `sleep 60\nprintf 'FRESH-GATE: GREEN commit=%s\\n' "$2"`);
	const hung = command(setup.work, ["--exact-parent", setup.reviewed, "--apply", "--yes"], setup.hold, { amDir: setup.fakeBin, gitEnv: { ...setup.env, OMP_KIT_LAND_EXACT_GATE_DEADLINE_S: "2" } });
	expect(hung.status, JSON.stringify(hung.body)).not.toBe(0);
	expect(responseCode(hung.body)).toBe("LAND_PUBLICATION_REFUSED");
	expect(JSON.stringify(hung.body)).toContain("timed out after 2 s");
	expect(remoteHead(setup.work)).toBe(setup.base);
	expectUnpublished(setup, setup.reviewed);
	expect(readFileSync(setup.calls, "utf8")).toBe("");
});

test("LANDSIBLING1 exact-parent gives the gate its quiet-window budget and refuses an UNQUALIFIED verdict like any non-GREEN", () => {
	const setup = exactParentSetup();
	const waitFile = join(scratch, `exact-parent-quiet-${globalThis.fixtureNumber++}.txt`);
	// The stand-in gate reports the budget it was given and ends UNQUALIFIED (exit 76): neither RED nor GREEN, so land refuses.
	writeExactParentGate(setup.work, `printf '%s' "\${FRESH_GATE_QUIET_WAIT_S:-unset}" >'${waitFile}'\nprintf 'FRESH-GATE: UNQUALIFIED: still outside the qualification envelope\\n' >&2\nexit 76`);
	const held = exactParentRun(setup, setup.reviewed);
	expect(held.status, JSON.stringify(held.body)).not.toBe(0);
	expect(responseCode(held.body)).toBe("LAND_PUBLICATION_REFUSED");
	expect(JSON.stringify(held.body)).toContain("FRESH-GATE: UNQUALIFIED");
	expect(readFileSync(waitFile, "utf8")).toBe("1800"); // the 2400 s default deadline less 600 s for the runs themselves
	expect(remoteHead(setup.work)).toBe(setup.base);
	expectUnpublished(setup, setup.reviewed);
	// A deadline too short to leave room for a rerun turns the wait off instead of going negative.
	const short = command(setup.work, ["--exact-parent", setup.reviewed, "--apply", "--yes"], setup.hold, { amDir: setup.fakeBin, gitEnv: { ...setup.env, OMP_KIT_LAND_EXACT_GATE_DEADLINE_S: "300" } });
	expect(responseCode(short.body)).toBe("LAND_PUBLICATION_REFUSED");
	expect(readFileSync(waitFile, "utf8")).toBe("0");
});

test("LANDSIBLING1 pushed-range secret scan refuses a planted secret in the published commit and publishes nothing", () => {
	const setup = exactParentSetup("reviewed");
	const run = exactParentRun(setup, setup.reviewed);
	expect(run.status, JSON.stringify(run.body)).not.toBe(0);
	expect((run.body.data as { overall: string }).overall).not.toBe("PUSHED");
	expect(remoteHead(setup.work)).toBe(setup.base);
	expectUnpublished(setup, setup.reviewed);
	// Refused publication leaves local main exactly as it was and removes the private checkout it made.
	expect(git(setup.work, ["rev-parse", "main"]).trim()).toBe(setup.held[1]!);
	const name = `exact-parent-${setup.reviewed.slice(0, 12)}`;
	expect(existsSync(join(setup.copyRoot, name))).toBe(false);
	expect(readFileSync(setup.calls, "utf8").trim().split("\n")).toEqual([`new --name ${name} --rev ${setup.reviewed}`, `rm ${name}`]);
});

test("LANDSIBLING1 pushed-range secret scan judges exactly the published commit, not a secret held in an unpushed commit", () => {
	const setup = exactParentSetup("held");
	// Control: pushing local main itself would carry the held secret and the scan refuses it.
	expect(() => git(setup.work, ["push", "origin", "main"])).toThrow(/planted secret/);
	expect(remoteHead(setup.work)).toBe(setup.base);
	const run = exactParentRun(setup, setup.reviewed);
	expect(run.status, JSON.stringify(run.body)).toBe(0);
	expect(remoteHead(setup.work)).toBe(setup.reviewed);
	expectUnpublished(setup, setup.held[0]!);
	git(setup.work, ["merge-base", "--is-ancestor", setup.held[0]!, "main"]);
});
