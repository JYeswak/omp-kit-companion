// LANDSTATUS1b: one git env grammar for land, break-glass readback and trailer commands.
// Preserve author/committer identity and dates (CI has no global git identity) and the
// terminal-prompt switch; strip every other GIT_* so inherited hook env cannot redirect
// repository binding (GIT_DIR, GIT_WORK_TREE, GIT_INDEX_FILE, GIT_COMMON_DIR, object dirs, ...).
const PRESERVED_GIT_ENV = new Set([
	"GIT_AUTHOR_NAME",
	"GIT_AUTHOR_EMAIL",
	"GIT_AUTHOR_DATE",
	"GIT_COMMITTER_NAME",
	"GIT_COMMITTER_EMAIL",
	"GIT_COMMITTER_DATE",
	"GIT_TERMINAL_PROMPT",
]);

export function gitEnvKeyAllowed(key: string): boolean {
	return !key.startsWith("GIT_") || PRESERVED_GIT_ENV.has(key);
}

export function gitEnvFrom(source: Readonly<Record<string, string | undefined>>, reflogAction?: string): Record<string, string> {
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(source)) {
		if (!gitEnvKeyAllowed(key)) continue;
		if (value !== undefined) env[key] = value;
	}
	env.GIT_TERMINAL_PROMPT = "0";
	if (reflogAction) env.GIT_REFLOG_ACTION = reflogAction;
	return env;
}
