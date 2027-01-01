import { expect, mock, test } from "bun:test";
import * as cryptoOriginal from "node:crypto";
import * as fsOriginal from "node:fs";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseOwnerFile, parseOwnerFileEx } from "../../src/scratch.ts";

const realMkdirSync = fsOriginal.mkdirSync;
const realRandomBytes = cryptoOriginal.randomBytes;
let duplicateMkdirPath: string | null = null;
let randomSequence: Buffer[] = [];
// NFSSCRATCHOWN1 (ompkit-ok8mp): simulate an NFS export where a second mkdir on an existing path
// still answers success; the .owner O_EXCL claim is then the only ownership decision.
mock.module("node:fs", () => ({
	...fsOriginal,
	mkdirSync(path: fsOriginal.PathLike, options?: fsOriginal.MakeDirectoryOptions) {
		try {
			return realMkdirSync(path, options);
		} catch (error) {
			if ((error as NodeJS.ErrnoException).code === "EEXIST" && typeof path === "string" && path === duplicateMkdirPath)
				return undefined;
			throw error;
		}
	},
}));
mock.module("node:crypto", () => ({
	...cryptoOriginal,
	randomBytes(size: number) {
		return randomSequence.shift() ?? realRandomBytes(size);
	},
}));
const suffixBytes = (start: number) => Buffer.from([start, start + 1, start + 2, start + 3, start + 4, start + 5, 255, 255]);

/** LINUXPID1 (ompkit-4tn55): Linux pid_max reaches 4194304, so owner records carry 7-digit pids. */
const owner = (pid: string) => JSON.stringify({
	pid, process_start: "Sun Nov 8 12:52:51 2026", label: "x", repo: "/r", created_at: "2026-11-08T19:52:51.833Z", argv0: "omp-kit",
});

test("LINUXPID1: owner records with Linux 7-digit pids parse; macOS 5-digit pids still parse", () => {
	for (const pid of ["62533", "2327366", "4194304", "1"]) {
		const parsed = parseOwnerFileEx(owner(pid));
		expect("owner" in parsed, pid).toBe(true);
	}
});

test("LINUXPID1 planted: 8-digit, leading-zero, zero and non-numeric pids stay refused on the pid field", () => {
	for (const pid of ["12345678", "0123", "0", "12a", ""]) {
		const parsed = parseOwnerFileEx(owner(pid));
		expect("failure" in parsed ? parsed.failure.field : "accepted", pid).toBe("pid");
	}
});

test("NFSSCRATCHOWN1: one owner when duplicate mkdir success collides", async () => {
	const tmp = await import("../../src/kitlib/tmp.ts");
	const root = tmp.ownedTmp("scratch-owner-dup-root", { autoCleanup: false });
	try {
		duplicateMkdirPath = null;
		randomSequence = [suffixBytes(0)];
		const first = tmp.ownedTmp("dup", { root: root.path, autoCleanup: false });
		try {
			writeFileSync(join(first.path, "live"), "first owner bytes\n");
			duplicateMkdirPath = first.path;
			// second allocator: first suffix collides even though mkdir "succeeds", then retries.
			randomSequence = [suffixBytes(0), suffixBytes(1)];
			const second = tmp.ownedTmp("dup", { root: root.path, autoCleanup: false });
			try {
				expect(second.path).not.toBe(first.path);
				expect(second.path.endsWith(`dup.${process.pid}.bcdefg`)).toBe(true);
				expect(readFileSync(join(first.path, "live"), "utf8")).toBe("first owner bytes\n");
				const firstOwner = parseOwnerFile(readFileSync(join(first.path, ".owner"), "utf8"));
				const secondOwner = parseOwnerFile(readFileSync(join(second.path, ".owner"), "utf8"));
				expect(firstOwner?.pid).toBe(process.pid);
				expect(secondOwner?.pid).toBe(process.pid);
			} finally {
				second.cleanup();
			}
		} finally {
			first.cleanup();
		}
	} finally {
		duplicateMkdirPath = null;
		randomSequence = [];
		root.cleanup();
	}
});

test("NFSSCRATCHOWN1 planted: a second owner write is refused and the live owner remains intact", async () => {
	const tmp = await import("../../src/kitlib/tmp.ts");
	const root = tmp.ownedTmp("scratch-owner-refuse-root", { autoCleanup: false });
	try {
		duplicateMkdirPath = null;
		randomSequence = [];
		const winner = tmp.ownedTmp("dup", { root: root.path, autoCleanup: false });
		// Pin the suffix the refusing allocator will try, then make mkdir answer duplicate success
		// on the live owner's directory for every attempt.
		const suffix = winner.path.slice(winner.path.lastIndexOf(".") + 1);
		duplicateMkdirPath = winner.path;
		const bytes = Buffer.alloc(8, 255);
		for (let index = 0; index < 6; index++) bytes[index] = "abcdefghijklmnopqrstuvwxyz0123456789".indexOf(suffix[index]!);
		randomSequence = Array.from({ length: 16 }, () => Buffer.from(bytes));
		writeFileSync(join(winner.path, "live"), "live owner bytes\n");
		try {
			expect(() => tmp.ownedTmp("dup", { root: root.path, autoCleanup: false })).toThrow();
			expect(readFileSync(join(winner.path, "live"), "utf8")).toBe("live owner bytes\n");
			expect(parseOwnerFile(readFileSync(join(winner.path, ".owner"), "utf8"))?.pid).toBe(process.pid);
		} finally {
			winner.cleanup();
		}
	} finally {
		duplicateMkdirPath = null;
		randomSequence = [];
		root.cleanup();
	}
});
