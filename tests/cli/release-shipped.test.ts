import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import type { InstalledExerciseInput, InstalledExerciseReport, ReleaseCreditEntry, ReleaseCreditReport, ReleaseShippedInput, ReleaseShippedReport } from "../../src/release-ready.ts";

// SHIPPED1 (ompkit-zum7i.274.1): a release is judged SHIPPED from what GitHub
// reports about it and from the inventory it publishes, never from a tag or from
// `gh release view` answering at all. The specifier is selected at runtime by
// scripts/plant-parent.sh (RELEASE_MOD) so the parent module can be exercised;
// a static import cannot be pointed at another copy.
type ShippedModule = { inspectReleaseShipped?: (input: ReleaseShippedInput) => ReleaseShippedReport };
const MODULE = process.env.RELEASE_MOD ?? resolve(import.meta.dir, "../../src/release-ready.ts");
const module = await import(MODULE) as ShippedModule;
function shipped(input: ReleaseShippedInput): ReleaseShippedReport {
	const inspect = module.inspectReleaseShipped;
	if (!inspect) throw new Error(`SHIPPED1: ${MODULE} exposes no inspectReleaseShipped (the parent module)`);
	return inspect(input);
}

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const VERSION = "0.2.99";
const TAG = `v${VERSION}`;
const INDEX = "release-index.json", SUMS = "SHA256SUMS", BUNDLE = ".sigstore.json";
const PLATFORMS = ["darwin-arm64-none", "linux-arm64-gnu", "linux-x64-gnu"];
const archive = (platform: string) => `omp-kit-${TAG}-${platform}.tar.gz`;
const bytes = new Map(PLATFORMS.map((platform, index) => [archive(platform), sha256(`archive ${index}`)]));
const indexText = JSON.stringify({
	schema_version: 1, version: VERSION, source_tag: TAG,
	assets: Object.fromEntries(PLATFORMS.map(platform => {
		const [os, arch, libc] = platform.split("-");
		return [platform, { os, arch, libc, filename: archive(platform), sha256: bytes.get(archive(platform)), manifest_sha256: sha256(`manifest ${platform}`) }];
	})),
});
const sum = (name: string) => name === INDEX ? sha256(indexText) : bytes.get(name) ?? sha256(name);
const checksummed = [INDEX, ...PLATFORMS.map(archive)];
const names = [SUMS, ...checksummed, ...PLATFORMS.map(platform => `${archive(platform)}${BUNDLE}`)];
const checksums = checksummed.map(name => `${sum(name)}  ${name}`).join("\n") + "\n";
const digest = (name: string) => `sha256:${sum(name)}`;
function release(over: Record<string, unknown> = {}) {
	return { tagName: TAG, isDraft: false, isPrerelease: false, assets: names.map(name => ({ name, size: 100, digest: digest(name) })), ...over };
}
type Overrides = { release?: unknown; index?: unknown; checksums?: unknown };
const report = (over: Overrides = {}) => shipped({ release: release(), index: indexText, checksums, ...over } as ReleaseShippedInput);
function failed(over: Overrides) {
	const result = report(over);
	expect(result.status, result.line).toBe("NOT-SHIPPED");
	return result.checks.filter(check => !check.ok).map(check => `${check.name}: ${check.detail}`).join("; ");
}

test("FIELD: a stable release whose published digests equal its own inventory is SHIPPED", () => {
	const result = report();
	expect(result).toMatchObject({ status: "SHIPPED", tag: TAG, version: VERSION });
	expect(result.line).toBe(`SHIPPED tag=${TAG} version=${VERSION}`);
	expect(result.checks.map(check => [check.name, check.ok])).toEqual([
		["release-index", true], ["release-published", true], ["release-tag", true], ["release-assets", true], ["release-digests", true],
	]);
});

test("FIELD: a tag or an empty release readback is not a shipped release", () => {
	expect(failed({ release: { tagName: TAG, isDraft: true, isPrerelease: false, assets: [] } })).toContain("release-published: draft");
	expect(failed({ release: { tagName: TAG, isDraft: false, isPrerelease: true, assets: [] } })).toContain("release-published: prerelease");
	expect(failed({ release: null })).toContain("release-published: readback is not an object");
	expect(failed({ release: release({ tagName: "" }) })).toContain("release-tag");
	expect(failed({ release: release({ tagName: "v0.2.98" }) })).toContain(`readback names v0.2.98, index states ${TAG}`);
});

