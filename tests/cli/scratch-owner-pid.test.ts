import { expect, test } from "bun:test";
import { join } from "node:path";
import { parseOwnerFileEx } from "../../src/scratch.ts";
import { runFixture } from "./fixture-process.ts";

const REPO_ROOT = join(import.meta.dir, "../..");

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

// NFSSCRATCHOWN1 (ompkit-ok8mp): simulate an NFS export where a second mkdir on an existing path
// still answers success; the .owner O_EXCL claim is then the only ownership decision. The fs/crypto
// mocks are installed only in this child process so neighboring test files keep the real modules.
const ISOLATED_OWNER_SCRIPT = String.raw`
import { mock } from "bun:test";
import * as cryptoOriginal from "node:crypto";
import * as fsOriginal from "node:fs";
import { join } from "node:path";
const realMkdirSync = fsOriginal.mkdirSync;
const realRandomBytes = cryptoOriginal.randomBytes;
const realReadFileSync = fsOriginal.readFileSync;
const realWriteFileSync = fsOriginal.writeFileSync;
let duplicateMkdirPath = "";
let randomSequence = [];
mock.module("node:fs", () => ({
	...fsOriginal,
	mkdirSync(path, options) {
		try {
			return realMkdirSync(path, options);
		} catch (error) {
			if (error && error.code === "EEXIST" && typeof path === "string" && path === duplicateMkdirPath)
				return undefined;
			throw error;
		}
	},
}));
mock.module("node:crypto", () => ({
	...cryptoOriginal,
	randomBytes(size) {
		return randomSequence.shift() ?? realRandomBytes(size);
	},
}));
const tmp = await import("./src/kitlib/tmp.ts");
const suffixBytes = (start) => Buffer.from([start, start + 1, start + 2, start + 3, start + 4, start + 5, 255, 255]);
const check = (condition, message) => { if (!condition) throw new Error(message); };
const root = tmp.ownedTmp("scratch-owner-collision-root", { autoCleanup: false });
try {
	duplicateMkdirPath = "";
	randomSequence = [suffixBytes(0)];
	const first = tmp.ownedTmp("dup", { root: root.path, autoCleanup: false });
	try {
		realWriteFileSync(join(first.path, "live"), "first owner bytes\n");
		duplicateMkdirPath = first.path;
		randomSequence = [suffixBytes(0), suffixBytes(1)];
		const second = tmp.ownedTmp("dup", { root: root.path, autoCleanup: false });
		try {
			check(second.path !== first.path, "second path reused first");
			check(second.path.endsWith("dup." + process.pid + ".bcdefg"), "unexpected retry path " + second.path);
			check(realReadFileSync(join(first.path, "live"), "utf8") === "first owner bytes\n", "first owner bytes lost");
			check(realReadFileSync(join(first.path, ".owner"), "utf8").includes("pid=" + process.pid), "first owner changed");
			check(realReadFileSync(join(second.path, ".owner"), "utf8").includes("pid=" + process.pid), "second owner missing");
		} finally {
			second.cleanup();
		}
	} finally {
		first.cleanup();
	}
	duplicateMkdirPath = "";
	randomSequence = [];
	const winner = tmp.ownedTmp("dup", { root: root.path, autoCleanup: false });
	try {
		const suffix = winner.path.slice(winner.path.lastIndexOf(".") + 1);
		const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
		const bytes = Buffer.alloc(8, 255);
		for (let index = 0; index < 6; index++) bytes[index] = alphabet.indexOf(suffix[index]);
		duplicateMkdirPath = winner.path;
		randomSequence = Array.from({ length: 16 }, () => Buffer.from(bytes));
		realWriteFileSync(join(winner.path, "live"), "live owner bytes\n");
		let refused = false;
		try {
			tmp.ownedTmp("dup", { root: root.path, autoCleanup: false });
		} catch {
			refused = true;
		}
		check(refused, "failed claimant published a path");
		check(realReadFileSync(join(winner.path, "live"), "utf8") === "live owner bytes\n", "winner bytes lost");
		check(realReadFileSync(join(winner.path, ".owner"), "utf8").includes("pid=" + process.pid), "winner owner changed");
	} finally {
		winner.cleanup();
	}
} finally {
	duplicateMkdirPath = "";
	randomSequence = [];
	root.cleanup();
}
console.log("NFSSCRATCHOWN1 isolated-owner-ok");
`;

test("NFSSCRATCHOWN1 isolated: duplicate mkdir success gives one owner and refuses a failed claimant", () => {
	const result = runFixture([process.execPath, "--eval", ISOLATED_OWNER_SCRIPT], {
		cwd: REPO_ROOT,
		label: "scratch-owner-collision",
	});
	expect(result.rc, new TextDecoder().decode(result.stderr)).toBe(0);
	expect(new TextDecoder().decode(result.stdout)).toContain("NFSSCRATCHOWN1 isolated-owner-ok");
});
