/** machineBounds — what this machine is, in the terms every bound in omp-kit needs.
 *
 * omp-kit is public: it installs on a two-core VPS and a 32-core Studio, so a timeout, a concurrency limit or
 * a memory ceiling written as a constant is a bug the first time somebody else installs it
 * (how-we-work §6, J-2026-12-09-10). Each bound here returns its value AND the facts it was made from, so a
 * `basis:` line can be printed rather than guessed, and every caller keeps a literal default for a host that
 * cannot answer.
 */
import { cpus, freemem, loadavg } from "node:os";

export interface MachineBound {
	/** The value to use. */
	value: number;
	/** The facts it was made from, as one printable line. */
	basis: string;
	/** True when the machine could not answer and the literal default stands. */
	fallback: boolean;
}

export interface MachineBounds {
	cores: number;
	load1: number;
	free_memory_bytes: number;
	/** A subprocess deadline scaled by load per core: base at or below one core of load, capped. */
	deadlineSeconds: (base: number, cap?: number) => MachineBound;
	/** The concurrent-role count: one per core at light load, never below the floor, never above the cap. */
	concurrency: (floor?: number, cap?: number) => MachineBound;
}

const DEFAULT_DEADLINE_CAP_S = 300;
const DEFAULT_CONCURRENCY_FLOOR = 2;
const DEFAULT_CONCURRENCY_CAP = 8;

function envInteger(name: string, fallback: number): { value: number; from: "env" | "machine"; note: string } {
	const raw = process.env[name];
	if (raw === undefined || raw.trim() === "") return { value: fallback, from: "machine", note: "" };
	const parsed = Number(raw);
	if (!Number.isFinite(parsed) || parsed <= 0) return { value: fallback, from: "machine", note: ` (${name}=${raw} ignored: not a positive number)` };
	return { value: Math.ceil(parsed), from: "env", note: ` (${name})` };
}

export function machineBounds(): MachineBounds {
	let cores = 1;
	let load1 = 0;
	let free = 0;
	let fallback = false;
	try {
		cores = Math.max(1, cpus().length);
		load1 = loadavg()[0] ?? 0;
		free = freemem();
	} catch {
		// A sandbox that cannot answer still gets a working CLI: one core, no load, no memory reading.
		fallback = true;
	}
	const perCore = load1 / cores;
	return {
		cores,
		load1,
		free_memory_bytes: free,
		deadlineSeconds: (base: number, cap = DEFAULT_DEADLINE_CAP_S): MachineBound => {
			const override = envInteger("OMP_KIT_DEADLINE_S", 0);
			if (override.value > 0) return { value: override.value, basis: `override${override.note}`, fallback: false };
			if (fallback) return { value: base, basis: `machine unreadable, literal ${base}s`, fallback: true };
			const scaled = Math.min(cap, Math.max(base, Math.ceil(base * Math.max(1, perCore))));
			return { value: scaled, basis: `${base}s base at ${cores} core(s), load1 ${load1.toFixed(2)} (${perCore.toFixed(2)}/core), cap ${cap}s`, fallback: false };
		},
		concurrency: (floor = DEFAULT_CONCURRENCY_FLOOR, cap = DEFAULT_CONCURRENCY_CAP): MachineBound => {
			const override = envInteger("OMP_KIT_CONCURRENCY", 0);
			if (override.value > 0) return { value: override.value, basis: `override${override.note}`, fallback: false };
			if (fallback) return { value: floor, basis: `machine unreadable, literal ${floor}`, fallback: true };
			// One role per core while the machine is not oversubscribed; back off as load rises so a busy host
			// does not get more work, and keep the floor so a two-core box still runs builder and reviewer.
			const usable = perCore <= 1 ? cores : Math.max(floor, Math.floor(cores / Math.max(1, perCore)));
			const value = Math.min(cap, Math.max(floor, usable));
			return { value, basis: `${cores} core(s), load1 ${load1.toFixed(2)} (${perCore.toFixed(2)}/core), floor ${floor}, cap ${cap}`, fallback: false };
		},
	};
}
