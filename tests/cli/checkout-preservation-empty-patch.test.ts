import { afterEach, expect, test } from "bun:test";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { runSync } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS, runFixtureAsync } from "./fixture-process.ts";

afterEach(cleanupAllOwnedTmp);
const NOW = Date.parse("2026-12-06T00:00:00Z");
const GIT_ENV: Record<string, string> = {};
for (const [key, value] of Object.entries(process.env)) if (value !== undefined) GIT_ENV[key] = value;
GIT_ENV.GIT_CONFIG_GLOBAL = "/dev/null";
GIT_ENV.GIT_CONFIG_NOSYSTEM = "1";

function git(repo: string, ...args: string[]): string {
	const run = runSync(["git", "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgsign=false", "-c", "user.name=preserve-test", "-c", "user.email=preserve-test@example.com", ...args],
		{ cwd: repo, deadline_s: fixtureDeadlineS(), max_output_bytes: 1 << 20, env: GIT_ENV });
	expect(run.rc).toBe(0);
	return new TextDecoder().decode(run.stdout).trim();
}

test("preservation: a header-only patch with no numstat paths verifies instead of failing", async () => {
	const root = ownedTmp("preserve-empty-patch", { root: join(import.meta.dir, "..", "..", "var", "agent-tmp") }).path;
	const source = join(root, "source");
	mkdirSync(source, { recursive: true });
	git(source, "init", "-q");
	writeFileSync(join(source, "a.txt"), "one\n");
	git(source, "add", "a.txt");
	git(source, "commit", "-qm", "seed [pending]");
	const baseOid = git(source, "rev-parse", "HEAD");
	const checkout = join(root, "checkout");
	git(root, "clone", "-q", source, checkout);
	const bin = join(root, "bin");
	mkdirSync(bin, { recursive: true });
	const fake = join(bin, "ovnfs");
	writeFileSync(fake, "#!/bin/sh\nif [ \"$1\" = diff ]; then printf '\\n'; exit 0; fi\nexit 17\n");
	chmodSync(fake, 0o755);
	const env: Record<string, string> = {};
	for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
	env.PATH = `${bin}:${env.PATH ?? ""}`;
	const script = `const { preserveCheckout } = await import(${JSON.stringify(join(import.meta.dir, "..", "..", "src", "checkout-preservation.ts"))}); const r = preserveCheckout(JSON.parse(process.argv[1])); process.stdout.write(JSON.stringify({ reason: r.reason, verified: r.verified, patchBytes: r.patchBytes }));`;
	const payload = JSON.stringify({ name: "header-only", checkoutPath: checkout, sourceRepo: source, archiveRoot: join(root, "archive"), now: NOW, tmpRoot: root, authoritativeTip: baseOid });
	const result = await runFixtureAsync([process.execPath, "-e", script, payload], { cwd: join(import.meta.dir, "..", ".."), env, floor_s: fixtureDeadlineS(30) });
	expect(result.rc).toBe(0);
	expect(JSON.parse(new TextDecoder().decode(result.stdout))).toMatchObject({ reason: "archive-verified", verified: true, patchBytes: 0 });
}, fixtureDeadlineS(60) * 1000);
