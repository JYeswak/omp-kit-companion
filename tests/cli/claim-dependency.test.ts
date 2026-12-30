/**
 * CLAIMDEP1 (ompkit-1ra0d.254.9.1): claim preflight names an unresolved native blocking prerequisite on an
 * owned tracker before recommending the bead; a resolved prerequisite admits it, informational links alone do
 * not refuse, and unavailable or malformed dependency evidence is UNJUDGED, never green. Previews write nothing.
 *
 * The module under test arrives via PREFLIGHT_MODULE so plant-parent can point at the parent commit's copy.
 */
import { expect, test } from "bun:test";
import type { preflightBead as PreflightBead } from "../../src/preflight.ts";
import { run } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { renderEnvelope } from "../../src/kitlib/findings.ts";
import { nativeBr } from "./lib/native-br.ts";
import { brun, createBead, row, stateHash, tracker, trackerEnv } from "./verify-fixture.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

const { preflightBead } = await import(process.env.PREFLIGHT_MODULE ?? "../../src/preflight.ts") as { preflightBead: typeof PreflightBead };

type Tracker = { dir: string; db: string };

async function nativeCall(t: Tracker, args: string[]): Promise<string> {
	const result = await run([nativeBr(), ...args, "--db", t.db, "--no-auto-import", "--no-auto-flush"], {
		cwd: t.dir, deadline_s: fixtureDeadlineS(60), env: trackerEnv(t), max_output_bytes: 4 * 1024 * 1024,
	});
	const out = new TextDecoder().decode(result.stdout);
	if (result.rc !== 0) throw new Error(`${args.join(" ")} -> ${result.rc}: ${new TextDecoder().decode(result.stderr)}`);
	return out;
}

const nativeRead = (t: Tracker) => async (args: string[]): Promise<unknown> => JSON.parse(await nativeCall(t, args));

test("CLAIMDEP1 claim preview names an unresolved blocking prerequisite and refuses malformed dependency evidence", async () => {
	const scratch = ownedTmp("claim-dependency");
	try {
		const t = await tracker(scratch.path, "owned-claim-dep");
		const prerequisite = await createBead(t, "prerequisite A");
		const blocked = await createBead(t, "blocked B");
		const independent = await createBead(t, "independent C");
		const informational = await createBead(t, "informational I");
		const addBlock = await brun(["dep", "add", blocked, prerequisite, "--type", "blocks"], t.dir, trackerEnv(t));
		expect(addBlock.rc, addBlock.out).toBe(0);
		const addInfo = await brun(["dep", "add", independent, informational, "--type", "related"], t.dir, trackerEnv(t));
		expect(addInfo.rc, addInfo.out).toBe(0);

		const beforePreview = stateHash(t);
		const read = nativeRead(t);
		const env = trackerEnv(t);

		// Open hard prerequisite: B is refused naming the bead, prerequisite and its open status.
		const refused = await preflightBead("claim", t.dir, blocked, { actor: "Claimer", env, read });
		expect(refused.ok).toBe(false);
		const dependency = refused.findings.find(f => f.code === "BLOCKED_BY_DEPENDENCY");
		expect(dependency?.blocking).toBe(true);
		expect(dependency?.detail).toContain(blocked);
		expect(dependency?.detail).toContain(prerequisite);
		expect(dependency?.detail).toContain("open");

		// An independent bead with only an informational link remains eligible.
		const eligible = await preflightBead("claim", t.dir, independent, { actor: "Claimer", env, read });
		expect(eligible.ok, renderEnvelope(eligible)).toBe(true);
		expect(eligible.findings.some(f => f.code === "BLOCKED_BY_DEPENDENCY")).toBe(false);
		// Even a response carrying a related edge does not refuse: only a blocks edge is a hard prerequisite.
		const relatedOnly = await preflightBead("claim", t.dir, independent, {
			actor: "Claimer", env,
			read: async args => args[0] === "dep"
				? [{ issue_id: independent, depends_on_id: informational, type: "related", status: "open" }]
				: read(args),
		});
		expect(relatedOnly.ok, renderEnvelope(relatedOnly)).toBe(true);

		// The previews wrote no tracker bytes.
		expect(stateHash(t)).toBe(beforePreview);
		expect((await row(t, blocked)).status).toBe("open");
		expect((await row(t, independent)).status).toBe("open");

		// Resolve A with the native tracker; B is admitted and still no preview writes state.
		const closed = await nativeCall(t, ["close", prerequisite, "--reason", "fixture prerequisite resolved",
			"--transition-comment", "fixture prerequisite resolved", "--actor", "FixtureCloser",
			"--force", "--bypass-policy", "--bypass-reason", "fixture"]);
		expect(closed).toContain(prerequisite);
		expect((await row(t, prerequisite)).status).toBe("closed");
		const afterClose = stateHash(t);
		const admitted = await preflightBead("claim", t.dir, blocked, { actor: "Claimer", env, read });
		expect(admitted.ok, renderEnvelope(admitted)).toBe(true);
		expect(admitted.findings.some(f => f.code === "BLOCKED_BY_DEPENDENCY")).toBe(false);
		expect(stateHash(t)).toBe(afterClose);

		// Unavailable, non-list and malformed-row dependency evidence are UNJUDGED, never green.
		for (const evidence of [
			() => { throw new Error("dep list failed (deadline)"); },
			() => ({ entries: [] }),
			() => [{ issue_id: blocked, depends_on_id: prerequisite, type: "blocks", status: "" }],
			() => [{ issue_id: "other-bean", depends_on_id: prerequisite, type: "blocks", status: "open" }],
		]) {
			const unjudged = await preflightBead("claim", t.dir, blocked, {
				actor: "Claimer", env,
				read: async args => args[0] === "dep" ? evidence() : read(args),
			});
			expect(unjudged.ok).toBe(false);
			expect(unjudged.findings.some(f => f.blocking && f.code === "UNJUDGED" && f.detail.includes(blocked))).toBe(true);
		}
	} finally {
		scratch.cleanup();
	}
}, fixtureDeadlineS(120) * 1000);
