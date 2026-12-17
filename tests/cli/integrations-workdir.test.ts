/** INTEGNFS1 (ompkit-75xse): the integrations work root names a copy-hostile fallback and its remedy.
 *
 * The preferred scratch root on the ovnfs mount is copy-hostile, localScratchRoot falls back to /tmp,
 * and runIntegrations refuses /tmp with a message the operator cannot act on. These cases call the
 * chooser and the refusal with both a copy-hostile and a local root, and plant the old /tmp-only text
 * so the assertion cannot pass vacuously.
 */
import { expect, test } from "bun:test";
import { statSync } from "node:fs";
import { IntegrationsInputError, runIntegrations } from "../../src/integrations.ts";
import { integrationsWorkRoot } from "../../src/kitlib/tmp.ts";

const NFS_ROOT = "/Users/josh/checkouts/example/var/agent-tmp/wd-nfs";

/** The refusal runIntegrations throws for a work dir under /tmp, with the given scratch basis. */
async function tmpRefusal(workDirBasis?: string): Promise<IntegrationsInputError> {
	try {
		await runIntegrations({ root: "/nonexistent-release", home: "/nonexistent-home",
			profiles: ["claude"], workDir: "/tmp/integrations-work", ...(workDirBasis === undefined ? {} : { workDirBasis }) }); // tempsafe: the /tmp work-dir refusal is the behaviour under test
	} catch (error) {
		if (error instanceof IntegrationsInputError) return error;
		throw error;
	}
	throw new Error("expected the /tmp work dir to be refused");
}

/** The claim a refusal must carry when a copy-hostile root moved the work dir: the cause and the remedy. */
const actionable = (message: string) => message.includes("copy-hostile") && message.includes("set TMPDIR");

test("control: a copy-hostile preferred root names the fallback and its remedy, while a local root proceeds", () => {
	const copyHostile = (root: string) => root === NFS_ROOT;
	const nfs = integrationsWorkRoot(NFS_ROOT, { hostile: copyHostile, fallbacks: ["/tmp"] });
	expect("refusal" in nfs).toBe(true);
	expect("refusal" in nfs ? nfs.refusal : "").toContain("copy-hostile");
	expect("refusal" in nfs ? nfs.refusal : "").toContain("set TMPDIR");
	expect(actionable("refusal" in nfs ? nfs.refusal : "")).toBe(true);

	const local = integrationsWorkRoot("/opt/local-scratch", { hostile: copyHostile });
	expect(local).toEqual({ root: "/opt/local-scratch", basis: "preferred=copy-ok" });

	// A copy-friendly preferred root inside /tmp is still refused by the integrations guard, so the chooser moves it.
	const tmpPreferred = integrationsWorkRoot("/tmp/omp-kit", { hostile: copyHostile }); // tempsafe: a /tmp preferred root is the input under test
	if (statSync("/var/tmp").isDirectory()) {
		expect(tmpPreferred).toEqual({ root: "/var/tmp", basis: "moved-off-copy-hostile=/var/tmp" });
	} else {
		expect("refusal" in tmpPreferred ? tmpPreferred.refusal : "").toContain("inside /tmp");
	}

	const fallback = integrationsWorkRoot(NFS_ROOT, { hostile: copyHostile });
	if (statSync("/var/tmp").isDirectory()) {
		expect(fallback).toEqual({ root: "/var/tmp", basis: "moved-off-copy-hostile=/var/tmp" });
	} else {
		expect("refusal" in fallback).toBe(true);
	}
});

test("planted negative: the old /tmp-only message fails the same assertion the chooser refusal passes", () => {
	const old = "Integration work dir must be outside /tmp and /private/tmp on macOS";
	expect(actionable(old)).toBe(false);
	const nfs = integrationsWorkRoot(NFS_ROOT, { hostile: (root) => root === NFS_ROOT, fallbacks: ["/tmp"] });
	expect(actionable("refusal" in nfs ? nfs.refusal : "")).toBe(true);
	// A refusal that loses the cause fails it too, so the assertion is not satisfied by the remedy alone.
	expect(actionable("the work dir is outside /tmp; set TMPDIR to a local directory")).toBe(false);
});

// The /tmp work-dir guard is darwin-only; the chooser cases above cover every platform.
test.skipIf(process.platform !== "darwin")("darwin: the /tmp refusal names the basis and never invents a copy-hostile cause", async () => {
	const refused = await tmpRefusal("moved-off-copy-hostile=/tmp");
	expect(refused.code).toBe("INVALID_INTEGRATIONS_SELECTION");
	expect(refused.message).toContain("scratch basis: moved-off-copy-hostile=/tmp");
	expect(refused.message).toContain("copy-hostile");
	expect(refused.message).toContain("set TMPDIR");

	const withoutBasis = await tmpRefusal();
	expect(withoutBasis.message).not.toContain("copy-hostile");
	expect(withoutBasis.message).toContain("set TMPDIR");

	for (const basis of ["explicit", "preferred=copy-ok"]) {
		const other = await tmpRefusal(basis);
		expect(other.message).toContain(`scratch basis: ${basis}`);
		expect(other.message).not.toContain("copy-hostile");
		expect(other.message).toContain("set TMPDIR");
	}
});
