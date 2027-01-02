import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:net";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { privateLock, PrivateLockError } from "./kitlib/lock.ts";
import { incarnationSync } from "./kitlib/proc.ts";
import { runSync, type RunResult } from "./kitlib/run.ts";
import { serviceHome } from "./service.ts";
import {
	activeStampsForSeat, appendOwnerReceipt, buildOwnerStamp, CHECKOUT_OWNER_CAP, checkoutOwnerRoot,
	checkoutReceiptId, checkoutSettleArgv, ensureOwnerDirectory, instanceId, isoAt, isCheckoutPurpose,
	isValidOwnerStampName, nameSuffix, OWNER_BEAD_PATTERN, OWNER_REV_PATTERN, OWNER_SEAT_PATTERN,
	ownerLockStateDir, ownerNameFor, ownerRefusal, ownerStampForName, ownerStampPath, ownerStampsDir,
	parseLeaseMs, pruneStaleOwnerStamps, readOwnerStamps, writeOwnerStamp, type CheckoutOwnerReceipt, type OwnerCreateResult, type OwnerRefusal,
} from "./checkout-owners.ts";
import type { CliResult, ParsedCommand } from "./cli.ts";

/** Test-only seam for the T1 plants; production code never sets these. */
export const __testing: { skipLock: boolean; allowUnstamped: boolean; skipStampWrite: boolean; lsFailureAsEmpty: boolean } = {
	skipLock: false, allowUnstamped: false, skipStampWrite: false, lsFailureAsEmpty: false,
};

export type EnrolledSeat = { principal: string; seat: string; token_sha256: string };
export type SeatCredential = { principal: string; seat: string; token: string };
export type BrokerContext = {
	/** Managed owner root: <state>/omp-kit/ovnfs-owner. */
	root: string;
	/** Lock state dir: <state>/omp-kit. */
	stateDir: string;
	seats: readonly EnrolledSeat[];
	/** Absolute ovnfs executable used by the broker, never the shell shim. */
	ovnfsBin: string;
	run?: typeof runSync;
	now?: () => number;
	newInstance?: () => string;
	suffix?: () => string;
	pid?: number;
	processStart?: string;
	session?: string | null;
};
export type BrokerCreateInput = {
	credential: string;
	bead: string;
	purpose: string;
	source?: string;
	rev?: string | null;
	name?: string | null;
	lease?: string | null;
};

function tokenHash(token: string): string {
	return createHash("sha256").update(token, "utf8").digest("hex");
}

function enrolledSeat(context: BrokerContext, credential: string): EnrolledSeat | null {
	if (typeof credential !== "string" || credential === "") return null;
	const hash = tokenHash(credential);
	return context.seats.find((seat) => seat.token_sha256 === hash) ?? null;
}

/** The pinned absolute ovnfs executable; OMP_KIT_OVNFS_BIN is a fixture override, still required to be absolute. */
export function ovnfsOwnerBinary(options: { home: string; env?: NodeJS.ProcessEnv; exists?: (path: string) => boolean }): string | null {
	const env = options.env ?? process.env;
	const exists = options.exists ?? existsSync;
	const override = env.OMP_KIT_OVNFS_BIN;
	if (typeof override === "string" && override !== "") return isAbsolute(override) && resolve(override) === override ? override : null;
	const home = options.home;
	if (!isAbsolute(home)) return null;
	if (exists("/opt/homebrew/bin/ovnfs")) return "/opt/homebrew/bin/ovnfs";
	if (exists("/usr/local/bin/ovnfs")) return "/usr/local/bin/ovnfs";
	const pinned = join(home, ".local", "bin", "ovnfs");
	return isAbsolute(pinned) && resolve(pinned) === pinned ? pinned : null;
}

