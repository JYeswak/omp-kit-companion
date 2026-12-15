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
			profiles: ["claude"], workDir: "/tmp/integrations-work", ...(workDirBasis === undefined ? {} : { workDirBasis }) });
	} catch (error) {
		if (error instanceof IntegrationsInputError) return error;
		throw error;
	}
	throw new Error("expected the /tmp work dir to be refused");
}

/** The claim the refusal must carry: the fallback that moved the work dir, its cause, and the remedy. */
const actionable = (message: string) =>
	message.includes("scratch basis: moved-off-copy-hostile=/tmp") && message.includes("copy-hostile") && message.includes("set TMPDIR");

test("control: a copy-hostile preferred root names the fallback and its remedy, while a local root proceeds", async () => {
	const copyHostile = (root: string) => root === NFS_ROOT;
	const nfs = integrationsWorkRoot(NFS_ROOT, { hostile: copyHostile, fallbacks: ["/tmp"] });
	expect("refusal" in nfs).toBe(true);
	expect("refusal" in nfs ? nfs.refusal : "").toContain("copy-hostile");
	expect("refusal" in nfs ? nfs.refusal : "").toContain("set TMPDIR");

	const local = integrationsWorkRoot("/opt/local-scratch", { hostile: copyHostile });
	expect(local).toEqual({ root: "/opt/local-scratch", basis: "preferred=copy-ok" });

	// A copy-friendly preferred root inside /tmp is still refused by the integrations guard, so the chooser moves it.
	const tmpPreferred = integrationsWorkRoot("/tmp/omp-kit", { hostile: copyHostile });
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

	const refused = await tmpRefusal("moved-off-copy-hostile=/tmp");
	expect(refused.code).toBe("INVALID_INTEGRATIONS_SELECTION");
	expect(refused.message).toContain("scratch basis: moved-off-copy-hostile=/tmp");
	expect(refused.message).toContain("copy-hostile");
	expect(refused.message).toContain("set TMPDIR");
	expect(actionable(refused.message)).toBe(true);
});

test("planted negative: dropping the basis leaves the old /tmp-only message that fails the same assertion", async () => {
	const old = "Integration work dir must be outside /tmp and /private/tmp on macOS";
	expect(actionable(old)).toBe(false);

	const withBasis = await tmpRefusal("moved-off-copy-hostile=/tmp");
	expect(actionable(withBasis.message)).toBe(true);

	const withoutBasis = await tmpRefusal();
	expect(actionable(withoutBasis.message)).toBe(false);
	expect(withoutBasis.message).toContain("set TMPDIR");

	// A basis that is not a copy-hostile fallback must not claim the ovnfs cause.
	for (const basis of ["explicit", "preferred=copy-ok"]) {
		const other = await tmpRefusal(basis);
		expect(other.message).toContain(`scratch basis: ${basis}`);
		expect(other.message).not.toContain("copy-hostile");
		expect(other.message).toContain("set TMPDIR");
	}
});
