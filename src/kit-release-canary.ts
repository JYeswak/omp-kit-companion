import { randomUUID } from "node:crypto";
import { closeSync, constants, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, symlinkSync, writeFileSync, writeSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";
import { loadedKitBundle, readKitLoad, type KitLoadReceipt } from "./kit-load-receipt.ts";
import { run } from "./kitlib/run.ts";
import { ownedTmp } from "./kitlib/tmp.ts";
import { isRecord } from "./type-guards.ts";
import { atomicReplaceBytes } from "./kitlib/io.ts";

/** The durable canary verdict a seat may consult before it is told to restart. One file per exact
 * release under the kit state root; absence, a different release, a different manifest or bundle, or
 * a non-pass verdict is "no canary", never "assume fine". */
export const CANARY_SCHEMA = 1;
export interface KitCanaryPass {
	schema: number;
	verdict: "pass";
	version: string;
	manifestSha256: string;
	bundleSha256: string;
	activationId: string;
	activatedAtMs: number;
	passedAtMs: number;
}

export function canaryReceiptPath(stateRoot: string, version: string): string {
	if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error("KIT_CANARY_IDENTITY_INVALID");
	return join(stateRoot, "omp-kit", "canary", `${version}.json`);
}

/** Record one observed activation as the canary pass for `version`. Atomic, 0600. A pass already
 * recorded for the same release and bytes is kept when it is newer: an older observation never
 * replaces it, so readiness evidence cannot be downgraded. */
export function writeCanaryPass(stateRoot: string, version: string, observation: KitCanaryObservation, passedAtMs = Date.now()): KitCanaryPass {
	if (observation.version !== version) throw new Error("KIT_CANARY_IDENTITY_INVALID");
	const record: KitCanaryPass = { schema: CANARY_SCHEMA, verdict: "pass", version, manifestSha256: observation.manifestSha256,
		bundleSha256: observation.bundleSha256, activationId: observation.activationId,
		activatedAtMs: observation.activatedAtMs, passedAtMs };
	const path = canaryReceiptPath(stateRoot, version);
	const existing = readCanaryPass(stateRoot, version, record.manifestSha256, record.bundleSha256);
	if (existing !== null && existing.passedAtMs > record.passedAtMs) return existing;
	// atomicReplaceBytes refuses a missing parent; the kit state root may not exist on a fresh host.
	mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
	atomicReplaceBytes(path, Buffer.from(`${JSON.stringify(record)}\n`), { mode: 0o600, durability: "none" });
	return record;
}

/** The pass for exactly this release and these bytes, or null. Byte-bound: a receipt whose manifest or
 * bundle differs is a no. Unreadable, malformed or foreign-schema is a no, never a yes. */
export function readCanaryPass(stateRoot: string, version: string, manifestSha256: string, bundleSha256: string): KitCanaryPass | null {
	let path: string;
	try { path = canaryReceiptPath(stateRoot, version); } catch { return null; }
	let text: string;
	try {
		if (!lstatSync(path).isFile()) return null;
		text = readFileSync(path, "utf8");
	} catch { return null; }
	let parsed: unknown;
	try { parsed = JSON.parse(text); } catch { return null; }
	if (!isRecord(parsed) || parsed.schema !== CANARY_SCHEMA || parsed.verdict !== "pass") return null;
	if (parsed.version !== version || parsed.manifestSha256 !== manifestSha256 || parsed.bundleSha256 !== bundleSha256) return null;
	if (typeof parsed.activationId !== "string" || !Number.isInteger(parsed.activatedAtMs) || !Number.isInteger(parsed.passedAtMs)) return null;
	if ((parsed.activatedAtMs as number) > (parsed.passedAtMs as number)) return null;
	return parsed as unknown as KitCanaryPass;
}

export interface KitCanaryInput {
	prefix: string;
	stateRoot: string;
	version: string;
	launcher: string;
}

/** Historical proof from one fresh, isolated, live OMP activation; not proof of a fleet restart. */
export type KitCanaryObservation = Pick<KitLoadReceipt,
	"pid" | "processStart" | "activationId" | "activatedAtMs" | "version" | "manifestSha256" | "bundleSha256" | "journalSha256">;

const MAX_RPC_BYTES = 256 * 1024;
const PROBE_MODEL = "kit-lifecycle-fixture/lifecycle";
const ENTRY = "extensions/kit-upgrade-notice.ts";

/** Use OMP's session metadata RPC only, not an inference turn. The child executes the authenticated
 * extension and no other extension, with an empty HOME and without inheriting any credentials. */
export async function observeKitCanary(input: KitCanaryInput): Promise<KitCanaryObservation> {
	if (!/^\d+\.\d+\.\d+$/.test(input.version) || !isAbsolute(input.launcher)) throw new Error("KIT_CANARY_IDENTITY_INVALID");
	const prefix = realpathSync(input.prefix);
	const launcher = realpathSync(input.launcher);
	const work = ownedTmp("kit-release-canary", { root: input.stateRoot });
	try {
		const home = join(work.path, "home");
		const opt = join(home, ".local", "opt");
		const agent = join(home, ".omp", "agent");
		const composer = join(home, ".local", "state", "omp-kit", "composer");
		mkdirSync(opt, { recursive: true });
		mkdirSync(agent, { recursive: true });
		symlinkSync(prefix, join(opt, "omp-kit"), "dir");
		const entry = join(prefix, "releases", input.version, ENTRY);
		const bundle = loadedKitBundle(home, pathToFileURL(entry).href);
		if (bundle?.version !== input.version) throw new Error("KIT_CANARY_TARGET_UNVERIFIED");
		const sessions = join(work.path, "sessions");
		mkdirSync(sessions);
		const journal = join(sessions, "canary.jsonl");
		const started = Date.now();
		const id = randomUUID();
		writeFileSync(journal, `${JSON.stringify({ type: "session", version: 3, id,
			timestamp: new Date(started).toISOString(), cwd: work.path })}\n`, { mode: 0o600 });
		writeFileSync(join(agent, "models.yml"), [
			"providers:", "  kit-lifecycle-fixture:", "    baseUrl: http://127.0.0.1:1/v1",
			"    apiKey: fixture-no-credential", "    api: openai-completions", "    models:",
			"      - id: lifecycle", "        name: Lifecycle only", "        supportsTools: false",
			"        contextWindow: 128000", "",
		].join("\n"), { mode: 0o600 });

		// The RPC stdin must remain open while verifying the process birth. A finite stdin payload
		// would let OMP tear down its live receipt before the parent can read it.
		const fifo = join(work.path, "rpc-input");
		const env = { HOME: home, PATH: "/usr/bin:/bin", TMPDIR: work.path, NO_COLOR: "1", TERM: "dumb" };
		const created = await run(["mkfifo", fifo], { env, cwd: work.path, deadline_s: 2 });
		if (created.rc !== 0 || created.timed_out) throw new Error("KIT_CANARY_TRANSPORT_UNAVAILABLE");
		const readFd = openSync(fifo, constants.O_RDONLY | constants.O_NONBLOCK);
		try {
			const writeFd = openSync(fifo, constants.O_WRONLY | constants.O_NONBLOCK);
			try {
				writeSync(writeFd, `${JSON.stringify({ type: "get_state", id })}\n`);
				const decoder = new TextDecoder();
				const stopping = new AbortController();
				const inspected = new Error("KIT_CANARY_INSPECTED");
				const evidence: { load?: KitLoadReceipt } = {};
				let remainder = "", bytes = 0;
				// macOS sandbox-exec forbids the system's setuid ps, which the shipped witness
				// needs to bind the incarnation. This is an offline, credential-free process, not G4.
				const result = await run([
					"/bin/sh", "-c", 'input=$1; shift; exec "$@" <"$input"', "kit-canary", fifo,
					launcher, "--mode=rpc", "--offline", "--no-ui", "--no-extensions", "-e", entry,
					"--model", PROBE_MODEL, "--session-dir", sessions, "--session", journal,
				], { cwd: work.path, env, deadline_s: 12, max_output_bytes: MAX_RPC_BYTES, signal: stopping.signal,
					on_output(stream, chunk) {
						if (stream !== "stdout" || stopping.signal.aborted) return;
						bytes += chunk.byteLength;
						if (bytes > MAX_RPC_BYTES) { stopping.abort(inspected); return; }
						remainder += decoder.decode(chunk, { stream: true });
						for (let nl = remainder.indexOf("\n"); nl >= 0; nl = remainder.indexOf("\n")) {
							const line = remainder.slice(0, nl);
							remainder = remainder.slice(nl + 1);
							let frame: unknown;
							try { frame = JSON.parse(line); } catch { continue; }
							if (!isRecord(frame) || frame.type !== "response" || frame.id !== id) continue;
							try {
								if (frame.success !== true || !isRecord(frame.data) || frame.data.sessionFile !== journal || frame.data.sessionId !== id) return;
								const files = readdirSync(composer);
								if (files.length === 1) {
									const pid = /^kit-load\.(\d+)\.json$/.exec(files[0]!);
									if (pid) evidence.load = readKitLoad(home, Number(pid[1]), journal) ?? undefined;
								}
							} catch { /* missing proof is a refusal, not a startup success */ }
							finally { stopping.abort(inspected); }
							return;
						}
					},
				}).catch(error => {
					if (error !== inspected) throw error;
					return null;
				});
				if (result !== null) throw new Error(result.timed_out ? "KIT_CANARY_TIMEOUT" : "KIT_CANARY_EXITED_WITHOUT_PROOF");
				const load = evidence.load;
				if (!load || load.version !== bundle.version || load.manifestSha256 !== bundle.manifestSha256 ||
					load.bundleSha256 !== bundle.bundleSha256 || load.activatedAtMs < started) throw new Error("KIT_CANARY_LOAD_UNVERIFIED");
				const { pid, processStart, activationId, activatedAtMs, version, manifestSha256, bundleSha256, journalSha256 } = load;
				return { pid, processStart, activationId, activatedAtMs, version, manifestSha256, bundleSha256, journalSha256 };
			} finally { closeSync(writeFd); }
		} finally { closeSync(readFd); }
	} finally { work.cleanup(); }
}