export function loadBrokerSeats(document: unknown): EnrolledSeat[] | null {
	if (document === null || typeof document !== "object" || Array.isArray(document)) return null;
	const holder = document as Record<string, unknown>;
	if (holder.schema_version !== 1 || !Array.isArray(holder.seats)) return null;
	const seats: EnrolledSeat[] = [];
	const principals = new Set<string>(), ids = new Set<string>(), tokens = new Set<string>();
	for (const raw of holder.seats) {
		if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
		const row = raw as Record<string, unknown>;
		if (typeof row.principal !== "string" || !OWNER_SEAT_PATTERN.test(row.principal)) return null;
		if (typeof row.seat !== "string" || !OWNER_SEAT_PATTERN.test(row.seat)) return null;
		if (typeof row.token_sha256 !== "string" || !/^[0-9a-f]{64}$/.test(row.token_sha256)) return null;
		if (principals.has(row.principal) || ids.has(row.seat) || tokens.has(row.token_sha256)) return null;
		principals.add(row.principal); ids.add(row.seat); tokens.add(row.token_sha256);
		seats.push({ principal: row.principal, seat: row.seat, token_sha256: row.token_sha256 });
	}
	return seats;
}

export function loadSeatCredential(document: unknown): SeatCredential | null {
	if (document === null || typeof document !== "object" || Array.isArray(document)) return null;
	const row = document as Record<string, unknown>;
	if (row.schema_version !== 1) return null;
	if (typeof row.principal !== "string" || !OWNER_SEAT_PATTERN.test(row.principal)) return null;
	if (typeof row.seat !== "string" || !OWNER_SEAT_PATTERN.test(row.seat)) return null;
	if (typeof row.token !== "string" || row.token.length < 8 || row.token.length > 256) return null;
	return { principal: row.principal, seat: row.seat, token: row.token };
}

export function brokerStateDir(ownerRoot: string): string {
	return join(ownerLockStateDir(ownerRoot), "ovnfs-broker");
}

/** Count raw managed checkouts that have no schema-1 owner stamp. A raw ovnfs bypass stays possible and visible. */
export function countUnstampedCheckouts(context: BrokerContext, source: string): number {
	if (__testing.allowUnstamped) return 0;
	const rows = listedRows(context, source);
	if (rows === null) return -1;
	const stamps = readOwnerStamps(context.root).stamps;
	return rows.filter((row) => row.source === source && ownerStampForName(stamps, row.name) === null).length;
}

function runOvnfs(context: BrokerContext, argv: readonly string[], cwd: string): RunResult {
	const run = context.run ?? runSync;
	return run(argv, { cwd, deadline_s: 15, max_output_bytes: 1 << 20 });
}

type ListedRow = { name: string; id: string | null; source: string | null };
function listedRows(context: BrokerContext, source: string): ListedRow[] | null {
	const result = runOvnfs(context, [context.ovnfsBin, "ls", "--json"], source);
	if (result.timed_out || result.killed || result.truncated || result.rc !== 0) return __testing.lsFailureAsEmpty ? [] : null;
	try {
		const parsed: unknown = JSON.parse(new TextDecoder().decode(result.stdout));
		const list = parsed !== null && typeof parsed === "object" && !Array.isArray(parsed) && "checkouts" in parsed
			? parsed.checkouts : parsed;
		if (!Array.isArray(list)) return null;
		const rows: ListedRow[] = [];
		for (const entry of list) {
			if (entry === null || typeof entry !== "object" || Array.isArray(entry)) continue;
			const row = entry as Record<string, unknown>;
			if (typeof row.name !== "string" || !isValidOwnerStampName(row.name)) continue;
			if ("source" in row && typeof row.source !== "string") return null;
			rows.push({ name: row.name, id: typeof row.id === "string" && row.id !== "" ? row.id : null, source: typeof row.source === "string" ? row.source : null });
		}
		return rows;
	} catch {
		return __testing.lsFailureAsEmpty ? [] : null;
	}
}

