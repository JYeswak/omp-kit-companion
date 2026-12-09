import { expect, test } from "bun:test";
import { generateKeyPairSync, sign } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import type { KitUpdateInput, KitUpdatePlan, KitUpdatePreview, KitUpdateResult } from "../../src/kit-update.ts";
import { binary, fixture, fixtureContractFiles, input, manifest, sha, tar } from "./kit-update-fixture.ts";
import type { FixtureContext } from "./kit-update-fixture.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

// plant-parent.sh selects the parent's kit-update.ts at run time; a static import would bypass that seam.
const moduleUnderTest = process.env["KIT_UPDATE_MODULE"] ?? resolve(import.meta.dir, "../../src/kit-update.ts");
const kitUpdate = await import(moduleUnderTest) as {
	planKitUpdate: (input: KitUpdateInput) => Promise<KitUpdatePreview>;
	applyKitUpdate: (plan: KitUpdatePlan) => Promise<KitUpdateResult>;
	kitUpdateEnvelope: (plan: KitUpdatePlan, outcome: KitUpdateResult) => { warnings?: readonly string[] };
};
const { applyKitUpdate, kitUpdateEnvelope, planKitUpdate } = kitUpdate;

const keys = generateKeyPairSync("ml-dsa-65");
const publicKeyPem = keys.publicKey.export({ type: "spki", format: "pem" }) as string;

/** RELMLDSA2: the trusted key ships inside the release the update is already running. */
function shipKey(ctx: FixtureContext): void {
	const dir = join(ctx.prefix, "releases", ctx.currentVersion, "keys");
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, "release-ml-dsa-65.pub"), publicKeyPem);
}

function signRelease(ctx: FixtureContext, bytes: Buffer): void {
	writeFileSync(`${ctx.archivePath}.sig`, sign(null, bytes, keys.privateKey));
}

/**
 * Replace the archive with a different but fully self-consistent release: a valid tar whose binary
 * carries one extra script line and whose manifest and index describe the new bytes. Only the
 * signature, which stays over the original bytes, can catch the change.
 */
function tamperArchive(ctx: FixtureContext): void {
	const executable = Buffer.concat([binary(ctx.nextVersion, ctx.platform), Buffer.from("# tampered by the fixture\n")]);
	const releaseManifest = manifest(ctx.nextVersion, executable, fixtureContractFiles());
	const archive = tar([{ name: "bin/omp-kit", bytes: executable }, ...fixtureContractFiles(),
		{ name: "release-manifest.json", bytes: releaseManifest }]);
	writeFileSync(ctx.archivePath, archive);
	// This is the fixture's own release index, whose fields under test are the two archive digests.
	const index = JSON.parse(readFileSync(ctx.indexPath, "utf8")) as {
		assets: Record<string, { sha256: string; manifest_sha256: string }>
	};
	const asset = Object.values(index.assets)[0]!;
	asset.sha256 = sha(archive);
	asset.manifest_sha256 = sha(releaseManifest);
	writeFileSync(ctx.indexPath, JSON.stringify(index));
}

async function planned(ctx: FixtureContext): Promise<KitUpdatePlan> {
	const plan = await planKitUpdate(input(ctx));
	if (!("current" in plan)) throw new Error(`plan refused: ${plan.reason}`);
	return plan;
}

test("kit-update-mldsa: a release whose shipped-key ML-DSA signature verifies activates with PQ_VERIFIED", () => fixture(async ctx => {
	shipKey(ctx);
	signRelease(ctx, readFileSync(ctx.archivePath));
	const plan = await planned(ctx);
	const result = await applyKitUpdate(plan);
	expect(result.signature).toBe("PQ_VERIFIED");
	// The fixture postcheck is a synthetic failing stand-in: activation is what this box judges.
	expect(result.status).toBe("PARTIAL");
	expect(result.activeVersion).toBe(ctx.nextVersion);
	expect(existsSync(join(ctx.prefix, "releases", ctx.nextVersion, "bin", "omp-kit"))).toBe(true);
}), fixtureDeadlineS(60) * 1000);

test("kit-update-mldsa: a tampered archive refuses SIGNATURE_INVALID before activation", () => fixture(async ctx => {
	shipKey(ctx);
	signRelease(ctx, readFileSync(ctx.archivePath));
	tamperArchive(ctx);
	const plan = await planned(ctx);
	await expect(applyKitUpdate(plan)).rejects.toThrow("SIGNATURE_INVALID");
	expect(existsSync(join(ctx.prefix, "releases", ctx.nextVersion))).toBe(false);
	expect(readlinkSync(join(ctx.prefix, "bin", "omp-kit"))).toBe(`../releases/${ctx.currentVersion}/bin/omp-kit`);
}), fixtureDeadlineS(60) * 1000);

test("kit-update-mldsa: a release with no signature activates and warns UNSIGNED_PQ", () => fixture(async ctx => {
	shipKey(ctx);
	const plan = await planned(ctx);
	const result = await applyKitUpdate(plan);
	expect(result.signature).toBe("UNSIGNED_PQ");
	expect(result.activeVersion).toBe(ctx.nextVersion);
	const envelope = kitUpdateEnvelope(plan, result);
	expect((envelope.warnings ?? []).join(" ")).toContain("UNSIGNED_PQ");
}), fixtureDeadlineS(60) * 1000);
