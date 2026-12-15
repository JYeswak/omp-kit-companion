/**
 * EXPORTCFSENV1 (ompkit-m3nny): run-bound replay inputs.
 *
 * Some acceptance boxes read a non-secret input file that only exists while the process that produced it is alive (CFS
 * hgub5.131: `CFS_TRACE_FIXTURE_FILE`, a manifest of native fixtures that its producer deletes on exit). The export
 * declares those names in `.omp/verify-inputs.json`, read from the exact commit so the policy is the reviewed one:
 *
 *   {"inputs":[{"name":"CFS_TRACE_FIXTURE_FILE","needed_by":"verify:trace"}]}
 *
 * A declared name never reaches a box from the caller's environment. It reaches a box only when this run admitted it,
 * and the producer is the process that started this verify run (the CLI's parent, or the library caller itself), named
 * by its incarnation (pid plus start time), never by a pid or a path alone. Admission needs all of:
 *   - the file's scratch dir binds that producer: its owner record or its `.users` registry (`omp-kit scratch use DIR
 *     --pid PRODUCER`) names exactly that incarnation, so a fixture left by another producer, or by an earlier
 *     incarnation of a reused pid, is refused;
 *   - the file was written after that producer started, so an older file in a dir the producer adopted is refused;
 *   - a regular non-symlink file of at most 256 KiB, hashed once;
 *   - no earlier verify run consumed it: admission creates `<dir>/.verify-input-<NAME>.consumed` exclusively, so one
 *     produced input feeds exactly one replay, even when its producer is a long-lived process such as a shell.
 * Each box whose command contains `needed_by` re-probes the producer and re-hashes the file immediately before it runs;
 * a producer that exited or bytes that changed leave the box unexecuted and UNVERIFIED, never PASS or FAIL.
 *
 * Scope: these checks stop accidental reuse (a stale fixture from another run, an exited producer, edited bytes). They
 * are not an authorization boundary: a process of the same user can write any owner record, registry, timestamp or
 * file, and no check here pretends otherwise.
 */
