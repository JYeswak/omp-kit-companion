// src/grill-ready.ts — GRILLREADY1 (ompkit-grillready-owpvfo, J-2026-12-18-24).
// Per-session grill-ready marker: with a recorded marker the chief may ask
// again mid-grill; without it CHIEFNOASK1 still refuses and ask stays hidden.
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
export const GRILLREADY1 = "GRILLREADY1";
export const GRILL_READY_ENV = "OMP_KIT_GRILL_READY";
export const grillReadyMarkerPath = (home: string, sessionId: string): string =>
	join(home, ".config", "omp-kit", "grill-ready", sessionId);
export function recordGrillReady(home: string, sessionId: string): string {
	mkdirSync(join(home, ".config", "omp-kit", "grill-ready"), { recursive: true });
	const path = grillReadyMarkerPath(home, sessionId);
	writeFileSync(path, `${sessionId}\n`);
	return path;
}
export function isGrillReady(home: string, env: Record<string, string | undefined>, sessionId: string | null): boolean {
	if (sessionId === null || sessionId === "") return false;
	if ((env[GRILL_READY_ENV] ?? "").split(/[,\s]+/).includes(sessionId)) return true;
	if (sessionId === "." || sessionId === ".." || sessionId.includes("/") || sessionId.includes("\\")) return false;
	try { return existsSync(grillReadyMarkerPath(home, sessionId)); } catch { return false; }
}
export function grillReadyTools(active: readonly string[], chief: boolean, ready: boolean): string[] {
	if (!chief || ready) return [...active];
	return active.filter((tool) => tool.toLowerCase() !== "ask");
}
export async function shapeGrillReadyTools(pi: { getAllTools?(): readonly ({ name: string } | string)[]; getActiveTools?(): readonly string[]; setActiveTools?(tools: readonly string[]): unknown }, chief: boolean, ready: boolean): Promise<void> {
	const set = pi.setActiveTools;
	if (typeof set !== "function") return;
	if (typeof pi.getActiveTools !== "function") return;
	const active = pi.getActiveTools();
	if (!chief || !ready) { await set(grillReadyTools(active, chief, ready)); return; }
	if (active.some((tool) => tool.toLowerCase() === "ask")) { await set([...active]); return; }
	const full = typeof pi.getAllTools === "function" ? pi.getAllTools() : null;
	const fullNames = full === null ? null : full.map((tool) => typeof tool === "string" ? tool : tool.name);
	const askName = fullNames?.find((name) => name.toLowerCase() === "ask");
	if (askName === undefined || askName === null) { await set([...active]); return; }
	const at = Math.min(Math.max(fullNames!.findIndex((name) => name.toLowerCase() === "ask"), 0), active.length);
	const next = [...active]; next.splice(at, 0, askName); await set(next);
}
