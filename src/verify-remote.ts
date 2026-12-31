/**
 * VERIFYREMOTE1 (ompkit-rhy9.43): `omp-kit verify --export <sha> --remote <worker>` ships the exact
 * `git archive <export>` to an RCH worker (e.g. contabo-3), materializes it there, runs every acceptance
 * box on the worker and returns per-box rc + output_sha256 bound to the export SHA. Post-land replays
 * run on Contabo instead of the loaded Mac (J-2026-12-21-27).
 *
 * Nothing here decides PASS/FAIL: the caller judges the worker's raw rc and output with the same
 * judgeReplay as a local replay. The worker proves the archive digest it received and the tree digest it
 * materialized against the coordinator's digests, and the coordinator re-verifies every reported
 * digest and output_sha256. Green proves the route and binding in fixtures; it does not prove Contabo
 * availability or speed for every box.
 */
import { createHash } from "node:crypto";
import { run } from "./kitlib/run.ts";

export const VERIFY_REMOTE_REQUEST_SCHEMA = "omp-kit.verify-remote.request.v1";
export const VERIFY_REMOTE_RESULT_SCHEMA = "omp-kit.verify-remote.result.v1";

export interface RemoteVerifyBoxInput { index: number; command: string; deadline_s?: number }
export interface RemoteVerifyBoxResult {
	index: number;
	rc: number | null;
	timed_out: boolean;
	killed: boolean;
	truncated: boolean;
	total_truncated: boolean;
	stdout: Uint8Array;
	stderr: Uint8Array;
	outputSha256: string;
	elapsedMs: number;
}
export interface RemoteVerifyEvidence {
	worker: string;
	target: string;
	export_sha: string;
	archive_sha256: string;
	tree_sha256: string;
	boxes: RemoteVerifyBoxResult[];
}
export interface RemoteVerifyOptions {
	repo: string;
	exportSha: string;
	worker: string;
	boxes: readonly RemoteVerifyBoxInput[];
	env: Record<string, string>;
	deadline_s?: number;
}
export type RemoteVerifyOutcome =
	| { ok: true; evidence: RemoteVerifyEvidence }
	| { ok: false; code: string; detail: string; dispatched: boolean };

const MAX_ARCHIVE_BYTES = 256 * 1024 * 1024;
const MAX_TREE_LISTING_BYTES = 64 * 1024 * 1024;
const MAX_RESULT_BYTES = 64 * 1024 * 1024;
const BOX_DEADLINE_S = 900;
const SSH_OPTIONS = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "-o", "ServerAliveInterval=15", "-o", "ServerAliveCountMax=3"];

function shellQuote(value: string): string {
	return `'${value.replace(/'/g, "'\\''")}'`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return value !== null && typeof value === "object" && !Array.isArray(value);
}

function gitEnvFrom(env: Record<string, string>): Record<string, string> {
	const clean = { ...env };
	delete clean.GIT_DIR;
	delete clean.GIT_WORK_TREE;
	delete clean.GIT_INDEX_FILE;
	delete clean.GIT_COMMON_DIR;
	delete clean.GIT_OBJECT_DIRECTORY;
	delete clean.GIT_ALTERNATE_OBJECT_DIRECTORIES;
	return clean;
}

