// SANDBOXTRIAL1 (ompkit-abevc): generated Seatbelt profile for one seat.
// escape: kernel refuses outside writes and denied reads, allows checkout writes.
// derived: profile comes only from declared roots/HOME/PATH/executable, opt-in off by default.
import { afterEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { runSync } from "../../src/kitlib/run.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import {
	planSeatSandbox,
	renderSeatSandboxProfile,
	SEAT_SANDBOX_EXECUTABLE,
	SEAT_SANDBOX_OPT_IN_ENV,
	seatSandboxOptedIn,
} from "../../src/seat-sandbox.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

const cleanup: Array<() => void> = [];
afterEach(() => {
	for (const release of cleanup.splice(0)) release();
});

interface Fixture {
	base: string;
	home: string;
	repo: string;
	checkout: string;
	scratch: string;
	profile: string;
	outside: string;
	otherRepo: string;
}

function fixture(): Fixture {
	const owned = ownedTmp("seat-sandbox");
	cleanup.push(() => owned.cleanup());
	const base = realpathSync(owned.path);
	const dirs: Fixture = {
		base,
		home: join(base, "home"),
		repo: join(base, "repo"),
		checkout: join(base, "checkout"),
		scratch: join(base, "scratch"),
		profile: join(base, "profile"),
		outside: join(base, "outside"),
		otherRepo: join(base, "other-repo"),
	};
	for (const dir of Object.values(dirs)) mkdirSync(dir, { recursive: true });
	return dirs;
}

function roots(dirs: Fixture) {
	return { repo: dirs.repo, checkout: dirs.checkout, scratch: dirs.scratch, profile: dirs.profile };
}

const macTest = process.platform === "darwin" && existsSync(SEAT_SANDBOX_EXECUTABLE) ? test : test.skip;

macTest("escape: generated profile permits checkout write and the kernel refuses outside writes and denied reads", () => {
	const dirs = fixture();
	const sshConfig = join(dirs.home, ".ssh", "config");
	mkdirSync(join(dirs.home, ".ssh"), { recursive: true });
	writeFileSync(sshConfig, "secret\n");
	writeFileSync(join(dirs.otherRepo, "file.txt"), "other\n");
	writeFileSync(join(dirs.checkout, "readable.txt"), "ok\n");
	const launch = planSeatSandbox({
		seat: "TrialSeat",
		roots: roots(dirs),
		home: dirs.home,
		env: { [SEAT_SANDBOX_OPT_IN_ENV]: "1", PATH: "/usr/bin:/bin" },
		platform: "darwin",
		executable: SEAT_SANDBOX_EXECUTABLE,
	});
	expect(launch.enabled).toBe(true);
	if (!launch.enabled) return;
	expect(launch.argv).toEqual([SEAT_SANDBOX_EXECUTABLE, "-f", launch.profilePath]);
	expect(existsSync(launch.profilePath)).toBe(true);
	const env = { PATH: "/usr/bin:/bin", HOME: dirs.home };
	const run = (command: string, ...args: string[]) =>
		runSync([...launch.argv, command, ...args], { cwd: dirs.checkout, env, deadline_s: fixtureDeadlineS(10) });

	const inside = run("/bin/sh", "-c", "printf ok > seat-write.txt");
	expect(inside.rc).toBe(0);
	expect(readFileSync(join(dirs.checkout, "seat-write.txt"), "utf8")).toBe("ok");

	const outside = run("/usr/bin/touch", join(dirs.outside, "escape.txt"));
	expect(outside.rc).not.toBe(0);
	expect(existsSync(join(dirs.outside, "escape.txt"))).toBe(false);

	const ssh = run("/bin/cat", sshConfig);
	expect(ssh.rc).not.toBe(0);
	expect(new TextDecoder().decode(ssh.stdout)).toBe("");

	const other = run("/bin/cat", join(dirs.otherRepo, "file.txt"));
	expect(other.rc).not.toBe(0);
	expect(new TextDecoder().decode(other.stdout)).toBe("");

	const readable = run("/bin/cat", join(dirs.checkout, "readable.txt"));
	expect(readable.rc).toBe(0);
	expect(new TextDecoder().decode(readable.stdout)).toBe("ok\n");
}, fixtureDeadlineS() * 1000);

