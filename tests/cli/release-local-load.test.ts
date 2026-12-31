// TEST-ONLY capsule: run the cutter's real admission probe and stop before fetching or signing.
// Freeze the probe stage and fake omp-kit against the installed predecessor's heavy source template.
import { afterAll, expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { cleanupAllOwnedTmp, ownedTmp } from "../../src/kitlib/tmp.ts";
import { fixtureDeadlineS, runFixture, runFixtureAsync } from "./fixture-process.ts";
import { releaseHelpers, releaseShellArg, releaseStage } from "./release-local-fixture.ts";

const root = join(import.meta.dir, "..", "..");
const source = readFileSync(process.env.RELEASE_LOCAL_SCRIPT ?? join(root, "scripts/release-local.sh"), "utf8");
const probe = releaseStage("if command -v omp-kit >/dev/null; then", 'bounded 300 git -C "$ROOT" fetch --quiet origin', source);
const die = releaseStage("die() {", "say() {", source);
const work = ownedTmp("release-local-load");
afterAll(cleanupAllOwnedTmp);
mkdirSync(join(work.path, "capsule-root", "scripts"), { recursive: true });
// The helper is a stub here: the cutter's own probe stage must carry the legacy-load rule.
writeFileSync(join(work.path, "capsule-root", "scripts", "release-load-wait.sh"), "#!/usr/bin/env bash\n");
const capsule = `set -euo pipefail
ROOT=${releaseShellArg(join(work.path, "capsule-root"))}
${die}${releaseHelpers(source)}
${probe}
printf 'continued\\n'
`;

writeFileSync(join(work.path, "omp-kit"), `#!/bin/sh
if [ "$*" != 'heavy --lane release --no-wait --label release-preflight -- true' ] || [ "$OMP_KIT_DISK_OBSERVER" != statfs ]; then
	printf 'unexpected heavy probe invocation\\n' >&2
	exit 2
fi
printf '%s' "$PROBE_STDERR" >&2
exit "$PROBE_RC"
`, { mode: 0o755 });

const machinePrefix = "RESOURCE_DEFERRED: ";
const humanPrefix = "deferred: ";
const postfix = " (--no-wait)";
const legacyLoad = (cores: string, separator: "x" | "×") => `LOAD1 168.31 exceeds 80.00 (${cores} cores ${separator} 2.5)`;
const reason = legacyLoad("32", "×");
const loadLine = `${machinePrefix}${reason}${postfix}`;
const pair = (message: string) => `${machinePrefix}${message}${postfix}\n${humanPrefix}${message}${postfix}`;
const advisory = `release-local: load reported, not gated: ${reason}\n`;

async function runProbe(output: string, rc: number) {
	const result = await runFixtureAsync(["/bin/bash", "--noprofile", "--norc", "-s"], {
		cwd: work.path, stdin: capsule,
		env: { PATH: `${work.path}:/usr/bin:/bin`, LC_ALL: "C", PROBE_STDERR: output, PROBE_RC: String(rc) },
	});
	const utf8 = new TextDecoder();
	return { rc: result.rc, out: utf8.decode(result.stdout), err: utf8.decode(result.stderr) };
}

for (const [label, output] of [["machine line", loadLine], ["legacy pair", pair(reason)], ["x pair", pair(legacyLoad("32", "x"))]]) {
	test(`load-only ${label} continues with one advisory`, async () => {
		expect(await runProbe(output, 75)).toEqual({
			rc: 0, out: "continued\n",
			err: label === "x pair" ? `release-local: load reported, not gated: ${legacyLoad("32", "x")}\n` : advisory,
		});
	}, fixtureDeadlineS() * 1000);
}

const disk = pair("disk low (statfs): 9.0% free below floor 10.0%");
for (const [label, output] of [["disk", disk], ["unknown", pair("state lock is busy")],
	["mixed load and disk", `${loadLine}\n${disk}`], ["malformed load reason", `${loadLine}; disk low`]]) {
	test(`${label} rc 75 still refuses with the original diagnostic`, async () => {
		expect(await runProbe(output, 75)).toEqual({
			rc: 4, out: "", err: `release-local: refused: heavy work cannot be admitted now; fix this first: ${output}\n`,
		});
	}, fixtureDeadlineS() * 1000);
}

test("non-75 rc is fatal even with a legacy load diagnostic", async () => {
	expect(await runProbe(loadLine, 124)).toEqual({
		rc: 4, out: "", err: `release-local: refused: heavy admission probe failed (rc 124): ${loadLine}\n`,
	});
}, fixtureDeadlineS() * 1000);

test("successful admission continues without an advisory", async () => {
	expect(await runProbe("", 0)).toEqual({ rc: 0, out: "continued\n", err: "" });
}, fixtureDeadlineS() * 1000);

test("provenance: fake matches the installed predecessor's heavy source template", () => {
	const legacyCommit = "7e6eb443ae67f6a3df7fc69ba2821aa3a7fe606e";
	// Frozen template from the installed predecessor at 7e6eb443: the fixture strings must match it
	// even in a shallow clone where the legacy commit object is absent.
	const frozen = [
		"const LOAD_PER_CORE_LIMIT = 2.5;",
		"LOAD1 ${load1.toFixed(2)} exceeds ${threshold.toFixed(2)} (${ncpu} cores × ${LOAD_PER_CORE_LIMIT})",
		... [machinePrefix, humanPrefix].map(prefix => `process.stderr.write(\`${prefix}\${reason ?? "admission unavailable"}\${options.noWait ? " (--no-wait)" : " (queue timeout)"}\\n\`);`),
	];
	const expected = frozen[1]
		.replace("${load1.toFixed(2)}", "168.31")
		.replace("${threshold.toFixed(2)}", "80.00")
		.replace("${ncpu}", "32")
		.replace("${LOAD_PER_CORE_LIMIT}", "2.5");
	expect(expected).toBe(reason);
	expect(reason).toBe(legacyLoad("32", "×"));
	expect(loadLine).toBe(`${machinePrefix}${reason}${postfix}`);
	expect(pair(reason)).toBe(`${machinePrefix}${reason}${postfix}\n${humanPrefix}${reason}${postfix}`);
	expect(frozen[2]).toStartWith(`process.stderr.write(\`${machinePrefix}`);
	expect(frozen[3]).toStartWith(`process.stderr.write(\`${humanPrefix}`);
	const present = runFixture(["git", "-C", root, "cat-file", "-e", `${legacyCommit}^{commit}`], { cwd: root, floor_s: 15 });
	if (present.rc !== 0) return;
	const shown = runFixture(["git", "-C", root, "show", `${legacyCommit}:src/heavy.ts`], { cwd: root, floor_s: 15 });
	const heavy = new TextDecoder().decode(shown.stdout);
	expect(shown.rc).toBe(0);
	for (const line of frozen) expect(heavy).toContain(line);
}, fixtureDeadlineS(15) * 1000);