/** The worker-side program, embedded so a compiled kit ships it without a sibling scripts file. */
const VERIFY_REMOTE_WORKER_SOURCE = `import base64
import hashlib
import io
import json
import os
import secrets
import shutil
import signal
import subprocess
import sys
import tarfile
import time

RESULT_SCHEMA = "omp-kit.verify-remote.result.v1"
MAX_ARCHIVE = 256 * 1024 * 1024
MAX_STREAM = 4 * 1024 * 1024
MAX_ENTRIES = 200000
BOX_DEADLINE_S = 900


def emit(doc, code):
    sys.stdout.write(json.dumps(doc, separators=(",", ":")))
    sys.stdout.write("\\n")
    sys.stdout.flush()
    raise SystemExit(code)


def hash_blob_bytes(data, algo):
    digest = hashlib.new(algo)
    digest.update(("blob %d\\0" % len(data)).encode("ascii"))
    digest.update(data)
    return digest.hexdigest()


def hash_blob_file(path, algo):
    size = os.path.getsize(path)
    digest = hashlib.new(algo)
    digest.update(("blob %d\\0" % size).encode("ascii"))
    with open(path, "rb") as handle:
        remaining = size
        while remaining > 0:
            chunk = handle.read(min(1 << 20, remaining))
            if not chunk:
                break
            digest.update(chunk)
            remaining -= len(chunk)
    return digest.hexdigest()


def tree_digest(root, algo):
    entries = []
    stack = [(root, b"")]
    seen = 0
    while stack:
        directory, rel = stack.pop()
        with os.scandir(directory) as listing:
            for entry in listing:
                seen += 1
                if seen > MAX_ENTRIES:
                    raise RuntimeError("tree entry budget exceeded")
                name = os.fsencode(entry.name)
                path = rel + b"/" + name if rel else name
                if entry.is_symlink():
                    target = os.fsencode(os.readlink(entry.path))
                    entries.append((path, b"120000", hash_blob_bytes(target, algo)))
                elif entry.is_dir(follow_symlinks=False):
                    stack.append((entry.path, path))
                elif entry.is_file(follow_symlinks=False):
                    mode = b"100755" if (entry.stat(follow_symlinks=False).st_mode & 0o111) else b"100644"
                    entries.append((path, mode, hash_blob_file(entry.path, algo)))
    entries.sort(key=lambda item: item[0])
    digest = hashlib.sha256()
    for path, mode, blob in entries:
        digest.update(path)
        digest.update(b"\\0")
        digest.update(mode)
        digest.update(b"\\0")
        digest.update(blob.encode("ascii"))
        digest.update(b"\\n")
    return digest.hexdigest()


def extract_archive(data, root):
    with tarfile.open(fileobj=io.BytesIO(data), mode="r:") as archive:
        members = archive.getmembers()
        if len(members) > MAX_ENTRIES:
            raise RuntimeError("archive entry budget exceeded")
        for member in members:
            name = member.name
            while name.startswith("./"):
                name = name[2:]
            if name in ("", "."):
                continue
            if name.startswith("/") or ".." in name.split("/"):
                raise RuntimeError("unsafe archive member path")
            destination = os.path.join(root, name)
            if member.isdir():
                os.makedirs(destination, mode=0o755, exist_ok=True)
            elif member.issym():
                os.makedirs(os.path.dirname(destination), exist_ok=True)
                if os.path.lexists(destination):
                    os.unlink(destination)
                os.symlink(member.linkname, destination)
            elif member.isfile():
                os.makedirs(os.path.dirname(destination), exist_ok=True)
                source = archive.extractfile(member)
                if source is None:
                    raise RuntimeError("unreadable archive member")
                with open(destination, "wb") as target:
                    for chunk in iter(lambda: source.read(1 << 20), b""):
                        target.write(chunk)
                os.chmod(destination, 0o755 if (member.mode & 0o111) else 0o644)
            else:
                raise RuntimeError("unsupported archive member type")


def bounded_read(path):
    with open(path, "rb") as handle:
        data = handle.read(MAX_STREAM + 1)
    if len(data) > MAX_STREAM:
        return data[:MAX_STREAM], True
    return data, False


def run_box(box, tree, workdir, base_env):
    index = int(box["index"])
    command = box["command"]
    deadline = box.get("deadline_s", BOX_DEADLINE_S)
    out_path = os.path.join(workdir, "stdout-%d.log" % index)
    err_path = os.path.join(workdir, "stderr-%d.log" % index)
    started = time.monotonic()
    timed_out = False
    killed = False
    with open(out_path, "wb") as out_file, open(err_path, "wb") as err_file:
        process = subprocess.Popen(["sh", "-c", command], cwd=tree, env=base_env,
            stdin=subprocess.DEVNULL, stdout=out_file, stderr=err_file, start_new_session=True)
        try:
            process.wait(timeout=deadline)
        except subprocess.TimeoutExpired:
            timed_out = True
            killed = True
            try:
                os.killpg(process.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            try:
                process.wait(timeout=5)
            except subprocess.TimeoutExpired:
                killed = True
    rc = process.returncode
    elapsed_ms = int((time.monotonic() - started) * 1000)
    stdout, out_truncated = bounded_read(out_path)
    stderr, err_truncated = bounded_read(err_path)
    try:
        os.unlink(out_path)
        os.unlink(err_path)
    except OSError:
        pass
    digest = hashlib.sha256()
    digest.update(stdout)
    digest.update(stderr)
    return {
        "index": index, "rc": rc, "timed_out": timed_out, "killed": killed,
        "truncated": out_truncated or err_truncated, "total_truncated": out_truncated or err_truncated,
        "elapsed_ms": elapsed_ms,
        "stdout_b64": base64.b64encode(stdout).decode("ascii"),
        "stderr_b64": base64.b64encode(stderr).decode("ascii"),
        "output_sha256": digest.hexdigest(),
    }


def main():
    if len(sys.argv) != 2:
        emit({"schema": RESULT_SCHEMA, "status": "BAD_REQUEST", "detail": "request argument missing"}, 64)
    try:
        request = json.loads(base64.b64decode(sys.argv[1], validate=True).decode("utf-8"))
        archive = sys.stdin.buffer.read(MAX_ARCHIVE + 1)
    except Exception as error:
        emit({"schema": RESULT_SCHEMA, "status": "BAD_REQUEST", "detail": str(error)[:300]}, 64)
    if len(archive) > MAX_ARCHIVE:
        emit({"schema": RESULT_SCHEMA, "status": "ARCHIVE_TOO_LARGE", "detail": "archive exceeds worker byte budget"}, 64)
    observed_archive = hashlib.sha256(archive).hexdigest()
    if observed_archive != request.get("archive_sha256"):
        emit({"schema": RESULT_SCHEMA, "status": "ARCHIVE_DIGEST_MISMATCH",
              "expected_archive_sha256": request.get("archive_sha256"),
              "observed_archive_sha256": observed_archive,
              "detail": "shipped git archive digest does not match the export digest"}, 23)
    base = os.environ.get("OMP_VERIFY_REMOTE_WORK") or os.path.join(os.path.expanduser("~"), "work")
    os.makedirs(base, mode=0o700, exist_ok=True)
    workdir = os.path.join(base, "omp-verify-%d-%s" % (os.getpid(), secrets.token_hex(8)))
    os.makedirs(workdir, mode=0o700)
    try:
        tree = os.path.join(workdir, "tree")
        os.makedirs(tree, mode=0o700)
        home = os.path.join(workdir, "home")
        tmp = os.path.join(workdir, "tmp")
        os.makedirs(home, mode=0o700)
        os.makedirs(tmp, mode=0o700)
        extract_archive(archive, tree)
        observed_tree = tree_digest(tree, request.get("object_format", "sha1"))
        if observed_tree != request.get("tree_sha256"):
            emit({"schema": RESULT_SCHEMA, "status": "TREE_DIGEST_MISMATCH",
                  "expected_tree_sha256": request.get("tree_sha256"),
                  "observed_tree_sha256": observed_tree,
                  "detail": "materialized worker tree digest does not match the export tree digest"}, 23)
        base_env = {}
        for key in ("PATH", "LANG", "LC_ALL", "USER", "LOGNAME", "SHELL"):
            if key in os.environ:
                base_env[key] = os.environ[key]
        base_env["PATH"] = base_env.get("PATH", "/usr/local/bin:/usr/bin:/bin")
        base_env["HOME"] = home
        base_env["TMPDIR"] = tmp
        base_env["AGENT_NAME"] = "verify-remote"
        results = []
        for box in request.get("boxes", []):
            results.append(run_box(box, tree, workdir, base_env))
        emit({"schema": RESULT_SCHEMA, "status": "OK", "worker": request.get("worker"),
              "export_sha": request.get("export_sha"), "archive_sha256": observed_archive,
              "tree_sha256": observed_tree, "boxes": results}, 0)
    finally:
        shutil.rmtree(workdir, ignore_errors=True)


try:
    main()
except SystemExit:
    raise
except Exception as error:
    emit({"schema": RESULT_SCHEMA, "status": "WORKER_ERROR", "detail": str(error)[:500]}, 70)
`;

