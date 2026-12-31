import { afterAll, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { autoUpdateAdmission, AUTO_UPDATE_REFUSAL_REASONS, type AutoUpdateAdmission, type AutoUpdateFactName, type AutoUpdateFacts } from "../../src/kit-auto-update-gate.ts";
import { runKitUpdateJob, type KitUpdateJobDependencies } from "../../src/kit-update-job.ts";
import { createJobFixture, fixtureActivation, installSymlink, sha, withPollEnv } from "./kit-update-job-fixture.ts";

const FACT_ORDER: readonly AutoUpdateFactName[] = [
	"tagMatchesVersion", "versionNewer", "platformSupported", "tupleVerified", "attestationBundleRegular", "sameDirectory",
];

const ALL_TRUE: AutoUpdateFacts = {
	tagMatchesVersion: true, versionNewer: true, platformSupported: true,
	tupleVerified: true, attestationBundleRegular: true, sameDirectory: true,
};

function factsFor(bits: number): AutoUpdateFacts {
	const facts = { ...ALL_TRUE } as Record<AutoUpdateFactName, boolean>;
	FACT_ORDER.forEach((name, index) => { facts[name] = ((bits >> (5 - index)) & 1) === 1; });
	return facts as AutoUpdateFacts;
}

test("all 64 fact combinations admit only all-true and refuse with the first false named reason", () => {
	let allowed = 0;
	for (let bits = 0; bits < 64; bits++) {
		const facts = factsFor(bits);
		const result = autoUpdateAdmission(facts);
		if (bits === 63) {
			allowed++;
			expect(result).toEqual({ allowed: true, reason: null });
		} else {
			const firstFalse = FACT_ORDER.find(name => !facts[name])!;
			expect(result).toEqual({ allowed: false, reason: AUTO_UPDATE_REFUSAL_REASONS[firstFalse] });
		}
	}
	expect(allowed).toBe(1);
});

test("every single false fact refuses with its own named reason", () => {
	for (const fact of FACT_ORDER) {
		const facts = { ...ALL_TRUE, [fact]: false } as AutoUpdateFacts;
		const result = autoUpdateAdmission(facts);
		expect(result).toEqual({ allowed: false, reason: AUTO_UPDATE_REFUSAL_REASONS[fact] });
		expect(result.reason).toBeTruthy();
	}
	expect(new Set(Object.values(AUTO_UPDATE_REFUSAL_REASONS)).size).toBe(6);
});

/** Planted weakened mutant: same policy except it forgot the same-directory obligation. */
function weakenedGate(facts: AutoUpdateFacts): AutoUpdateAdmission {
	if (!facts.tagMatchesVersion) return { allowed: false, reason: AUTO_UPDATE_REFUSAL_REASONS.tagMatchesVersion };
	if (!facts.versionNewer) return { allowed: false, reason: AUTO_UPDATE_REFUSAL_REASONS.versionNewer };
	if (!facts.platformSupported) return { allowed: false, reason: AUTO_UPDATE_REFUSAL_REASONS.platformSupported };
	if (!facts.tupleVerified) return { allowed: false, reason: AUTO_UPDATE_REFUSAL_REASONS.tupleVerified };
	if (!facts.attestationBundleRegular) return { allowed: false, reason: AUTO_UPDATE_REFUSAL_REASONS.attestationBundleRegular };
	return { allowed: true, reason: null };
}

test("planted weakened gate allows a false fact while the real gate refuses", () => {
	const facts = { ...ALL_TRUE, sameDirectory: false };
	expect(autoUpdateAdmission(facts)).toEqual({ allowed: false, reason: AUTO_UPDATE_REFUSAL_REASONS.sameDirectory });
	expect(weakenedGate(facts)).toEqual({ allowed: true, reason: null });
});

const fixture = createJobFixture();
afterAll(() => fixture.cleanup());

function writePublishedIndex(dir: string, published: string, version = "1.2.4"): void {
	writeFileSync(join(dir, "release-index.json"), JSON.stringify({ schema_version: 1, version, source_tag: `v${version}`, assets: {
		"darwin-arm64-none": { os: "darwin", arch: "arm64", libc: "none", filename: `omp-kit-v${version}-darwin-arm64-none.tar`,
			sha256: sha(published), manifest_sha256: "b".repeat(64) },
	} }));
}

function publishedGh(published = "archive", version = "1.2.4"): NonNullable<KitUpdateJobDependencies["exec"]> {
	return async argv => {
		if (argv[2] === "view") return { exit: 0, stdout: `v${version}\n`, stderr: "" };
		const dir = argv[argv.indexOf("--dir") + 1]!;
		const asset = `omp-kit-v${version}-darwin-arm64-none.tar`;
		if (!argv.includes("--clobber") && existsSync(join(dir, asset))) return { exit: 0, stdout: "", stderr: "" };
		writePublishedIndex(dir, published, version);
		writeFileSync(join(dir, asset), published);
		return { exit: 0, stdout: "", stderr: "" };
	};
}

test("job refuses a verified published release when the admission gate denies, and control allows", async () => {
	await withPollEnv("o/r", async () => {
		const value = fixture.config(); installSymlink(value.prefix, "1.2.3");
		value.pollRelease = async () => null;
		let plans = 0, applies = 0;
		const deps: KitUpdateJobDependencies = {
			...fixtureActivation,
			exec: publishedGh(),
			fetchBundle: async () => Buffer.from('{"fixture":true}\n'),
			plan: async input => { plans++; return { ...input, status: "UPDATE_AVAILABLE", exitCode: 0, provenance: "INTEGRITY_ONLY" } as never; },
			apply: async () => { applies++; return { status: "UPDATED", exitCode: 0, receiptId: "r-gate", activeVersion: "1.2.4",
				postcheck: { status: "PASS", matcher: "PASS", live: "PASS" }, provenance: "INTEGRITY_ONLY" }; },
			relink: async () => ({ ok: true, detail: "", receiptId: "plugin-r-gate", undoCommand: "omp-kit undo plugin-r-gate --yes" }),
			reconcile: async () => ({ ok: true, detail: "" }),
			notify: () => {},
		};
		const refused = await runKitUpdateJob(value, { ...deps, admission: () => ({ allowed: false, reason: "AUTO_UPDATE_TEST_DENIED" }) });
		expect(refused).toMatchObject({ status: "REFUSED", reason: "AUTO_UPDATE_TEST_DENIED", receiptId: null,
			targetVersion: "1.2.4", relink: "NOT_RUN", service: "NOT_RUN" });
		expect(plans).toBe(0);
		expect(applies).toBe(0);
		const records = readdirSync(value.stateRoot).filter(name => name.startsWith("kit-update-job-") && name.endsWith(".json"));
		expect(records.length).toBe(1);
		expect(JSON.parse(readFileSync(join(value.stateRoot, records[0]!), "utf8"))).toMatchObject({
			status: "REFUSED", reason: "AUTO_UPDATE_TEST_DENIED", targetVersion: "1.2.4",
		});
		const allowed = await runKitUpdateJob(value, deps);
		expect(allowed).toMatchObject({ status: "UPDATED", receiptId: "r-gate", activeVersion: "1.2.4", relink: "APPLIED", service: "APPLIED" });
		expect(plans).toBe(1);
		expect(applies).toBe(1);
	});
});
