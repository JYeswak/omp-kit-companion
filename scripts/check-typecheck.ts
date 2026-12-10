import { delimiter, isAbsolute, relative, resolve, sep } from "node:path";
import { run } from "../src/kitlib/run.ts";
import manifest from "../package.json";

const baselinePath = "scripts/typecheck-baseline.json";
const decode = new TextDecoder();

async function compile(): Promise<Map<string, number>> {
	// Full and affected suites also run in source-only exports. Their pre-installed
	// compiler is usable only if it matches the lockfile's direct dependency pin.
	const localBin = resolve(import.meta.dir, "../node_modules/.bin");
	const tsc = Bun.which("tsc", { PATH: [localBin, process.env.PATH].filter(Boolean).join(delimiter) });
	if (!tsc) throw new Error("tsc not found; run bun install --frozen-lockfile --ignore-scripts");
	const expected = `Version ${manifest.devDependencies.typescript}`;
	const version = await run([tsc, "--version"], { deadline_s: 5 });
	if (version.rc !== 0 || version.killed || version.truncated || decode.decode(version.stdout).trim() !== expected)
		throw new Error(`expected tsc ${expected}; run bun install --frozen-lockfile --ignore-scripts`);

	// PRECHECKINC1: a warm build-info file makes the advisory pass incremental; the compiler is the same,
	// the diagnostics are the same, and a cold cache costs what it always did. The caller supplies a path
	// that outlives one preflight run (scratch would be cold every time).
	const buildInfo = process.env.OMP_KIT_TYPECHECK_BUILDINFO;
	const incremental = buildInfo ? ["--incremental", "--tsBuildInfoFile", buildInfo] : [];
	// Bound advisory work and never use incomplete output for a baseline comparison.
	const result = await run([tsc, "--noEmit", "-p", "tsconfig.json", "--pretty", "false", "--locale", "en", ...incremental], {
		deadline_s: 45,
		max_output_bytes: 4 * 1024 * 1024,
	});
	if (result.killed || result.truncated || (result.rc !== 0 && result.rc !== 2) || result.stderr.length) {
		const reason = decode.decode(result.stderr).trim();
		throw new Error(`tsc did not complete (exit ${result.rc}, killed=${result.killed}, truncated=${result.truncated})${reason ? `: ${reason}` : ""}`);
	}

	const counts = new Map<string, number>();
	const cwd = process.cwd();
	for (const line of decode.decode(result.stdout).split("\n")) {
		// Plain tsc output puts continuations on indented lines. Only a header has a location.
		if (!line.trim() || line.startsWith(" ")) continue;
		const end = line.indexOf("): error TS");
		const start = line.lastIndexOf("(", end);
		if (start <= 0 || end < 0 || !/^[0-9]+,[0-9]+$/.test(line.slice(start + 1, end)))
			throw new Error(`tsc emitted a diagnostic without a file or an unexpected line: ${line}`);
		const rel = relative(cwd, resolve(cwd, line.slice(0, start)));
		if (!rel || isAbsolute(rel) || rel === ".." || rel.startsWith(`..${sep}`))
			throw new Error(`tsc diagnostic outside the check tree: ${line}`);
		const path = rel.split(sep).join("/");
		counts.set(path, (counts.get(path) ?? 0) + 1);
	}
	if ((result.rc === 0) !== (counts.size === 0))
		throw new Error(`tsc status ${result.rc} disagrees with the diagnostic output`);
	return counts;
}

async function loadBaseline(): Promise<Map<string, number>> {
	const data: unknown = await Bun.file(baselinePath).json();
	if (typeof data !== "object" || data === null || Array.isArray(data))
		throw new Error(`${baselinePath} must be an object with positive counts`);
	const counts = new Map<string, number>();
	for (const [path, count] of Object.entries(data)) {
		if (!path || typeof count !== "number" || !Number.isSafeInteger(count) || count <= 0)
			throw new Error(`invalid entry in ${baselinePath}: ${JSON.stringify(path)}`);
		counts.set(path, count);
	}
	return counts;
}

async function main(): Promise<number> {
	const args = process.argv.slice(2);
	const report = args.length === 1 && args[0] === "--baseline-json";
	if (args.length && !report) throw new Error("usage: bun scripts/check-typecheck.ts [--baseline-json]");
	const baseline = report ? new Map<string, number>() : await loadBaseline();
	const counts = await compile();
	const paths = [...counts.keys()].sort();
	if (report) {
		console.log(JSON.stringify(Object.fromEntries(paths.map(path => [path, counts.get(path)])), null, 2));
		return 0;
	}
	const worse = paths.filter(path => (counts.get(path) ?? 0) > (baseline.get(path) ?? 0));
	const currentTotal = [...counts.values()].reduce((sum, n) => sum + n, 0);
	const baselineTotal = [...baseline.values()].reduce((sum, n) => sum + n, 0);
	console.log(`typecheck: ${currentTotal} errors (baseline ${baselineTotal}), ${worse.length} files worse`);
	for (const path of worse) console.log(`  ${path}: ${baseline.get(path) ?? 0} -> ${counts.get(path)}`);
	if (worse.length) return 1;
	if ([...baseline].some(([path, count]) => (counts.get(path) ?? 0) < count))
		console.log(`typecheck: regenerate the baseline from bun scripts/check-typecheck.ts --baseline-json and review the decreases`);
	return 0;
}

try {
	process.exitCode = await main();
} catch (error) {
	console.error(`typecheck: unavailable: ${error instanceof Error ? error.message : error}`);
	process.exitCode = 2;
}
