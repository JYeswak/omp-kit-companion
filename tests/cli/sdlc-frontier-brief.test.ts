import { afterAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { runFixtureAsync } from "./fixture-process.ts";

const scratch = ownedTmp("sdlc-frontier-brief");
afterAll(() => scratch.cleanup());
const entry = resolve(import.meta.dir, "../../src/cli.ts");
const date = "2026-12-14";
const observed = `${date}T07:30:00Z`;

async function invoke(mode: "status" | "collect", result: object, code: number) {
	const root = join(scratch.path, mode);
	const daily = join(root, "daily-brief");
	const cwd = join(root, "unrelated");
	const bin = join(root, "bin");
	for (const path of [daily, cwd, bin]) mkdirSync(path, { recursive: true });
	// Run the shipped CLI entry through the installed-name invocation path. The
	// separately versioned collector is a subprocess here; its own tests cover its adapters.
	symlinkSync(process.execPath, join(bin, "omp-kit"));
	writeFileSync(join(daily, "brief"), `#!/bin/sh
[ "$1" = frontier ] && [ "$2" = ${date} ] && [ "$3" = ${mode} ] || exit 2
${mode === "collect" ? "cp response.json ledger.json || exit 3" : ":"}
cat response.json
exit ${code}
`, { mode: 0o700 });
	writeFileSync(join(daily, "response.json"), JSON.stringify(result));
	const run = await runFixtureAsync([join(bin, "omp-kit"), entry, "brief", "frontier", "--date", date,
		...(mode === "status" ? ["--status"] : []), "--json"], {
		cwd, env: { ...process.env, OMP_KIT_DAILY_BRIEF_ROOT: daily },
	});
	if (!run.stdout.length)
		throw new Error(`brief ${mode} returned no JSON (exit ${run.rc}): ${Buffer.from(run.stderr)}`);
	return { rc: run.rc, output: JSON.parse(Buffer.from(run.stdout).toString()), daily };
}

test("C4-stale reports timeouts, digest failures and stale source evidence without refreshing it", async () => {
	const previous = "2026-12-13T07:30:00Z";
	const issues = [
		{ id: "ai.daily-brief.build", state: "timeout", last_success_at: previous },
		{ id: "com.localbench.watch-releases-digest", state: "failed", last_success_at: null },
		{ id: "anthropic", state: "stale", last_success_at: previous },
	];
	const { rc, output } = await invoke("status", { version: 1, date, observed_at: observed,
		coverage: "degraded", sources: issues.slice(2), producers: issues.slice(0, 2), items: [] }, 1);
	expect(output.data?.producers).toEqual(issues.slice(0, 2));
	expect(output.data.sources).toEqual(issues.slice(2));
	for (const item of issues) expect(output.data.text).toContain(`${item.id}: ${item.state}`);
	expect(rc).toBe(1);
});

test("C4-intake exposes collector evidence and contract from an unrelated cwd", async () => {
	const item = { title: "Agent review", url: "https://example.org/news/agent-review", published_at: observed,
		gap: { id: "verify", value: 6 }, sources: [{ id: "anthropic", published_at: observed }, { id: "x-anthropic", published_at: observed }] };
	const { rc, output, daily } = await invoke("collect", { version: 1, date, observed_at: observed,
		coverage: "fresh", producers: [], sources: [], items: [item] }, 0);
	expect(output.data?.items).toEqual([item]);
	expect(JSON.parse(readFileSync(join(daily, "ledger.json"), "utf8")).items).toEqual([item]);
	expect(rc).toBe(0);
});