test("FIELD: every archive, bundle, index and checksum the release must carry has to be there", () => {
	const asset = (name: string) => release().assets.filter(row => row.name !== name);
	const missing = archive("linux-x64-gnu");
	expect(failed({ release: release({ assets: asset(missing) }) })).toContain(`release-assets: missing ${missing}`);
	const bundle = `${archive("darwin-arm64-none")}${BUNDLE}`;
	expect(failed({ release: release({ assets: asset(bundle) }) })).toContain(`release-assets: missing ${bundle}`);
	expect(failed({ release: release({ assets: [...release().assets, { name: "notes.txt", size: 1, digest: digest(SUMS) }] }) }))
		.toContain("release-assets: unexpected notes.txt");
	expect(failed({ release: release({ assets: [...release().assets, release().assets[0]] }) })).toContain(`release-assets: duplicated ${SUMS}`);
	expect(failed({ release: release({ assets: null }) })).toContain("release-assets: release assets are not an array");
});

test("FIELD: a published asset whose bytes differ from the release's SHA256SUMS is NOT-SHIPPED", () => {
	const tampered = archive("linux-arm64-gnu");
	const swap = (value: unknown) => release({ assets: release().assets.map(row => row.name === tampered ? { ...row, digest: value } : row) });
	expect(failed({ release: swap(`sha256:${"0".repeat(64)}`) })).toContain(`${tampered}: published digest ${"0".repeat(64)}, SHA256SUMS states ${bytes.get(tampered)}`);
	expect(failed({ release: swap(null) })).toContain(`${tampered}: published digest is not sha256:<64 hex>`);
});

test("FIELD: SHA256SUMS must cover exactly the shipped inventory and agree with the release index", () => {
	const uncovered = archive("darwin-arm64-none");
	expect(failed({ checksums: checksums.split("\n").filter(line => !line.endsWith(uncovered)).join("\n") }))
		.toContain(`release-digests: SHA256SUMS does not cover ${uncovered}`);
	expect(failed({ checksums: `${checksums}${"0".repeat(64)}  stray.txt\n` })).toContain("release-digests: SHA256SUMS covers unshipped stray.txt");
	expect(failed({ checksums: checksums.replace(`${bytes.get(uncovered)}  ${uncovered}`, `${"1".repeat(64)}  ${uncovered}`) }))
		.toContain(`${uncovered}: release-index.json states ${bytes.get(uncovered)}, SHA256SUMS states ${"1".repeat(64)}`);
	expect(failed({ checksums: `${checksums}${sum(uncovered)}  ${uncovered}\n` })).toContain(`duplicate row: ${uncovered}`);
	expect(failed({ checksums: `${checksums}not a checksum row\n` })).toContain("malformed row: not a checksum row");
});

test("FIELD: an unreadable release index is NOT-SHIPPED and states why", () => {
	expect(failed({ index: "{" })).toContain("release-index: INVALID_RELEASE_INDEX");
	const duplicate = indexText.replace(`"assets":{`, `"assets":{"darwin-arm64-none":{"os":"darwin","arch":"arm64","libc":"none","filename":"a.tar.gz","sha256":"${"0".repeat(64)}","manifest_sha256":"${"0".repeat(64)}"},`);
	expect(failed({ index: duplicate })).toContain("DUPLICATE_ASSET");
	expect(failed({ index: indexText.replace(VERSION, "0.2.98") })).toContain("INVALID_RELEASE_INDEX");
});

