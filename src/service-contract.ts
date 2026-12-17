import { isAbsolute } from "node:path";
import { looksSecret } from "./mcp-sources.ts";
import type { ServiceCheck, ServiceQos } from "./service.ts";

/** Owner/repo shape for OMP_KIT_UPDATE_REPO; a leaf constant so service.ts does not import kit-update-job.ts. */
export const KIT_UPDATE_REPO_PATTERN = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

/**
 * SVC1 contract checks over rendered/installed job definitions.
 *
 * Pure functions of plist/unit text: no launchd, no filesystem, no edits.
 * `service doctor` (service.ts `checkService`/`checkServiceLinux`, wired by its
 * holder) concats these after the existing presence/drift checks. Each check id
 * is namespaced `contract-*` so the contract doc maps one-to-one.
 *
 * Secret scanning reuses the canonical `looksSecret` from mcp-sources.ts;
 * findings name the key, never the value.
 */

function fail(id: string, message: string, remediation: string): ServiceCheck {
	return { id, status: "FAIL", message, remediation };
}

function pass(id: string, message: string): ServiceCheck {
	return { id, status: "PASS", message, remediation: "None." };
}

function absolutePathStatus(value: string): string {
	if (value === "") return "(missing)";
	return isAbsolute(value) ? "absolute" : "not absolute";
}

function absoluteSearchPathStatus(value: string): string {
	if (value === "") return "(missing)";
	return value.split(":").every(entry => entry !== "" && isAbsolute(entry)) ? "absolute" : "has relative entries";
}

/** EnvironmentVariables entries of a launchd plist: key -> raw string value. */
export function plistEnvironment(text: string): Record<string, string> {
	const entries: Record<string, string> = {};
	const dict = text.match(/<key>EnvironmentVariables<\/key>\s*<dict>([\s\S]*?)<\/dict>/);
	if (!dict) return entries;
	const itemPattern = /<key>([^<]*)<\/key>\s*<string>([\s\S]*?)<\/string>/g;
	let match: RegExpExecArray | null;
	while ((match = itemPattern.exec(dict[1] ?? "")) !== null) {
		entries[match[1] ?? ""] = match[2] ?? "";
	}
	return entries;
}

function plistFlag(text: string, key: string): boolean | null {
	const match = text.match(new RegExp(`<key>${key}<\\/key>\\s*<(true|false)\\/>`));
	if (!match) return null;
	return match[1] === "true";
}

function plistString(text: string, key: string): string | null {
	const match = text.match(new RegExp(`<key>${key}<\\/key>\\s*<string>([^<]*)<\\/string>`));
	return match ? (match[1] ?? "") : null;
}

/** Env key names that must never appear in a rendered job definition. */
const SECRET_KEY_NAME = /(api[_-]?key|auth[_-]?token|bearer|credentials?|passwd|password|private[_-]?key|secret|token)/i;

function secretEnvKey(env: Record<string, string>): string | null {
	for (const [key, value] of Object.entries(env)) {
		if (SECRET_KEY_NAME.test(key)) return key;
		if (looksSecret(value)) return key;
	}
	return null;
}

/** A daemon's restart policy: on-failure (clean exits stay down) or always (any exit relaunches). */
export type DaemonRestart = "on-failure" | "always";

/**
 * Static contract checks for one launchd plist. The contract (SVC1 box 1):
 * RunAtLoad false, ProcessType Background, explicit absolute PATH/HOME,
 * no secrets or secret paths, out/err log paths, low-priority shape.
 * SVCQOS1: a "deadline" job instead needs ProcessType Standard, Nice >= 10 and no LowPriorityIO.
 */
