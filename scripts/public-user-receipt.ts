#!/usr/bin/env bun
/** PUBLICUSER1: a host-only signer observes a pinned public release from an unprivileged stock HOME. */
import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { arch, availableParallelism, loadavg, platform } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { parseArgs, isDeepStrictEqual } from "node:util";
import { run, type RunResult } from "../src/kitlib/run.ts";
import { ownedTmp } from "../src/kitlib/tmp.ts";

const REPO = "JYeswak/omp-kit-companion";
const NAMESPACE = "omp-kit-public-user-receipt";
const SYSTEM_PATH = "/usr/sbin:/usr/bin:/sbin:/bin";
const HOST_ENV = { PATH: SYSTEM_PATH, LC_ALL: "C", HOME: "/nonexistent", GIT_CONFIG_NOSYSTEM: "1", GIT_TERMINAL_PROMPT: "0" };
const MIB = 1024 * 1024;
const READ_LIMIT = MIB;
// Reuse the published installer's download ceilings and one attempt, with an outer
// deadline for cleanup. Tests have separate bounds: these are not latency claims.
const FILES = {
	readme: "README.md", setup: "docs/setup.md", shell: "installer/install.sh", python: "installer/install.py",
	rule: "examples/first-check/rules/kit-close-needs-evidence.md", cases: "examples/first-check/cases.tsv",
} as const;
const SHA = /^[0-9a-f]{64}$/;
const SOURCE = /^[0-9a-f]{40}$/;
const RELEASE = /^[0-9]+\.[0-9]+\.[0-9]+$/;
const USER = /^[a-z_][a-z0-9_-]{0,30}$/;
const KEY = /^ssh-ed25519 [A-Za-z0-9+/]{68}$/;
const platforms = ["linux-x64-gnu", "linux-arm64-gnu"] as const;
type LinuxPlatform = typeof platforms[number];
type Pins = Record<keyof typeof FILES, string>;
interface Subject {
	kind: "public-release" | "fixture"; version: string; tag: string; source_sha: string;
	platform: LinuxPlatform; asset: string; sha256: { index: string; archive: string; bundle: string; files: Pins };
}
interface Signature { payload: string; signature: string }
interface Isolation { container_id: string; image_digest: string; worker?: string }
interface SubjectFile { subject: Subject; signer: string; isolation?: Isolation; receipt?: Signature }
interface Context { user: string; uid: number; home: string; work: string; tools: string; skeleton: string[]; isolation?: Isolation }
interface Material {
	prefix: string; kit: string; archive: string; index: string; shell: string; python: string;
	rules: string; cases: string; readme: string; setup: string;
}
interface Step { id: string; argv: string[]; rc: number | null; complete: boolean; stdout_sha256: string; stderr_sha256: string; observed?: string }
interface Evidence {
	schema: "omp-kit.public-user-receipt.v1"; subject: Subject; context: Context; started: string; finished: string;
	status: "PASS" | "FAIL"; code: string; install_executed: boolean; steps: Step[];
	host_load?: { cpus: number; before: number[]; after: number[] };
}
interface Command { id: string; argv: string[]; seconds: number; observe?: boolean }
interface Result { status: "PASS" | "FAIL"; code: string; install_executed: boolean; receipt_signature_verified: boolean; receipt?: Signature }

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const isText = (value: unknown): value is string => typeof value === "string";
const hash = (bytes: Uint8Array | string) => createHash("sha256").update(bytes).digest("hex");
const command = (id: string, argv: string[], seconds = 30, observe = false): Command => ({ id, argv, seconds, observe });
const host = (argv: string[], options: { stdin?: string | Uint8Array; cwd?: string; deadline_s?: number } = {}) =>
	run(argv, { deadline_s: 30, max_output_bytes: READ_LIMIT, env: HOST_ENV, ...options });
