/**
 * HELDSCAN1 (ompkit-bvjx1): one spooled whole-system lsof scan serving many staged trees.
 *
 * Primitive only: no caller in src/ is wired here. The consumer is ompkit-fp72.23.
 * One `lsof -nP -O +w -F0pfnDi` parse serves every tree in the batch.
 *
 * Semantics: a tree is held (false) when any descriptor name equals the tree path
 * or a prior path, equals `<path> (deleted)`, lies under `<path>/`, or when any
 * descriptor's (dev, ino) equals a listed entry's (a hard link opened through
 * another path). Clear (true) only after the whole stream parses with exit 0 or
 * 1 and empty stderr. Timeout, truncation, bad rc, non-empty stderr, an
 * unparseable field, a missing spool root, or a deadline overrun returns null
 * for EVERY tree: a partial listing never authorizes, even one that already
 * showed a holder.
 */

import { readSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { ownedTmpRoot } from "./kitlib/tmp.ts";
import type { ScratchRunner } from "./scratch.ts";

export interface HeldTreeEntry {
	/** Decimal st_dev, compared against the descriptor's hex D field. */
	dev: number;
	ino: number;
}

export interface HeldTreeSpec {
	path: string;
	priorPaths: readonly string[];
	entries: readonly HeldTreeEntry[];
}

const RETIREMENT_STAGE_PREFIX = ".omp-kit-retiring-";

/** Spool outside every known target: a TMPDIR inside a staged tree would taint the scan. */
function lsofSpoolRoot(excluded: ReadonlySet<string>): string | undefined {
	for (let base = resolve(ownedTmpRoot());;) {
		try {
			const canonical = realpathSync(base);
			let inside = false;
			for (const path of base === canonical ? [base] : [base, canonical]) {
				for (let ancestor = path;; ancestor = dirname(ancestor)) {
					if (excluded.has(ancestor) || basename(ancestor).startsWith(RETIREMENT_STAGE_PREFIX)) {
						inside = true;
						break;
					}
					if (dirname(ancestor) === ancestor) break;
				}
				if (inside) break;
			}
			if (!inside && statSync(canonical).isDirectory()) return canonical;
		} catch { /* A staged-away TMPDIR has an existing parent. */ }
		const parent = dirname(base);
		if (parent === base) return undefined;
		base = parent;
	}
}

function addOwner(owners: Map<string, number[]>, key: string, index: number): void {
	const list = owners.get(key);
	if (list === undefined) owners.set(key, [index]);
	else if (list[list.length - 1] !== index) list.push(index);
}

/**
 * Run one spooled `lsof -nP -O +w -F0pfnDi` and map each tree path to
 * true (clear), false (held), or null (unknown: fail closed for every tree).
 */
export function scanHeldTrees(
	run: ScratchRunner,
	trees: readonly HeldTreeSpec[],
	timeoutMs: number,
): Map<string, boolean | null> {
	const failClosed = (): Map<string, boolean | null> =>
		new Map(trees.map(tree => [tree.path, null]));
	if (trees.length === 0) return new Map();
	const held = trees.map(() => false);
	const mark = (indices: readonly number[] | undefined): void => {
		if (indices === undefined) return;
		for (const index of indices) held[index] = true;
	};
	let bytes = -1;
	try {
		const exactOwners = new Map<string, number[]>();
		const underOwners = new Map<string, number[]>();
		const inodeOwners = new Map<string, number[]>();
		const excluded = new Set<string>();
		for (let index = 0; index < trees.length; index++) {
			const tree = trees[index];
			for (const base of [tree.path, ...tree.priorPaths]) {
				excluded.add(base);
				addOwner(exactOwners, base, index);
				addOwner(exactOwners, `${base} (deleted)`, index);
				addOwner(underOwners, base, index);
			}
			for (const entry of tree.entries) {
				const dev = BigInt(entry.dev), ino = BigInt(entry.ino);
				addOwner(inodeOwners, `${dev}:${ino}`, index);
			}
		}
		const stdoutFileRoot = lsofSpoolRoot(excluded);
		if (stdoutFileRoot === undefined) return failClosed();
		const deadline = performance.now() + timeoutMs;
		const out = run(["lsof", "-nP", "-O", "+w", "-F0pfnDi"], {
			timeoutMs,
			stdoutFileRoot,
			readStdoutFile: (fd, size) => {
				bytes = size;
				const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
				const buffer = Buffer.allocUnsafe(64 * 1024);
				let tail = "", pid: number | null = null;
				const checkDescriptor = (name: string, dev: bigint | null, ino: bigint | null): void => {
					mark(exactOwners.get(name));
					// A descriptor lies under a tree when one of its ancestor paths owns it.
					for (let end = name.length; end > 1;) {
						const slash = name.lastIndexOf("/", end - 1);
						if (slash <= 0) break;
						if (name[slash - 1] === "/") {
							end = slash;
							continue;
						}
						mark(underOwners.get(name.slice(0, slash)));
						end = slash;
					}
					if (dev !== null && ino !== null) mark(inodeOwners.get(`${dev}:${ino}`));
				};
				for (let position = 0; position < size;) {
					if (performance.now() >= deadline) throw new Error("lsof snapshot read timed out");
					const count = Math.min(buffer.length, size - position);
					if (readSync(fd, buffer, 0, count, position) !== count) throw new Error("short lsof snapshot read");
					position += count;
					const block = tail + decoder.decode(buffer.subarray(0, count), { stream: true });
					let start = 0, end: number;
					while ((end = block.indexOf("\n", start)) !== -1) {
						const segment = block.slice(start, end);
						start = end + 1;
						if (!segment.endsWith("\0")) throw new Error("unparseable lsof field");
						const fields = segment.slice(0, -1).split("\0");
						const first = fields[0][0];
						if (first === "p") {
							if (fields.length !== 1) throw new Error("unparseable lsof field");
							const field = fields[0];
							if (!/^p[1-9][0-9]*$/.test(field)) throw new Error("invalid lsof PID");
							const value = Number(field.slice(1));
							if (!Number.isSafeInteger(value)) throw new Error("invalid lsof PID");
							pid = value;
						} else if (first === "f") {
							let index = 0;
							const fdField = fields[index++];
							if (pid === null || fdField.length === 1) throw new Error("invalid lsof descriptor");
							if (!/^f(?:[0-9]+|[a-zA-Z]+)$/.test(fdField)) throw new Error("invalid lsof descriptor");
							let dev: bigint | null = null, ino: bigint | null = null;
							if (index < fields.length && fields[index][0] === "D") {
								const device = fields[index++];
								if (!/^D0x[0-9a-fA-F]+$/.test(device)) throw new Error("unparseable lsof field");
								dev = BigInt(device.slice(1));
							}
							if (index < fields.length && fields[index][0] === "i") {
								if (dev === null) throw new Error("unparseable lsof field");
								const inode = fields[index++];
								if (!/^i[0-9]+$/.test(inode)) throw new Error("unparseable lsof field");
								ino = BigInt(inode.slice(1));
							}
							if (index >= fields.length) throw new Error("lsof descriptor without a name");
							const nameField = fields[index++];
							if (nameField[0] !== "n") throw new Error("invalid lsof name");
							if (index !== fields.length) throw new Error("unparseable lsof field");
							checkDescriptor(nameField.slice(1), dev, ino);
						} else {
							throw new Error("unparseable lsof field");
						}
					}
					tail = block.slice(start);
					if (tail.length >= buffer.length) throw new Error("oversized lsof field");
				}
				if (tail !== "" || decoder.decode() !== "") throw new Error("incomplete lsof field");
			},
		});
		const complete = !out.timedOut && !out.truncated && (out.code === 0 || out.code === 1) && out.stderr === "" &&
			bytes >= 0 && (bytes > 0 || out.code === 1) && performance.now() <= deadline;
		if (!complete) return failClosed();
	} catch {
		return failClosed();
	}
	return new Map(trees.map((tree, index) => [tree.path, !held[index]]));
}
