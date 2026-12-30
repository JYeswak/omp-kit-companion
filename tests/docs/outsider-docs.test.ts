import { afterAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { runFixture } from "../cli/fixture-process.ts";
import { fixtureDeadlineS } from "../cli/fixture-process.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";

afterAll(cleanupAllOwnedTmp);

const REPO_ROOT = resolve(import.meta.dir, "../..");
const decoder = new TextDecoder();

type PublicDocs = { readme: string; setup: string; install: string; usage: string };

/** The public clean-room checks: every required instruction is discoverable in the shipped docs and help. */
function checkOutsiderDocs(docs: PublicDocs, commitHelp: string): string[] {
	const findings: string[] = [];
	const all = [docs.readme, docs.setup, docs.install, docs.usage].join("\n").replace(/\s+/g, " ");
	commitHelp = commitHelp.replace(/\s+/g, " ");
	const has = (text: string, needle: string) => text.includes(needle);
	const missing = (label: string, text: string, needles: readonly string[]) => {
		const absent = needles.filter((needle) => !has(text, needle));
		if (absent.length > 0) findings.push(`${label}: missing ${absent.join(", ")}`);
	};

	if (has(commitHelp, "UNKNOWN_TOPIC") || has(commitHelp, "Unknown help topic")) {
		findings.push("commit topic: help command refuses the commit topic");
	} else {
		missing("commit topic", commitHelp, ["git commit", "[test]", "Bead:", "Deploy-Step:"]);
	}
	if (!has(all, "omp-kit help commit")) findings.push("commit topic: public docs do not point to `omp-kit help commit`");

	missing("project add", all, ["project add", "absolute canonical path", "OMP_KIT_RESPAWN_SEAT", "respawnSeat", "standalone", ".omp/fleet.json", "no seats"]);
	missing("published update", all, ["update --plan", "update --apply", "--yes", "consent", "--version", "--index", "--archive", "local", "published release"]);
	missing("SHA256SUMS", all, ["SHA256SUMS"]);
	if (!has(all, "shasum -a 256 -c") && !has(all, "sha256sum -c")) findings.push("SHA256SUMS: missing checksum verification command");
	const normalized = (text: string) => text.replace(/\s+/g, " ");
	missing("release-pinned installer", normalized(docs.install), ["installer/get.sh", "sh -s --", "releases/latest"]);
	missing("release-pinned installer", normalized(docs.readme), ["installer/get.sh", "sh -s --", "releases/latest"]);
	return findings;
}

function completeFixture(): { docs: PublicDocs; commitHelp: string } {
	const readme = [
		"Manual project add uses `project add`. A standalone project mints no seats; it writes .omp/fleet.json.",
		"`update --plan` and `update --apply --yes` need explicit consent; published release or local --version --index --archive.",
		"Verify SHA256SUMS with shasum -a 256 -c - or sha256sum -c -.",
		"Use `omp-kit help commit` after installer/get.sh resolves releases/latest and passes the tag with sh -s --.",
	].join("\n");
	const setup = "A standalone project add needs an absolute canonical path, no OMP_KIT_RESPAWN_SEAT or respawnSeat, and creates .omp/fleet.json with no seats.\n";
	const install = "sh -c '... installer/get.sh ... releases/latest ... sh -s -- \"$tag\"'; verify SHA256SUMS with shasum -a 256 -c.\n";
	const usage = "`update --plan --json` resolves the published release; `update --apply --yes` requires consent. The local opt-out passes --version, --index and --archive.\n";
	const commitHelp = "Use git commit with [test] in the subject, Bead: <id> and Deploy-Step: none (<reason>).";
	return { docs: { readme, setup, install, usage }, commitHelp };
}

function readPublicDocs(): PublicDocs {
	const read = (path: string) => readFileSync(join(REPO_ROOT, path), "utf8");
	return {
		readme: read("README.md"),
		setup: read("docs/setup.md"),
		install: read("docs/guides/install.md"),
		usage: read("docs/usage.md"),
	};
}

test("public clean-room workflow docs pass the outsider checker", () => {
	const home = ownedTmp("outsider-docs-home").path;
	const result = runFixture([process.execPath, join(REPO_ROOT, "src/cli.ts"), "help", "commit", "--json"], {
		cwd: REPO_ROOT,
		env: { ...process.env, HOME: home, XDG_CONFIG_HOME: join(home, ".config"), XDG_STATE_HOME: join(home, ".local/state") },
		floor_s: fixtureDeadlineS(30),
	});
	expect(result.rc ?? 1, decoder.decode(result.stderr)).toBe(0);
	const envelope = JSON.parse(decoder.decode(result.stdout));
	expect(envelope.ok).toBe(true);
	expect(envelope.data.text).toContain("git commit");
	const findings = checkOutsiderDocs(readPublicDocs(), envelope.data.text);
	expect(findings).toEqual([]);
});

test("missing-topic-and-checksum: checker rejects a fixture omitting commit help and SHA256SUMS verification", () => {
	const fixture = completeFixture();
	const withoutChecksum = (text: string) => text.split("\n").filter((line) => !line.includes("SHA256SUMS") && !line.includes("shasum") && !line.includes("sha256sum")).join("\n");
	const docs: PublicDocs = {
		readme: withoutChecksum(fixture.docs.readme).replace("omp-kit help commit", "help overview"),
		setup: fixture.docs.setup,
		install: withoutChecksum(fixture.docs.install),
		usage: fixture.docs.usage,
	};
	const findings = checkOutsiderDocs(docs, "");
	expect(findings.some((finding) => finding.includes("commit topic"))).toBe(true);
	expect(findings.some((finding) => finding.includes("SHA256SUMS"))).toBe(true);
});

test("complete-public-workflow: checker accepts documented prerequisites, checksum verification and pinned installer", () => {
	const fixture = completeFixture();
	expect(checkOutsiderDocs(fixture.docs, fixture.commitHelp)).toEqual([]);
});
