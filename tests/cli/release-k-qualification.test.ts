// RELEASEK1: direct enrolled release qualification reader. Kept in its own module so the
// release-local test file stays inside the module-size ceiling; release-local.test.ts imports it.
import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { createKFixture, requirePassWithStore } from "./release-k-fixture.ts";

const ROOT = resolve(import.meta.dir, "../..");

test("release qualification: direct enrolled reader refuses nominal PASS without complete K while legacy and complete enrolled proofs pass", async () => {
	const storeUnderTest = process.env.FULL_SUITE_STORE ?? join(ROOT, "scripts", "full-suite-verdict-store.py");
	const scratch = ownedTmp("release-qualification-k", { root: join(ROOT, "var", "agent-tmp"), bead: "ompkit-release-k-proof-xblfu" });
	const full = await createKFixture("qualification", "full", storeUnderTest, scratch.path);
	// Legacy/unenrolled release reader keeps the historical K-absent PASS contract.
	const nominal = JSON.parse(readFileSync(full.recordPath, "utf8"));
	delete nominal.evidence.k;
	const nominalCache = join(scratch.path, "nominal-cache");
	mkdirSync(nominalCache, { recursive: true });
	const name = full.recordPath.split("/").pop()!;
	writeFileSync(join(nominalCache, name), JSON.stringify(nominal));
	writeFileSync(join(nominalCache, name.slice(0, -5) + ".log"), readFileSync(full.recordPath.slice(0, -5) + ".log"));
	expect(await requirePassWithStore(storeUnderTest, full, { cache: nominalCache })).toEqual({ rc: 0, out: "PASS" });
	// Direct/enrolled qualification refuses that nominal PASS without required complete K.
	const refused = await requirePassWithStore(storeUnderTest, full, { cache: nominalCache, enrolled: true });
	expect(refused.rc).toBe(1);
	expect(refused.out).toContain("K_EVIDENCE_MISSING");
	// The complete enrolled proof passes.
	expect(await requirePassWithStore(storeUnderTest, full, { enrolled: true })).toEqual({ rc: 0, out: "PASS" });
	// An explicit trusted empty selection passes when no copies are owed.
	const empty = await createKFixture("qualification-empty", "empty", storeUnderTest, scratch.path);
	expect(await requirePassWithStore(storeUnderTest, empty, { enrolled: true })).toEqual({ rc: 0, out: "PASS" });
}, fixtureDeadlineS(90) * 1000);
