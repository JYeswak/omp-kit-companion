// RELREADY1: read-only release qualification inventory. Never runs a suite or opens a keychain.
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp } from "./kitlib/tmp.ts";
import { gitReadArgv, runSync } from "./kitlib/run.ts";
import { parseReleaseIndexJson } from "./kit-release.ts";
import type { ReleaseIndex } from "./kit-release.ts";
import { checkReadme } from "../scripts/readme-check.ts";
import type { Finding } from "./diagnostics.ts";

export interface ReleaseReadyCheck { name: string; ok: boolean; detail: string }
export interface ReleaseReadyReport {
	status: "READY" | "NOT-READY";
	commit: string | null;
	version: string | null;
	checks: ReleaseReadyCheck[];
	line: string;
}
/** SHIPPED1 (ompkit-zum7i.274.1): the inventory files a published release carries beside its archives. */
const RELEASE_INDEX_FILE = "release-index.json";
const RELEASE_CHECKSUM_FILE = "SHA256SUMS";
const RELEASE_BUNDLE_SUFFIX = ".sigstore.json";
const releaseBundleName = (archive: string) => `${archive}${RELEASE_BUNDLE_SUFFIX}`;

/** SHIPPED1 (ompkit-zum7i.274.1): the three artifacts a published release shows. */
export interface ReleaseShippedInput { release: unknown; index: string; checksums: string }
export interface ReleaseShippedReport {
	status: "SHIPPED" | "NOT-SHIPPED";
	tag: string | null;
	version: string | null;
	checks: ReleaseReadyCheck[];
	line: string;
}

const oneLine = (text: string) => text.split("\n").join(" ").split("\r").join(" ");
const record = (value: unknown): Record<string, unknown> | null => typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : null;

/** `<sha256>  <name>` rows as `shasum -a 256` writes them. A duplicate row is a defect, not a last-wins. */
function checksumRows(text: string): { row: Map<string, string>; problems: string[] } {
	const row = new Map<string, string>(), problems: string[] = [];
	for (const line of text.split("\n")) {
		if (!line.trim()) continue;
		const match = /^([0-9a-f]{64}) [ *](.+)$/.exec(line);
		if (!match) { problems.push(`malformed row: ${oneLine(line)}`); continue; }
		const name = match[2]!;
		if (row.has(name)) { problems.push(`duplicate row: ${name}`); continue; }
		row.set(name, match[1]!);
	}
	return { row, problems };
}

/**
 * Judge a published release readback against the bytes that same release ships.
 * `release` is `gh release view --json tagName,isDraft,isPrerelease,assets`; `index`
 * is the release-index.json text and `checksums` the SHA256SUMS text it publishes.
 * Pure: no network, no filesystem, no keychain, so a stable release is judged from
 * what GitHub reports about it and from its own signed inventory.
 */
