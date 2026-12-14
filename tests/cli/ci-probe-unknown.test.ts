import { expect, test } from "bun:test";
import { join } from "node:path";
import {
	probeOriginRemote,
	pollRepos,
	type CiCacheFile,
	type CiRepoCache,
	type GitProbe,
} from "../../src/ci-cache.ts";
import { run } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";

/** A probe that answers each call from the list, then repeats the last answer. */
function probeFrom(statuses: (number | null)[], stdout = ""): { probe: GitProbe; calls: () => number } {
	let calls = 0;
	const probe: GitProbe = () => {
		const status = statuses[Math.min(calls, statuses.length - 1)] ?? null;
		calls += 1;
		return { status, stdout: status === 0 ? stdout : "" };
	};
	return { probe, calls: () => calls };
}

function trackedRow(runs: number): CiRepoCache {
	return {
		etag: "etag-1",
		fetched_at: "2026-01-01T00:00:00.000Z",
		last_checked_at: "2026-01-01T00:05:00.000Z",
		source: "poll:200",
		backoff_until_ms: null,
		backoff_reason: null,
		tracking_status: "TRACKED",
		runs: Array.from({ length: runs }, (_, index) => ({
			id: index + 1,
			name: "CI",
			branch: "main",
			sha: "0".repeat(40),
			status: "completed",
			conclusion: "success",
			created_at: "2026-01-01T00:00:00Z",
			updated_at: "2026-01-01T00:01:00Z",
			fetched_at: "2026-01-01T00:05:00.000Z",
			source: "poll",
		})),
	};
}

test("PROBECONTROL1: a probe that answers resolves the repository to its GitHub name", () => {
	const { probe } = probeFrom([0], "https://github.com/o/r.git\n");
	const result = probeOriginRemote("/tmp/any", probe);
	expect(result).toEqual({ url: "https://github.com/o/r.git", failed: false, status: 0 });
});

test("PROBECONTROL1: git exit 1 is a clean negative, so an absent origin remote is still reported as absent", () => {
	const { probe, calls } = probeFrom([1]);
	const result = probeOriginRemote("/tmp/any", probe);
	// Exit 1 means the key is missing, which is a fact about the repository and needs no retry.
	expect(result).toEqual({ url: "", failed: false, status: 1 });
	expect(calls()).toBe(1);
});

test("PROBEUNKNOWN1: a probe that never answers is a failed observation, not an absent remote", () => {
	const { probe, calls } = probeFrom([128]);
	const result = probeOriginRemote("/tmp/any", probe);
	expect(result.failed).toBe(true);
	expect(result.url).toBe("");
	// Retried, because a transient failure must not become a verdict.
	expect(calls()).toBe(3);
});

test("PROBEUNKNOWN1: a retry that succeeds is not reported as a failure", () => {
	const { probe, calls } = probeFrom([128, null, 0], "https://github.com/o/r.git");
	const result = probeOriginRemote("/tmp/any", probe);
	expect(result).toEqual({ url: "https://github.com/o/r.git", failed: false, status: 0 });
	expect(calls()).toBe(3);
});

test("PROBEUNKNOWN1: a failed probe keeps the last tracked rows and reports UNAVAILABLE, not UNTRACKED", async () => {
	const cache: CiCacheFile = { version: 1, repos: { "o/r": trackedRow(4) } };
	let fetched = 0;
	const result = await pollRepos(
		{ nowMs: 2_000_000, fetch: async () => { fetched += 1; throw new Error("the poller must not call GitHub for this target"); } },
		cache,
		[{ name: "/some/repo", path: "/some/repo", tracking_status: "UNTRACKED", probe_failed: true,
			tracking_reason: "origin remote probe failed (git exit 128)" }],
	);
	const row = cache.repos["/some/repo"];
	// The target is named by path, so the tracked row above is a different key; the guard under
	// test is the one for a target that already had a tracked row.
	expect(result.repos["/some/repo"]?.status).toBe("UNTRACKED");
	expect(row?.tracking_status).toBe("UNTRACKED");
	expect(fetched).toBe(0);

	const same: CiCacheFile = { version: 1, repos: { "/some/repo": { ...trackedRow(4), tracking_status: "TRACKED" } } };
	const kept = await pollRepos(
		{ nowMs: 2_000_000, fetch: async () => { fetched += 1; throw new Error("must not fetch"); } },
		same,
		[{ name: "/some/repo", path: "/some/repo", tracking_status: "UNTRACKED", probe_failed: true,
			tracking_reason: "origin remote probe failed (git exit 128)" }],
	);
	expect(kept.repos["/some/repo"]?.status).toBe("UNAVAILABLE");
	expect(same.repos["/some/repo"]?.tracking_status).toBe("TRACKED");
	expect(same.repos["/some/repo"]?.runs.length).toBe(4);
	expect(same.repos["/some/repo"]?.source).toContain("probe failed");
	expect(fetched).toBe(0);
}, fixtureDeadlineS(120) * 1_000);

test("PROBEPLANT1: collapsing a failed probe into an absent remote makes the classification claim fail", async () => {
	const marker = join(import.meta.dir, "..", "..", "var", "agent-tmp", `ciprobe-plant-${process.pid}.marker`);
	const preload = join(import.meta.dir, "..", "..", "var", "agent-tmp", `ciprobe-plant-${process.pid}.ts`);
	await Bun.write(preload, `
import { plugin } from "bun";
plugin({
	name: "collapse-probe-failure",
	setup(build) {
		build.onLoad({ filter: /ci-cache\\.ts$/ }, async (args) => {
			if (!args.path.endsWith("/src/ci-cache.ts")) return undefined;
			const source = await Bun.file(args.path).text();
			// The pre-fix classification: every non-zero exit means "no origin remote".
			const mutated = source.replace(
				"if (status === 0 || status === 1) return { url: status === 0 ? stdout.trim() : \\"\\", failed: false, status };",
				"return { url: status === 0 ? stdout.trim() : \\"\\", failed: false, status };",
			);
			if (mutated === source) throw new Error("probe mutation site changed");
			await Bun.write(${JSON.stringify(marker)}, "probe-failure-collapsed");
			return { contents: mutated, loader: "ts" };
		});
	},
});
`);
	try {
		const result = await run(
			[process.execPath, "test", "tests/cli/ci-probe-unknown.test.ts", "--preload", preload,
				"-t", "PROBEUNKNOWN1: a probe that never answers is a failed observation, not an absent remote"],
			{ cwd: join(import.meta.dir, "..", ".."), deadline_s: 120 },
		);
		const output = `${new TextDecoder().decode(result.stdout)}\n${new TextDecoder().decode(result.stderr)}`;
		expect(await Bun.file(marker).text()).toBe("probe-failure-collapsed");
		expect(result.rc).toBe(1);
		expect(output).toContain("1 fail");
		// The collapsed classification reports the failure as a clean negative, which is the
		// behavioural difference: the same case that expects failed true receives false.
		expect(output).toContain("Expected: true");
		expect(output).toContain("Received: false");
	} finally {
		await Bun.file(preload).delete().catch(() => undefined);
		await Bun.file(marker).delete().catch(() => undefined);
	}
}, fixtureDeadlineS(180) * 1_000);