export function checkPlistContract(jobName: string, text: string, restart: DaemonRestart = "on-failure", qos: ServiceQos = "background"): ServiceCheck[] {
	const checks: ServiceCheck[] = [];
	// Daemon shape: neither a StartInterval cadence nor a WatchPaths trigger.
	// Only a daemon plist may run at load with KeepAlive; interval/watch jobs
	// keep the historical RunAtLoad-false contract below.
	const isDaemon = !/<key>StartInterval<\/key>/.test(text) && !/<key>WatchPaths<\/key>/.test(text);
	const runAtLoad = plistFlag(text, "RunAtLoad");
	if (isDaemon) {
		checks.push(runAtLoad === true
			? pass("contract-run-at-load", "RunAtLoad is true for the daemon; launchd starts it at load")
			: fail("contract-run-at-load",
				runAtLoad === null ? "Daemon plist is missing RunAtLoad" : "Daemon plist has RunAtLoad false; the server would never start",
				`Render ${jobName} with RunAtLoad true (CC14 daemon contract).`));
		const keepAlive = text.match(/<key>KeepAlive<\/key>\s*<dict>([\s\S]*?)<\/dict>/);
		if (restart === "always") {
			checks.push(plistFlag(text, "KeepAlive") === true
				? pass("contract-daemon-keepalive", "KeepAlive true relaunches the daemon after any exit")
				: fail("contract-daemon-keepalive",
					keepAlive !== null ? "KeepAlive is a conditional dict; a clean exit would leave this always-on daemon down" : "Daemon plist has no KeepAlive true; an exited daemon would stay down",
					`Render ${jobName} with KeepAlive true (always-restart daemon); ThrottleInterval bounds the restart.`));
		} else {
			const successfulExitFalse = keepAlive !== null && /<key>SuccessfulExit<\/key>\s*<false\/>/.test(keepAlive[1] ?? "");
			checks.push(successfulExitFalse
				? pass("contract-daemon-keepalive", "KeepAlive restarts the daemon unless it exits cleanly")
				: fail("contract-daemon-keepalive",
					keepAlive === null ? "Daemon plist has no KeepAlive dict; a crashed server would stay down" : "KeepAlive dict does not set SuccessfulExit false; clean exits would relaunch the server",
					`Render ${jobName} with KeepAlive { SuccessfulExit = false } (CC14 daemon contract); ThrottleInterval bounds the restart.`));
		}
	} else {
		checks.push(runAtLoad === false
			? pass("contract-run-at-load", "RunAtLoad is false; the job never fires at boot")
			: fail("contract-run-at-load",
				runAtLoad === null ? "RunAtLoad key is missing" : "RunAtLoad is true; the job fires at every boot",
				`Render ${jobName} with RunAtLoad false (SVC1 contract); boot-time stampedes are what the load gate cannot catch.`));
		checks.push(pass("contract-daemon-keepalive", "Interval/watch job; no KeepAlive required"));
	}
	const processType = plistString(text, "ProcessType");
	const wantedType = qos === "deadline" ? "Standard" : "Background";
	checks.push(processType === wantedType
		? pass("contract-processtype", `ProcessType is ${wantedType}`)
		: fail("contract-processtype",
			processType === null ? "ProcessType key is missing" : `ProcessType is ${processType}, not ${wantedType}`,
			qos === "deadline"
				? `Render ${jobName} with ProcessType Standard: it declares the deadline QoS class, which background QoS cannot meet (SVCQOS1).`
				: `Render ${jobName} with ProcessType Background (SVC1 contract).`));
	const env = plistEnvironment(text);
	const home = env["HOME"] ?? "";
	const path = env["PATH"] ?? "";
	const homeIsAbsolute = home !== "" && isAbsolute(home);
	const searchPathIsAbsolute = path !== "" && path.split(":").every(entry => entry !== "" && isAbsolute(entry));
	checks.push(homeIsAbsolute && searchPathIsAbsolute
		? pass("contract-env", "HOME and PATH are explicit and absolute")
		: fail("contract-env",
			`HOME=${absolutePathStatus(home)} PATH=${absoluteSearchPathStatus(path)}`,
			`Render ${jobName} with explicit absolute HOME and PATH from config; launchd jobs must not inherit a caller PATH.`));
	const secretKey = secretEnvKey(env);
	checks.push(secretKey === null
		? pass("contract-no-secrets", "No secret key names or secret-shaped values in EnvironmentVariables")
		: fail("contract-no-secrets",
			`EnvironmentVariables entry ${secretKey} is secret-named or secret-shaped`,
			`Remove ${secretKey} from the rendered ${jobName} definition (SVC1/PUB1: no secrets or secret paths in the plist). The value is never printed.`));
	const outPath = plistString(text, "StandardOutPath");
	const errPath = plistString(text, "StandardErrorPath");
	checks.push(outPath !== null && isAbsolute(outPath) && errPath !== null && isAbsolute(errPath)
		? pass("contract-log-paths", "StandardOutPath and StandardErrorPath are set")
		: fail("contract-log-paths", "Out/err log paths are missing; failures would be invisible",
			`Render ${jobName} with StandardOutPath/StandardErrorPath under Library/Logs/omp-kit.`));
	const nice = text.match(/<key>Nice<\/key>\s*<integer>(-?\d+)<\/integer>/);
	const lowIo = plistFlag(text, "LowPriorityIO");
	if (qos === "deadline") {
		checks.push(nice !== null && Number(nice[1]) >= 10 && lowIo !== true
			? { id: "contract-low-priority", status: "PASS", message: "Deadline class: Nice 10 without LowPriorityIO; CPU still yields to interactive work", remediation: "None." }
			: { id: "contract-low-priority", status: "WARN", message: "Deadline job is not shaped Nice 10 without LowPriorityIO", remediation: `Render ${jobName} with Nice 10 and no LowPriorityIO (deadline class).` });
		return checks;
	}
	checks.push(nice !== null && Number(nice[1]) >= 10 && lowIo === true
		? { id: "contract-low-priority", status: "PASS", message: "Nice 10 with LowPriorityIO; the job yields to interactive work", remediation: "None." }
		: { id: "contract-low-priority", status: "WARN", message: "Job is not low-priority shaped (Nice 10 + LowPriorityIO)", remediation: `Render ${jobName} with Nice 10 and LowPriorityIO true.` });
	return checks;
}

