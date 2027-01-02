import { runSync } from "./kitlib/run.ts";

/** Physical Macs whose local full suites are forbidden (2027-01-02 freeze). Hosted Mac runners have different IDs. */
export const FORBIDDEN_FULL_SUITE_HARDWARE_IDS = new Set(["6DB5AC0E-9BD1-5020-94C7-06AF13898E68"]);

/** Read the Mac hardware UUID once; an unreadable ID on Darwin fails closed. */
export function macHardwareId(): string | null {
	try {
		const result = runSync(["/usr/sbin/ioreg", "-rd1", "-c", "IOPlatformExpertDevice"], { deadline_s: 5, max_output_bytes: 64 * 1024 });
		if (result.timed_out || result.truncated || result.rc !== 0) return null;
		return /"IOPlatformUUID"\s*=\s*"([^"]+)"/.exec(new TextDecoder().decode(result.stdout))?.[1] ?? null;
	} catch {
		return null;
	}
}

/** Return the refusal reason when a full suite must not start on this machine; null when allowed. */
export function localFullSuiteRefusal(platform: NodeJS.Platform = process.platform, hardwareId: string | null = platform === "darwin" ? macHardwareId() : null): string | null {
	if (platform !== "darwin") return null;
	if (hardwareId === null) return "LOCAL_FULL_SUITE_FORBIDDEN: cannot read this Mac hardware id";
	if (FORBIDDEN_FULL_SUITE_HARDWARE_IDS.has(hardwareId)) return `LOCAL_FULL_SUITE_FORBIDDEN: hardware ${hardwareId} is on the no-local-full-suite list`;
	return null;
}
