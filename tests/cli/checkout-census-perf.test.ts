import { afterAll, expect, test } from "bun:test";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { computeProductionCensusAsync } from "../../src/checkout-census-probe.ts";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";

afterAll(() => cleanupAllOwnedTmp());

test("checkout-census: 1,000 rows, one ovnfs/ps read, 16 live seats, slow 50ms git under limit", async () => {
	const root = ownedTmp("checkout-census-perf").path;
	const bin = join(root, "bin"), counts = join(root, "counts"), state = join(root, "state"), home = join(root, "home");
	mkdirSync(bin, { recursive: true });
	mkdirSync(counts, { recursive: true });
	mkdirSync(join(state, "omp-kit", "seat", "records"), { recursive: true });
	mkdirSync(home, { recursive: true });
	const oid = "c".repeat(40);
	const base = join(root, "repo");
	mkdirSync(base, { recursive: true });
	const rows = Array.from({ length: 1000 }, (_, i) => ({
		name: `c${i}`, id: `id-${i}`, path: join(root, "checkouts", `c${i}`), source: base,
		dirty: false, touched: "2026-12-23T11:00:00.000Z", created: "2026-12-22T00:00:00.000Z",
		session: i < 16 ? `session-${i}` : null,
	}));
	writeFileSync(join(root, "rows.json"), JSON.stringify({ checkouts: rows }));
	for (let i = 0; i < 16; i++) {
		const record = join(state, "omp-kit", "seat", "records", `seat-${i}.json`);
		writeFileSync(record, JSON.stringify({ session_id: `session-${i}`, pid: 1, repo: join(root, "checkouts", `c${i}`) }));
	}
	const scripts: Record<string, string> = {
		ovnfs: `#!/bin/sh\necho call >> ${JSON.stringify(join(counts, "ovnfs"))}\ncat ${JSON.stringify(join(root, "rows.json"))}\n`,
		ps: `#!/bin/sh\necho call >> ${JSON.stringify(join(counts, "ps"))}\nprintf '1 omp\\n'\n`,
		git: `#!/bin/sh\nsleep 0.05\ncase "$*" in\n  *rev-parse*) printf '%s\\n' ${JSON.stringify(oid)} ;;\n  *status*) printf '# branch.oid %s\\n' ${JSON.stringify(oid)} ;;\n  *) : ;;\nesac\n`,
	};
	for (const [name, body] of Object.entries(scripts)) {
		const path = join(bin, name);
		writeFileSync(path, body);
		chmodSync(path, 0o755);
	}
	const oldPath = process.env.PATH;
	process.env.PATH = `${bin}:${oldPath ?? ""}`;
	try {
		const limitMs = fixtureDeadlineS(60) * 1000;
		const started = performance.now();
		const result = await computeProductionCensusAsync({ home, xdgStateHome: state, source: base, cwd: base, now: Date.now(), deadlineMs: limitMs });
		const elapsed = performance.now() - started;
		expect(result.ok, JSON.stringify(result)).toBe(true);
		expect(elapsed).toBeLessThan(limitMs); // wallclock: p99=10.4s headroom=5.7x (one 1,000-row/50ms-git run measured on this host; limit 60s)
		if (!result.ok) return;
		expect(result.snapshot.rows).toHaveLength(1000);
		expect(result.snapshot.counts.live).toBeGreaterThanOrEqual(16);
		const byName = new Map(result.snapshot.rows.map(row => [row.name, row]));
		expect(Array.from({ length: 16 }, (_, i) => byName.get(`c${i}`)?.state).every(state => state === "live")).toBe(true);
		expect(byName.get("c16")?.size_known).toBe(false);
		expect(readFileSync(join(counts, "ovnfs"), "utf8").trim().split("\n")).toHaveLength(1);
		expect(readFileSync(join(counts, "ps"), "utf8").trim().split("\n")).toHaveLength(1);
	} finally {
		process.env.PATH = oldPath;
	}
}, fixtureDeadlineS(90) * 1000);

