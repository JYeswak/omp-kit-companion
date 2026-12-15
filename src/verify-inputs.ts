/**
 * EXPORTCFSENV1 (ompkit-m3nny): run-bound replay inputs.
 *
 * Some acceptance boxes read a non-secret input file that only exists while the process that produced it is alive (CFS
 * hgub5.131: `CFS_TRACE_FIXTURE_FILE`, a manifest of native fixtures that its producer deletes on exit). The export
 * declares those names in `.omp/verify-inputs.json`, read from the exact commit so the policy is the reviewed one:
 *
 *   {"inputs":[{"name":"CFS_TRACE_FIXTURE_FILE","needed_by":"verify:trace"}]}
 *
 * A declared name never reaches a box from the caller's environment. It reaches a box only when this run admitted it:
 * the file sits in a scratch dir whose owner record names a live process incarnation (pid plus start time) that is this
 * verify process or an ancestor of it, i.e. the producer that started this run. A path or a pid alone is never proof.
 * Each box whose command contains `needed_by` re-probes that incarnation and re-hashes the file first; a producer that
 * exited or bytes that changed leave the box unexecuted and UNVERIFIED, never PASS or FAIL.
 */
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { probeIncarnation, type Incarnation, type ProbeSeam } from "./kitlib/proc.ts";
import { ancestorPids, parseOwnerFile, type ScratchRunner } from "./scratch.ts";

export const VERIFY_INPUTS_FILE = join(".omp", "verify-inputs.json");
/** The CFS manifest limit (cli/scripts/verify-trace.ts); an input is a small non-secret file, never a data dump. */
export const RUN_INPUT_MAX_BYTES = 256 * 1024;
const NAME = /^[A-Z][A-Z0-9_]{0,63}$/;

export interface DeclaredInput { name: string; neededBy: string }
export interface RunInputRequest { name: string; path: string }
export interface AdmittedInput { name: string; path: string; sha256: string; producer: Incarnation }
export type Admission = { admitted: AdmittedInput } | { refused: string };

/** The export's declared inputs; an absent file declares none. A malformed file is the export's defect, named. */
export function readDeclaredInputs(exportDir: string): { ok: true; inputs: DeclaredInput[] } | { ok: false; detail: string } {
	const path = join(exportDir, VERIFY_INPUTS_FILE);
	if (!existsSync(path)) return { ok: true, inputs: [] };
	const invalid = (why: string) => ({ ok: false as const, detail: `VERIFY_INPUTS_INVALID: ${VERIFY_INPUTS_FILE} ${why}` });
	let parsed: unknown;
	try { parsed = JSON.parse(readFileSync(path, "utf8")); } catch { return invalid("is not valid JSON"); }
	const list = (parsed as { inputs?: unknown } | null)?.inputs;
	if (!Array.isArray(list)) return invalid("must be {\"inputs\": [...]}");
	const inputs: DeclaredInput[] = [];
	for (const entry of list) {
		const { name, needed_by } = (entry ?? {}) as { name?: unknown; needed_by?: unknown };
		if (typeof name !== "string" || !NAME.test(name)) return invalid(`names an input that is not an upper-case environment name: ${JSON.stringify(name)}`);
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

export interface AdmissionDeps { selfPid: number; run: ScratchRunner; probe?: ProbeSeam }

/** Admit one requested input for this run, or say exactly why not. */
export async function admitRunInput(request: RunInputRequest, declared: readonly DeclaredInput[], deps: AdmissionDeps): Promise<Admission> {
	const { name, path } = request;
	if (!declared.some(input => input.name === name)) return { refused: `${name} is not declared in the export's ${VERIFY_INPUTS_FILE}` };
	if (!isAbsolute(path)) return { refused: `${path} is not an absolute path` };
	let stat;
	try { stat = lstatSync(path); } catch { return { refused: `${path} does not exist` }; }
	if (stat.isSymbolicLink() || !stat.isFile()) return { refused: `${path} is not a regular file` };
	if (stat.size > RUN_INPUT_MAX_BYTES) return { refused: `${path} is ${stat.size} bytes, over ${RUN_INPUT_MAX_BYTES}` };
	const dir = ownerDir(path);
	if (dir === null) return { refused: `${path} is not inside a scratch dir with an owner record` };
	const owner = parseOwnerFile(readFileSync(join(dir, ".owner"), "utf8"));
	if (owner === null || owner.processStart === null) return { refused: `${dir}/.owner does not name a process incarnation (pid and process_start)` };
	if (owner.pid <= 1) return { refused: `${dir}/.owner names pid ${owner.pid}, which is no producer` };
	const producer = { pid: owner.pid, start: owner.processStart };
	const probe = await probeIncarnation(producer, deps.probe);
	if (probe.state !== "live") return { refused: `its producer pid ${owner.pid} is ${probe.state} (${probe.evidence.reason})` };
	const chain = ancestorPids(deps.selfPid, deps.run);
	if (chain === null) return { refused: "this verify process's ancestry cannot be read" };
	// The producer is this process (a library caller) or one of its ancestors (it spawned `omp-kit verify`).
	if (!chain.includes(owner.pid)) return { refused: `its producer pid ${owner.pid} did not start this verify run (another run's input)` };
	return { admitted: { name, path, sha256: createHash("sha256").update(readFileSync(path)).digest("hex"), producer } };
}

/** Recheck an admitted input right before a box uses it: same live producer, same bytes. Null when still bound. */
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