/** Environment lines of a systemd unit: KEY -> raw (still quoted) value. */
export function systemdEnvironment(text: string): Record<string, string> {
	const entries: Record<string, string> = {};
	const linePattern = /^Environment=([A-Za-z_][A-Za-z0-9_]*)=(.+)$/gm;
	let match: RegExpExecArray | null;
	while ((match = linePattern.exec(text)) !== null) {
		entries[match[1] ?? ""] = match[2] ?? "";
	}
	return entries;
}

export function unquoteUnit(value: string): string {
	const trimmed = value.trim();
	if (trimmed.startsWith("\"") && trimmed.endsWith("\"") && trimmed.length >= 2) {
		return trimmed.slice(1, -1).replace(/\\"/g, "\"").replace(/\\\\/g, "\\").replace(/\$\$\$\$/g, "$").replace(/%%/g, "%");
	}
	return trimmed;
}

/**
 * Static contract checks for one systemd service unit. Mirrors the plist
 * contract: explicit absolute env, no secrets, oneshot with a start timeout
 * (the runtime time cap is enforced by `service run`, checked separately).
 */
export function checkSystemdContract(jobName: string, service: string, expectedRestart: DaemonRestart = "on-failure"): ServiceCheck[] {
	const checks: ServiceCheck[] = [];
	const env = systemdEnvironment(service);
	const home = unquoteUnit(env["HOME"] ?? "");
	const path = unquoteUnit(env["PATH"] ?? "");
	const tmpdir = unquoteUnit(env["TMPDIR"] ?? "");
	const homeIsAbsolute = home !== "" && isAbsolute(home);
	const searchPathIsAbsolute = path !== "" && path.split(":").every(entry => entry !== "" && isAbsolute(entry));
	const tmpdirIsAbsolute = tmpdir !== "" && isAbsolute(tmpdir);
	checks.push(homeIsAbsolute && searchPathIsAbsolute && tmpdirIsAbsolute
		? pass("contract-systemd-env", "HOME, PATH and TMPDIR are explicit and absolute")
		: fail("contract-systemd-env",
			`HOME=${absolutePathStatus(home)} PATH=${absoluteSearchPathStatus(path)} TMPDIR=${absolutePathStatus(tmpdir)}`,
			`Render omp-kit-${jobName}.service with explicit absolute HOME, PATH and TMPDIR.`));
	let secretKey: string | null = null;
	for (const [key, value] of Object.entries(env)) {
		if (SECRET_KEY_NAME.test(key) || looksSecret(unquoteUnit(value))) {
			secretKey = key;
			break;
		}
	}
	checks.push(secretKey === null
		? pass("contract-systemd-no-secrets", "No secret key names or secret-shaped values in Environment lines")
		: fail("contract-systemd-no-secrets",
			`Environment entry ${secretKey} is secret-named or secret-shaped`,
			`Remove ${secretKey} from omp-kit-${jobName}.service (SVC1/PUB1). The value is never printed.`));
	const typeLine = service.match(/^Type=(\S+)$/m)?.[1] ?? null;
	const restart = service.match(/^Restart=(\S+)$/m)?.[1] ?? null;
	const restartSec = service.match(/^RestartSec=(\d+)$/m)?.[1] ?? null;
	// Daemon shape: a long-running service that restarts itself instead of a
	// oneshot job driven by a timer/path trigger.
	const isDaemon = typeLine !== null && typeLine !== "oneshot";
	checks.push(typeLine === "oneshot" || (isDaemon && restart === expectedRestart)
		? pass("contract-systemd-oneshot", typeLine === "oneshot"
			? "Type is oneshot; the job cannot linger as a daemon"
			: `Type is a daemon service with Restart=${expectedRestart}; the restart bound is asserted by contract-daemon-lock`)
		: fail("contract-systemd-oneshot",
			typeLine === null ? "Type line is missing" : `Type is ${typeLine} without a daemon restart policy`,
			`Render omp-kit-${jobName}.service with Type=oneshot, or a daemon Type with Restart=${expectedRestart}.`));
	checks.push(!isDaemon
		? pass("contract-daemon-lock", "Oneshot job; no daemon restart policy required")
		: restart === expectedRestart && restartSec === "60"
			? pass("contract-daemon-lock", `Daemon restarts (${expectedRestart}) with a 60 s backoff; no crash-loop CPU burn`)
			: fail("contract-daemon-lock",
				restart === null ? "Daemon unit has no Restart line; a crashed server would stay down"
					: restartSec === null ? `Daemon unit Restart=${restart} without RestartSec; restarts would spin`
						: `Daemon unit Restart=${restart} RestartSec=${restartSec}; expected Restart=${expectedRestart} RestartSec=60`,
				`Render omp-kit-${jobName}.service with Restart=${expectedRestart} and RestartSec=60 (CC14 daemon contract).`));
	const timeout = service.match(/^TimeoutStartSec=(\d+)$/m)?.[1] ?? null;
	checks.push(timeout !== null
		? pass("contract-systemd-timeout", `TimeoutStartSec is ${timeout}; a hung start is killed`)
		: fail("contract-systemd-timeout", "TimeoutStartSec is missing; a hung start runs unbounded",
			`Render omp-kit-${jobName}.service with TimeoutStartSec (SVC1 time-cap contract).`));
	return checks;
}
