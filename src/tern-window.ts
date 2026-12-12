import { parseTernJson } from "../extensions/tern-json.ts";

type TernEnv = Readonly<Record<string, string | undefined>>;
export type NativeInspect = { code: number | null; out: string };
export type TernWindowRefusal = { ok: false; code: "TERN_WINDOW_UNBOUND"; reason: string };
type DesktopWindow = { ok: true; key: string } | TernWindowRefusal;
export type TernWindowScope = { binary: string; key: string | null };
export type WindowInspect<T extends NativeInspect = NativeInspect> = { ok: true; scope: TernWindowScope; snapshot: T } | TernWindowRefusal;

function object(value: unknown): Record<string, unknown> | null {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/** The discovery snapshot's panes are not authoritative: only its global clients list is read. */
export function desktopTernWindow(probe: NativeInspect): DesktopWindow {
	if (probe.code !== 0) {
		return { ok: false, code: "TERN_WINDOW_UNBOUND", reason: `tern inspect exited ${probe.code ?? "without a status"}` };
	}
	let root: Record<string, unknown> | null = null;
	try { root = object(parseTernJson(probe.out)); } catch { /* refuse unreadable discovery */ }
	if (!Array.isArray(root?.clients)) return { ok: false, code: "TERN_WINDOW_UNBOUND", reason: "Tern returned no readable clients inventory" };
	let key: string | undefined;
	for (const raw of root.clients) {
		const client = object(raw);
		if (client?.kind !== "window" || typeof client.window !== "string" || client.window.includes("\0")) continue;
		const hops = object(client.identity)?.hops;
		if (!Array.isArray(hops) || hops.length !== 1 || object(hops[0])?.method !== "local") continue;
		if (key !== undefined && client.window !== key)
			return { ok: false, code: "TERN_WINDOW_UNBOUND", reason: "Tern reports several local desktop windows" };
		key = client.window;
	}
	return key === undefined ? { ok: false, code: "TERN_WINDOW_UNBOUND", reason: "Tern reports no local desktop window" }
		: { ok: true, key };
}

/** `tern inspect --window KEY`, not `tern --window KEY inspect` (launcher). `ctl` uses its own routing. */
export function ternWindowCommand({ binary, key }: TernWindowScope, command: "inspect" | "process" | "send", ...args: string[]): string[] {
	return key === null ? [binary, command, ...args] : [binary, command, "--window", key, ...args];
}

/** Explicit option, then native pane/window selectors. Undefined requires local desktop discovery. */
function selectedWindow(env: TernEnv, explicitKey: string): string | null | undefined {
	if (explicitKey !== "") return explicitKey;
	if (env.TERN_PANE) return null;
	return env.TERN_WINDOW_KEY;
}

export function inspectTernWindow<T extends NativeInspect>(run: (argv: string[]) => T, env: TernEnv = process.env,
	binary = "tern", explicitKey = ""): WindowInspect<T> {
	let key = selectedWindow(env, explicitKey);
	if (key === undefined) {
		const local = desktopTernWindow(run([binary, "inspect", "--json"]));
		if (!local.ok) return local;
		key = local.key;
	}
	const scope = { binary, key };
	return { ok: true, scope, snapshot: run(ternWindowCommand(scope, "inspect", "--json")) };
}

export async function inspectTernWindowAsync<T extends NativeInspect>(run: (argv: string[]) => Promise<T>, env: TernEnv,
	binary = "tern"): Promise<WindowInspect<T>> {
	let key = selectedWindow(env, "");
	if (key === undefined) {
		const local = desktopTernWindow(await run([binary, "inspect", "--json"]));
		if (!local.ok) return local;
		key = local.key;
	}
	const scope = { binary, key };
	return { ok: true, scope, snapshot: await run(ternWindowCommand(scope, "inspect", "--json")) };
}