async function resolveWorkerTarget(worker: string, env: Record<string, string>): Promise<{ ok: true; target: string } | { ok: false; detail: string }> {
	const declared = (env.VERIFY_REMOTE_WORKERS ?? "").split(/[\s,]+/).filter(entry => entry !== "");
	if (declared.length > 0) {
		let fallback: string | null = null;
		for (const entry of declared) {
			const eq = entry.indexOf("=");
			if (eq > 0) {
				if (entry.slice(0, eq) === worker) return { ok: true, target: entry.slice(eq + 1) };
			} else if (entry === worker || declared.length === 1) {
				fallback = entry;
			}
		}
		if (fallback !== null) return { ok: true, target: fallback };
		return { ok: false, detail: `worker ${worker} is not in VERIFY_REMOTE_WORKERS (${declared.join(", ")})` };
	}
	const listed = await run(["rch", "workers", "list", "--json"], { deadline_s: 30, env, max_output_bytes: 4 << 20 });
	if (listed.rc !== 0 || listed.timed_out || listed.killed || listed.truncated || listed.total_truncated) {
		return { ok: false, detail: "no rch on PATH and VERIFY_REMOTE_WORKERS is unset, or rch workers list --json failed" };
	}
	let doc: unknown;
	try { doc = JSON.parse(new TextDecoder().decode(listed.stdout)); } catch { return { ok: false, detail: "rch workers list --json returned unparseable JSON" }; }
	const rows = isRecord(doc) && isRecord(doc.data) && Array.isArray(doc.data.workers) ? doc.data.workers : [];
	for (const row of rows) {
		if (!isRecord(row) || row.id !== worker || typeof row.host !== "string" || row.host === "") continue;
		const user = typeof row.user === "string" && row.user !== "" ? row.user : "root";
		return { ok: true, target: `${user}@${row.host}` };
	}
	return { ok: false, detail: `rch workers list --json names no worker ${worker}` };
}

