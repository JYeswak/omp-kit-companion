import { afterAll, beforeAll, expect, test } from "bun:test";
import { generateKeyPairSync, sign } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { releaseSigningKey } from "../../scripts/package-release.ts";
import { run as runBounded } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

// scripts/plant-parent.sh points VERIFY_RELEASE_MODULE at the parent's verify-release.ts.
const verifier = process.env["VERIFY_RELEASE_MODULE"] ?? resolve(import.meta.dir, "../../scripts/verify-release.ts");
const pem = (key: KeyObject, type: "spki" | "pkcs8"): string => key.export({ type, format: "pem" }) as string;

const tmp = ownedTmp("release-mldsa");
const dir = tmp.path;
const payload = Buffer.from("omp-kit release archive bytes");
const ml = generateKeyPairSync("ml-dsa-65");
const otherMl = generateKeyPairSync("ml-dsa-65");
const ed = generateKeyPairSync("ed25519");
const ec = generateKeyPairSync("ec", { namedCurve: "P-256" });
const files: Record<string, string> = {};

beforeAll(() => {
	const put = (name: string, bytes: Buffer | string): string => {
		const path = join(dir, name);
		writeFileSync(path, bytes);
		files[name] = path;
		return path;
	};
	put("archive.tar", payload);
	put("archive.tampered.tar", Buffer.concat([payload, Buffer.from("!")]));
	put("ml.pub", pem(ml.publicKey, "spki"));
	put("other-ml.pub", pem(otherMl.publicKey, "spki"));
	put("ed.pub", pem(ed.publicKey, "spki"));
	put("ec.pub", pem(ec.publicKey, "spki"));
	put("ml.sig", sign(null, payload, releaseSigningKey(pem(ml.privateKey, "pkcs8"))));
	put("ed.sig", sign(null, payload, releaseSigningKey(pem(ed.privateKey, "pkcs8"))));
});
afterAll(() => { tmp.cleanup(); });

const verify = async (pub: string, file: string, sig: string) => {
	const done = await runBounded([process.execPath, "run", "--no-env-file", "--config=/dev/null", verifier,
		"--pubkey", files[pub]!, "--file", files[file]!, "--sig", files[sig]!], { deadline_s: fixtureDeadlineS(10) });
	return { rc: done.rc, out: new TextDecoder().decode(done.stdout), err: new TextDecoder().decode(done.stderr) };
};

test("release-mldsa: a 3309-byte ML-DSA-65 signature verifies under its public key", async () => {
	expect(files["ml.sig"] && Bun.file(files["ml.sig"]).size).toBe(3309);
	const result = await verify("ml.pub", "archive.tar", "ml.sig");
	expect({ rc: result.rc, out: result.out.startsWith("VERIFY=ok file=") }).toEqual({ rc: 0, out: true });
});

test("release-mldsa: a changed archive byte fails the ML-DSA-65 check", async () => {
	const result = await verify("ml.pub", "archive.tampered.tar", "ml.sig");
	expect(result.rc).toBe(1);
	expect(result.err).toContain("SIGNATURE_MISMATCH");
});

test("release-mldsa: another ML-DSA-65 key does not verify the signature", async () => {
	const result = await verify("other-ml.pub", "archive.tar", "ml.sig");
	expect(result.rc).toBe(1);
	expect(result.err).toContain("SIGNATURE_MISMATCH");
});

test("release-mldsa: a signature of the other scheme never verifies under the key", async () => {
	for (const [pub, sig] of [["ml.pub", "ed.sig"], ["ed.pub", "ml.sig"]] as const) {
		const result = await verify(pub, "archive.tar", sig);
		expect({ pub, sig, rc: result.rc, err: result.err.includes("SIGNATURE_MISMATCH") }).toEqual({ pub, sig, rc: 1, err: true });
	}
});

test("release-mldsa: Ed25519 releases still verify and unsupported key types are refused", async () => {
	expect((await verify("ed.pub", "archive.tar", "ed.sig")).rc).toBe(0);
	const refused = await verify("ec.pub", "archive.tar", "ed.sig");
	expect(refused.rc).toBe(1);
	expect(refused.err).toContain("INVALID_PUBKEY");
});

test("release-mldsa: the packager accepts ML-DSA-65 and Ed25519 signing keys and refuses others", async () => {
	expect(releaseSigningKey(pem(ml.privateKey, "pkcs8")).asymmetricKeyType).toBe("ml-dsa-65");
	expect(releaseSigningKey(pem(ed.privateKey, "pkcs8")).asymmetricKeyType).toBe("ed25519");
	expect(() => releaseSigningKey(pem(ec.privateKey, "pkcs8"))).toThrow("INVALID_SIGNING_KEY");
	expect(() => releaseSigningKey("not a pem")).toThrow("INVALID_SIGNING_KEY");
});
