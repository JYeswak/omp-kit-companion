#!/usr/bin/env bun
/**
 * PLANADOPT1 (ompkit-lvx48z.3): bounded readback of one sealed, real conveyor admission.
 *
 * Fails closed unless `.omp/conveyor-adoption.json` binds this repository, the exact run and
 * installed executable, the ledger bytes, and a plan gate that was configured, non-shadow,
 * green with exact slice/verdict bindings, and actually started on that installed binary.
 * Green diagnostics, an ADMITTED-only ledger, shadow receipts and fixtures never pass.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { runSync } from "../src/kitlib/run.ts";

const HEX64 = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SAFE_REL = /^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+)*$/;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
type Json = Record<string, unknown>;

const hash = (bytes: Uint8Array | string): string => createHash("sha256").update(bytes).digest("hex");
const text = (bytes: Uint8Array): string => new TextDecoder().decode(bytes).trim();
const isText = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
const isDate = (value: unknown): value is string => isText(value) && Number.isFinite(Date.parse(value));
const isRecord = (value: unknown): value is Json => value !== null && typeof value === "object" && !Array.isArray(value);

function arg(name: string): string | null {
	const index = process.argv.indexOf(name);
	if (index < 0) return null;
	const value = process.argv[index + 1];
	return value === undefined || value.startsWith("--") ? "" : value;
}

function git(repo: string, argv: readonly string[]): string | null {
	const done = runSync(["git", "-C", repo, ...argv], { deadline_s: 15, max_output_bytes: 1 << 20 });
	return done.rc === 0 ? text(done.stdout) : null;
}

function existingDir(path: string): string | null {
	try {
		const real = realpathSync(path);
		return statSync(real).isDirectory() ? real : null;
	} catch {
		return null;
	}
}

function repoUuid(repo: string): string | null {
	const configured = git(repo, ["config", "--get", "omp-kit.repo-uuid"]);
	if (configured !== null && UUID.test(configured)) return configured;
	const origin = git(repo, ["config", "--get", "remote.origin.url"]);
	if (origin !== null && origin !== "") return hash(`origin:${origin}`);
	const first = git(repo, ["rev-list", "--max-parents=0", "HEAD"]);
	return first !== null && /^[0-9a-f]{40,64}$/.test(first) ? hash(`root:${first}`) : null;
}

function main(): number {
	const failures: string[] = [];
	const fail = (detail: string): void => { failures.push(detail); };
	const requested = arg("--repo") ?? process.cwd();
	if (requested === "") {
		fail("INVALID_ARGUMENT --repo needs a path");
		return refuse(requested, failures);
	}
	const repoArg = existingDir(requested);
	if (repoArg === null) {
		fail("REPO_UNREADABLE the repository path is not a readable directory");
		return refuse(requested, failures);
	}
	const top = git(repoArg, ["rev-parse", "--show-toplevel"]);
	const repo = top !== null ? existingDir(top) : null;
	if (repo === null || repo !== repoArg) {
		fail("REPO_ROOT the path is not the root of a Git work tree");
		return refuse(requested, failures);
	}

	const receiptRel = ".omp/conveyor-adoption.json";
	const receiptPath = join(repo, receiptRel);
	if (!existsSync(receiptPath)) {
		fail(`RECEIPT_MISSING ${receiptRel} is absent; no sealed admission receipt exists`);
		return refuse(receiptRel, failures);
	}
	let raw: unknown;
	try {
		raw = JSON.parse(readFileSync(receiptPath, "utf8"));
	} catch {
		fail(`RECEIPT_INVALID ${receiptRel} is not readable JSON`);
		return refuse(receiptRel, failures);
	}
	if (!isRecord(raw)) {
		fail("RECEIPT_INVALID the receipt must be a JSON object");
		return refuse(receiptRel, failures);
	}
	const receipt = raw;
	if (receipt.schema !== 1) fail("RECEIPT_SCHEMA receipt schema must be 1");
	const requireText = (key: string): void => { if (!isText(receipt[key])) fail(`RECEIPT_FIELD ${key} must be a non-empty string`); };
	for (const key of ["repo_uuid", "mission", "slug", "plan_revision", "slice_sha256", "bead_id", "run_id", "ledger_rel", "ledger_sha256", "author", "sealed_by"]) requireText(key);
	for (const key of ["sealed_at"]) if (!isDate(receipt[key])) fail(`RECEIPT_FIELD ${key} must be an ISO timestamp`);
	if (isText(receipt["repo_uuid"]) && !UUID.test(receipt["repo_uuid"]) && !HEX64.test(receipt["repo_uuid"])) fail("RECEIPT_FIELD repo_uuid must be a UUID or SHA-256 repository identity");
	if (isText(receipt["plan_revision"]) && !HEX64.test(receipt["plan_revision"])) fail("RECEIPT_FIELD plan_revision must be a 64-hex SHA-256");
	if (isText(receipt["slice_sha256"]) && !HEX64.test(receipt["slice_sha256"])) fail("RECEIPT_FIELD slice_sha256 must be a 64-hex SHA-256");
	if (isText(receipt["ledger_sha256"]) && !HEX64.test(receipt["ledger_sha256"])) fail("RECEIPT_FIELD ledger_sha256 must be a 64-hex SHA-256");
	if (isText(receipt["bead_id"]) && !SAFE_ID.test(receipt["bead_id"])) fail("RECEIPT_FIELD bead_id is not a safe bead id");
	if (isText(receipt["slug"]) && !SAFE_ID.test(receipt["slug"])) fail("RECEIPT_FIELD slug is not a safe slice slug");
	if (isText(receipt["mission"]) && !SAFE_ID.test(receipt["mission"])) fail("RECEIPT_FIELD mission is not a safe mission name");
	if (isText(receipt["bead_id"]) && isText(receipt["run_id"]) && !receipt["run_id"].startsWith(`${receipt["bead_id"]}#`)) fail("RECEIPT_BINDING run_id does not bind the receipt bead");
	const ledgerRel = isText(receipt["ledger_rel"]) ? receipt["ledger_rel"] : "";
	if (!SAFE_REL.test(ledgerRel)) fail("RECEIPT_FIELD ledger_rel must be a repository-relative safe path");
	const sealedBy = isText(receipt["sealed_by"]) ? receipt["sealed_by"] : null;
	const author = isText(receipt["author"]) ? receipt["author"] : null;
	if (sealedBy !== null && author !== null && sealedBy === author) fail("RECEIPT_SEAL sealed_by must differ from the receipt author");
	const roots = receipt["allowed_source_roots"];
	if (!Array.isArray(roots) || roots.length === 0 || roots.some(root => !isText(root))) fail("RECEIPT_FIELD allowed_source_roots must be a non-empty array of paths");
	else {
		let allowsRepo = false;
		for (const root of roots as string[]) {
			if (root.includes("\0")) { fail("RECEIPT_FIELD allowed_source_roots contains an invalid path"); continue; }
			const candidate = isAbsolute(root) ? root : resolve(repo, root);
			const real = existingDir(candidate);
			if (real === null) fail(`RECEIPT_ROOT allowed_source_roots names an unreadable directory ${root}`);
			if (real === repo) allowsRepo = true;
		}
		if (!allowsRepo && existingDir(isAbsolute(roots[0] as string) ? roots[0] as string : resolve(repo, roots[0] as string)) !== null) fail("RECEIPT_ROOT allowed_source_roots does not include this repository root");
	}
	const installedRaw = receipt["installed"];
	if (!isRecord(installedRaw)) fail("RECEIPT_FIELD installed must be an object");
	const installed = isRecord(installedRaw) ? installedRaw : {};
	for (const key of ["version", "path", "sha256"]) if (!isText(installed[key])) fail(`RECEIPT_FIELD installed.${key} must be a non-empty string`);
	if (!isDate(installed["installed_at"])) fail("RECEIPT_FIELD installed.installed_at must be an ISO timestamp");
	if (isText(installed["sha256"]) && !HEX64.test(installed["sha256"])) fail("RECEIPT_FIELD installed.sha256 must be a 64-hex SHA-256");
	if (isText(installed["path"]) && !isAbsolute(installed["path"])) fail("RECEIPT_FIELD installed.path must be absolute");

	const expectedUuid = repoUuid(repo);
	if (expectedUuid !== null && isText(receipt["repo_uuid"]) && receipt["repo_uuid"] !== expectedUuid) fail("REPO_UUID the receipt does not bind this repository");
	if (expectedUuid === null) fail("REPO_UUID this repository has no readable repository identity");

	const installedPath = isText(installed["path"]) ? resolve(installed["path"]) : "";
	if (installedPath !== "" && isText(installed["sha256"])) {
		try {
			const binary = readFileSync(installedPath);
			if (hash(binary) !== installed["sha256"]) fail("INSTALLED_DIGEST installed.path bytes do not match installed.sha256");
		} catch {
			fail("INSTALLED_MISSING installed.path is not a readable executable");
		}
		const env = { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", HOME: process.env.HOME ?? "/nonexistent", LC_ALL: "C" };
		const info = runSync([installedPath, "--info", "--json"], { deadline_s: 20, max_output_bytes: 1 << 20, env });
		if (info.rc !== 0) fail("INSTALLED_INFO the installed executable did not answer --info --json");
		else {
			try {
				const doc = JSON.parse(text(info.stdout)) as Json;
				const data = isRecord(doc["data"]) ? doc["data"] : {};
				const release = isRecord(data["release"]) ? data["release"] : {};
				const platform = isRecord(data["platform"]) ? data["platform"] : {};
				if (data["version"] !== installed["version"]) fail("INSTALLED_VERSION --info version does not match installed.version");
				if (release["identity"] !== "RELEASE_ROOT_RESOLVED") fail("INSTALLED_IDENTITY installed executable is not a resolved release binary");
				if (!isText(release["source_tag"])) fail("INSTALLED_IDENTITY installed executable reports no release source tag");
				if (isText(release["executable"]) && (() => { try { return realpathSync(release["executable"]) !== realpathSync(installedPath); } catch { return true; } })()) fail("INSTALLED_PATH --info executable does not resolve to installed.path");
				if (platform["os"] !== process.platform || platform["arch"] !== process.arch) fail("INSTALLED_PLATFORM installed executable platform differs from this host");
			} catch {
				fail("INSTALLED_INFO installed executable --info output is not valid JSON");
			}
		}
	}

	if (ledgerRel !== "" && SAFE_REL.test(ledgerRel)) {
		const ledgerPath = join(repo, ledgerRel);
		let ledgerBytes: Buffer | null = null;
		try { ledgerBytes = readFileSync(ledgerPath); } catch { fail(`LEDGER_MISSING ${ledgerRel} is not readable`); }
		if (ledgerBytes !== null) {
			if (isText(receipt["ledger_sha256"]) && hash(ledgerBytes) !== receipt["ledger_sha256"]) fail("LEDGER_DIGEST ledger bytes do not match receipt.ledger_sha256");
			let ledgerRaw: unknown = null;
			try { ledgerRaw = JSON.parse(ledgerBytes.toString("utf8")); } catch { fail("LEDGER_INVALID ledger is not readable JSON"); }
			if (isRecord(ledgerRaw)) {
				const ledger = ledgerRaw;
				if (isText(receipt["bead_id"]) && ledger["bead"] !== receipt["bead_id"]) fail("LEDGER_BINDING ledger.bead does not match receipt.bead_id");
				const launch = isRecord(ledger["launch"]) ? ledger["launch"] : null;
				const planGate = isRecord(ledger["planGate"]) ? ledger["planGate"] : null;
				if (launch === null) fail("LEDGER_LAUNCH ledger has no run and installed binary launch binding");
				else {
					if (isText(receipt["run_id"]) && launch["runId"] !== receipt["run_id"]) fail("LAUNCH_RUN ledger.launch.runId does not match receipt.run_id");
					if (launch["live"] !== true) fail("LAUNCH_LIVE ledger.launch.live is not true; diagnostics never credit");
					if (launch["credit"] !== true) fail("LAUNCH_CREDIT ledger.launch.credit is not true; diagnostics never credit");
					if (launch["diagnosticOverride"] !== null) fail("LAUNCH_OVERRIDE ledger.launch records a diagnostic override");
					const binary = isRecord(launch["binary"]) ? launch["binary"] : {};
					if (binary["installed"] !== true) fail("LAUNCH_BINARY ledger.launch.binary is not an installed executable");
					if (isText(installed["sha256"]) && binary["sha256"] !== installed["sha256"]) fail("LAUNCH_BINARY ledger binary digest does not match receipt.installed.sha256");
					if (isText(installed["version"]) && binary["version"] !== installed["version"]) fail("LAUNCH_BINARY ledger binary version does not match receipt.installed.version");
					if (installedPath !== "" && isText(binary["path"]) && resolve(String(binary["path"])) !== installedPath) fail("LAUNCH_BINARY ledger binary path does not match receipt.installed.path");
					if (!isDate(launch["at"])) fail("LAUNCH_TIME ledger.launch.at must be an ISO timestamp");
					else if (isDate(installed["installed_at"]) && Date.parse(launch["at"]) < Date.parse(installed["installed_at"])) fail("LAUNCH_TIME ledger.launch.at predates installed.installed_at");
				}
				if (planGate === null) fail("PLAN_GATE ledger has no plan gate receipt");
				else {
					if (planGate["configured"] !== true) fail("PLAN_GATE ledger.planGate.configured is not true");
					if (planGate["shadow"] !== false) fail("PLAN_GATE ledger.planGate.shadow is not false; shadow evidence cannot pass");
					if (!Array.isArray(planGate["reasons"]) || planGate["reasons"].length !== 0) fail("PLAN_GATE ledger.planGate.reasons is not empty");
					if (!Array.isArray(planGate["metrics"]) || planGate["metrics"].length !== 0) fail("PLAN_GATE ledger.planGate.metrics is not empty");
					if (isText(receipt["mission"]) && planGate["mission"] !== receipt["mission"]) fail("PLAN_GATE ledger.planGate.mission does not match receipt.mission");
					if (isText(receipt["slug"]) && planGate["slug"] !== receipt["slug"]) fail("PLAN_GATE ledger.planGate.slug does not match receipt.slug");
					if (isText(receipt["plan_revision"]) && planGate["planRevision"] !== receipt["plan_revision"]) fail("PLAN_GATE ledger.planGate.planRevision does not match receipt.plan_revision");
					if (isText(receipt["slice_sha256"]) && planGate["sliceSha256"] !== receipt["slice_sha256"]) fail("PLAN_GATE ledger.planGate.sliceSha256 does not match receipt.slice_sha256");
					if (!isText(planGate["graphRevision"]) || !HEX64.test(String(planGate["graphRevision"]))) fail("PLAN_GATE ledger.planGate.graphRevision is not a 64-hex digest");
					if (!isText(planGate["scorerId"])) fail("PLAN_GATE ledger.planGate.scorerId is missing");
					if (!isDate(planGate["at"])) fail("PLAN_GATE ledger.planGate.at must be an ISO timestamp");
					else if (isDate(installed["installed_at"]) && Date.parse(planGate["at"]) < Date.parse(installed["installed_at"])) fail("PLAN_GATE ledger.planGate.at predates installed.installed_at");
				}
				const state = ledger["state"];
				const roles = isRecord(ledger["roles"]) ? ledger["roles"] : {};
				const builder = isRecord(roles["builder"]) ? roles["builder"] : {};
				const checkouts = Array.isArray(ledger["checkouts"]) ? ledger["checkouts"] : [];
				if (state === "ADMITTED") fail("LEDGER_START ledger stopped at ADMITTED; no admissible start was observed");
				else if (typeof state === "string" && (state.startsWith("DEFERRED:") || state.startsWith("CANCELLED:"))) fail("LEDGER_START ledger did not start an admissible run");
				if (checkouts.length === 0 && !isText(builder["workspace"])) fail("LEDGER_START ledger has no builder checkout or workspace proving a start");
				if (sealedBy !== null && isText(ledger["seat"]) && sealedBy === ledger["seat"]) fail("RECEIPT_SEAL sealed_by must be a non-author, distinct from the admitting seat");
				if (isDate(receipt["sealed_at"]) && isDate(planGate?.["at"]) && Date.parse(receipt["sealed_at"]) < Date.parse(String(planGate["at"]))) fail("RECEIPT_SEAL sealed_at predates the admitted plan gate");
			}
		}
	}
	return failures.length === 0 ? pass(receiptRel, receipt) : refuse(receiptRel, failures);
}

function pass(receiptRel: string, receipt: Json): number {
	console.log(JSON.stringify({ overall: "VERIFIED", receipt: receiptRel, run_id: receipt["run_id"], bead_id: receipt["bead_id"], installed: receipt["installed"] }, null, 2));
	return 0;
}

function refuse(receipt: string, failures: readonly string[]): number {
	console.log(JSON.stringify({ overall: "REFUSED", receipt, failures }, null, 2));
	return 1;
}

process.exit(main());