function parseTreeListing(listing: Uint8Array): { ok: true; digest: string; objectFormat: "sha1" | "sha256"; blobs: number } | { ok: false; detail: string } {
	const records: { path: Buffer; mode: string; sha: string }[] = [];
	let objectFormat: "sha1" | "sha256" | null = null;
	let start = 0;
	const bytes = Buffer.from(listing.buffer, listing.byteOffset, listing.byteLength);
	for (let at = 0; at <= bytes.length; at++) {
		if (at < bytes.length && bytes[at] !== 0) continue;
		const record = bytes.subarray(start, at);
		start = at + 1;
		if (record.length === 0) continue;
		const tab = record.indexOf(0x09);
		if (tab < 0) return { ok: false, detail: "git ls-tree record has no path separator" };
		const header = record.subarray(0, tab).toString("ascii").split(" ");
		const [rawMode, type, sha] = header;
		if (rawMode === undefined || type === undefined || sha === undefined) return { ok: false, detail: "git ls-tree record header is malformed" };
		if (type !== "blob") continue;
		if (objectFormat === null) {
			if (sha.length === 40) objectFormat = "sha1";
			else if (sha.length === 64) objectFormat = "sha256";
			else return { ok: false, detail: `git ls-tree object id length ${sha.length} is neither sha1 nor sha256` };
		}
		const mode = rawMode === "100755" || rawMode === "120000" ? rawMode : "100644";
		records.push({ path: Buffer.from(record.subarray(tab + 1)), mode, sha });
	}
	if (records.length === 0) return { ok: false, detail: "export tree contains no files" };
	records.sort((a, b) => Buffer.compare(a.path, b.path));
	const digest = createHash("sha256");
	for (const record of records) {
		digest.update(record.path);
		digest.update(Buffer.from([0]));
		digest.update(Buffer.from(record.mode, "ascii"));
		digest.update(Buffer.from([0]));
		digest.update(Buffer.from(record.sha, "ascii"));
		digest.update(Buffer.from("\n"));
	}
	return { ok: true, digest: digest.digest("hex"), objectFormat: objectFormat ?? "sha1", blobs: records.length };
}

/**
 * Ship `git archive <export>` to `worker`, run every box there, and return the per-box rc + output
 * bound to the export SHA. Every refusal before the ssh transport starts has `dispatched: false`.
 */
