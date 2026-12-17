import { afterAll, expect, test } from "bun:test";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { usageGapReport } from "../../src/tool-usage.ts";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture } from "./fixture-process.ts";

const root = join(import.meta.dir, "../..");
const work = ownedTmp("tool-usage-gaps");
afterAll(() => work.cleanup());

function fixture(label: string): { sessions: string; catalog: string } {
	const sessions = join(work.path, label, "profiles", "p", "agent", "sessions");
	const catalog = join(work.path, label, "tools.tsv");
	mkdirSync(sessions, { recursive: true });
	writeFileSync(catalog, [
		"name\tprofiles\tkind\tjob\tskill\tprobe\tinstall",
		"known-tool\ttest\tcli\tknown fixture\t-\tnone\t-",
		"",
	].join("\n"));
	writeFileSync(join(sessions, "s1.jsonl"), [
		JSON.stringify({ type: "session", timestamp: "2026-12-16T10:00:00.000Z" }),
		JSON.stringify({ type: "message", timestamp: "2026-12-16T10:01:00.000Z", message: { role: "assistant", content: [
			{ type: "toolCall", name: "bash", arguments: { command: "known-tool --x\nunknown-tool --y; sudo unknown-tool --z; printf 'x' | extra-tool --flag; cd /tmp && ./repo-script.sh; grep -r x; head -2 file; sleep 1" } },
			{ type: "toolCall", name: "bash", arguments: { command: "unknown-tool --again" } },
		] } }),
		"not json",
		"",
	].join("\n"));
	return { sessions, catalog };
}

test("gaps ranks observed shell tools absent from the catalog and ignores paths and builtins", async () => {
	const { sessions, catalog } = fixture("rank");
	const report = await usageGapReport({ root: sessions, catalog, days: 0 });
	expect(report.overall).toBe("FINDINGS");
	expect(report.files_scanned).toBe(1);
	expect(report.lines).toBe(3);
	expect(report.tool_calls).toBe(2);
	expect(report.commands).toBe(8);
	expect(report.known).toBe(1);
	expect(report.uncatalogued).toBe(2);
	expect(report.discouraged.map((row) => [row.name, row.count, row.replacement])).toEqual([
		["grep", 1, "rg, the find tool, or ripwire"], ["head", 1, "read with a line range"], ["sleep", 1, "wait"],
	]);
	expect(report.gaps.map((gap) => [gap.name, gap.count])).toEqual([["unknown-tool", 3], ["extra-tool", 1]]);
	expect(report.gaps[0]).toMatchObject({ first_seen: "2026-12-16T10:01:00.000Z", last_seen: "2026-12-16T10:01:00.000Z" });
	expect(report.gaps[0]?.sample).toContain("unknown-tool --y");
	expect(report.text).toContain("uncatalogued");
});

test("gaps skips an oversized session and reports it without reading it", async () => {
	const { sessions, catalog } = fixture("oversize");
	writeFileSync(join(sessions, "huge.jsonl"), JSON.stringify({ message: { content: [
		{ type: "toolCall", name: "bash", arguments: { command: `huge-tool --x ${"x".repeat(2_000)}` } },
	] } }));
	const report = await usageGapReport({ root: sessions, catalog, days: 0, maxFileBytes: 1_000 });
	expect(report.files_scanned).toBe(1);
	expect(report.files_skipped).toBe(1);
	expect(report.gaps.map((gap) => gap.name)).not.toContain("huge-tool");
});

test("an empty session root is OK, not an empty success over hidden files", async () => {
	const { catalog } = fixture("empty");
	const empty = join(work.path, "empty-root");
	mkdirSync(empty, { recursive: true });
	const report = await usageGapReport({ root: empty, catalog, days: 0 });
	expect(report).toMatchObject({ overall: "OK", files_scanned: 0, commands: 0, uncatalogued: 0, gaps: [] });
});

test("the CLI exposes the same gap report", () => {
	const { sessions, catalog } = fixture("cli");
	const result = runFixture([process.execPath, "src/cli.ts", "tools", "catalog", "--usage", "--root", sessions, "--catalog", catalog, "--days", "0", "--json"], {
		cwd: root, floor_s: 30,
		env: { ...process.env, HOME: work.path, TMPDIR: work.path, XDG_CONFIG_HOME: join(work.path, "config"),
			XDG_STATE_HOME: join(work.path, "state"), XDG_CACHE_HOME: join(work.path, "cache") },
	});
	expect(new TextDecoder().decode(result.stderr)).toBe("");
	expect(result.rc, new TextDecoder().decode(result.stderr) + "\n" + new TextDecoder().decode(result.stdout)).toBe(0);
	const envelope = JSON.parse(new TextDecoder().decode(result.stdout)) as { data: { overall: string; usage: { uncatalogued: number; discouraged: { name: string }[]; gaps: { name: string; count: number }[] } } };
	expect(envelope.data.overall).toBe("FINDINGS");
	expect(envelope.data.usage).toMatchObject({ uncatalogued: 2 });
	expect(envelope.data.usage.gaps[0]).toMatchObject({ name: "unknown-tool", count: 3 });
	expect(envelope.data.usage.discouraged.map((row) => row.name)).toEqual(["grep", "head", "sleep"]);
}, fixtureDeadlineS(60) * 1000);