const complete = (r: RunResult) => !r.timed_out && !r.killed && !r.truncated && !r.total_truncated;
const okay = (r: RunResult) => r.rc === 0 && complete(r);
function requireValue(condition: unknown, detail: string): asserts condition {
	if (!condition) throw new Error(detail);
}
function smallFile(path: string, cap = READ_LIMIT) {
	const stat = lstatSync(path);
	requireValue(stat.isFile() && stat.size <= cap, `not a bounded regular file: ${path}`);
	return readFileSync(path);
}
async function fileHash(path: string, cap: number) {
	const stat = lstatSync(path);
	requireValue(stat.isFile() && stat.size <= cap, `not a bounded regular file: ${path}`);
	const digest = createHash("sha256");
	let read = 0;
	for await (const bytes of Bun.file(path).stream()) {
		read += bytes.length;
		requireValue(read <= cap, `file exceeded its bound: ${path}`);
		digest.update(bytes);
	}
	return digest.digest("hex");
}
function validSubject(data: SubjectFile, kind: Subject["kind"]) {
	const s = data.subject;
	requireValue(s?.kind === kind && RELEASE.test(s.version) && s.tag === `v${s.version}` && SOURCE.test(s.source_sha)
		&& platforms.includes(s.platform) && s.asset === `omp-kit-${s.tag}-${s.platform}.tar.gz`, "invalid exact release identity");
	for (const digest of [s.sha256?.index, s.sha256?.archive, s.sha256?.bundle, ...Object.keys(FILES).map(k => s.sha256?.files?.[k as keyof Pins])]) {
		requireValue(typeof digest === "string" && SHA.test(digest), "subject is missing a SHA-256 pin");
	}
	requireValue(typeof data.signer === "string" && KEY.test(data.signer), "pin the host's OpenSSH Ed25519 public key in the subject file");
	if (data.isolation !== undefined) requireValue(SHA.test(data.isolation.container_id)
		&& data.isolation.image_digest.startsWith("sha256:") && SHA.test(data.isolation.image_digest.slice(7)), "invalid container observation");
}
function material(s: Subject, c: Context): Material {
	const prefix = join(c.home, ".local/opt/omp-kit");
	return {
		prefix, kit: join(prefix, "bin/omp-kit"), archive: join(c.work, s.asset), index: join(c.work, "release-index.json"),
		shell: join(c.work, "install.sh"), python: join(c.work, "install.py"), rules: join(c.work, "rules"),
		cases: join(c.work, "cases.tsv"), readme: join(c.work, "README.md"), setup: join(c.work, "setup.md"),
	};
}
function commands(s: Subject, c: Context): Command[] {
	const p = material(s, c);
	const install = ["sh", p.shell, "--version", s.version, "--index", p.index, "--offline", p.archive, "--prefix", p.prefix];
	const attest = ["python3", "-I", "-B", p.python, "attestation-release-sibling"];
	return [
		...(["curl", "python3", "git", "gh", "omp", "bun"].map(tool => command(`${tool}-version`, [tool, "--version"], 20, true))),
		command("attest-index", [...attest, p.index, s.version, s.platform], 120),
		command("attest-asset", [...attest, p.archive, s.version, s.platform], 120),
		command("install-dry-run", [...install, "--dry-run"], 145, true),
		command("install", install, 145, true),
		command("kit-version", [p.kit, "--version"], 20, true),
		command("workspace-init", ["git", "init", "--quiet", join(c.home, "public-user-journey")]),
		command("workspace-root", ["mkdir", "-p", join(c.home, "public-user-journey", "var", "agent-tmp")]),
		command("workspace-scratch", [p.kit, "scratch", "new", "--label", "public-user-journey", "--json"]),
		command("first-rule-check", [p.kit, "test", "--rules", p.rules, "--cases", p.cases, "--json"], 140, true),
		command("public-test", [p.kit, "test", "--json"], 120),
		// The shipped full ladder has its own 900 s ceiling; leave 30 s for its
		// cancellation and process-exit evidence, not another attempt.
		command("public-test-full", [p.kit, "test", "--full", "--json"], 930),
		command("public-test-integrations", [p.kit, "test", "--integrations", "--profile", "claude", "--json"], 180),
	];
}
function verdict(id: string, stdout: Uint8Array, s: Subject) {
	if (id === "kit-version") return text(stdout).trim() === `omp-kit ${s.version}`;
	if (id === "first-rule-check" || id.startsWith("public-test")) {
		try {
			const doc = JSON.parse(text(stdout));
			if (doc.ok !== true || doc.tool_version !== s.version) return false;
			if (id === "public-test-integrations" && s.kind === "public-release") {
				return doc.data?.integrations?.realOmpIntegrity?.unchanged === true
					&& isDeepStrictEqual(doc.data.integrations.profiles, ["claude"]);
			}
			if (id !== "first-rule-check") return true;
			const report = doc.data?.test;
			const rows = report?.observations;
			return report?.scope === "EXTERNAL_G1_G3" && report.status === "PASS" && Array.isArray(rows) && rows.length === 2
				&& rows[0]?.case_line === 2 && rows[0]?.whole === "fire" && rows[1]?.case_line === 3 && rows[1]?.whole === "quiet";
		} catch { return false; }
	}
	return true;
}
async function journey(s: Subject, context: Context, plan: Command[], runStep: (step: Command) => Promise<RunResult>, precheck: () => Promise<string | null>): Promise<Evidence> {
	const started = new Date().toISOString();
	const before = s.kind === "public-release" ? loadavg() : undefined;
	const steps: Step[] = [];
	const finish = (code: string): Evidence => ({ schema: "omp-kit.public-user-receipt.v1", subject: s, context, started,
		finished: new Date().toISOString(), status: code === "OK" ? "PASS" : "FAIL", code,
		install_executed: steps.some(step => step.id === "install"), steps,
		...(before ? { host_load: { cpus: availableParallelism(), before, after: loadavg() } } : {}) });
	const refused = await precheck();
	if (refused !== null) return finish(refused);
	for (const step of plan) {
		let result: RunResult;
		try { result = await runStep(step); }
		catch (error) {
			const detail = error instanceof Error ? error.message : String(error);
			if (s.kind === "public-release") console.error(`${step.id}: ${detail}`);
			steps.push({ id: step.id, argv: step.argv, rc: null, complete: false, stdout_sha256: hash(""), stderr_sha256: hash(detail) });
			return finish("JOURNEY_EXECUTION_UNAVAILABLE");
		}
		const record: Step = { id: step.id, argv: step.argv, rc: result.rc, complete: complete(result),
			stdout_sha256: hash(result.stdout), stderr_sha256: hash(result.stderr) };
		if (step.observe && result.stdout.length <= 8192) record.observed = text(result.stdout);
		steps.push(record);
		if (!okay(result) || !verdict(step.id, result.stdout, s)) {
			// Report tool errors separately; stdout/stderr digests in the signed record remain exact.
			if (s.kind === "public-release") {
				const diagnostic = step.id === "workspace-scratch" ? "" : text(result.stdout).slice(0, 1500);
				console.error(`${step.id}: ${text(result.stderr).slice(0, 1500)} ${diagnostic}`);
			}
			return finish(step.id.startsWith("attest-") ? "RELEASE_SIGNATURE_UNVERIFIED" : "JOURNEY_STEP_FAILED");
		}
	}
	return finish("OK");
}
async function sign(record: Evidence, key: string): Promise<Signature> {
	const payload = Buffer.from(JSON.stringify(record));
	const signed = await host(["ssh-keygen", "-Y", "sign", "-f", key, "-n", NAMESPACE], { stdin: payload });
	requireValue(okay(signed), `host signer refused: ${text(signed.stderr).trim()}`);
	return { payload: payload.toString("base64"), signature: text(signed.stdout) };
}
async function readback(data: SubjectFile, receipt: Signature, work: string, expected: (c: Context) => Command[]): Promise<Result> {
	const result = (status: Result["status"], code: string, verified: boolean, installed = false): Result => ({
		status, code, install_executed: installed, receipt_signature_verified: verified,
	});
	const message = receipt?.payload;
	const armor = receipt?.signature;
	if (!isText(message) || message.length > READ_LIMIT || !isText(armor) || armor.length > 4096) {
		return result("FAIL", "RECEIPT_MISSING_OR_MALFORMED", false);
	}
	const payload = Buffer.from(message, "base64");
	if (payload.toString("base64") !== message) return result("FAIL", "RECEIPT_MISSING_OR_MALFORMED", false);
	const allowed = join(work, "allowed_signers");
	const signature = join(work, "receipt.sig");
	writeFileSync(allowed, `public-user-runner namespaces="${NAMESPACE}" ${data.signer}\n`, { mode: 0o600 });
	writeFileSync(signature, armor, { mode: 0o600 });
	const verified = okay(await host(["ssh-keygen", "-Y", "verify", "-f", allowed, "-I", "public-user-runner", "-n", NAMESPACE, "-s", signature], { stdin: payload }));
	if (!verified) return result("FAIL", "RECEIPT_SIGNATURE_UNTRUSTED", false);
	let record: Evidence;
	try { record = JSON.parse(text(payload)); } catch { return result("FAIL", "RECEIPT_MISSING_OR_MALFORMED", true); }
	if (record?.schema !== "omp-kit.public-user-receipt.v1" || !isDeepStrictEqual(record.subject, data.subject)) {
		return result("FAIL", "RECEIPT_SUBJECT_MISMATCH", true, record?.install_executed === true);
	}
	const c = record.context;
	if (!c || !USER.test(c.user) || !Number.isInteger(c.uid) || c.uid < 1000 || !isAbsolute(c.home) || !isAbsolute(c.work)
		|| typeof c.tools !== "string" || !Array.isArray(c.skeleton) || !c.skeleton.includes(".profile")
		|| !isDeepStrictEqual(c.isolation, data.isolation)
		|| !Number.isFinite(Date.parse(record.started)) || !(Date.parse(record.finished) >= Date.parse(record.started))
		|| !Array.isArray(record.steps)) return result("FAIL", "RECEIPT_JOURNEY_INCOMPLETE", true);
	const plan = expected(c);
	const installed = record.steps.some(step => step?.id === "install");
	const ordered = record.steps.every((step, i) => step?.id === plan[i]?.id && isDeepStrictEqual(step?.argv, plan[i]?.argv)
		&& SHA.test(step.stdout_sha256) && SHA.test(step.stderr_sha256));
	if (!ordered || installed !== record.install_executed) return result("FAIL", "RECEIPT_JOURNEY_INCOMPLETE", true, installed);
	if (record.status === "FAIL" && record.code !== "OK") return result("FAIL", record.code, true, installed);
	const passed = record.status === "PASS" && record.code === "OK" && installed && record.steps.length === plan.length
		&& record.steps.every((step, i) => step.rc === 0 && step.complete === true && (!plan[i]?.observe
			|| (typeof step.observed === "string" && step.observed.trim() !== "" && hash(step.observed) === step.stdout_sha256
				&& verdict(step.id, Buffer.from(step.observed), data.subject))))
		&& record.steps.find(step => step.id === "kit-version")?.observed?.trim() === `omp-kit ${record.subject.version}`;
	return passed ? result("PASS", "OK", true, installed) : result("FAIL", "RECEIPT_JOURNEY_INCOMPLETE", true, installed);
}
function indexed(s: Subject, index: string) {
	const doc = JSON.parse(smallFile(index).toString());
	const row = doc.assets?.[s.platform];
	return doc.schema_version === 1 && doc.source_tag === s.tag && doc.version === s.version
		&& row?.filename === s.asset && row.sha256 === s.sha256.archive && row.os === "linux"
		&& row.arch === s.platform.split("-")[1] && row.libc === "gnu" && SHA.test(row.manifest_sha256);
}
async function checkArchive(s: Subject, p: Material) {
	if (hash(smallFile(p.index)) !== s.sha256.index || !indexed(s, p.index)) return "RELEASE_INDEX_MISMATCH";
	if (await fileHash(p.archive, 256 * MIB) !== s.sha256.archive) return "RELEASE_ASSET_MISMATCH";
	return null;
}
async function fetchTo(url: string, path: string, max: number, seconds: number) {
	const fetched = await host(["curl", "-q", "-fsSL", "--proto", "=https", "--proto-redir", "=https", "--connect-timeout", "10",
		"--max-time", String(seconds), "--max-filesize", String(max), "--output", path, url], { deadline_s: seconds + 5 });
	requireValue(okay(fetched), `cannot retrieve ${url}: ${text(fetched.stderr).trim()}`);
	chmodSync(path, 0o644);
}
async function getInputs(s: Subject, c: Context): Promise<string | null> {
	const p = material(s, c);
	const ref = `refs/tags/${s.tag}`;
	const lookup = await host(["git", "ls-remote", `https://github.com/${REPO}.git`, ref, `${ref}^{}`]);
	const rows = new Map(text(lookup.stdout).trim().split("\n").map(line => line.split("\t").reverse() as [string, string]));
	if (!okay(lookup) || !rows.has(ref) || (rows.get(`${ref}^{}`) ?? rows.get(ref)) !== s.source_sha) return "RELEASE_SOURCE_MISMATCH";
	const base = `https://github.com/${REPO}/releases/download/${s.tag}`;
	const raw = `https://raw.githubusercontent.com/${REPO}/${s.source_sha}`;
	try {
		await fetchTo(`${base}/release-index.json`, p.index, READ_LIMIT, 30);
		await fetchTo(`${base}/${s.asset}`, p.archive, 256 * MIB, 600);
		const mismatch = await checkArchive(s, p);
		if (mismatch) return mismatch;
		await fetchTo(`${base}/${s.asset}.sigstore.json`, `${p.archive}.sigstore.json`, 16 * MIB, 60);
		const bundle = smallFile(`${p.archive}.sigstore.json`, 16 * MIB);
		if (hash(bundle) !== s.sha256.bundle) return "RELEASE_BUNDLE_MISMATCH";
		// The release bundle is published as the archive sibling and covers the index as a separate subject.
		writeFileSync(`${p.index}.sigstore.json`, bundle, { mode: 0o644 });
		mkdirSync(p.rules, { mode: 0o755 });
		const destinations = { readme: p.readme, setup: p.setup, shell: p.shell, python: p.python,
			rule: join(p.rules, "kit-close-needs-evidence.md"), cases: p.cases };
		for (const name of Object.keys(FILES) as (keyof Pins)[]) {
			await fetchTo(`${raw}/${FILES[name]}`, destinations[name], READ_LIMIT, 30);
			if (hash(smallFile(destinations[name])) !== s.sha256.files[name]) return "TAGGED_INPUT_MISMATCH";
		}
		const readme = smallFile(p.readme).toString();
		if (!["#### First rule check", 'omp-kit test --rules "$PWD/rules" --cases "$PWD/cases.tsv" --json',
			"omp-kit test --json", "omp-kit test --full --json", "omp-kit test --integrations --profile claude --json"]
			.every(snippet => readme.includes(snippet)) || !smallFile(p.setup).includes("## Manual install")) return "README_JOURNEY_UNREVIEWED";
		return null;
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		return "RELEASE_INPUT_UNAVAILABLE";
	}
}
async function stockUser(user: string, work: string, tools: string): Promise<Context> {
	requireValue(platform() === "linux" && process.getuid?.() === 0 && USER.test(user), "--run requires a host-root signer and a dedicated unprivileged Linux user");
	const account = await host(["getent", "passwd", user]);
	const fields = text(account.stdout).trimEnd().split(":");
	const uid = Number(fields[2]);
	const home = fields[5];
	const groups = await host(["id", "-G", user]);
	requireValue(okay(account) && fields.length === 7 && fields[0] === user && Number.isInteger(uid) && uid >= 1000
		&& okay(groups) && text(groups.stdout).trim() === fields[3] && home && home !== "/" && isAbsolute(home)
		&& realpathSync(home) === home && lstatSync(home).uid === uid, "test user must own its own HOME and have no supplementary groups");
	const skeleton = readdirSync("/etc/skel").sort();
	requireValue(skeleton.includes(".profile") && isDeepStrictEqual(readdirSync(home).sort(), skeleton)
		&& skeleton.every(name => lstatSync(join(home, name)).uid === uid && smallFile(join(home, name)).equals(smallFile(join("/etc/skel", name)))),
	"HOME is not an untouched copy of /etc/skel");
	return { user, uid, home, work, tools, skeleton };
}
function userExecutor(c: Context) {
	const workspace = join(c.home, "public-user-journey");
	let testWork: string | undefined;
	return async (step: Command) => {
		// No ambient PATH, auth, proxy settings, profile settings, private cwd, or SSH agent are delegated.
		const env = ["/usr/bin/env", "-i", `HOME=${c.home}`, `USER=${c.user}`, `LOGNAME=${c.user}`, `TMPDIR=${c.home}`,
			`PATH=${c.tools}:${SYSTEM_PATH}`, "LC_ALL=C", "GH_PROMPT_DISABLED=1", "GIT_CONFIG_NOSYSTEM=1", "GIT_TERMINAL_PROMPT=0",
			"OMP_KIT_DISK_OBSERVER=statfs", "OMP_KIT_HEAVY_MAX_WAIT_S=30"];
		if (testWork !== undefined) env.push(`OMP_KIT_CASE_CWD=${workspace}`, `OMP_KIT_TEST_WORK_ROOT=${testWork}`);
		const result = await run(["runuser", "-u", c.user, "--", ...env, ...step.argv], {
			cwd: step.id === "workspace-scratch" || testWork !== undefined ? workspace : c.home,
			env: HOST_ENV, deadline_s: step.seconds, max_output_bytes: 8 * MIB,
		});
		if (step.id === "workspace-scratch" && okay(result)) {
			const dir = JSON.parse(text(result.stdout)).data?.dir;
			requireValue(typeof dir === "string" && dir.startsWith(`${workspace}/var/agent-tmp/`)
				&& realpathSync(dir) === dir && lstatSync(dir).uid === c.uid, "public kit did not allocate a user-owned work root");
			testWork = dir;
		}
		return result;
	};
}
function rootOwnedDirectory(path: string) {
	for (let dir = realpathSync(path); ; dir = dirname(dir)) {
		const info = lstatSync(dir);
		if (!info.isDirectory() || info.uid !== 0 || (info.mode & 0o022) !== 0) return false;
		if (dirname(dir) === dir) return true;
	}
}
async function live(data: SubjectFile, user: string, key: string, workRoot: string, tools: string): Promise<Result> {
	validSubject(data, "public-release");
	const info = lstatSync(key);
	requireValue(info.isFile() && info.uid === 0 && (info.mode & 0o077) === 0 && rootOwnedDirectory(dirname(key)), "use a host-only root-owned Ed25519 key");
	const publicKey = await host(["ssh-keygen", "-y", "-f", key]);
	requireValue(okay(publicKey) && text(publicKey.stdout).trim().split(" ").slice(0, 2).join(" ") === data.signer, "signing key does not match the independently pinned host key");
	requireValue(data.subject.platform === (arch() === "arm64" ? "linux-arm64-gnu" : "linux-x64-gnu"), "asset platform does not match the Linux host");
	requireValue(isAbsolute(workRoot) && realpathSync(workRoot) === workRoot && rootOwnedDirectory(workRoot)
		&& tools.split(":").every(path => isAbsolute(path) && rootOwnedDirectory(path)),
	"use a canonical host-owned work root and root-owned public-tool PATH entries");
	const work = ownedTmp("public-user-assets", { root: workRoot });
	const verify = ownedTmp("public-user-seal", { root: workRoot });
	try {
		const c = await stockUser(user, work.path, tools);
		if (data.isolation !== undefined) {
			requireValue(data.isolation.container_id.startsWith(process.env.HOSTNAME ?? "?"), "container identity differs from the trusted subject");
			c.isolation = data.isolation;
		}
		requireValue(!key.startsWith(`${c.home}/`) && !existsSync(material(data.subject, c).prefix), "signer must be outside the test HOME and the install prefix must be absent");
		chmodSync(work.path, 0o755);
		const plan = commands(data.subject, c);
		const record = await journey(data.subject, c, plan, userExecutor(c), () => getInputs(data.subject, c));
		const receipt = await sign(record, key);
		return { ...await readback(data, receipt, verify.path, context => commands(data.subject, context)), receipt };
	} finally { verify.cleanup(); work.cleanup(); }
}

