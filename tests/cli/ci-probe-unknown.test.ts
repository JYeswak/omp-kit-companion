import { expect, test } from "bun:test";
import { join } from "node:path";
import {
	probeOriginRemote,
	pollRepos,
	readStatus,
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

function trackedRow(runs: number, path?: string): CiRepoCache {
	return {
		...(path === undefined ? {} : { path }),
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
	const result = probeOriginRemote("/repo/any", probe);
	expect(result).toEqual({ url: "https://github.com/o/r.git", failed: false, status: 0 });
});

test("PROBECONTROL1: git exit 1 is a clean negative, so an absent origin remote is still reported as absent", () => {
	const { probe, calls } = probeFrom([1]);
	const result = probeOriginRemote("/repo/any", probe);
	// Exit 1 means the key is missing, which is a fact about the repository and needs no retry.
	expect(result).toEqual({ url: "", failed: false, status: 1 });
	expect(calls()).toBe(1);
});

test("PROBEUNKNOWN1: a probe that never answers is a failed observation, not an absent remote", () => {
	const { probe, calls } = probeFrom([128]);
	const result = probeOriginRemote("/repo/any", probe);
	expect(result.failed).toBe(true);
	expect(result.url).toBe("");
	// Retried, because a transient failure must not become a verdict.
	expect(calls()).toBe(3);
});

test("PROBEUNKNOWN1: a retry that succeeds is not reported as a failure", () => {
	const { probe, calls } = probeFrom([128, null, 0], "https://github.com/o/r.git");
	const result = probeOriginRemote("/repo/any", probe);
	expect(result).toEqual({ url: "https://github.com/o/r.git", failed: false, status: 0 });
	expect(calls()).toBe(3);
});

test("PROBEUNKNOWN1: a failed probe keeps the last tracked rows and reports UNAVAILABLE, not UNTRACKED", async () => {
	// The real shapes: a tracked row is keyed owner/name, and a target whose probe failed is named
	// by its path. An earlier version of this test keyed the tracked row by the path, which the
	// poller never writes, so it proved a guard that could not fire - the counterexample a
	// non-author verifier measured on 2fbea3a0a1.
	const cache: CiCacheFile = { version: 1, repos: { "o/r": trackedRow(4, "/some/repo") } };
	let fetched = 0;
	const result = await pollRepos(
		{ nowMs: 2_000_000, fetch: async () => { fetched += 1; throw new Error("the poller must not call GitHub for this target"); } },
		cache,
		[{ name: "/some/repo", path: "/some/repo", tracking_status: "UNTRACKED", probe_failed: true,
			tracking_reason: "origin remote probe failed (git exit 128)" }],
	);
	// The tracked row keeps its own key, its runs, and its tracked status; only the source records
	// the failed observation, and the cycle reports UNAVAILABLE.
	expect(result.repos["o/r"]).toEqual({ status: "UNAVAILABLE", runs: 4 });
	expect(cache.repos["o/r"]?.tracking_status).toBe("TRACKED");
	expect(cache.repos["o/r"]?.runs.length).toBe(4);
	expect(cache.repos["o/r"]?.source).toContain("probe failed");
	// And no path-keyed duplicate is created, which is what let the old guard look like it worked.
	expect(cache.repos["/some/repo"]).toBeUndefined();
	expect(fetched).toBe(0);

	// Control: a genuine absence (no probe failure) still writes the UNTRACKED verdict, so the
	// change did not turn every untracked repo into a kept one.
	const absent: CiCacheFile = { version: 1, repos: { "o/r": trackedRow(4, "/some/repo") } };
	const plain = await pollRepos(
		{ nowMs: 2_000_000, fetch: async () => { fetched += 1; throw new Error("must not fetch"); } },
		absent,
		[{ name: "/some/repo", path: "/some/repo", tracking_status: "UNTRACKED",
			tracking_reason: "origin remote unavailable" }],
	);
	expect(plain.repos["/some/repo"]).toEqual({ status: "UNTRACKED", runs: 0 });
	expect(absent.repos["/some/repo"]?.tracking_reason).toBe("origin remote unavailable");
	expect(fetched).toBe(0);
}, fixtureDeadlineS(120) * 1_000);

test("PROBEUNKNOWN1: a row written before this change learns its path on the next pass, and is then protected", async () => {
	// A cache row from before this change has no path, so the first pass that resolves the repo
	// records one; from the following pass a failed probe finds it. Two passes, no network and no
	// credential, so the sequence is the same on every host.
	const cache: CiCacheFile = { version: 1, repos: { "o/r": trackedRow(4) } };
	let fetched = 0;
	// Pass 1 resolves the repo, so it may legitimately reach for GitHub once (a credential may or
	// may not be present on this host); the throw is only there so the pass cannot hang.
	const never = async () => { fetched += 1; throw new Error("the network is not what this test is about"); };
	await pollRepos({ nowMs: 1_000_000, fetch: never }, cache,
		[{ name: "o/r", path: "/some/repo", tracking_status: "TRACKED" }]);
	expect(cache.repos["o/r"]?.path).toBe("/some/repo");

	// Pass 2 is the failed probe: it must not consult GitHub at all, so the count cannot grow.
	const beforeSecond = fetched;
	const second = await pollRepos({ nowMs: 2_000_000, fetch: never }, cache,
		[{ name: "/some/repo", path: "/some/repo", tracking_status: "UNTRACKED", probe_failed: true,
			tracking_reason: "origin remote probe failed (git exit 128)" }]);
	expect(second.repos["o/r"]).toEqual({ status: "UNAVAILABLE", runs: 4 });
	expect(cache.repos["o/r"]?.runs.length).toBe(4);
	expect(cache.repos["/some/repo"]).toBeUndefined();
	expect(fetched).toBe(beforeSecond);
}, fixtureDeadlineS(120) * 1_000);

test("PROBEUNKNOWN1: a repo that resolves drops the path-keyed verdict an earlier failure wrote", async () => {
	// The reported symptom: a failed probe wrote an UNTRACKED row under the repo's path, and when
	// the repo resolved again that row was left behind, so ci status kept showing the path as
	// untracked next to the tracked row. A resolving pass must remove it.
	const stale = { etag: null, fetched_at: "2026-01-01T00:00:00.000Z", last_checked_at: "2026-01-01T00:00:00.000Z",
		source: "untracked", backoff_until_ms: null, backoff_reason: null,
		tracking_status: "UNTRACKED" as const, tracking_reason: "origin remote probe failed (git exit 128)", runs: [] };
	const cache: CiCacheFile = { version: 1, repos: { "/some/repo": { ...stale }, "o/r": trackedRow(2, "/some/repo") } };
	let fetched = 0;
	await pollRepos({ nowMs: 2_000_000, fetch: async () => { fetched += 1; throw new Error("no fetch is asserted here"); } }, cache,
		[{ name: "o/r", path: "/some/repo", tracking_status: "TRACKED" }]);
	expect(cache.repos["/some/repo"]).toBeUndefined();
	expect(cache.repos["o/r"]?.path).toBe("/some/repo");

	// Control: a target that is still untracked leaves the row alone, so the removal is not a
	// blanket delete of anything keyed by a path.
	const keep: CiCacheFile = { version: 1, repos: { "/other/repo": { ...stale } } };
	await pollRepos({ nowMs: 2_000_000, fetch: async () => { fetched += 1; throw new Error("no fetch"); } }, keep,
		[{ name: "/other/repo", path: "/other/repo", tracking_status: "UNTRACKED", tracking_reason: "origin remote unavailable" }]);
	expect(keep.repos["/other/repo"]?.tracking_status).toBe("UNTRACKED");
}, fixtureDeadlineS(120) * 1_000);

test("PROBEUNKNOWN1: a failed probe on a cold cache writes no UNTRACKED verdict and reads UNAVAILABLE", async () => {
	// Verifier finding: with no prior row at all, a failed probe fell through to the UNTRACKED
	// branch and recorded a verdict the observation never established.
	const cache: CiCacheFile = { version: 1, repos: {} };
	let fetched = 0;
	const result = await pollRepos(
		{ nowMs: 2_000_000, fetch: async () => { fetched += 1; throw new Error("must not fetch"); } },
		cache,
		[{ name: "/cold/repo", path: "/cold/repo", tracking_status: "UNTRACKED", probe_failed: true,
			tracking_reason: "origin remote probe failed (git exit 128)" }],
	);
	expect(result.repos["/cold/repo"]).toEqual({ status: "UNAVAILABLE", runs: 0 });
	expect(cache.repos["/cold/repo"]?.tracking_status).toBeUndefined();
	expect(readStatus(cache, 2_000_000).repos["/cold/repo"]?.status).toBe("UNAVAILABLE");
	expect(fetched).toBe(0);
}, fixtureDeadlineS(120) * 1_000);

test("PROBEUNKNOWN1: a failed probe does not overwrite a legacy tracked row that has no path", async () => {
	// Verifier finding: a tracked row written before the path field existed could not be found by
	// path, so the failed probe wrote an UNTRACKED verdict for the path next to it.
	const cache: CiCacheFile = { version: 1, repos: { "o/legacy": trackedRow(3) } };
	let fetched = 0;
	const result = await pollRepos(
		{ nowMs: 2_000_000, fetch: async () => { fetched += 1; throw new Error("must not fetch"); } },
		cache,
		[{ name: "/legacy/repo", path: "/legacy/repo", tracking_status: "UNTRACKED", probe_failed: true,
			tracking_reason: "origin remote probe failed (git exit 128)" }],
	);
	expect(cache.repos["/legacy/repo"]?.tracking_status).toBeUndefined();
	expect(result.repos["/legacy/repo"]).toEqual({ status: "UNAVAILABLE", runs: 0 });
	expect(cache.repos["o/legacy"]?.tracking_status).toBe("TRACKED");
	expect(readStatus(cache, 2_000_000).repos["/legacy/repo"]?.status).toBe("UNAVAILABLE");
	expect(fetched).toBe(0);
}, fixtureDeadlineS(120) * 1_000);

test("PROBEUNKNOWN1: two checkouts of one repo both stay findable when one probe fails", async () => {
	// Verifier finding: finishPass stamped the last checkout's path onto the row, so a failed probe
	// for the other checkout found no tracked row and wrote an UNTRACKED verdict.
	const cache: CiCacheFile = { version: 1, repos: { "o/two": trackedRow(2) } };
	const never = async () => { throw new Error("no fetch is asserted here"); };
	await pollRepos({ nowMs: 1_000_000, fetch: never }, cache, [
		{ name: "o/two", path: "/checkout-a", tracking_status: "TRACKED" },
		{ name: "o/two", path: "/checkout-b", tracking_status: "TRACKED" },
	]);
	expect(cache.repos["o/two"]?.path).toBe("/checkout-a");
	expect(cache.repos["o/two"]?.paths).toEqual(["/checkout-a", "/checkout-b"]);
	const second = await pollRepos({ nowMs: 2_000_000, fetch: never }, cache,
		[{ name: "/checkout-b", path: "/checkout-b", tracking_status: "UNTRACKED", probe_failed: true,
			tracking_reason: "origin remote probe failed (git exit 128)" }]);
	expect(second.repos["o/two"]).toEqual({ status: "UNAVAILABLE", runs: 2 });
	expect(cache.repos["/checkout-b"]).toBeUndefined();
	expect(cache.repos["o/two"]?.runs.length).toBe(2);
	expect(cache.repos["o/two"]?.source).toContain("probe failed");
	// The failed probe for the second checkout must not flip the recorded path or drop either
	// checkout: non-author review of 7bbe69a5ad measured this flip on the previous version.
	expect(cache.repos["o/two"]?.path).toBe("/checkout-a");
	expect(cache.repos["o/two"]?.paths).toEqual(["/checkout-a", "/checkout-b"]);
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
			{ cwd: join(import.meta.dir, "..", ".."), deadline_s: fixtureDeadlineS(180) },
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
