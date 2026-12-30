/** CEILINGPACKET1 (ompkit-5sa9ln): the builder packet carries every owned over-cap file's parent line ceiling, and a candidate that grows one is refused at the first station after the build, before any reviewer spawns. */
import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildBeadPacket } from "../../src/bead-packet.ts";
import type { BeadPacketInput } from "../../src/bead-packet.ts";
import {
	ceilingLineCount,
	ceilingSentence,
	ceilingsForOwned,
	formatModuleCeilings,
	isCeilingJudged,
	loadCeilingSentences,
	moduleCeilingFindings,
	moduleCeilingProblem,
	moduleCeilingReworkReason,
	MODULE_CEILING_MAX_LINES,
	worstCaseCeilingSentences,
} from "../../src/module-ceilings.ts";
import type { PipelineLedger } from "../../src/bead-pipeline.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";
import { makeHarness } from "../pipeline/harness.ts";
import type { Harness } from "../pipeline/harness.ts";

function packetInput(over: Partial<BeadPacketInput> = {}): BeadPacketInput {
	return {
		bead: "ompkit-5sa9ln",
		role: "builder",
		repo: "/r",
		parentSha: "14945fc049a214809a164a276aed89b6ce2e93a3",
		ownedPaths: ["src/bead-pipeline.ts", "src/bead-packet.ts", "src/module-ceilings.ts"],
		excluded: [],
		acceptance: ["bun test ./tests/cli/module-ceiling-packet.test.ts -t \"ceiling in packet\" -> rc 0"],
		passingControl: "bun test ./tests/cli/module-ceiling-packet.test.ts -t \"ceiling in packet\" -> rc 0",
		plantedFailure: "bun test ./tests/cli/module-ceiling-packet.test.ts -t \"early refusal\" -> rc 0",
		gateContract: "gate",
		pitfalls: [],
		output: { resultFile: "/tmp/mc-builder.json", candidateSha: "" }, // tempsafe: inert packet fixture, never created on disk
		...over,
	};
}

test("ceiling in packet: the builder packet lists each owned over-cap file with its parent count and net-zero rule", () => {
	expect(MODULE_CEILING_MAX_LINES).toBe(800);
	// Only judged extensions count: docs/ is out of scope even at 9001 lines.
	expect(isCeilingJudged("src/a.ts")).toBe(true);
	expect(isCeilingJudged("scripts/a.sh")).toBe(true);
	expect(isCeilingJudged("docs/notes.md")).toBe(false);
	expect(isCeilingJudged("changelog.d/5sa9ln.md")).toBe(false);
	// The gate counts a final unterminated line once, like wc -l plus one.
	expect(ceilingLineCount("a\nb\n")).toBe(2);
	expect(ceilingLineCount("a\nb")).toBe(2);
	expect(ceilingLineCount("")).toBe(0);
	const ceilings = ceilingsForOwned(
		["src/bead-pipeline.ts", "src/bead-packet.ts", "docs/notes.md", "src/missing.ts"],
		{ "src/bead-pipeline.ts": 7894, "src/bead-packet.ts": 279, "docs/notes.md": 9001, "src/missing.ts": null },
	);
	expect(ceilings).toEqual([{ path: "src/bead-pipeline.ts", parentLines: 7894 }]);
	const sentences = formatModuleCeilings(ceilings);
	expect(sentences).toHaveLength(1);
	expect(sentences[0]).toContain("src/bead-pipeline.ts");
	expect(sentences[0]).toContain("7894");
	expect(sentences[0]).toContain("stay at or below 7894 lines (net-zero)");
	const { packet } = buildBeadPacket(packetInput({ moduleCeilings: sentences }));
	expect(packet.moduleCeilings).toEqual(sentences);
	expect(JSON.stringify(packet)).toContain("src/bead-pipeline.ts");
	// No over-cap owned file: the packet is byte-identical to one without ceilings.
	const { packet: bare, bytes: bareBytes } = buildBeadPacket(packetInput());
	const { bytes: ceilingBytes } = buildBeadPacket(packetInput({ moduleCeilings: sentences }));
	expect("moduleCeilings" in bare).toBe(false);
	expect(ceilingBytes).toBeGreaterThan(bareBytes);
	expect(() => buildBeadPacket(packetInput({ moduleCeilings: [""] })).bytes).toThrow();
	expect(ceilingSentence({ path: "src/x.ts", parentLines: 801 })).toContain("801");
	expect(moduleCeilingProblem(ceilings, { "src/bead-pipeline.ts": 7894 })).toBeNull();
	expect(moduleCeilingProblem(ceilings, { "src/bead-pipeline.ts": 7895 })).toContain("grew from 7894 to 7895 lines");
	expect(moduleCeilingFindings(ceilings, {})).toEqual([]);
});