/** One locked broker admission: cap, raw-state check, absolute-binary creation, stamp, ledger and reconcile. */
export async function createOwnerCheckout(context: BrokerContext, input: BrokerCreateInput): Promise<OwnerCreateResult> {
	const bead = typeof input.bead === "string" ? input.bead : "";
	if (!OWNER_BEAD_PATTERN.test(bead)) return ownerRefusal("CHECKOUT_OWNER_INVALID", "checkout new needs a valid --bead ID", "Pass --bead ID, for example --bead ompkit-4ssfue.1.", 2);
	const purpose = input.purpose;
	if (!isCheckoutPurpose(purpose)) return ownerRefusal("CHECKOUT_OWNER_INVALID", "--purpose must be build, repro, reanchor, land, review or verify", "Pass --purpose build (or another named purpose); no checkout was created.", 2);
	const source = input.source ?? "";
	if (!isAbsolute(source) || resolve(source) !== source) return ownerRefusal("CHECKOUT_OWNER_INVALID", "--source must be an absolute normalized directory", "Pass --source DIR or run from the project directory; no checkout was created.", 2);
	const rev = typeof input.rev === "string" && input.rev !== "" ? input.rev : null;
	if (rev !== null && !OWNER_REV_PATTERN.test(rev)) return ownerRefusal("CHECKOUT_OWNER_INVALID", "--rev must be a commit SHA of 4 to 64 hex digits", "Pass --rev SHA, or omit it; no checkout was created.", 2);
	const requestedName = typeof input.name === "string" && input.name !== "" ? input.name : null;
	if (requestedName !== null && !isValidOwnerStampName(requestedName)) return ownerRefusal("CHECKOUT_OWNER_INVALID", "--name must be a lowercase ovnfs checkout name", "Pass --name NAME matching ^[a-z0-9][a-z0-9._-]{0,63}$; no checkout was created.", 2);
	const lease = parseLeaseMs(typeof input.lease === "string" && input.lease !== "" ? input.lease : undefined);
	if (!lease.ok) return ownerRefusal("CHECKOUT_OWNER_INVALID", lease.message, "Pass --lease 8h (1 minute to 72 hours); no checkout was created.", 2);
	const seat = enrolledSeat(context, input.credential);
	if (seat === null) return ownerRefusal("CHECKOUT_NOT_ENROLLED", "This seat is not enrolled with the ovnfs broker", "Run the installed scripts/install-ovnfs-broker.sh enroll --workspace WORKSPACE --seat-map FILE --rollback ROLLBACK; no checkout was created.", 2);
	if (!isAbsolute(context.ovnfsBin) || resolve(context.ovnfsBin) !== context.ovnfsBin) return ownerRefusal("CHECKOUT_OWNER_INVALID", "The broker has no absolute ovnfs executable", "Install ovnfs or set the broker binary path; no checkout was created.", 2);

	let release: (() => unknown) | null = null;
	if (!__testing.skipLock) {
		try {
			const lock = await privateLock({ namespace: "checkout-owner", name: "broker" }, { state_dir: context.stateDir, deadline_s: 30 });
			release = () => lock.release();
		} catch (error) {
			const code = error instanceof PrivateLockError ? error.evidence.code : "DEADLINE";
			const turn = code === "DEADLINE"
				? "Another owner-cap operation holds the broker lock; retry shortly."
				: "Repair the broker state directory permission or ownership, then retry.";
			return ownerRefusal("CHECKOUT_LOCK_UNAVAILABLE", `checkout new could not take the owner lock (${code})`, turn, 1);
		}
	}
	try {
		const nowMs = (context.now ?? Date.now)();
		const stampRead = readOwnerStamps(context.root);
		if (stampRead.invalid.length > 0)
			return ownerRefusal("CHECKOUT_STATE_UNREADABLE", `owner stamps are unreadable or invalid: ${stampRead.invalid.slice(0, 4).join(", ")}`,
				"Restore the named stamp file or reconcile it before creating another checkout; no checkout was created.", 1);
		let occupied: ReadonlySet<string> | undefined;
		if (!__testing.allowUnstamped) {
			const rows = listedRows(context, source);
			if (rows === null)
				return ownerRefusal("CHECKOUT_STATE_UNREADABLE", "The managed checkout list could not be read for the stamp check",
					"Repair the ovnfs state/list reply, then retry; no checkout was created.", 1);
			occupied = new Set(rows.map((row) => row.name));
			pruneStaleOwnerStamps(context.root, occupied, seat.seat);
		}
		const active = activeStampsForSeat(stampRead.stamps, seat.seat, occupied);
		if (active.length >= CHECKOUT_OWNER_CAP) {
			const oldest = active[0]!;
			const settle = checkoutSettleArgv(oldest.name);
			return ownerRefusal("CHECKOUT_CAP", `Seat ${seat.seat} already has ${active.length} active checkouts (cap ${CHECKOUT_OWNER_CAP}); oldest is ${oldest.name}`,
				`Remove the oldest instance first (settle is added in ompkit-4ssfue.4): ${settle.join(" ")} (if its checkout is already gone, prune the stale stamp with: rm -f ${ownerStampPath(context.root, oldest.instance)}); then retry checkout new --bead ${bead} --purpose ${purpose}.`, 10,
				{ cap: CHECKOUT_OWNER_CAP, active: active.length, seat: seat.seat, oldest: {
					instance: oldest.instance, name: oldest.name, bead: oldest.bead, created_at: oldest.created_at,
					expires_at: oldest.expires_at, lease_until: oldest.expires_at, settle_argv: settle,
				}, settle_argv: settle });
		}
		await Promise.resolve();
		const instance = (context.newInstance ?? instanceId)();
		const name = ownerNameFor(bead, requestedName, (context.suffix ?? nameSuffix)());
		if (!isValidOwnerStampName(name)) return ownerRefusal("CHECKOUT_OWNER_INVALID", "The computed checkout name is invalid", "Pass --name NAME; no checkout was created.", 2);
		const createArgs = [context.ovnfsBin, "new", "--name", name, ...(rev === null ? [] : ["--rev", rev])];
		const created = runOvnfs(context, createArgs, source);
		if (created.timed_out || created.killed || created.truncated || created.rc !== 0) {
			const stderr = new TextDecoder().decode(created.stderr).trim().slice(0, 400);
			return ownerRefusal("CHECKOUT_CREATE_FAILED", `ovnfs new failed (rc ${created.rc ?? "none"}${stderr ? `: ${stderr}` : ""})`,
				"Repair ovnfs and the source directory, then retry; no stamp was recorded.", 1, { name, argv: createArgs });
		}
		const afterRows = listedRows(context, source);
		const nativeId = afterRows?.find((row) => row.name === name)?.id ?? null;
		if (nativeId === null) {
			const removed = runOvnfs(context, [context.ovnfsBin, "rm", name], source);
			const rolledBack = !removed.timed_out && !removed.killed && !removed.truncated && removed.rc === 0;
			return ownerRefusal(rolledBack ? "CHECKOUT_STAMP_FAILED" : "CHECKOUT_RECONCILE_REQUIRED",
				`created checkout ${name} has no native checkout instance id${rolledBack ? "; removed" : "; rollback removal failed"}`,
				rolledBack ? `The created checkout was removed; repair the ovnfs listing and retry.` : `Remove ${name} with the pinned ovnfs binary (${context.ovnfsBin} rm ${name}) and retry; no stamp was recorded.`,
				1, { name, instance });
		}
		const pid = context.pid ?? process.pid;
		const processStart = context.processStart ?? incarnationSync(pid)?.start ?? "";
		const stamp = { ...buildOwnerStamp({
			instance, name, source, base: rev, seat: seat.seat, session: context.session ?? null,
			pid, process_start: processStart, bead, purpose, nowMs, leaseMs: lease.ms,
		}), ovnfs_instance: nativeId };
		const receiptBase = {
			schema_version: 1 as const, receipt: checkoutReceiptId(instance, stamp.created_at), instance, name,
			seat: seat.seat, bead, purpose, at: isoAt(nowMs),
		};
		const replace = (name: string): boolean => {
			const removed = runOvnfs(context, [context.ovnfsBin, "rm", name], source);
			return !removed.timed_out && !removed.killed && !removed.truncated && removed.rc === 0;
		};
		if (!__testing.skipStampWrite) {
			try {
				writeOwnerStamp(context.root, stamp);
			} catch (error) {
				const removed = replace(name);
				const receipt: CheckoutOwnerReceipt = { ...receiptBase, action: "reconciled", code: "CHECKOUT_STAMP_FAILED" };
				appendOwnerReceipt(context.root, receipt);
				if (!removed)
					return ownerRefusal("CHECKOUT_RECONCILE_REQUIRED", `Stamp failed and ${name} could not be removed`,
						`Remove ${name} with the pinned ovnfs binary (${context.ovnfsBin} rm ${name}) and settle ${name}; no valid stamp exists.`, 1,
						{ name, instance, reconcile_argv: [context.ovnfsBin, "rm", name] });
				return ownerRefusal("CHECKOUT_STAMP_FAILED", `Stamp write failed: ${error instanceof Error ? error.message.slice(0, 200) : "unknown error"}`,
					"The created checkout was removed under the same lock; repair the owner state directory and retry.", 1, { name, instance });
			}
		}
		const receipt: CheckoutOwnerReceipt = { ...receiptBase, action: "created", code: null };
		const appended = appendOwnerReceipt(context.root, receipt);
		if (!appended.ok) {
			const removed = replace(name);
			if (!removed) {
				return ownerRefusal("CHECKOUT_RECONCILE_REQUIRED", `Receipt ${receipt.receipt} failed (${appended.code}) and ${name} could not be removed`,
					`Remove ${name} and repair the receipt ledger; no ledger identity was recorded.`, 1,
					{ name, instance, receipt_id: receipt.receipt, code: appended.code });
			}
			return ownerRefusal("CHECKOUT_LEDGER_FAILED", `Receipt ${receipt.receipt} failed: ${appended.message}`,
				"The created checkout was removed under the same lock; repair the receipt ledger and retry.", 1, { name, instance, code: appended.code });
		}
		return {
			ok: true, stamp, receipt, stamp_path: ownerStampPath(context.root, instance),
			instance, name, settle_argv: checkoutSettleArgv(name),
		};
	} finally {
		if (release !== null) release();
	}
}