export function inspectReleaseShipped(input: ReleaseShippedInput): ReleaseShippedReport {
	const checks: ReleaseReadyCheck[] = [];
	let tag: string | null = null, version: string | null = null, index: ReleaseIndex | null = null;
	try {
		index = parseReleaseIndexJson(input.index);
		tag = index.source_tag;
		version = index.version;
		checks.push({ name: "release-index", ok: true, detail: `${tag} lists ${Object.keys(index.assets).length} archives` });
	} catch (error) {
		checks.push({ name: "release-index", ok: false, detail: error instanceof Error ? error.message : String(error) });
	}
	const release = record(input.release);
	const tagName = typeof release?.tagName === "string" ? release.tagName : null;
	let unpublished: string | null = null;
	if (release === null) unpublished = "readback is not an object";
	else if (release.isDraft !== false) unpublished = "draft";
	else if (release.isPrerelease !== false) unpublished = "prerelease";
	checks.push({ name: "release-published", ok: unpublished === null, detail: unpublished ?? `${tagName} is stable` });
	checks.push({ name: "release-tag", ok: tag !== null && tagName === tag,
		detail: tag === null ? "release-index.json states no tag" : tagName === tag ? `${tag} is published` : `readback names ${tagName ?? "no tag"}, index states ${tag}` });
	const rows = checksumRows(input.checksums);
	const problems = [...rows.problems];
	const required = new Set<string>([RELEASE_CHECKSUM_FILE, RELEASE_INDEX_FILE]);
	if (index) for (const asset of Object.values(index.assets)) { required.add(asset.filename); required.add(releaseBundleName(asset.filename)); }
	const listed = release?.assets;
	const present = new Map<string, number>(), published = new Map<string, string | null>(), anomalies: string[] = [];
	if (!Array.isArray(listed)) anomalies.push("release assets are not an array");
	else for (const entry of listed) {
		const asset = record(entry);
		const name = typeof asset?.name === "string" && asset.name ? asset.name : null;
		if (name === null) { problems.push("release asset without a name"); continue; }
		present.set(name, (present.get(name) ?? 0) + 1);
		published.set(name, typeof asset?.digest === "string" ? asset.digest : null);
	}
	const missing = [...required].filter(name => !present.has(name)).sort();
	const unexpected = [...present.keys()].filter(name => !required.has(name)).sort();
	const duplicated = [...present].filter(([, count]) => count > 1).map(([name]) => name).sort();
	if (missing.length) anomalies.push(`missing ${missing.join(", ")}`);
	if (unexpected.length) anomalies.push(`unexpected ${unexpected.join(", ")}`);
	if (duplicated.length) anomalies.push(`duplicated ${duplicated.join(", ")}`);
	checks.push({ name: "release-assets", ok: anomalies.length === 0, detail: anomalies.join("; ") || `${present.size} assets as released` });
	if (index) {
		const covered = new Set<string>([RELEASE_INDEX_FILE, ...Object.values(index.assets).map(asset => asset.filename)]);
		for (const name of covered) if (!rows.row.has(name)) problems.push(`SHA256SUMS does not cover ${name}`);
		for (const name of rows.row.keys()) if (!covered.has(name)) problems.push(`SHA256SUMS covers unshipped ${name}`);
		for (const asset of Object.values(index.assets)) {
			const row = rows.row.get(asset.filename);
			if (row && row !== asset.sha256) problems.push(`${asset.filename}: release-index.json states ${asset.sha256}, SHA256SUMS states ${row}`);
		}
	}
	for (const [name, reported] of published) {
		const digest = /^sha256:([0-9a-f]{64})$/.exec(reported ?? "")?.[1];
		if (!digest) { problems.push(`${name}: published digest is not sha256:<64 hex>`); continue; }
		const row = rows.row.get(name);
		if (row && row !== digest) problems.push(`${name}: published digest ${digest}, SHA256SUMS states ${row}`);
	}
	checks.push({ name: "release-digests", ok: problems.length === 0, detail: problems.join("; ") || `${RELEASE_CHECKSUM_FILE} matches every published digest` });
	const failures = checks.filter(check => !check.ok);
	const status = failures.length ? "NOT-SHIPPED" : "SHIPPED";
	const line = `${status} tag=${tag ?? "unknown"} version=${version ?? "unknown"}${failures.length ? "; " + failures.map(check => `${check.name}: ${oneLine(check.detail)}`).join("; ") : ""}`;
	return { status, tag, version, checks, line };
}