export async function runRemoteVerify(options: RemoteVerifyOptions): Promise<RemoteVerifyOutcome> {
	const env = options.env;
	const gitEnv = gitEnvFrom(env);
	const requested = options.exportSha.trim().toLowerCase();
	if (!/^[0-9a-f]{7,64}$/.test(requested)) {
		return { ok: false, code: "WRONG_EXPORT_SHA", detail: `--export ${JSON.stringify(options.exportSha)} is not a git commit sha; no worker was dispatched`, dispatched: false };
	}
	const resolved = await run(["git", "-C", options.repo, "rev-parse", "--verify", "--quiet", `${requested}^{commit}`], { deadline_s: 60, env: gitEnv, max_output_bytes: 1 << 20 });
	const commit = resolved.rc === 0 && !resolved.timed_out && !resolved.killed && !resolved.truncated && !resolved.total_truncated
		? new TextDecoder().decode(resolved.stdout).trim().toLowerCase() : "";
	if (!/^[0-9a-f]{40}$/.test(commit) && !/^[0-9a-f]{64}$/.test(commit)) {
		return { ok: false, code: "WRONG_EXPORT_SHA", detail: `export ${requested} does not resolve to a commit in ${options.repo}; no worker was dispatched`, dispatched: false };
	}
	if ((requested.length === 40 || requested.length === 64) && requested !== commit) {
		return { ok: false, code: "WRONG_EXPORT_SHA", detail: `export ${requested} resolved to different commit ${commit}; no worker was dispatched`, dispatched: false };
	}
	const listing = await run(["git", "-C", options.repo, "ls-tree", "-r", "-z", commit], { deadline_s: 120, env: gitEnv, max_output_bytes: MAX_TREE_LISTING_BYTES });
	if (listing.rc !== 0 || listing.timed_out || listing.killed || listing.truncated || listing.total_truncated) {
		return { ok: false, code: "EXPORT_FAILED", detail: `cannot list export tree ${commit} (rc ${listing.rc ?? "null"}); no worker was dispatched`, dispatched: false };
	}
	const tree = parseTreeListing(listing.stdout);
	if (!tree.ok) return { ok: false, code: "EXPORT_FAILED", detail: `${tree.detail}; no worker was dispatched`, dispatched: false };
	const archived = await run(["git", "-C", options.repo, "archive", "--format=tar", commit], { deadline_s: 300, env: gitEnv, max_output_bytes: MAX_ARCHIVE_BYTES });
	if (archived.rc !== 0 || archived.timed_out || archived.killed || archived.truncated || archived.total_truncated || archived.stdout.byteLength === 0) {
		return { ok: false, code: "EXPORT_FAILED", detail: `git archive ${commit} failed (rc ${archived.rc ?? "null"}, ${archived.stdout.byteLength} bytes); no worker was dispatched`, dispatched: false };
	}
	const archiveSha256 = createHash("sha256").update(archived.stdout).digest("hex");
	const resolvedTarget = await resolveWorkerTarget(options.worker, env);
	if (!resolvedTarget.ok) {
		return { ok: false, code: "REMOTE_UNAVAILABLE", detail: `remote worker ${options.worker} is unavailable: ${resolvedTarget.detail}; export ${commit} was not dispatched`, dispatched: false };
	}
	const transport = env.VERIFY_REMOTE_SSH && env.VERIFY_REMOTE_SSH.trim() !== "" ? env.VERIFY_REMOTE_SSH : "ssh";
	const request = {
		schema: VERIFY_REMOTE_REQUEST_SCHEMA,
		worker: options.worker,
		export_sha: commit,
		archive_sha256: archiveSha256,
		tree_sha256: tree.digest,
		object_format: tree.objectFormat,
		boxes: options.boxes.map(box => ({ index: box.index, command: box.command, deadline_s: box.deadline_s ?? BOX_DEADLINE_S })),
	};
	const requestArg = Buffer.from(JSON.stringify(request), "utf8").toString("base64");
	const argv = ["python3", "-I", "-B", "-c", VERIFY_REMOTE_WORKER_SOURCE, requestArg];
	const command = argv.map(shellQuote).join(" ");
	const deadline = options.deadline_s ?? Math.max(120, 120 + BOX_DEADLINE_S * options.boxes.length);
	const dispatched = await run([transport, ...SSH_OPTIONS, resolvedTarget.target, command], {
		deadline_s: deadline,
		env,
		stdin: archived.stdout,
		max_output_bytes: MAX_RESULT_BYTES,
	});
	let envelope: Record<string, unknown> | null = null;
	try { envelope = JSON.parse(new TextDecoder().decode(dispatched.stdout)); } catch { envelope = null; }
	if (envelope === null || !isRecord(envelope)) {
		const stderr = new TextDecoder().decode(dispatched.stderr).trim().slice(0, 300);
		return { ok: false, code: "REMOTE_PROTOCOL", detail: `worker ${options.worker} (${resolvedTarget.target}) returned no JSON result (rc ${dispatched.rc ?? "null"}${dispatched.timed_out ? ", timed out" : ""}${stderr === "" ? "" : `, stderr ${JSON.stringify(stderr)}`})`, dispatched: true };
	}
	const status = typeof envelope.status === "string" ? envelope.status : "UNKNOWN";
	if (status !== "OK") {
		const expectedArchive = typeof envelope.expected_archive_sha256 === "string" ? envelope.expected_archive_sha256 : archiveSha256;
		const observedArchive = typeof envelope.observed_archive_sha256 === "string" ? envelope.observed_archive_sha256 : "unknown";
		const expectedTree = typeof envelope.expected_tree_sha256 === "string" ? envelope.expected_tree_sha256 : tree.digest;
		const observedTree = typeof envelope.observed_tree_sha256 === "string" ? envelope.observed_tree_sha256 : "unknown";
		const detail = typeof envelope.detail === "string" ? envelope.detail : `worker refused with status ${status}`;
		const code = status.includes("DIGEST_MISMATCH") ? "TREE_DIGEST_MISMATCH" : status;
		return { ok: false, code, detail: `worker ${options.worker} (${resolvedTarget.target}) refused export ${commit}: ${status}: ${detail} (expected archive_sha256 ${expectedArchive}, observed ${observedArchive}; expected tree_sha256 ${expectedTree}, observed ${observedTree}); no box verdict was accepted`, dispatched: true };
	}
	if (envelope.worker !== options.worker) return { ok: false, code: "REMOTE_BINDING_MISMATCH", detail: `worker answered as ${JSON.stringify(envelope.worker)} instead of ${JSON.stringify(options.worker)}; no box verdict was accepted`, dispatched: true };
	if (envelope.export_sha !== commit) return { ok: false, code: "EXPORT_SHA_MISMATCH", detail: `worker bound export ${JSON.stringify(envelope.export_sha)} instead of ${commit}; no box verdict was accepted`, dispatched: true };
	if (envelope.archive_sha256 !== archiveSha256) return { ok: false, code: "ARCHIVE_DIGEST_MISMATCH", detail: `worker archive digest ${JSON.stringify(envelope.archive_sha256)} does not match the shipped export digest ${archiveSha256}; no box verdict was accepted`, dispatched: true };
	if (envelope.tree_sha256 !== tree.digest) return { ok: false, code: "TREE_DIGEST_MISMATCH", detail: `worker tree digest ${JSON.stringify(envelope.tree_sha256)} does not match the export tree digest ${tree.digest}; no box verdict was accepted`, dispatched: true };
	const rawBoxes = Array.isArray(envelope.boxes) ? envelope.boxes : null;
	if (rawBoxes === null || rawBoxes.length !== options.boxes.length) {
		return { ok: false, code: "REMOTE_PROTOCOL", detail: `worker returned ${rawBoxes === null ? "no box list" : `${rawBoxes.length} box result(s)`} for ${options.boxes.length} requested box(es); no box verdict was accepted`, dispatched: true };
	}
	const results: RemoteVerifyBoxResult[] = [];
	for (const expectedBox of options.boxes) {
		const row = rawBoxes.find(candidate => isRecord(candidate) && candidate.index === expectedBox.index);
		if (!isRecord(row)) return { ok: false, code: "REMOTE_PROTOCOL", detail: `worker returned no result for box ${expectedBox.index}; no box verdict was accepted`, dispatched: true };
		const rc = typeof row.rc === "number" && Number.isInteger(row.rc) ? row.rc : row.rc === null ? null : Number.NaN;
		if (Number.isNaN(rc) || typeof row.timed_out !== "boolean" || typeof row.killed !== "boolean" || typeof row.truncated !== "boolean" || typeof row.total_truncated !== "boolean" || typeof row.stdout_b64 !== "string" || typeof row.stderr_b64 !== "string" || typeof row.output_sha256 !== "string") {
			return { ok: false, code: "REMOTE_PROTOCOL", detail: `worker box ${expectedBox.index} result is malformed; no box verdict was accepted`, dispatched: true };
		}
		const stdout = Buffer.from(row.stdout_b64, "base64");
		const stderr = Buffer.from(row.stderr_b64, "base64");
		const outputSha256 = createHash("sha256").update(stdout).update(stderr).digest("hex");
		if (outputSha256 !== row.output_sha256) {
			return { ok: false, code: "OUTPUT_DIGEST_MISMATCH", detail: `worker box ${expectedBox.index} output_sha256 ${row.output_sha256} does not match its returned bytes ${outputSha256}; no box verdict was accepted`, dispatched: true };
		}
		results.push({
			index: expectedBox.index,
			rc,
			timed_out: row.timed_out,
			killed: row.killed,
			truncated: row.truncated,
			total_truncated: row.total_truncated,
			stdout,
			stderr,
			outputSha256,
			elapsedMs: typeof row.elapsed_ms === "number" && Number.isFinite(row.elapsed_ms) ? row.elapsed_ms : 0,
		});
	}
	return {
		ok: true,
		evidence: {
			worker: options.worker,
			target: resolvedTarget.target,
			export_sha: commit,
			archive_sha256: archiveSha256,
			tree_sha256: tree.digest,
			boxes: results,
		},
	};
}