test("derived: profile is generated from declared roots with no hand-written seat paths and opt-in is off by default", () => {
	const dirs = fixture();
	const toolchain = join(dirs.base, "toolchain", "bin");
	const pathBin = join(dirs.base, "path-bin");
	mkdirSync(toolchain, { recursive: true });
	mkdirSync(pathBin, { recursive: true });
	const executablePath = join(toolchain, "node");
	writeFileSync(executablePath, "");
	const seatRoots = roots(dirs);
	const rendered = renderSeatSandboxProfile({
		seat: "TrialSeat",
		roots: seatRoots,
		home: dirs.home,
		env: { PATH: pathBin },
		executablePath,
	});

	expect(rendered.profile).toContain("(deny default)");
	for (const root of [seatRoots.repo, seatRoots.checkout, seatRoots.scratch, seatRoots.profile]) {
		expect(rendered.readRoots).toContain(root);
		expect(rendered.profile).toContain(`(subpath ${JSON.stringify(root)})`);
	}
	expect(rendered.writeRoots).toEqual([seatRoots.checkout, seatRoots.scratch, seatRoots.profile]);
	for (const relative of [".ssh", "Library/Keychains", "Library/Application Support/Google/Chrome"]) {
		const denied = join(dirs.home, relative);
		expect(rendered.deniedReads).toContain(denied);
		expect(rendered.profile).toContain(`(subpath ${JSON.stringify(denied)})`);
	}
	expect(rendered.readRoots).toContain(toolchain);
	expect(rendered.readRoots).toContain(pathBin);

	// Every absolute path in the generated profile is an OS root or derives from the supplied roots/HOME/toolchain.
	const platformRoots = new Set([
		"/",
		"/usr",
		"/bin",
		"/sbin",
		"/System",
		"/Library",
		"/private/etc",
		"/private/var/db/dyld",
		"/private/var/select",
		"/dev",
		"/dev/null",
		"/opt/homebrew",
		"/usr/local",
	]);
	const paths = [...rendered.profile.matchAll(/\((?:subpath|literal) ("(?:[^"\\]|\\.)*")\)/g)].map(match => JSON.parse(match[1]!) as string);
	expect(paths.length).toBeGreaterThan(0);
	for (const path of paths) {
		expect(platformRoots.has(path) || path === dirs.base || path.startsWith(`${dirs.base}/`), `profile path ${path} must derive from declared roots or generic OS roots`).toBe(true);
	}

	const otherHome = join(dirs.base, "other-home");
	const otherRoots = {
		repo: join(dirs.base, "other-repo"),
		checkout: join(dirs.base, "other-checkout"),
		scratch: join(dirs.base, "other-scratch"),
		profile: join(dirs.base, "other-profile"),
	};
	for (const dir of [otherHome, ...Object.values(otherRoots)]) mkdirSync(dir, { recursive: true });
	const other = renderSeatSandboxProfile({ seat: "OtherSeat", roots: otherRoots, home: otherHome, env: {}, executablePath });
	expect(other.sha256).not.toBe(rendered.sha256);
	expect(other.profile).not.toContain(seatRoots.checkout);
	expect(rendered.profile).not.toContain(otherRoots.checkout);

	expect(seatSandboxOptedIn({})).toBe(false);
	const off = planSeatSandbox({ seat: "TrialSeat", roots: seatRoots, home: dirs.home, env: {}, platform: "darwin", executable: executablePath });
	expect(off.enabled).toBe(false);
	if (!off.enabled) expect(off.reason).toBe("opt-in-required");
	const on = planSeatSandbox({
		seat: "TrialSeat",
		roots: seatRoots,
		home: dirs.home,
		env: { [SEAT_SANDBOX_OPT_IN_ENV]: "1" },
		platform: "darwin",
		executable: executablePath,
	});
	expect(on.enabled).toBe(true);
	if (on.enabled) {
		expect(on.profilePath).toBe(join(seatRoots.profile, "seat-TrialSeat.sb"));
		expect(existsSync(on.profilePath)).toBe(true);
	}
}, fixtureDeadlineS() * 1000);