test("worst case ceiling: 53 owned paths with 1 judged produce one sentence and keep the packet in budget", () => {
	const paths = ["src/only-judged.ts", ...Array.from({ length: 52 }, (_, i) => `docs/note-${i}.md`)];
	expect(paths).toHaveLength(53);
	const worst = worstCaseCeilingSentences(paths);
	expect(worst).toHaveLength(1);
	expect(worst[0]).toContain("src/only-judged.ts");
	expect(worst[0]).toContain("9999999");
	// Mapping every owned path would blow the 4096-byte builder packet budget before any spend.
	const everyPath = paths.map((path) => ceilingSentence({ path, parentLines: 9999999 }));
	expect(() => buildBeadPacket(packetInput({ moduleCeilings: everyPath }))).toThrow(/over the 4096 budget/);
	const { packet, bytes } = buildBeadPacket(packetInput({ moduleCeilings: worst }));
	expect(packet.moduleCeilings).toEqual(worst);
	expect(bytes).toBeLessThanOrEqual(4096);
	expect(bytes).toBeLessThan(new TextEncoder().encode(JSON.stringify(everyPath)).length);
});

function fixtureGit(h: Harness, dir: string, ...args: string[]): string {
	const done = runFixture(["git", "-C", dir, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: dir, env: h.env });
	if (done.rc !== 0) throw new Error(`fixture git ${args.join(" ")} exited ${String(done.rc)}: out=${new TextDecoder().decode(done.stdout).slice(0, 300)} err=${new TextDecoder().decode(done.stderr).slice(0, 200)}`);
	return new TextDecoder().decode(done.stdout).trim();
}

function lines(n: number, tag: string): string {
	return `${Array.from({ length: n }, (_, i) => `// ${tag} line ${i + 1}`).join("\n")}\n`;
}

/** A real builder repo (base, then candidate) wired into a ledger for the unit-level refusal. */
function scenario(h: Harness, id: string, base: Record<string, string>, candidate: Record<string, string>, paths: string[]): PipelineLedger {
	const root = join(h.dir, `mc-${id}`);
	const builder = join(root, "builder");
	mkdirSync(builder, { recursive: true });
	fixtureGit(h, builder, "init", "-q");
	for (const [path, body] of Object.entries(base)) {
		mkdirSync(join(builder, `${path}/..`), { recursive: true });
		writeFileSync(join(builder, path), body);
	}
	fixtureGit(h, builder, "add", "-A");
	fixtureGit(h, builder, "commit", "-q", "-m", "base");
	const parent = fixtureGit(h, builder, "rev-parse", "HEAD");
	for (const [path, body] of Object.entries(candidate)) {
		mkdirSync(join(builder, `${path}/..`), { recursive: true });
		writeFileSync(join(builder, path), body);
	}
	fixtureGit(h, builder, "add", "-A");
	fixtureGit(h, builder, "commit", "-q", "-m", "candidate");
	return {
		bead: `ompkit-mc-${id}`,
		repo: builder,
		parent,
		attempt: 1,
		events: [],
		paths,
		shas: { candidate: fixtureGit(h, builder, "rev-parse", "HEAD") },
		checkouts: [{ role: "builder", name: "b", path: builder }],
	} as unknown as PipelineLedger;
}

