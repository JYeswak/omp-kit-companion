import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "./kitlib/tmp.ts";
import { CANARY_SCHEMA, canaryReceiptPath, readCanaryPass, writeCanaryPass, type KitCanaryObservation } from "./kit-release-canary.ts";

const VERSION = "0.2.199";
const MANIFEST = "a".repeat(64);
const BUNDLE = "b".repeat(64);

function observation(over: Partial<KitCanaryObservation> = {}): KitCanaryObservation {
	return { pid: 4242, processStart: "start", activationId: "act-1", activatedAtMs: 1_000,
		version: VERSION, manifestSha256: MANIFEST, bundleSha256: BUNDLE, journalSha256: "c".repeat(64), ...over };
}

function scratch() {
	const tmp = ownedTmp("kit-canary-receipt");
	return { root: tmp.path, cleanup: tmp.cleanup };
}

describe("canary receipt", () => {
	test("a written pass is readable for the exact release and bytes, and is private 0600", () => {
		const s = scratch();
		try {
			const written = writeCanaryPass(s.root, VERSION, observation(), 5_000);
			expect(written).toMatchObject({ schema: CANARY_SCHEMA, verdict: "pass", version: VERSION, manifestSha256: MANIFEST });
			const read = readCanaryPass(s.root, VERSION, MANIFEST, BUNDLE);
			expect(read).toEqual(written);
			const path = canaryReceiptPath(s.root, VERSION);
			expect(statSync(path).mode & 0o777).toBe(0o600);
			expect(JSON.parse(readFileSync(path, "utf8")).verdict).toBe("pass");
		} finally { s.cleanup(); }
	});

	test("absent receipt is a refusal, not an assumption: no canary means no pass", () => {
		const s = scratch();
		try {
			expect(readCanaryPass(s.root, VERSION, MANIFEST, BUNDLE)).toBeNull();
		} finally { s.cleanup(); }
	});

	test("planted: a pass for one release is never a pass for another version", () => {
		const s = scratch();
		try {
			writeCanaryPass(s.root, VERSION, observation());
			expect(readCanaryPass(s.root, "0.2.198", MANIFEST, BUNDLE)).toBeNull();
		} finally { s.cleanup(); }
	});

	test("planted: different manifest or bundle bytes refuse the pass (a rebuilt release is not the canaried one)", () => {
		const s = scratch();
		try {
			writeCanaryPass(s.root, VERSION, observation());
			expect(readCanaryPass(s.root, VERSION, "d".repeat(64), BUNDLE)).toBeNull();
			expect(readCanaryPass(s.root, VERSION, MANIFEST, "e".repeat(64))).toBeNull();
		} finally { s.cleanup(); }
	});

	test("planted: malformed, foreign-schema, non-pass and future-dated receipts are all refusals", () => {
		const s = scratch();
		try {
			const dir = join(s.root, "omp-kit", "canary");
			mkdirSync(dir, { recursive: true });
			const path = canaryReceiptPath(s.root, VERSION);
			const good = { schema: CANARY_SCHEMA, verdict: "pass", version: VERSION, manifestSha256: MANIFEST,
				bundleSha256: BUNDLE, activationId: "act", activatedAtMs: 1, passedAtMs: 2 };
			for (const bad of [
				"{not json",
				JSON.stringify({ ...good, schema: 99 }),
				JSON.stringify({ ...good, verdict: "fail" }),
				JSON.stringify({ ...good, version: "0.2.198" }),
				JSON.stringify({ ...good, activatedAtMs: 5, passedAtMs: 1 }),
				JSON.stringify({ ...good, activationId: 7 }),
				"[]",
			]) {
				writeFileSync(path, bad);
				expect(readCanaryPass(s.root, VERSION, MANIFEST, BUNDLE), bad).toBeNull();
			}
		} finally { s.cleanup(); }
	});

	test("writeCanaryPass refuses an observation that names a different release", () => {
		const s = scratch();
		try {
			expect(() => writeCanaryPass(s.root, VERSION, observation({ version: "0.2.198" }))).toThrow("KIT_CANARY_IDENTITY_INVALID");
			expect(existsSync(canaryReceiptPath(s.root, VERSION))).toBe(false);
		} finally { s.cleanup(); }
	});

	test("canaryReceiptPath accepts only X.Y.Z, so a path-shaped version cannot escape the directory", () => {
		const s = scratch();
		try {
			expect(() => canaryReceiptPath(s.root, "../evil")).toThrow("KIT_CANARY_IDENTITY_INVALID");
			expect(() => canaryReceiptPath(s.root, "1.2")).toThrow("KIT_CANARY_IDENTITY_INVALID");
		} finally { s.cleanup(); }
	});

	test("planted: an older observation never replaces a newer pass, and a newer one does", () => {
		const s = scratch();
		try {
			const newer = writeCanaryPass(s.root, VERSION, observation({ activationId: "act-new" }), 9_000);
			const older = writeCanaryPass(s.root, VERSION, observation({ activationId: "act-old" }), 1_000);
			expect(older.activationId).toBe("act-new");
			expect(readCanaryPass(s.root, VERSION, MANIFEST, BUNDLE)).toMatchObject({ activationId: "act-new", passedAtMs: 9_000 });
			const newest = writeCanaryPass(s.root, VERSION, observation({ activationId: "act-newest" }), 10_000);
			expect(newest.activationId).toBe("act-newest");
			expect(readCanaryPass(s.root, VERSION, MANIFEST, BUNDLE)).toMatchObject({ activationId: "act-newest", passedAtMs: 10_000 });
			expect(newer.passedAtMs).toBe(9_000);
		} finally { s.cleanup(); }
	});
});