function cliRefusal(result: OwnerRefusal): CliResult {
	return {
		code: result.rc, data: { overall: result.code === "CHECKOUT_CAP" ? "REFUSED" : "NOT_RUN", ...(result.data ?? {}), code: result.code },
		errors: [{ code: result.code, message: result.message, remediation: result.remediation }],
		verification: result.code === "CHECKOUT_CAP" ? "PERFORMED" : "NOT_RUN",
	};
}

function fixtureContext(home: string, env: NodeJS.ProcessEnv): { context: BrokerContext; credential: string } | { error: string; remediation: string } {
	const root = checkoutOwnerRoot({ home, xdgStateHome: env.XDG_STATE_HOME });
	const brokerDir = brokerStateDir(root);
	let seatsDocument: unknown, credentialDocument: unknown;
	try {
		seatsDocument = JSON.parse(readFileSync(join(brokerDir, "seats.json"), "utf8"));
	} catch {
		return { error: "The broker seat map is missing or unreadable", remediation: "Run the installed scripts/install-ovnfs-broker.sh enroll --workspace WORKSPACE --seat-map FILE --rollback ROLLBACK; no checkout was created." };
	}
	const seats = loadBrokerSeats(seatsDocument);
	if (seats === null) return { error: "The broker seat map is invalid", remediation: "Repair the enrolled seat map (mode 0600, schema 1); no checkout was created." };
	try {
		credentialDocument = JSON.parse(readFileSync(join(brokerDir, "seat.json"), "utf8"));
	} catch {
		return { error: "This seat has no broker credential", remediation: "Run scripts/install-ovnfs-broker.sh enroll --workspace WORKSPACE --seat-map FILE --rollback ROLLBACK; no checkout was created." };
	}
	const credential = loadSeatCredential(credentialDocument);
	if (credential === null) return { error: "The broker seat credential is invalid", remediation: "Re-enroll this seat with the installed broker installer; no checkout was created." };
	if (!seats.some((row) => row.principal === credential.principal && row.seat === credential.seat && row.token_sha256 === tokenHash(credential.token)))
		return { error: "The broker seat credential does not match an enrolled seat", remediation: "Re-enroll this seat; no checkout was created." };
	const bin = ovnfsOwnerBinary({ home, env });
	if (bin === null) return { error: "The broker has no absolute ovnfs executable", remediation: "Install ovnfs or set an absolute OMP_KIT_OVNFS_BIN; no checkout was created." };
	return {
		credential: credential.token,
		context: {
			root, stateDir: ownerLockStateDir(root), seats, ovnfsBin: bin, session: env.PI_SESSION_ID ?? null,
			pid: process.pid, processStart: incarnationSync(process.pid)?.start ?? "",
		},
	};
}