export function inspectReleaseReady(repo: string, kitRoot: string): ReleaseReadyReport {
	const checks: ReleaseReadyCheck[] = [];
	let commit: string | null = null, version: string | null = null;
	const env = Object.fromEntries(Object.entries(process.env).filter((item): item is [string, string] => item[1] !== undefined));
	for (const key of Object.keys(env)) if (key.startsWith("GIT_") && key !== "GIT_TERMINAL_PROMPT") delete env[key];
	const decoder = new TextDecoder();
	const probe = (name: string, argv: string[]) => {
		const result = runSync(argv, { cwd: repo, env, deadline_s: 60, max_output_bytes: 1 << 20 });
		const stdout = decoder.decode(result.stdout).trim();
		const ok = result.rc === 0 && !result.timed_out && !result.truncated && !result.total_truncated && !result.killed;
		const detail = ok ? "PASS" : [stdout, decoder.decode(result.stderr).trim(), result.timed_out ? "TIMEOUT" : "", result.truncated || result.total_truncated ? "OUTPUT_TRUNCATED" : ""].filter(Boolean).join(" ") || `exit ${result.rc}`;
		checks.push({ name, ok, detail });
		return { ok, stdout };
	};
	try {
		const remote = probe("remote-main", ["git", "ls-remote", "--exit-code", "origin", "refs/heads/main"]);
		const source = remote.ok ? probe("origin-main", ["git", "rev-parse", "--verify", `${remote.stdout.split("\t")[0]}^{commit}`]) : null;
		if (source?.ok) {
			commit = source.stdout;
			const temp = ownedTmp("release-ready");
			try {
				const exported = probe("source-export", ["bash", "-o", "pipefail", "-c", 'git -C "$1" archive "$2" | tar -xf - -C "$3"', "release-ready", repo, commit, temp.path]);
				if (exported.ok) {
					const pkg = JSON.parse(readFileSync(join(temp.path, "package.json"), "utf8"));
					if (typeof pkg.version !== "string") throw new Error("package.json has no version");
					version = pkg.version;
					const library = join(kitRoot, "scripts/release-preflight.sh");
					const repository = env.OMP_KIT_REPO ?? "JYeswak/omp-kit-companion";
					const ci = probe("hosted-ci", ["sh", library, "ci", repository, commit]);
					if (ci.ok) checks[checks.length - 1]!.detail = ci.stdout;
					const tags = probe("remote-tags", ["git", "ls-remote", "--tags", "origin"]);
					if (tags.ok) {
						const next = probe("next-version", ["sh", library, "next_version", version, tags.stdout]);
						if (next.ok) version = next.stdout;
					}
					for (const [name, fn] of [["version", "version"], ["ship-signing", "signing"], ["ship-attestation", "attestation"]]) {
						probe(name!, ["sh", library, fn!, repo, commit, version, temp.path]);
					}
					if (tags.ok) {
						const names = new Set(tags.stdout.split("\n").map(line => line.split("\t")[1]));
						checks.push({ name: "unused-version", ok: !names.has(`refs/tags/v${version}`), detail: names.has(`refs/tags/v${version}`) ? `tag v${version} already exists; advance main before cutting` : `v${version} is untagged` });
						const findings = checkReadme(readFileSync(join(temp.path, "README.md"), "utf8"), {
							registry: null, inventory: { rules: null, extensions: null, skills: null }, release: true, sections: false,
						}, pkg.version, tag => names.has(`refs/tags/v${tag}`) ? "present" : "absent");
						checks.push({ name: "readme-version", ok: findings.length === 0, detail: findings.join("; ") || "PASS" });
					}
					const releases = probe("release-list", ["bash", "-o", "pipefail", "-c", 'gh api --paginate --slurp "$1" | jq -c \'[[.[][] | {tag_name,draft,prerelease}]]\'', "release-ready", `repos/${repository}/releases?per_page=100`]);
					if (releases.ok) {
						const path = join(temp.path, "readiness-releases.json");
						writeFileSync(path, releases.stdout);
						const available = probe("release-availability", ["sh", library, "releases", version, path]);
						if (available.ok) {
							const floor = probe("product-bead-floor", ["sh", library, "product_beads", repo, available.stdout, commit]);
							if (floor.ok) checks[checks.length - 1]!.detail = floor.stdout;
						}
					}
					const dirty = probe("metadata-clean", gitReadArgv(["status", "--porcelain", "--untracked-files=all", "--", "package.json", "README.md"]));
					if (dirty.ok && dirty.stdout) checks[checks.length - 1] = { name: "metadata-clean", ok: false, detail: dirty.stdout };
					const tree = probe("source-tree", ["git", "rev-parse", `${commit}^{tree}`]);
					if (tree.ok) {
						const verdict = probe("main-verdict", ["sh", library, "verdict", repo, tree.stdout, temp.path]);
						if (verdict.ok && verdict.stdout !== "PASS") checks[checks.length - 1] = { name: "main-verdict", ok: false, detail: verdict.stdout || "empty verdict readback" };
					}
					probe("ship-export", ["sh", library, "export", temp.path, commit]);
				}
			} finally { temp.cleanup(); }
		}
	} catch (error) {
		checks.push({ name: "readiness-input", ok: false, detail: error instanceof Error ? error.message : String(error) });
	}
	const failures = checks.filter(check => !check.ok);
	const status = failures.length ? "NOT-READY" : "READY";
	const line = `${status} origin/main=${commit ?? "unknown"} version=${version ?? "unknown"}${failures.length ? "; " + failures.map(check => `${check.name}: ${oneLine(check.detail)}`).join("; ") : ""}`;
	return { status, commit, version, checks, line };
}

export function releaseReadyFinding(repo: string, kitRoot: string): Finding {
	const report = inspectReleaseReady(repo, kitRoot);
	return { component: "release", status: report.status === "READY" ? "OK" : "FAIL", reason: report.line,
		recommended_action: report.status === "READY" ? "Cut with scripts/release-local.sh." : "Fix each named preflight; produce missing verdicts with scripts/release-verdict.sh.", evidence: { ...report } };
}

if (import.meta.main) {
	const args = process.argv.slice(2);
	const at = args.indexOf("--repo");
	const report = inspectReleaseReady(at >= 0 ? resolve(args[at + 1]!) : process.cwd(), resolve(import.meta.dir, ".."));
	console.log(args.includes("--json") ? JSON.stringify(report) : report.line);
	process.exitCode = report.status === "READY" ? 0 : 1;
}