// SHIP1-EXERCISE (ompkit-zum7i.274.2): an installed release counts as shipped only
// after one of its own features ran from that exact binary and produced its own
// performed result. A version banner or a landed commit earns nothing.
type ExerciseModule = { inspectInstalledExercise?: (input: InstalledExerciseInput) => InstalledExerciseReport };
const INSTALLED = { version: VERSION, binary: `/opt/omp-kit/releases/${VERSION}/bin/omp-kit` };
const envelope = (over: Record<string, unknown> = {}) => JSON.stringify({
	ok: true, tool_version: VERSION,
	data: { overall: "OK", scope: "rules", status: "OK" },
	meta: { schema_version: "1", verification: "PERFORMED" },
	warnings: [], commands: [], errors: [], ...over,
});
const featureRun = (over: Record<string, unknown> = {}) => ({
	binary: INSTALLED.binary, command: "omp-kit doctor --scope rules --json", exitCode: 0, stdout: envelope(), stderr: "", ...over,
});
function exercised(input: InstalledExerciseInput): InstalledExerciseReport {
	const inspect = (module as ExerciseModule).inspectInstalledExercise;
	if (!inspect) throw new Error(`SHIP1-EXERCISE: ${MODULE} exposes no inspectInstalledExercise (the parent module)`);
	return inspect(input);
}
type ExerciseOverrides = { installed?: unknown; run?: unknown };
const exercise = (over: ExerciseOverrides = {}) => exercised({ installed: INSTALLED, run: featureRun(), ...over } as InstalledExerciseInput);
function unexercised(over: ExerciseOverrides) {
	const result = exercise(over);
	expect(result.status, result.line).toBe("NOT-EXERCISED");
	return result.checks.filter(check => !check.ok).map(check => `${check.name}: ${check.detail}`).join("; ");
}

test("EXERCISE: a feature performed by the installed binary at the installed version is EXERCISED", () => {
	const result = exercise();
	expect(result).toMatchObject({ status: "EXERCISED", version: VERSION, command: "omp-kit doctor --scope rules --json" });
	expect(result.line).toBe(`EXERCISED version=${VERSION} command=omp-kit doctor --scope rules --json`);
	expect(result.checks.map(check => [check.name, check.ok])).toEqual([
		["installed-release", true], ["feature-ran", true], ["feature-binary", true], ["feature-exit", true], ["feature-readback", true],
	]);
});

test("EXERCISE: a version banner, a landed commit or another binary earns nothing", () => {
	expect(unexercised({ installed: null })).toContain("installed-release: no release was installed");
	expect(unexercised({ installed: { version: VERSION, binary: "" } })).toContain("installed-release: the receipt names no installed binary");
	expect(unexercised({ run: null })).toContain("feature-ran: no feature command was run against the installed release");
	expect(unexercised({ run: featureRun({ binary: "/usr/local/bin/omp-kit" }) })).toContain(`feature-binary: ran /usr/local/bin/omp-kit, not the installed ${INSTALLED.binary}`);
	expect(unexercised({ run: featureRun({ stdout: `${VERSION}\n` }) })).toContain("feature-readback: stdout is not the kit's JSON envelope");
	expect(unexercised({ run: featureRun({ stdout: JSON.stringify({ tool_version: VERSION }) }) })).toContain("feature-readback: the producer did not succeed");
});

test("EXERCISE: the readback must be performed, versioned and OK", () => {
	expect(unexercised({ run: featureRun({ exitCode: null }) })).toContain("feature-exit: exit null");
	expect(unexercised({ run: featureRun({ exitCode: 1 }) })).toContain("feature-exit: exit 1");
	expect(unexercised({ run: featureRun({ stdout: envelope({ ok: false }) }) })).toContain("feature-readback: the producer did not succeed");
	expect(unexercised({ run: featureRun({ stdout: envelope({ meta: { schema_version: "1", verification: "NOT_RUN" } }) }) }))
		.toContain("feature-readback: verification is NOT_RUN, not PERFORMED");
	expect(unexercised({ run: featureRun({ stdout: envelope({ tool_version: "0.2.98" }) }) }))
		.toContain(`feature-readback: the readback names 0.2.98, the receipt installed ${VERSION}`);
	expect(unexercised({ run: featureRun({ stdout: envelope({ data: { overall: "FINDINGS" } }) }) }))
		.toContain("feature-readback: the feature reports overall FINDINGS");
	expect(unexercised({ run: featureRun({ stdout: "[]" }) })).toContain("feature-readback: stdout is not a JSON object");
});

