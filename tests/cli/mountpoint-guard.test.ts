import { expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { accessSync, constants, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp";

type MountpointGuard = { requireMountpoint(path: string): void };
let guard: MountpointGuard | null = null;
try {
	// The parent-shape replay runs this same test file without src/kitlib/mountpoint.ts,
	// so a static import would fail at module load instead of at the planted assertion.
	guard = await import("../../src/kitlib/mountpoint.ts");
} catch {
	guard = null;
}

function isMountpoint(path: string): boolean {
	try {
		const target = lstatSync(path);
		if (target.isSymbolicLink() || !target.isDirectory()) return false;
		const parentPath = dirname(path);
		if (parentPath === path) return true;
		const parent = statSync(parentPath);
		return target.dev !== parent.dev || target.ino === parent.ino;
	} catch {
		return false;
	}
}

function writableMountpoint(): string {
	const candidates = [process.env.OMP_KIT_TEST_MOUNT_DIR, "/dev/shm", "/Volumes/ZestData", "/Volumes/ZestWork"]
		.filter((candidate): candidate is string => Boolean(candidate));
	try {
		for (const entry of readdirSync("/Volumes")) candidates.push(join("/Volumes", entry));
	} catch {
		// Linux and minimal test hosts may not have /Volumes.
	}
	for (const candidate of candidates) {
		if (!isMountpoint(candidate)) continue;
		try {
			accessSync(candidate, constants.W_OK);
			return candidate;
		} catch {
			// Try another mounted filesystem that this test user can write to.
		}
	}
	throw new Error("control-mounted needs a writable real mountpoint (set OMP_KIT_TEST_MOUNT_DIR)");
}

/** A writer creates its target directory only after the mount guard accepts it. */
function writeArchive(target: string): string {
	guard?.requireMountpoint(target);
	mkdirSync(target, { recursive: true });
	const archive = join(target, `mountpoint-guard-${process.pid}-${randomBytes(6).toString("hex")}.archive`);
	writeFileSync(archive, "archive payload\n", { flag: "wx" });
	return archive;
}

test("control-mounted: a writer on a real mountpoint writes successfully", () => {
	const target = writableMountpoint();
	const archive = writeArchive(target);
	try {
		expect(existsSync(archive)).toBe(true);
		expect(readFileSync(archive, "utf8")).toBe("archive payload\n");
	} finally {
		rmSync(archive, { force: true });
	}
});

test("planted-unmounted: a writer refuses before creating a plain-directory target", () => {
	const fixture = ownedTmp("mountpoint-plain");
	const target = join(fixture.path, "unmounted-volume", "archive");
	try {
		let refusal: unknown;
		try {
			writeArchive(target);
		} catch (error) {
			refusal = error;
		}
		expect(refusal).toBeInstanceOf(Error);
		expect(String((refusal as Error).message)).toContain(target);
		expect(String((refusal as Error).message)).toContain("not a mountpoint");
		expect(existsSync(target)).toBe(false);
		expect(existsSync(dirname(target))).toBe(false);
	} finally {
		fixture.cleanup();
	}
});