import { createHash } from "node:crypto";
import { closeSync, existsSync, lstatSync, openSync, readFileSync, writeSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { incarnation, normalizeStart, probeIncarnation, type Incarnation, type ProbeSeam } from "./kitlib/proc.ts";
import { ancestorPids, parseOwnerFile, readScratchUsers, type ScratchRunner } from "./scratch.ts";

export const VERIFY_INPUTS_FILE = join(".omp", "verify-inputs.json");
/** The CFS manifest limit (cli/scripts/verify-trace.ts); an input is a small non-secret file, never a data dump. */
export const RUN_INPUT_MAX_BYTES = 256 * 1024;
const NAME = /^[A-Z][A-Z0-9_]{0,63}$/;
/** Names the replay itself sets or every tool reads: a declaration may never delete them from a box's environment. */
const RESERVED = /^(?:PATH|HOME|USER|SHELL|TMPDIR|LANG|PWD|OLDPWD|IFS|ENV|BASH_ENV|ZDOTDIR|CDPATH|SHELLOPTS|BASHOPTS|PS4|SHLVL|AGENT_NAME|GRADE_WAVE_SCRATCH|KITLIB_TMP_ROOT|OWNED_TRACKER_DB)$|^(?:BEADS_|BD_|BR_|GIT_|NODE_|BUN_|NPM_|PI_TOUCH_|OMP_|LC_)/;

export interface DeclaredInput { name: string; neededBy: string }
export interface RunInputRequest { name: string; path: string }
export interface AdmittedInput { name: string; path: string; sha256: string; producer: Incarnation }
export type Admission = { admitted: AdmittedInput } | { refused: string };

/** The export's declared inputs; an absent file declares none. A malformed file is the export's defect, named. */
export function readDeclaredInputs(exportDir: string): { ok: true; inputs: DeclaredInput[] } | { ok: false; detail: string } {
	const path = join(exportDir, VERIFY_INPUTS_FILE);
	const invalid = (why: string) => ({ ok: false as const, detail: `VERIFY_INPUTS_INVALID: ${VERIFY_INPUTS_FILE} ${why}` });
	let stat;
	try { stat = lstatSync(path); } catch { return { ok: true, inputs: [] }; }
	if (stat.isSymbolicLink() || !stat.isFile() || stat.size > 64 * 1024) return invalid("must be a regular file of at most 64 KiB");
	let parsed: unknown;
	try { parsed = JSON.parse(readFileSync(path, "utf8")); } catch { return invalid("is not valid JSON"); }
	const list = (parsed as { inputs?: unknown } | null)?.inputs;
	if (!Array.isArray(list)) return invalid("must be {\"inputs\": [...]}");
	const inputs: DeclaredInput[] = [];
	for (const entry of list) {
		const { name, needed_by } = (entry ?? {}) as { name?: unknown; needed_by?: unknown };
		if (typeof name !== "string" || !NAME.test(name)) return invalid(`names an input that is not an upper-case environment name: ${JSON.stringify(name)}`);
		if (RESERVED.test(name)) return invalid(`names ${name}, which the replay or its tools own`);
		if (typeof needed_by !== "string" || needed_by.trim() === "") return invalid(`input ${name} needs a non-empty needed_by command substring`);
		if (inputs.some(input => input.name === name)) return invalid(`declares ${name} twice`);
		inputs.push({ name, neededBy: needed_by });
	}
	return { ok: true, inputs };
}

/** The nearest enclosing directory holding an owner record, or null. */
function ownerDir(file: string): string | null {
	for (let dir = dirname(file); ; dir = dirname(dir)) {
		if (existsSync(join(dir, ".owner"))) return dir;
		if (dirname(dir) === dir) return null;
	}
}

export interface AdmissionDeps {
	/** The process that started this run: the CLI's parent; defaults to this process (a library caller). */
	producerPid?: number;
	/** This verify process, whose ancestry the producer must be part of; defaults to this process. */
	selfPid?: number;
	run: ScratchRunner;
	probe?: ProbeSeam;
}

/** Admit one requested input for this run, or say exactly why not. */
export async function admitRunInput(request: RunInputRequest, declared: readonly DeclaredInput[], deps: AdmissionDeps): Promise<Admission> {
	const { name, path } = request;
	if (!declared.some(input => input.name === name)) return { refused: `${name} is not declared in the export's ${VERIFY_INPUTS_FILE}` };
	if (!isAbsolute(path)) return { refused: `${path} is not an absolute path` };
	const producerPid = deps.producerPid ?? process.pid;
	if (producerPid <= 1) return { refused: `pid ${producerPid} is no producer` };
	const chain = ancestorPids(deps.selfPid ?? process.pid, deps.run);
	if (chain === null) return { refused: "this verify process's ancestry cannot be read" };
	if (!chain.includes(producerPid)) return { refused: `producer pid ${producerPid} did not start this verify run` };
	const current = await incarnation(producerPid, deps.probe);
	if (current === null) return { refused: `producer pid ${producerPid} is not running` };
	const producer = { pid: current.pid, start: normalizeStart(current.start) };
	const probe = await probeIncarnation(producer, deps.probe);
	if (probe.state !== "live") return { refused: `producer pid ${producer.pid} is ${probe.state} (${probe.evidence.reason})` };
	const dir = ownerDir(path);
	if (dir === null) return { refused: `${path} is not inside a scratch dir with an owner record` };
	const owner = parseOwnerFile(readFileSync(join(dir, ".owner"), "utf8"));
	const ownedByProducer = owner !== null && owner.pid === producer.pid && owner.processStart !== null && normalizeStart(owner.processStart) === producer.start;
	const usedByProducer = (readScratchUsers(dir) ?? []).some(user => user.pid === producer.pid && normalizeStart(user.start) === producer.start);
	if (!ownedByProducer && !usedByProducer)
		return { refused: `${dir} is not bound to this run's producer (pid ${producer.pid} started ${producer.start}): neither its owner record nor its .users registry names that incarnation (another run's input)` };
	let stat;
	try { stat = lstatSync(path); } catch { return { refused: `${path} does not exist` }; }
	if (stat.isSymbolicLink() || !stat.isFile()) return { refused: `${path} is not a regular file` };
	const startedMs = Date.parse(producer.start);
	// ps reports the start to the second: allow that second, never a file from before the producer existed.
	if (!Number.isFinite(startedMs) || stat.mtimeMs < startedMs - 1000) return { refused: `${path} was written before its producer started (${producer.start}), so another run left it` };
	const bytes = readFileSync(path);
	if (bytes.byteLength > RUN_INPUT_MAX_BYTES) return { refused: `${path} is ${bytes.byteLength} bytes, over ${RUN_INPUT_MAX_BYTES}` };
	const sha256 = createHash("sha256").update(bytes).digest("hex");
	// Single use: the exclusive create is the claim, so two runs can never both admit the same produced input.
	const marker = join(dir, `.verify-input-${name}.consumed`);
	let fd: number;
	try {
		fd = openSync(marker, "wx", 0o600);
	} catch (error) {
		return { refused: (error as NodeJS.ErrnoException).code === "EEXIST"
			? `${path} was already consumed by an earlier verify run (${marker}), so it is another run's input`
			: `${marker} cannot be created: ${(error as Error).message}` };
	}
	try {
		writeSync(fd, `${JSON.stringify({ producer, path, sha256, at: new Date().toISOString() })}\n`);
	} catch (error) {
		// The claim exists, so the input stays consumed: fail closed for this run and every later one.
		return { refused: `${marker} could not be written: ${(error as Error).message}` };
	} finally {
		closeSync(fd);
	}
	return { admitted: { name, path, sha256, producer } };
}

/** Recheck an admitted input right before a box runs: the same live producer, the same bytes. Null when still bound. */
export async function recheckRunInput(input: AdmittedInput, probe?: ProbeSeam): Promise<string | null> {
	const state = await probeIncarnation(input.producer, probe);
	if (state.state !== "live") return `its producer pid ${input.producer.pid} is ${state.state} (${state.evidence.reason})`;
	let bytes: Buffer;
	try {
		if (lstatSync(input.path).isSymbolicLink()) return `${input.path} became a symlink`;
		bytes = readFileSync(input.path);
	} catch { return `${input.path} is gone`; }
	return createHash("sha256").update(bytes).digest("hex") === input.sha256 ? null : `${input.path} changed after admission`;
}