// SHIP1-CREDIT (ompkit-zum7i.274.3): the delivery counter credits only shipped
// outcomes. A receipt increments `shipped` only when its release is SHIPPED and
// EXERCISED at one version; a landed commit, a version banner, a published but
// unexercised release, or another version counts zero.
type CreditModule = { creditShippedReleases?: (entries: ReleaseCreditEntry[]) => ReleaseCreditReport };
function credit(entries: ReleaseCreditEntry[]): ReleaseCreditReport {
	const count = (module as CreditModule).creditShippedReleases;
	if (!count) throw new Error(`SHIP1-CREDIT: ${MODULE} exposes no creditShippedReleases (the parent module)`);
	return count(entries);
}
const LANDED = "325012dda4913c7af06cd8ac1c4f3ce9cb8ef630";
const published = (): ReleaseShippedInput => ({ release: release(), index: indexText, checksums });
const entry = (over: Partial<ReleaseCreditEntry> = {}): ReleaseCreditEntry =>
	({ landed: LANDED, shipped: published(), exercise: { installed: INSTALLED, run: featureRun() }, ...over });

test("CREDIT: a published release exercised from its own installed binary counts one shipped", () => {
	const result = credit([entry()]);
	expect(result).toMatchObject({ shipped: 1, checked: 1 });
	expect(result.line).toBe("CREDITED shipped=1 checked=1");
	const [receipt] = result.entries;
	expect(receipt).toMatchObject({ status: "CREDITED", commit: LANDED, version: VERSION });
	expect(receipt.line).toBe(`CREDITED landed=${LANDED} version=${VERSION}`);
	expect(receipt.checks.map(check => [check.name, check.ok])).toEqual([
		["published", true], ["exercised", true], ["same-release", true],
	]);
});

test("CREDIT: a landed commit or a version banner earns zero", () => {
	const landedOnly = credit([entry({ shipped: null, exercise: null })]);
	expect(landedOnly).toMatchObject({ shipped: 0, checked: 1 });
	expect(landedOnly.line).toBe("NOT-CREDITED shipped=0 checked=1");
	expect(landedOnly.entries[0]!.line).toContain("published: no release was published");
	expect(landedOnly.entries[0]!.line).toContain("exercised: no installed release was exercised");
	const banner = credit([entry({ exercise: { installed: INSTALLED, run: featureRun({ stdout: `${VERSION}\n` }) } })]);
	expect(banner.shipped).toBe(0);
	expect(banner.entries[0]!.line).toContain("exercised: NOT-EXERCISED");
	expect(banner.entries[0]!.line).toContain("feature-readback: stdout is not the kit's JSON envelope");
});

test("CREDIT: a published release that was never exercised earns zero", () => {
	const result = credit([entry({ exercise: null })]);
	expect(result.shipped).toBe(0);
	expect(result.entries[0]!.line).toContain("exercised: no installed release was exercised");
	const unshipped = credit([entry({ shipped: { release: release({ isDraft: true }), index: indexText, checksums } })]);
	expect(unshipped.shipped).toBe(0);
	expect(unshipped.entries[0]!.line).toContain("published: NOT-SHIPPED");
	expect(unshipped.entries[0]!.line).toContain("release-published: draft");
});

test("CREDIT: a release exercised at another version is not the published one", () => {
	const other = { installed: { version: "0.2.98", binary: "/opt/omp-kit/releases/0.2.98/bin/omp-kit" },
		run: featureRun({ binary: "/opt/omp-kit/releases/0.2.98/bin/omp-kit", stdout: envelope({ tool_version: "0.2.98" }) }) };
	const result = credit([entry({ exercise: other })]);
	expect(result.shipped).toBe(0);
	expect(result.entries[0]!.version).toBe(VERSION);
	expect(result.entries[0]!.line).toContain(`same-release: published ${VERSION}, exercised 0.2.98`);
});

test("CREDIT: the counter sums only credited receipts and an empty list credits nothing", () => {
	const result = credit([entry(), entry({ shipped: null, exercise: null }), entry({ exercise: null })]);
	expect(result).toMatchObject({ shipped: 1, checked: 3 });
	expect(result.line).toBe("CREDITED shipped=1 checked=3");
	expect(result.entries.map(receipt => receipt.status)).toEqual(["CREDITED", "NOT-CREDITED", "NOT-CREDITED"]);
	const empty = credit([]);
	expect(empty).toMatchObject({ shipped: 0, checked: 0 });
	expect(empty.line).toBe("NOT-CREDITED shipped=0 checked=0");
});
