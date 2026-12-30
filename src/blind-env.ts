/**
 * BLINDENV1: build the launch environment for a blind seat.
 *
 * A seat that runs blind must not inherit the parent's credentials or state.
 * `buildBlindEnv` starts from an empty object and copies only the names the
 * caller explicitly allowlists. It never reads `process.env` implicitly, and
 * the default allowlist is empty, so nothing leaks unless it is named.
 */

/** Environment variable name syntax accepted by POSIX shells and execve. */
const ENV_NAME_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Names that look like credentials are never admitted through the allowlist. */
const CREDENTIAL_NAME_PATTERN =
	/(?:^|_)(?:API_?KEY|ACCESS_?KEY|SECRET|TOKEN|PASSWORD|PASSWD|AUTH|COOKIE|CREDENTIALS?|PRIVATE_?KEY|BEARER)(?:_|$)|KEY$/i;

/**
 * Minimal allowlist that lets a seat start ordinary tools without carrying
 * any credential. Callers pass this explicitly; the builder's default is empty.
 */
export const BLIND_ENV_ALLOWLIST: readonly string[] = Object.freeze([
	"HOME",
	"PATH",
	"TMPDIR",
	"USER",
	"LANG",
	"LC_ALL",
	"TERM",
]);

export type Environment = Record<string, string | undefined>;

/** True when a variable name is shaped like a credential. */
export function isCredentialEnvName(name: string): boolean {
	return CREDENTIAL_NAME_PATTERN.test(name);
}

function validateName(name: string, kind: string): void {
	if (!ENV_NAME_PATTERN.test(name))
		throw new RangeError(`blind-env: invalid ${kind} name ${JSON.stringify(name)}`);
	if (isCredentialEnvName(name))
		throw new RangeError(`blind-env: refusing credential-shaped ${kind} name ${name}`);
}

/**
 * Build a fresh environment containing only allowlisted names from `source`,
 * with optional allowlisted `overrides` applied on top.
 *
 * - An empty allowlist (the default) yields `{}`.
 * - Missing or non-string source values are omitted.
 * - Allowlist and override names must be valid environment names and must not
 *   be credential-shaped; a bad name throws rather than silently leaking.
 * - Overrides must name an allowlisted variable.
 */
export function buildBlindEnv(
	source: Environment = {},
	allowlist: readonly string[] = [],
	overrides: Environment = {},
): Record<string, string> {
	const allowed = new Set<string>();
	for (const name of allowlist) {
		validateName(name, "allowlist");
		allowed.add(name);
	}
	for (const name of Object.keys(overrides)) {
		validateName(name, "override");
		if (!allowed.has(name))
			throw new RangeError(`blind-env: override ${name} is not in the allowlist`);
	}

	const env: Record<string, string> = {};
	for (const name of allowed) {
		if (!Object.hasOwn(source, name)) continue;
		const value = source[name];
		if (typeof value === "string") env[name] = value;
	}
	for (const [name, value] of Object.entries(overrides)) {
		if (value !== undefined) env[name] = value;
	}
	return env;
}
