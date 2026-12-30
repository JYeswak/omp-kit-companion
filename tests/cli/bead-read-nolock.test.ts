/**
 * BEADREADNOLOCK1 (ompkit-iabt32): a kit bead read must not sit in the tracker's DB write-lock queue for its
 * whole deadline. Measured 2026-12-19 on a loaded host (load1 74-94): three consecutive `br show` calls each
 * blocked the full 30 s on /Users/josh/Developer/omp-kit/.beads/.write.lock, `lsof` showed a `br` holding
 * that lock for a read, and a real land's close refused with `br show ompkit-ljtuu6 failed (rc null): no output`.
 *
 * The plant is the argv, not the output: the reader must bound the wait with `--lock-timeout`. It deliberately
 * does NOT switch the data source to `--no-db`: a fixture tracker answers on stdout and exports no JSONL, so
 * `--no-db` would make the reader wrong rather than faster — it broke the FRONTENDGATE1 control (`br show
 * kit-fgctrl returned invalid JSON`). The control below pins that: a plain `br show` answer must still parse.
 */
import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { ownedTmp } from "../../src/kitlib/tmp.ts";
import { run } from "../../src/kitlib/run.ts";
import { fixtureDeadlineS } from "./fixture-process.ts";
import { readBeadFields } from "../../src/bead-pipeline.ts";

const ROW = {
	id: "kit-read-1",
	status: "open",
	assignee: "Tester",
	labels: ["read", "nolock"],
	description: "paths: src/owned.ts",
	acceptance_criteria: "- [ ] [a] [build] control: the reader answers: `bun test ./tests/x.test.ts` -> rc 0",
};

/** A tracker shim that writes every argv it was handed to argvLog, then answers with ROW. */
function shim(dir: string): { tracker: string; argvLog: string } {
	const tracker = join(dir, "br");
	const argvLog = join(dir, "argv.txt");
	writeFileSync(
		tracker,
		`#!/bin/sh\nprintf '%s\\n' "$@" > '${argvLog}'\nprintf '%s\\n' '${JSON.stringify([ROW])}'\n`,
		{ mode: 0o700 },
	);
	return { tracker, argvLog };
}

test("BEADREADNOLOCK1 planted: the bead reader bounds its lock wait and asks for it explicitly", async () => {
	const fixture = ownedTmp("bead-read-nolock");
	try {
		const { tracker, argvLog } = shim(fixture.path);
		const fields = await readBeadFields({ ...process.env, PIPELINE_BR: tracker }, "kit-read-1", 5, fixture.path);
		const argv = (await Bun.file(argvLog).text()).trim().split("\n");
		// Planted: the bounded wait must reach br, and it must come after the subcommand so a fixture tracker
		// that switches on $1/$2 still finds its bead file (the front-of-command form broke that).
		expect(argv).toContain("--lock-timeout");
		expect(argv[argv.indexOf("--lock-timeout") + 1]).toBe("5000");
		expect(argv.indexOf("show")).toBeLessThan(argv.indexOf("--lock-timeout"));
		// The reader must still use the tracker's own read path (a fixture tracker has no exported JSONL).
		expect(argv).not.toContain("--no-db");
		// The answer must survive unchanged.
		expect(fields.acceptance.commands).toEqual(["bun test ./tests/x.test.ts"]);
		expect(fields.assignee).toBe("Tester");
		expect(fields.paths).toEqual(["src/owned.ts"]);
	} finally {
		fixture.cleanup();
	}
});

test("BEADREADNOLOCK1 control: a fixture tracker's own answer still parses through the reader", async () => {
	const fixture = ownedTmp("bead-read-control");
	try {
		const { tracker, argvLog } = shim(fixture.path);
		// The pre-change shape, unchanged in its data source: it must still answer.
		const sh = await run([tracker, "show", "kit-read-1", "--format", "json"], { cwd: fixture.path, deadline_s: fixtureDeadlineS(10) });
		expect(sh.rc).toBe(0);
		const argv = (await Bun.file(argvLog).text()).trim().split("\n");
		expect(argv).not.toContain("--no-db");
		expect(JSON.parse(new TextDecoder().decode(sh.stdout))).toEqual([ROW]);
	} finally {
		fixture.cleanup();
	}
});