export async function checkoutNewCommand(request: ParsedCommand): Promise<CliResult> {
	let home: string;
	try { home = serviceHome(); } catch {
		return { code: 2, data: { overall: "UNAVAILABLE" }, errors: [{ code: "HOME_UNAVAILABLE", message: "checkout commands need an absolute HOME", remediation: "Run with an absolute HOME; no checkout was created." }], verification: "NOT_RUN" };
	}
	const beadFlag = request.flags.get("--bead"), purposeFlag = request.flags.get("--purpose");
	const sourceFlag = request.flags.get("--source"), revFlag = request.flags.get("--rev");
	const nameFlag = request.flags.get("--name"), leaseFlag = request.flags.get("--lease");
	if (typeof beadFlag !== "string" || !OWNER_BEAD_PATTERN.test(beadFlag))
		return cliRefusal(ownerRefusal("CHECKOUT_OWNER_INVALID", "checkout new needs a valid --bead ID", "Pass --bead ID, for example --bead ompkit-4ssfue.1.", 2));
	if (typeof purposeFlag !== "string" || !isCheckoutPurpose(purposeFlag))
		return cliRefusal(ownerRefusal("CHECKOUT_OWNER_INVALID", "--purpose must be build, repro, reanchor, land, review or verify", "Pass --purpose build (or another named purpose); no checkout was created.", 2));
	const source = typeof sourceFlag === "string" && sourceFlag !== "" ? sourceFlag : process.cwd();
	if (!isAbsolute(source) || resolve(source) !== source)
		return cliRefusal(ownerRefusal("CHECKOUT_OWNER_INVALID", "--source must be an absolute normalized directory", "Pass --source DIR or run from the project directory; no checkout was created.", 2));
	const fixture = fixtureContext(home, process.env);
	if ("error" in fixture) return cliRefusal(ownerRefusal("CHECKOUT_NOT_ENROLLED", fixture.error, fixture.remediation, 2));
	const result = await createOwnerCheckout(fixture.context, {
		credential: fixture.credential, bead: beadFlag, purpose: purposeFlag, source,
		rev: typeof revFlag === "string" ? revFlag : null,
		name: typeof nameFlag === "string" ? nameFlag : null,
		lease: typeof leaseFlag === "string" ? leaseFlag : null,
	});
	if (!result.ok) return cliRefusal(result);
	return {
		code: 0,
		data: {
			overall: "CREATED", instance: result.instance, name: result.name, seat: result.stamp.seat,
			bead: result.stamp.bead, purpose: result.stamp.purpose, stamp_path: result.stamp_path,
			receipt_id: result.receipt.receipt, stamp: result.stamp, settle_argv: result.settle_argv,
			unstamped_count: countUnstampedCheckouts(fixture.context, source), text: `created ${result.name} (${result.instance})`,
		},
		commands: [result.settle_argv.join(" ")],
		verification: "PERFORMED",
	};
}