test("checkout-census CLI: time limit reports N of 917 measured with nonzero exit", async () => {
	const root = ownedTmp("checkout-census-timeout").path;
	const bin = join(root, "bin"), state = join(root, "state"), home = join(root, "home");
	mkdirSync(bin, { recursive: true });
	mkdirSync(join(state, "omp-kit", "seat", "records"), { recursive: true });
	mkdirSync(home, { recursive: true });
	const oid = "c".repeat(40);
	const base = join(root, "repo");
	mkdirSync(base, { recursive: true });
	const rows = Array.from({ length: 917 }, (_, i) => ({
		name: `c${i}`, id: `id-${i}`, path: join(root, "checkouts", `c${i}`), source: base,
		dirty: false, touched: "2026-12-23T11:00:00.000Z", created: "2026-12-22T00:00:00.000Z", session: null,
	}));
	writeFileSync(join(root, "rows.json"), JSON.stringify({ checkouts: rows }));
	const scripts: Record<string, string> = {
		ovnfs: `#!/bin/sh\ncat ${JSON.stringify(join(root, "rows.json"))}\n`,
		ps: `#!/bin/sh\nprintf '1 omp\\n'\n`,
		git: `#!/bin/sh\nsleep 0.05\ncase "$*" in\n  *rev-parse*) printf '%s\\n' ${JSON.stringify(oid)} ;;\n  *status*) printf '# branch.oid %s\\n' ${JSON.stringify(oid)} ;;\n  *) : ;;\nesac\n`,
	};
	for (const [name, body] of Object.entries(scripts)) {
		const path = join(bin, name);
		writeFileSync(path, body);
		chmodSync(path, 0o755);
	}
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
	const inheritedPath = env.PATH;
	env.PATH = typeof inheritedPath === "string" ? `${bin}:${inheritedPath}` : bin;
	env.HOME = home;
	env.XDG_STATE_HOME = state;
	const result = await runFixtureAsync([process.execPath, join(import.meta.dir, "..", "..", "src", "cli.ts"),
		"checkouts", "census", "--source", base, "--timeout-ms", "1", "--json"],
		{ cwd: join(import.meta.dir, "..", ".."), env, floor_s: fixtureDeadlineS(30) });
	const stderr = new TextDecoder().decode(result.stderr);
	expect(result.rc).not.toBe(0);
	expect(stderr.split("\n", 1)[0]).toBe("checkouts census: starting");
	expect(stderr).toMatch(/\d+ of 917 measured/);
}, fixtureDeadlineS(60) * 1000);

test("checkout-census: a seat cwd above a checkout does not mark it live; a cwd inside it does", async () => {
	const root = ownedTmp("checkout-census-seat-cwd").path;
	const bin = join(root, "bin"), state = join(root, "state"), home = join(root, "home"), base = join(root, "repo");
	const parentCheckout = join(base, "checkouts", "c0"), nestedCheckout = join(base, "checkouts", "c1");
	mkdirSync(bin, { recursive: true });
	mkdirSync(join(state, "omp-kit", "seat", "records"), { recursive: true });
	mkdirSync(home, { recursive: true });
	mkdirSync(parentCheckout, { recursive: true });
	mkdirSync(nestedCheckout, { recursive: true });
	const oid = "c".repeat(40);
	const rows = [
		{ name: "c0", id: "id-0", path: parentCheckout, source: base, dirty: false, touched: "2026-12-23T11:00:00.000Z", created: "2026-12-22T00:00:00.000Z", session: "parent" },
		{ name: "c1", id: "id-1", path: nestedCheckout, source: base, dirty: false, touched: "2026-12-23T11:00:00.000Z", created: "2026-12-22T00:00:00.000Z", session: null },
	];
	writeFileSync(join(root, "rows.json"), JSON.stringify({ checkouts: rows }));
	writeFileSync(join(state, "omp-kit", "seat", "records", "parent.json"), JSON.stringify({ session_id: "parent", pid: 1, repo: base }));
	writeFileSync(join(state, "omp-kit", "seat", "records", "nested.json"), JSON.stringify({ session_id: "nested", pid: 1, repo: join(nestedCheckout, "src") }));
	const scripts: Record<string, string> = {
		ovnfs: `#!/bin/sh\ncat ${JSON.stringify(join(root, "rows.json"))}\n`,
		ps: `#!/bin/sh\nprintf '1 omp\\n'\n`,
		git: `#!/bin/sh\ncase "$*" in\n  *rev-parse*) printf '%s\\n' ${JSON.stringify(oid)} ;;\n  *status*) printf '# branch.oid %s\\n' ${JSON.stringify(oid)} ;;\n  *) : ;;\nesac\n`,
	};
	for (const [name, body] of Object.entries(scripts)) {
		const path = join(bin, name);
		writeFileSync(path, body);
		chmodSync(path, 0o755);
	}
	const oldPath = process.env.PATH;
	process.env.PATH = `${bin}:${oldPath ?? ""}`;
	try {
		const result = await computeProductionCensusAsync({ home, xdgStateHome: state, source: base, cwd: base, now: Date.now(), deadlineMs: fixtureDeadlineS(60) * 1000 });
		expect(result.ok, JSON.stringify(result)).toBe(true);
		if (!result.ok) return;
		const byName = new Map(result.snapshot.rows.map(row => [row.name, row]));
		expect(byName.get("c0")?.state).not.toBe("live");
		expect(byName.get("c1")?.state).toBe("live");
		expect(result.snapshot.counts.live).toBe(1);
	} finally {
		process.env.PATH = oldPath;
	}
}, fixtureDeadlineS(60) * 1000);
