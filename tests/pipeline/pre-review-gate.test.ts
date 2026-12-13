import { expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { exactParentRun, exactParentSetup } from "../cli/land-exact-parent.helpers.ts";
import { cliPath, commandEnvironment, git, remoteHead, responseCode, scratch, stringEnvironment } from "../cli/private-index-land.helpers.ts";
import { fixtureDeadlineS, runFixtureAsync } from "../cli/fixture-process.ts";

// Both invocations write only to the same fixture-owned bare remote. The first
// parent gate's real HTTP request establishes ordering without a timing guess.
test("publication lease lets a ready sibling land while trusted admission is blocked", async () => {
	const entering = Promise.withResolvers<void>();
	const release = Promise.withResolvers<void>();
	const latch = Bun.serve({ hostname: "127.0.0.1", port: 0, async fetch() {
		entering.resolve();
		await release.promise;
		return new Response("released\n");
	} });
	try {
		const allow = join(scratch, `preview-sibling-${globalThis.fixtureNumber++}`);
		const invocations = `${allow}.calls`;
		const setup = exactParentSetup(null, [
			"# omp-kit land-admission v1",
			"[ \"$1\" = --admission ] && [ \"$2\" = --commit ] && [ \"$4\" = --base ] || exit 2",
			`{ read -r slow; read -r ready; } < ${JSON.stringify(allow)}`,
			`printf '%s %s\\n' "$3" "$5" >> ${JSON.stringify(invocations)}`,
			`if [ "$3" = "$slow" ]; then curl --fail --silent --max-time 26 http://127.0.0.1:${latch.port}/wait > /dev/null || exit 3`,
			"elif [ \"$3\" != \"$ready\" ]; then printf 'FRESH-GATE: RED: unreviewed exact pair\\n' >&2; exit 4; fi",
			"printf 'FRESH-GATE: ADMISSION PASS commit=%s base=%s\\n' \"$3\" \"$5\"",
		].join("\n"));
		git(setup.work, ["switch", "-q", "-c", "sibling", setup.base]);
		writeFileSync(join(setup.work, "sibling.txt"), "independent sibling\n");
		git(setup.work, ["add", "sibling.txt"]);
		git(setup.work, ["commit", "-m", "ready exact sibling [test]"]);
		const sibling = git(setup.work, ["rev-parse", "HEAD"]).trim();
		git(setup.work, ["switch", "-q", "main"]);
		writeFileSync(allow, `${setup.reviewed}\n${sibling}\n`);
		const holds = [...setup.hold, { agent: "DarkFern", path: "sibling.txt", exclusive: true, remaining_seconds: 3600 }];
		const env = stringEnvironment(commandEnvironment(setup.work, holds, {
			amDir: setup.fakeBin, gitEnv: { ...setup.env, OMP_KIT_RELEASE_VERDICT: "" },
		}));
		const run = (sha: string) => runFixtureAsync(
			["bun", cliPath, "land", "--exact-parent", sha, "--apply", "--yes", "--json"],
			{ cwd: setup.work, env, floor_s: 34 },
		);
		const blocked = run(setup.reviewed);
		try {
			await Promise.race([entering.promise, blocked.then(({ rc, stderr }) => {
				throw new Error(`first exact gate did not reach its latch: ${rc} ${new TextDecoder().decode(stderr)}`);
			})]);
			const ready = await Promise.race([run(sibling), blocked.then(() => {
				throw new Error("the slow gate exited before its sibling could publish under the same lease");
			})]);
			const stdout = new TextDecoder().decode(ready.stdout);
			expect(ready.rc, stdout).toBe(0);
			const published = JSON.parse(stdout).data;
			expect(published.pushed_sha).toBe(sibling);
			expect(remoteHead(setup.work)).toBe(sibling);
			expect(published.timing_ms.tip_lock_held).toBeGreaterThan(0);
			expect(published.timing_ms.tip_lock_held).toBeLessThan(published.timing_ms.total);
			console.log(`GATEPREVIEW1 native sibling total_ms=${published.timing_ms.total} lease_held_ms=${published.timing_ms.tip_lock_held}`);
		} finally {
			release.resolve();
			await blocked;
		}
		const stale = await blocked;
		expect(stale.rc, new TextDecoder().decode(stale.stdout)).not.toBe(0);
		expect(remoteHead(setup.work)).toBe(sibling);
		const gates = readFileSync(invocations, "utf8").trim().split("\n");
		expect(gates.slice(0, 2)).toEqual([`${setup.reviewed} ${setup.base}`, `${sibling} ${setup.base}`]);
		expect(gates.filter(pair => pair === `${sibling} ${setup.base}`)).toHaveLength(1);
		const events = readFileSync(join(setup.work, ".git", "omp-kit", "land-tip-events.jsonl"), "utf8").trim()
			.split("\n").map(line => JSON.parse(line));
		expect(events.filter(entry => entry.event === "PUBLISHED").map(entry => entry.candidate)).toEqual([sibling]);
		expect(events).toContainEqual(expect.objectContaining({
			event: "TIP_MOVED_DURING_GATE", base: setup.base, candidate: setup.reviewed,
		}));
	} finally {
		release.resolve();
		latch.stop(true);
	}
}, fixtureDeadlineS(65) * 1_000);

test("wrong-parent admission completion cannot acquire the lease or publish", () => {
	const setup = exactParentSetup(null, [
		"# omp-kit land-admission v1",
		`printf 'FRESH-GATE: ADMISSION PASS commit=%s base=%s\\n' "$3" ${"0".repeat(40)}`,
	].join("\n"));
	const refusal = exactParentRun(setup, setup.reviewed);
	expect(responseCode(refusal.body)).toBe("LAND_PUBLICATION_REFUSED");
	expect(refusal.body.data).toMatchObject({ timing_ms: { tip_lock: 0, tip_lock_held: 0 } });
	expect(remoteHead(setup.work)).toBe(setup.base);
	expect(readFileSync(setup.calls, "utf8")).toBe("");
});
