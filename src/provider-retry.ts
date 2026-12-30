/** Provider failure classification shared by the pipeline role runner. */
import type { PacketRole } from "./bead-packet.ts";

type Env = Record<string, string>;

/** usage_limit_reached in the child's error output parks the bead; custody is released, partials kept. */
export function providerRefused(output: string): boolean {
	return /usage_limit_reached|provider_refused|rate_limit_exceeded/i.test(output);
}

/** The child's error names a provider that is down or overloaded (5xx, unavailable, overloaded, retry budget exhausted), as opposed to a usage limit or a failure of the work itself. */
export function providerUnavailable(errorText: string): boolean {
	return /\bunavailable\b|\boverloaded\b|\bbad gateway\b|\bgateway time-?out\b|\b5\d\d\b[^\n]{0,40}\b(?:error|server|gateway|service)\b|\bretr(?:y|ies)\b[^\n]{0,30}\b(?:exhausted|exceeded)\b|\b(?:exhausted|exceeded)\b[^\n]{0,30}\bretr(?:y|ies)\b/i.test(errorText);
}

/** The provider's own transient failure: an explicit server_error/overloaded type or HTTP/status 500-504 with provider context, never a bare number in a work error such as "500 tests failed". */
export function providerTransient(errorText: string): boolean {
	if (/\bserver_error\b/i.test(errorText) || /\boverloaded\b/i.test(errorText)) return true;
	if (/\bHTTP[\s/:]*5(?:0[0-4])\b/i.test(errorText) || /\bstatus(?:\s+code)?\s*[:=]?\s*5(?:0[0-4])\b/i.test(errorText)) return true;
	if (/\b5xx\b/i.test(errorText) && /\b(?:provider|api|upstream|gateway|server|HTTP|status)\b/i.test(errorText)) return true;
	if (/\b(?:provider|api|upstream)\b[^\n]{0,40}\b5(?:0[0-4])\b|\b5(?:0[0-4])\b[^\n]{0,40}\b(?:provider|api|upstream)\b/i.test(errorText)) return true;
	return /\b5(?:0[0-4])\b\s*(?:[:=-]|\s)\s*(?:internal server error|server error|bad gateway|gateway time-?out|service (?:temporarily )?unavailable|overloaded)\b/i.test(errorText);
}

/** The provider's request id, when the error names one as x-request-id, request_id, or request id. */
export function providerRequestId(errorText: string): string | null {
	const match = /(?:x-request-id|request[ _-]?id)["']?\s*[:=]\s*["']?([A-Za-z0-9._:\/-]+)/i.exec(errorText);
	return match?.[1] ?? null;
}

/** The station a role's transient deferral resumes at. */
export function roleDeferFrom(role: PacketRole): "BUILDING" | "REVIEWING" | "LANDING" {
	return role === "builder" ? "BUILDING" : role === "reviewer" ? "REVIEWING" : "LANDING";
}

/** A short wait before the one same-model retry on a provider 5xx; PIPELINE_PROVIDER_RETRY_MS overrides it for tests. */
export async function providerRetryBackoff(env: Env): Promise<void> {
	const raw = env["PIPELINE_PROVIDER_RETRY_MS"]?.trim();
	const parsed = raw === undefined || raw === "" ? Number.NaN : Number(raw);
	const ms = Number.isFinite(parsed) && parsed >= 0 ? parsed : 1000;
	if (ms === 0) return;
	const pause = Promise.withResolvers<void>();
	setTimeout(pause.resolve, ms);
	await pause.promise;
}
