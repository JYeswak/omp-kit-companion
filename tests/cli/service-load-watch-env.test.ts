import { afterAll, afterEach, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { KNOWN_JOBS, plistPath, renderLaunchdPlist, renderSystemdUnits } from "../../src/service.ts";

// NOAM2 (ompkit-tnqyr.6): the load-watch Agent Mail probe target and RSS ceiling were retired with the
// Agent Mail store. Rendering ignores those variables and a re-render drops values an older job file installed.
afterAll(cleanupAllOwnedTmp);
const KEYS = ["OMP_KIT_AM_PROBE_PROJECT", "OMP_KIT_AM_PROBE_AGENT", "OMP_KIT_AM_RSS_CEILING_BYTES"] as const;
const saved = new Map(KEYS.map(key => [key, process.env[key]]));
afterEach(() => {
	for (const key of KEYS) {
		const value = saved.get(key);
		if (value === undefined) delete process.env[key]; else process.env[key] = value;
	}
});

const LAUNCHER = "/fixture/bin/omp-kit";
const PROJECT = "/fixture/project";
const GIB24 = String(24 * 1024 * 1024 * 1024);
const loadWatch = KNOWN_JOBS["load-watch"]!;
const plistRender = (home: string, job = loadWatch) => renderLaunchdPlist(home, job, LAUNCHER, null).text;
const systemdRender = (home: string, job = loadWatch) => renderSystemdUnits(home, job, LAUNCHER, null).service;
const freshHome = () => ownedTmp("load-watch-env").path;
const systemdPath = (home: string) => join(home, ".config", "systemd", "user", `omp-kit-${loadWatch.name}.service`);
const mentionsRetired = (text: string) => KEYS.some(key => text.includes(key));
function setEnv(project: string | undefined, agent: string | undefined, ceiling: string | undefined) {
	for (const [key, value] of [
		["OMP_KIT_AM_PROBE_PROJECT", project],
		["OMP_KIT_AM_PROBE_AGENT", agent],
		["OMP_KIT_AM_RSS_CEILING_BYTES", ceiling],
	] as const) {
		if (value === undefined) delete process.env[key]; else process.env[key] = value;
	}
}
function installPlist(home: string, text: string) {
	const path = plistPath(home, loadWatch.label);
	mkdirSync(join(path, ".."), { recursive: true });
	writeFileSync(path, text);
}
function installSystemd(home: string, text: string) {
	const path = systemdPath(home);
	mkdirSync(join(path, ".."), { recursive: true });
	writeFileSync(path, text);
}

test("retired load-watch Agent Mail variables never render in a plist or systemd unit", () => {
	setEnv(PROJECT, "PeachLeopard", GIB24);
	const home = freshHome();
	expect(mentionsRetired(plistRender(home))).toBe(false);
	expect(mentionsRetired(systemdRender(home))).toBe(false);
	expect(mentionsRetired(plistRender(home, KNOWN_JOBS["scratch-reaper"]!))).toBe(false);
	expect(mentionsRetired(systemdRender(home, KNOWN_JOBS["scratch-reaper"]!))).toBe(false);
});

test("a re-render drops retired load-watch Agent Mail variables installed by an older job file", () => {
	const home = freshHome();
	const oldPlist = plistRender(home).replace("\t\t<key>OMP_KIT_JOB</key>",
		`\t\t<key>OMP_KIT_AM_PROBE_PROJECT</key>\n\t\t<string>${PROJECT}</string>\n` +
		`\t\t<key>OMP_KIT_AM_PROBE_AGENT</key>\n\t\t<string>PeachLeopard</string>\n` +
		`\t\t<key>OMP_KIT_AM_RSS_CEILING_BYTES</key>\n\t\t<string>${GIB24}</string>\n` +
		"\t\t<key>OMP_KIT_JOB</key>");
	installPlist(home, oldPlist);
	const oldUnit = systemdRender(home).replace("Environment=OMP_KIT_JOB=",
		`Environment=OMP_KIT_AM_PROBE_PROJECT=${PROJECT}\n` +
		"Environment=OMP_KIT_AM_PROBE_AGENT=PeachLeopard\n" +
		`Environment=OMP_KIT_AM_RSS_CEILING_BYTES=${GIB24}\n` +
		"Environment=OMP_KIT_JOB=");
	installSystemd(home, oldUnit);
	setEnv(undefined, undefined, undefined);
	expect(mentionsRetired(plistRender(home))).toBe(false);
	expect(mentionsRetired(systemdRender(home))).toBe(false);
});

test("retired load-watch values are ignored even when explicit or installed values are unusable", () => {
	const home = freshHome();
	const oldPlist = plistRender(home).replace("\t\t<key>OMP_KIT_JOB</key>",
		"\t\t<key>OMP_KIT_AM_RSS_CEILING_BYTES</key>\n\t\t<string>junk</string>\n\t\t<key>OMP_KIT_JOB</key>");
	installPlist(home, oldPlist);
	const oldUnit = systemdRender(home).replace("Environment=OMP_KIT_JOB=",
		"Environment=OMP_KIT_AM_RSS_CEILING_BYTES=junk\nEnvironment=OMP_KIT_JOB=");
	installSystemd(home, oldUnit);
	setEnv("relative/project", "-agent", "junk");
	expect(() => plistRender(home)).not.toThrow();
	expect(mentionsRetired(plistRender(home))).toBe(false);
	expect(() => systemdRender(home)).not.toThrow();
	expect(mentionsRetired(systemdRender(home))).toBe(false);
});
