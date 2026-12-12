import { parseTernJson } from "../extensions/tern-json.ts";

type TernEnv = Readonly<Record<string, string | undefined>>;
export type NativeInspect = { code: number | null; out: string };
export type TernWindowRefusal = { ok: false; code: "TERN_WINDOW_UNBOUND"; reason: string };
type DesktopWindow = { ok: true; key: string } | TernWindowRefusal;
export type WindowInspect<T extends NativeInspect = NativeInspect> = { ok: true; prefix: string[]; snapshot: T } | TernWindowRefusal;

function object(value: unknown): Record<string, unknown> | null {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

/** The discovery snapshot's panes are not authoritative: only its global clients list is read. */
export function desktopTernWindow(probe: NativeInspect): DesktopWindow {
	if (probe.code !== 0) {
		return { ok: false, code: "TERN_WINDOW_UNBOUND", reason: `Tern inspect exited ${probe.code ?? "without a status"}` };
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

/** Explicit option, then native pane/window selectors. Null requires local desktop discovery. */
function ternPrefix(env: TernEnv, binary: string, explicitKey: string): string[] | null {
	if (explicitKey !== "") return [binary, "--window", explicitKey];
	if (env.TERN_PANE) return [binary];
	return env.TERN_WINDOW_KEY === undefined ? null : [binary, "--window", env.TERN_WINDOW_KEY];
}

export function inspectTernWindow<T extends NativeInspect>(run: (argv: string[]) => T, env: TernEnv = process.env,
	binary = "tern", explicitKey = ""): WindowInspect<T> {
	let prefix = ternPrefix(env, binary, explicitKey);
	if (prefix === null) {
		const local = desktopTernWindow(run([binary, "inspect", "--json"]));
		if (!local.ok) return local;
		prefix = [binary, "--window", local.key];
	}
	return { ok: true, prefix, snapshot: run([...prefix, "inspect", "--json"]) };
}

export async function inspectTernWindowAsync<T extends NativeInspect>(run: (argv: string[]) => Promise<T>, env: TernEnv,
	binary = "tern"): Promise<WindowInspect<T>> {
	let prefix = ternPrefix(env, binary, "");
	if (prefix === null) {
		const local = desktopTernWindow(await run([binary, "inspect", "--json"]));
		if (!local.ok) return local;
		prefix = [binary, "--window", local.key];
	}
	return { ok: true, prefix, snapshot: await run([...prefix, "inspect", "--json"]) };
}