// Isolated specimen: real commands, real OpenSSH release and receipt signatures, no network or installed kit.
const FIXTURES = ["intact", "changed-release-byte", "broken-readme", "untrusted-signature", "skipped-public-test", "foreign-subject"];
function fixturePlan(s: Subject, c: Context): Command[] {
	const p = material(s, c);
	const specimen = (id: string, name = id, observe = false) => command(id, ["sh", join(c.work, "specimen.sh"), name, s.version], 10, observe);
	const check = (id: string, file: string) => command(id, ["ssh-keygen", "-Y", "verify", "-f", join(c.work, "release_signers"),
		"-I", "release-fixture", "-n", NAMESPACE, "-s", `${file}.sig`], 10);
	return [specimen("prerequisites"), check("attest-index", p.index), check("attest-asset", p.archive),
		specimen("install-dry-run"), specimen("install"), specimen("kit-version", "kit-version", true), specimen("first-rule-check", "first-rule-check", true),
		specimen("public-test"), specimen("public-test-full"), specimen("public-test-integrations")];
}
async function fixture(name: string) {
	requireValue(FIXTURES.includes(name), "unknown fixture");
	const work = ownedTmp("public-user-fixture", { root: process.env.TMPDIR ?? process.cwd() });
	try {
		const c = { user: "fixture-user", uid: 1000, home: join(work.path, "home"), work: work.path, tools: SYSTEM_PATH, skeleton: [".profile"] };
		const releaseKey = join(c.work, "release-key");
		const runnerKey = join(c.work, "runner-key");
		for (const key of [releaseKey, runnerKey]) requireValue(okay(await host(["ssh-keygen", "-q", "-t", "ed25519", "-N", "", "-f", key])), "cannot generate fixture signature key");
		const pub = (key: string) => smallFile(`${key}.pub`).toString().split(" ").slice(0, 2).join(" ");
		const digest = hash("fixture archive\n");
		const s: Subject = { kind: "fixture", platform: "linux-x64-gnu", version: "0.0.1", tag: "v0.0.1", source_sha: "1".repeat(40),
			asset: "omp-kit-v0.0.1-linux-x64-gnu.tar.gz", sha256: { index: "", archive: digest, bundle: digest,
				files: Object.fromEntries(Object.keys(FILES).map(k => [k, digest])) as Pins } };
		const data = { subject: s, signer: pub(runnerKey) };
		const p = material(s, c);
		const index = JSON.stringify({ schema_version: 1, source_tag: s.tag, version: s.version,
			assets: { [s.platform]: { filename: s.asset, sha256: digest, os: "linux", arch: "x64", libc: "gnu", manifest_sha256: digest } } });
		s.sha256.index = hash(index);
		writeFileSync(p.index, index);
		writeFileSync(p.archive, "fixture archive\n");
		for (const file of [p.index, p.archive]) requireValue(okay(await host(["ssh-keygen", "-Y", "sign", "-f", releaseKey, "-n", NAMESPACE, file])), "cannot sign release fixture");
		writeFileSync(join(c.work, "release_signers"), `release-fixture ${pub(releaseKey)}\n`);
		if (name === "changed-release-byte") writeFileSync(p.archive, "Fixture archive\n");
		writeFileSync(join(c.work, "specimen.sh"), `case "$1" in
		install) touch installed ;;
		kit-version) test -f installed && printf 'omp-kit %s\\n' "$2" ;;
		first-rule-check) ${name === "broken-readme" ? "exit 19" : "printf '%s\\n' '{\"ok\":true,\"tool_version\":\"0.0.1\",\"data\":{\"test\":{\"status\":\"PASS\",\"scope\":\"EXTERNAL_G1_G3\",\"observations\":[{\"case_line\":2,\"whole\":\"fire\"},{\"case_line\":3,\"whole\":\"quiet\"}]}}}'"} ;;
		public-test*) printf '{"ok":true,"tool_version":"%s"}\\n' "$2" ;;
		esac\n`);
		const plan = fixturePlan(s, c);
		const record = await journey(s, c, name === "skipped-public-test" ? plan.slice(0, -1) : plan,
			step => host(step.argv, { cwd: c.work, deadline_s: step.seconds, stdin: step.id === "attest-index" ? smallFile(p.index)
				: step.id === "attest-asset" ? smallFile(p.archive) : undefined }), () => checkArchive(s, p));
		const receipt = await sign(record, ({ "untrusted-signature": releaseKey } as Record<string, string>)[name] ?? runnerKey);
		const expected = name === "foreign-subject" ? { ...data, subject: { ...s, source_sha: "2".repeat(40) } } : data;
		const checked = await readback(expected, receipt, c.work, context => fixturePlan(expected.subject, context));
		return { ...checked, install_executed: existsSync(join(c.work, "installed")), receipt };
	} finally { work.cleanup(); }
}

