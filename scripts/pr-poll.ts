#!/usr/bin/env bun
/** PRPOLL1: one GitHub GraphQL poll per minute for all open PRs and runs. */
import { pollPrsOnce, realPrPollDeps } from "../src/pr-poll.ts";

const args = process.argv.slice(2);
const once = args.includes("--once");
const repoFlag = args.indexOf("--repo");
const repo = repoFlag >= 0 ? args[repoFlag + 1] ?? process.cwd() : process.cwd();
const intervalMs = Number(process.env.OMP_KIT_PR_POLL_INTERVAL_MS ?? "60000");
const waitMs = Number.isFinite(intervalMs) && intervalMs >= 1000 ? intervalMs : 60_000;
const deps = realPrPollDeps(repo);

for (;;) {
	const result = await pollPrsOnce(deps);
	console.log(JSON.stringify({ at: new Date().toISOString(), ...result }));
	if (once) process.exit(result.errors.length === 0 ? 0 : 1);
	await Bun.sleep(waitMs);
}