export async function checkoutBrokerCommand(request: ParsedCommand): Promise<CliResult> {
	let home: string;
	try { home = serviceHome(); } catch {
		return { code: 2, data: { overall: "UNAVAILABLE" }, errors: [{ code: "HOME_UNAVAILABLE", message: "checkout broker needs an absolute HOME", remediation: "Run under launchd with an absolute HOME; no broker was started." }], verification: "NOT_RUN" };
	}
	const workspace = request.flags.get("--workspace");
	if (typeof workspace !== "string" || !isAbsolute(workspace) || resolve(workspace) !== workspace)
		return cliRefusal(ownerRefusal("CHECKOUT_OWNER_INVALID", "checkout broker needs an absolute --workspace", "Run scripts/install-ovnfs-broker.sh provision --workspace WORKSPACE --rollback ROLLBACK; no broker was started.", 2));
	const root = checkoutOwnerRoot({ home, xdgStateHome: process.env.XDG_STATE_HOME });
	const brokerDir = brokerStateDir(root);
	let seatsDocument: unknown;
	try { seatsDocument = JSON.parse(readFileSync(join(brokerDir, "seats.json"), "utf8")); } catch {
		return cliRefusal(ownerRefusal("CHECKOUT_NOT_ENROLLED", "The broker seat map is missing or unreadable", "Enroll a seat map with scripts/install-ovnfs-broker.sh enroll; no broker was started.", 2));
	}
	const seats = loadBrokerSeats(seatsDocument);
	const bin = ovnfsOwnerBinary({ home, env: process.env });
	if (seats === null || bin === null)
		return cliRefusal(ownerRefusal("CHECKOUT_OWNER_INVALID", "The broker seat map or ovnfs binary is invalid", "Re-run the broker installer provision and enroll; no broker was started.", 2));
	const socket = join(brokerDir, "broker.sock");
	if (existsSync(socket)) {
		// A second broker on the same managed state is never started: the lock and socket belong to one owner.
		return { code: 0, data: { overall: "RUNNING", socket, workspace, seats: seats.length }, verification: "PERFORMED" };
	}
	ensureOwnerDirectory(brokerDir);
	const context: BrokerContext = { root, stateDir: ownerLockStateDir(root), seats, ovnfsBin: bin };
	createServer((connection) => {
		let buffer = "";
		connection.on("data", (chunk) => {
			buffer += chunk.toString("utf8");
			const newline = buffer.indexOf("\n");
			if (newline < 0 || buffer.length > 1 << 20) return;
			const line = buffer.slice(0, newline);
			buffer = buffer.slice(newline + 1);
			let parsed: unknown;
			try { parsed = JSON.parse(line); } catch {
				connection.end(`${JSON.stringify({ ok: false, error: "malformed JSON request" })}\n`); return;
			}
			const requestBody = parsed !== null && typeof parsed === "object" ? parsed as Record<string, unknown> : {};
			createOwnerCheckout(context, {
				credential: typeof requestBody.credential === "string" ? requestBody.credential : "",
				bead: typeof requestBody.bead === "string" ? requestBody.bead : "",
				purpose: typeof requestBody.purpose === "string" ? requestBody.purpose : "",
				source: typeof requestBody.source === "string" ? requestBody.source : workspace,
				rev: typeof requestBody.rev === "string" ? requestBody.rev : null,
				name: typeof requestBody.name === "string" ? requestBody.name : null,
				lease: typeof requestBody.lease === "string" ? requestBody.lease : null,
			}).then((result) => connection.end(`${JSON.stringify(result)}\n`));
		});
	}).listen(socket);
	return { code: 0, data: { overall: "RUNNING", socket, workspace, seats: seats.length, text: `broker serving ${socket}` }, verification: "PERFORMED" };
}