const usage = `Usage:
  bun scripts/public-user-receipt.ts --run --subject FILE --user USER --signing-key FILE --work-root DIR [--tool-path PATH] --json
  bun scripts/public-user-receipt.ts --readback --subject FILE --json
  bun scripts/public-user-receipt.ts --fixture NAME --json
The trusted subject file pins public inputs and the runner key. Store the emitted receipt in its receipt field for readback.
Run only from the host signer context, not inside the test user. Exit 0: PASS; 1: FAIL; 2: cannot run.`;

async function main() {
	const args = parseArgs({ options: { help: { type: "boolean" }, run: { type: "boolean" }, readback: { type: "boolean" },
		fixture: { type: "string" }, subject: { type: "string" }, user: { type: "string" }, "signing-key": { type: "string" },
		"work-root": { type: "string" }, "tool-path": { type: "string" }, json: { type: "boolean" } } }).values;
	if (args.help) { console.log(usage); return 0; }
	requireValue(Number(Boolean(args.run)) + Number(Boolean(args.readback)) + Number(Boolean(args.fixture)) === 1, usage);
	let result: Result;
	if (args.fixture) {
		requireValue(!args.subject && !args.user && !args["signing-key"] && !args["work-root"] && !args["tool-path"], usage);
		result = await fixture(args.fixture);
	} else {
		requireValue(args.subject, usage);
		const data: SubjectFile = JSON.parse(smallFile(resolve(args.subject)).toString());
		if (args.run) {
			requireValue(args.user && args["signing-key"] && args["work-root"], usage);
			result = await live(data, args.user, resolve(args["signing-key"]), resolve(args["work-root"]), args["tool-path"] ?? "/usr/local/bin");
		} else {
			requireValue(!args.user && !args["signing-key"] && !args["work-root"] && !args["tool-path"], usage);
			validSubject(data, "public-release");
			requireValue(data.receipt, "subject has no signed public runner receipt");
			const work = ownedTmp("public-user-readback", { root: process.env.TMPDIR ?? process.cwd() });
			try { result = await readback(data, data.receipt, work.path, context => commands(data.subject, context)); }
			finally { work.cleanup(); }
		}
	}
	console.log(args.json ? JSON.stringify(result) : `${result.status} ${result.code}`);
	return result.status === "PASS" ? 0 : 1;
}

if (import.meta.main) {
	try { process.exitCode = await main(); }
	catch (error) { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 2; }
}
