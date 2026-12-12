import { expect, test } from "bun:test";
import { RUN_TIME_CAPS_MS } from "../../src/service-run.ts";
import type * as Service from "../../src/service.ts";

// The planted control supplies the parent's service module without modifying the checkout.
const service: typeof Service = await import(process.env.SERVICE_MODULE ?? "../../src/service.ts");

const HOME = "/fixture/home";
const LAUNCHER = "/fixture/home/.local/bin/omp-kit";

test("cc-retain schedules the configured operator command daily with a single-run lock", () => {
	const job = service.KNOWN_JOBS["cc-retain"]!;
	expect(job).toMatchObject({ label: "com.omp-kit.cc-retain", kind: "interval", intervalSeconds: 86400,
		runAtLoad: false, commandConfigKey: "ccRetain", lockedRun: true });
	const cap = RUN_TIME_CAPS_MS["cc-retain"]!;
	expect(cap).toBeGreaterThan(3_600_000 + 900_000);
	expect(cap).toBeLessThan(job.intervalSeconds * 1000);
	expect(service.lockedJobCapMs(job)).toBe(9_000_000);
	const configured = { ...job, program: {
		argv: ["/usr/bin/python3", "-B", "/fixture/tracker/scripts/cc/ccretain.py", "--apply", "--compact"], cwd: "/fixture/tracker",
	} };
	const plist = service.renderLaunchdPlist(HOME, configured, LAUNCHER, null).text;
	expect(plist).toContain("<key>StartInterval</key>\n\t<integer>86400</integer>");
	expect(plist).toContain("<key>RunAtLoad</key>\n\t<false/>");
	expect(plist).toContain("<key>WorkingDirectory</key>\n\t<string>/fixture/tracker</string>");
	expect(plist).toContain("<string>service</string>\n\t\t<string>run</string>\n\t\t<string>cc-retain</string>");
	const unit = service.renderSystemdUnits(HOME, configured, LAUNCHER, null).service;
	expect(unit).toContain(`ExecStart=${LAUNCHER} service run cc-retain\n`);
	expect(unit).toContain("WorkingDirectory=/fixture/tracker");
	expect(unit).toContain("TimeoutStartSec=9030");
	expect(service.systemdTimer(job)).toContain("OnUnitActiveSec=86400s");
	expect(() => service.renderLaunchdPlist(HOME, job, LAUNCHER, null)).toThrow("CC_RETAIN_UNCONFIGURED");
	expect(() => service.renderSystemdUnits(HOME, job, LAUNCHER, null)).toThrow("CC_RETAIN_UNCONFIGURED");
});