function gitRun(h: Harness): (cwd: string, args: string[]) => Promise<{ rc: number | null; stdout: string }> {
	return async (cwd, args) => {
		const done = runFixture(["git", "-C", cwd, "-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd, env: h.env });
		return { rc: done.rc, stdout: new TextDecoder().decode(done.stdout) };
	};
}

test("early refusal: a candidate that grows an over-cap owned file is refused before any reviewer spawns", async () => {
	const h = await makeHarness();
	const runGit = gitRun(h);
	const owned = ["src/big.ts", "src/small.ts", "docs/notes.md", "src/absent.ts"];
	const base = { "src/big.ts": lines(801, "big"), "src/small.ts": lines(20, "small"), "docs/notes.md": lines(900, "notes") };
	// Grown past the parent ceiling: refused, naming the file and both counts.
	const grown = scenario(h, "grown", base, { "src/big.ts": lines(802, "big") }, owned);
	const refusal = await moduleCeilingReworkReason({ parent: grown.parent, candidate: grown.shas.candidate, builderCwd: grown.checkouts[0]!.path, ownedPaths: owned, runGit });
	expect(refusal).toContain("module size grew past the parent ceiling before review");
	expect(refusal).toContain("src/big.ts");
	expect(refusal).toContain("801");
	expect(refusal).toContain("802");
	// Net-zero and shrinks hold: no refusal.
	const same = scenario(h, "same", base, { "src/big.ts": lines(801, "big-amended") }, owned);
	expect(await moduleCeilingReworkReason({ parent: same.parent, candidate: same.shas.candidate, builderCwd: same.checkouts[0]!.path, ownedPaths: owned, runGit })).toBeNull();
	const shrunk = scenario(h, "shrunk", base, { "src/big.ts": lines(700, "big") }, owned);
	expect(await moduleCeilingReworkReason({ parent: shrunk.parent, candidate: shrunk.shas.candidate, builderCwd: shrunk.checkouts[0]!.path, ownedPaths: owned, runGit })).toBeNull();
	// Under-cap growth to 700 lines is no ceiling; unjudged docs growth is out of scope.
	const smallGrown = scenario(h, "small", base, { "src/small.ts": lines(700, "small") }, owned);
	expect(await moduleCeilingReworkReason({ parent: smallGrown.parent, candidate: smallGrown.shas.candidate, builderCwd: smallGrown.checkouts[0]!.path, ownedPaths: owned, runGit })).toBeNull();
	const docsGrown = scenario(h, "docs", base, { "docs/notes.md": lines(901, "notes") }, owned);
	expect(await moduleCeilingReworkReason({ parent: docsGrown.parent, candidate: docsGrown.shas.candidate, builderCwd: docsGrown.checkouts[0]!.path, ownedPaths: owned, runGit })).toBeNull();
	// Untouched ceilings and missing candidate or checkout are not refusals.
	const untouched = scenario(h, "untouched", base, { "src/small.ts": lines(21, "small") }, owned);
	expect(await moduleCeilingReworkReason({ parent: untouched.parent, candidate: untouched.shas.candidate, builderCwd: untouched.checkouts[0]!.path, ownedPaths: owned, runGit })).toBeNull();
	expect(await moduleCeilingReworkReason({ parent: grown.parent, candidate: null, builderCwd: grown.checkouts[0]!.path, ownedPaths: owned, runGit })).toBeNull();
	expect(await moduleCeilingReworkReason({ parent: grown.parent, candidate: grown.shas.candidate, builderCwd: null, ownedPaths: owned, runGit })).toBeNull();
	// The packet sentences come from the same parent the refusal judges.
	const packetSentences = await loadCeilingSentences(owned, async (path) => {
		const got = await runGit(grown.checkouts[0]!.path, ["cat-file", "-p", `${grown.parent}:${path}`]);
		return got.rc === 0 ? got.stdout : null;
	});
	expect(packetSentences).toHaveLength(1);
	expect(packetSentences[0]).toContain("src/big.ts");
	// End to end: the grown candidate never reaches a reviewer.
	const big = lines(801, "big");
	const e2e = await makeHarness({ files: { "src/big.ts": big } });
	e2e.mkBead("ompkit-mc1", { paths: "src/big.ts tests/mc1.txt changelog.d/mc1.md" });
	const packetLog = join(e2e.dir, "builder-packets.jsonl");
	const out = await e2e.run(
		"run",
		{ "--bead": "ompkit-mc1", "--repo": e2e.repo, "--parent": e2e.parent, "--result-dir": e2e.resultDir, "--board-channel": "testchan" },
		{ OMP_BUILDER_PACKET_LOG: packetLog },
	);
	expect(String(out.data["state"])).toBe("BLOCKED:rework-exhausted");
	const ledger = JSON.parse(readFileSync(join(e2e.resultDir, "ompkit-mc1.json"), "utf8")) as PipelineLedger;
	const events = ledger.events.join("\n");
	expect(events).toContain("module size ceiling refused before review");
	expect(events).toContain("src/big.ts");
	expect(events).toContain("801");
	const ompCalls = e2e.calls("omp").filter((line) => line.includes("--agent-name"));
	expect(ompCalls.filter((line) => line.includes("-reviewer-"))).toHaveLength(0);
	expect(ompCalls.filter((line) => line.includes("-builder-"))).toHaveLength(3);
	const firstPacket = JSON.parse(readFileSync(packetLog, "utf8").split("\n")[0] as string) as { moduleCeilings?: string[] };
	expect(JSON.stringify(firstPacket.moduleCeilings ?? [])).toContain("src/big.ts");
	expect(JSON.stringify(firstPacket.moduleCeilings ?? [])).toContain("801");
}, fixtureDeadlineS(180) * 1000);
